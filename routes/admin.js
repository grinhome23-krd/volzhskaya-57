// ВОЛЖСКАЯ 57 — админ-панель, часть 1: обзор, записи, услуги, клиенты, расписание.
'use strict';
const express = require('express');
const sessions = require('../lib/sessions');
const { db, logAction, BUSY_STATUSES, getSettings } = require('../db/database');
const { queue } = require('../lib/notify');
const { createBookingTx, rescheduleBooking, dayWindow, resolveServiceSet } = require('../lib/slots');
const U = require('../lib/util');

const router = express.Router();
router.use(sessions.requireRole('admin'));

const RU = s => ({ new: 'Новая', confirmed: 'Подтверждена', arrived: 'Клиент прибыл', in_progress: 'В работе', done: 'Выполнена', cancelled_client: 'Отменена клиентом', cancelled_admin: 'Отменена администратором', no_show: 'Неявка' }[s] || s);

// ------------------------------------------------------------- Главный экран
router.get('/dashboard', U.wrap((req, res) => {
  const today = U.todayStr();
  const bookingsToday = db.prepare("SELECT COUNT(*) n FROM bookings WHERE date=? AND status NOT IN ('cancelled_client','cancelled_admin')").get(today).n;
  const doneToday = db.prepare("SELECT COUNT(*) n FROM bookings WHERE status='done' AND COALESCE(done_date, date)=?").get(today).n;
  const revenueToday = db.prepare("SELECT COALESCE(SUM(price),0) v FROM bookings WHERE status='done' AND COALESCE(done_date, date)=?").get(today).v;
  const w = dayWindow(today);
  // занятость поста за день: активные заказы + выполненные (пост физически работал это время);
  // отменённые освобождают интервал, неявка — клиент не пришёл
  const occupiedStatuses = [...BUSY_STATUSES, 'done'];
  const busy = db.prepare(`SELECT start_time, end_time FROM bookings WHERE date=? AND status IN (${occupiedStatuses.map(() => '?').join(',')})`).all(today, ...occupiedStatuses)
    .reduce((a, b) => a + Math.max(0, U.toMin(b.end_time) - U.toMin(b.start_time)), 0);
  const openMin = Math.max(1, w.close - w.open);
  const monthFrom = today.slice(0, 8) + '01';
  const monthRevenue = db.prepare("SELECT COALESCE(SUM(price),0) v FROM bookings WHERE status='done' AND COALESCE(done_date, date)>=?").get(monthFrom).v;
  const totalBookings = db.prepare('SELECT COUNT(*) n FROM bookings').get().n;
  const totalDone = db.prepare("SELECT COUNT(*) n FROM bookings WHERE status='done'").get().n;
  const nextBooking = db.prepare(`
    SELECT bk.date, bk.start_time, bk.client_name, sv.name service_name
    FROM bookings bk JOIN services sv ON sv.id=bk.service_id
    WHERE bk.status IN ('new','confirmed','arrived','in_progress')
      AND (bk.date > ? OR (bk.date = ? AND bk.start_time >= ?))
    ORDER BY bk.date, bk.start_time LIMIT 1`)
    .get(today, today, U.toTime(U.nowMinutes())) || null;
  const masters = db.prepare("SELECT COUNT(*) n FROM users WHERE role='master' AND is_active=1").get().n;
  const openShifts = db.prepare(`
    SELECT sh.id, sh.started_at, u.name master_name FROM shifts sh JOIN users u ON u.id=sh.master_id
    WHERE sh.status='open' ORDER BY sh.started_at`).all();
  const lastClosed = db.prepare(`
    SELECT sh.id, sh.started_at, sh.closed_at, u.name master_name, r.total_work_cost, r.payout
    FROM shifts sh JOIN users u ON u.id=sh.master_id LEFT JOIN shift_reports r ON r.shift_id=sh.id
    WHERE sh.status='closed' ORDER BY sh.closed_at DESC LIMIT 5`).all();
  const lastBookings = db.prepare(`
    SELECT bk.id, bk.date, bk.start_time, bk.status, bk.client_name, bk.client_phone, sv.name service_name, bk.source,
           (SELECT GROUP_CONCAT(oi.name, '; ') FROM order_items oi WHERE oi.booking_id=bk.id) items_text
    FROM bookings bk JOIN services sv ON sv.id=bk.service_id ORDER BY bk.created_at DESC, bk.id DESC LIMIT 10`).all();
  const newCount = db.prepare("SELECT COUNT(*) n FROM bookings WHERE status='new'").get().n;
  res.json({
    today, bookingsToday, doneToday, revenueToday,
    postLoadPercent: Math.round(busy / openMin * 100), busyMinutes: busy, openMinutes: openMin,
    monthRevenue, totalBookings, totalDone, nextBooking,
    masters, openShifts, lastClosed, lastBookings, newCount
  });
}));

// ------------------------------------------------------------- Аналитика
// Динамика заказов и доходов по дням для графика на «Обзоре».
router.get('/analytics', U.wrap((req, res) => {
  const today = U.todayStr();
  const days = [7, 30, 90, 180].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const from = U.addDays(today, -(days - 1));
  // заказы по дате записи (планируемый спрос)
  const orderRows = db.prepare('SELECT date, COUNT(*) n FROM bookings WHERE date>=? AND date<=? GROUP BY date').all(from, today);
  // доход и выполненные — по дню фактического выполнения (запись могла быть на будущую дату)
  const revRows = db.prepare(`SELECT COALESCE(done_date, date) d, COUNT(*) n, COALESCE(SUM(price),0) v
    FROM bookings WHERE status='done' AND COALESCE(done_date, date)>=? AND COALESCE(done_date, date)<=?
    GROUP BY COALESCE(done_date, date)`).all(from, today);
  const byDate = Object.fromEntries(orderRows.map(r => [r.date, { orders: r.n }]));
  for (const r of revRows) {
    const o = byDate[r.d] || (byDate[r.d] = {});
    o.done = r.n; o.revenue = r.v;
  }
  const series = [];
  for (let i = 0; i < days; i++) {
    const d = U.addDays(from, i);
    const r = byDate[d] || {};
    series.push({ date: d, orders: r.orders || 0, done: r.done || 0, revenue: r.revenue || 0 });
  }
  const totals = series.reduce((a, x) => ({ orders: a.orders + x.orders, done: a.done + x.done, revenue: a.revenue + x.revenue }), { orders: 0, done: 0, revenue: 0 });
  const future = db.prepare("SELECT COUNT(*) n, MIN(date) d FROM bookings WHERE date>? AND status IN ('new','confirmed','arrived','in_progress')").get(today);
  res.json({
    from, to: today, days, series, totals,
    avgCheck: totals.done ? Math.round(totals.revenue / totals.done) : 0,
    futureBookings: future.n, nearestFuture: future.d,
    topServices: db.prepare(`
      SELECT oi.name, SUM(oi.qty) n, SUM(oi.price*oi.qty) sum
      FROM order_items oi JOIN bookings bk ON bk.id=oi.booking_id
      WHERE bk.status='done' AND COALESCE(bk.done_date, bk.date)>=? AND COALESCE(bk.done_date, bk.date)<=?
      GROUP BY oi.name ORDER BY sum DESC LIMIT 5`).all(from, today)
  });
}));

// ------------------------------------------------------------- Записи
const BOOKING_LIST = `
  SELECT bk.*, sv.name service_name, u.name master_name,
         (SELECT GROUP_CONCAT(oi.name || ' × ' || oi.qty, '; ') FROM order_items oi WHERE oi.booking_id=bk.id) items_text
  FROM bookings bk JOIN services sv ON sv.id=bk.service_id LEFT JOIN users u ON u.id=bk.master_id`;

router.get('/bookings', U.wrap((req, res) => {
  const { date, status, from, to, q } = req.query;
  const where = [], args = [];
  if (date && U.validDate(date)) { where.push('bk.date=?'); args.push(date); }
  if (from && U.validDate(from)) { where.push('bk.date>=?'); args.push(from); }
  if (to && U.validDate(to)) { where.push('bk.date<=?'); args.push(to); }
  if (status) { where.push('bk.status=?'); args.push(String(status)); }
  if (q) { where.push('(bk.client_name LIKE ? OR bk.client_phone LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
  const sql = `${BOOKING_LIST} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY bk.date DESC, bk.start_time DESC LIMIT 400`;
  res.json(db.prepare(sql).all(...args));
}));

router.get('/bookings/:id', U.wrap((req, res) => {
  const row = db.prepare(`${BOOKING_LIST} WHERE bk.id=?`).get(Number(req.params.id));
  if (!row) throw U.err(404, 'Запись не найдена');
  const items = db.prepare('SELECT id, service_id, name, price, qty FROM order_items WHERE booking_id=?').all(row.id);
  const history = db.prepare(`SELECT l.action, l.details, l.created_at, u.name user_name FROM action_log l LEFT JOIN users u ON u.id=l.user_id WHERE l.entity='booking' AND l.entity_id=? ORDER BY l.id DESC`).all(String(row.id));
  res.json({ ...row, items, history });
}));

router.post('/bookings', U.wrap((req, res) => {
  const b = req.body || {};
  const set = resolveServiceSet(b.serviceIds || (b.serviceId ? [b.serviceId] : []));
  if (!set) throw U.err(400, 'Выберите хотя бы одну услугу');
  const phone = U.normPhone(b.phone);
  if (!phone) throw U.err(400, 'Некорректный телефон');
  const name = U.clean(b.name, 80);
  if (name.length < 2) throw U.err(400, 'Укажите имя клиента');
  let userId = null;
  if (b.bindToClient) {
    const u = db.prepare("SELECT id FROM users WHERE role='client' AND phone=?").get(phone);
    if (u) userId = u.id;
  }
  const id = createBookingTx({
    user_id: userId, client_name: name, client_phone: phone,
    vehicle: U.clean(b.vehicle, 60), service_id: set.bundle.id,
    date: String(b.date || ''), time: String(b.time || ''),
    comment: U.clean(b.comment, 500), service: set.bundle, items: set.items, source: 'admin', created_by: req.user.id
  });
  logAction(req.user.id, 'admin', 'admin_create_booking', 'booking', id, { client: name, date: b.date, time: b.time, services: set.names }, req.ip);
  // уведомление клиенту: MAX, если привязан, иначе SMS на номер заказа
  queue('auto', 'booking_created', 'Запись в Волжская 57',
    `Вы записаны: ${b.date} ${b.time} — ${set.names}. Заказ №${id}. Отмена и перенос — в кабинете клиента или по телефону.`,
    'booking', id, { userId, phone });
  res.status(201).json({ ok: true, id, services_text: set.names, price: set.price, duration_min: set.duration });
}));

// Редактирование записи (клиент, авто, комментарий, набор услуг, дата/время — с проверкой конфликтов)
router.put('/bookings/:id', U.wrap((req, res) => {
  const id = Number(req.params.id);
  const cur = db.prepare('SELECT * FROM bookings WHERE id=?').get(id);
  if (!cur) throw U.err(404, 'Запись не найдена');
  const b = req.body || {};
  // набор услуг: serviceIds (несколько) или одиночный serviceId; не передан — без изменений.
  // requireActive: false — в составе заказа может быть уже архивная услуга
  const newSet = b.serviceIds !== undefined ? resolveServiceSet(b.serviceIds, { requireActive: false })
    : (b.serviceId !== undefined ? resolveServiceSet([b.serviceId], { requireActive: false }) : null);
  const bundle = newSet ? newSet.bundle : null;
  const newDate = b.date !== undefined ? String(b.date) : cur.date;
  const newTime = b.time !== undefined ? String(b.time) : cur.start_time;
  const serviceChanged = !!bundle && (bundle.id !== cur.service_id || bundle.duration_min !== cur.duration_min);
  const timeChanged = newDate !== cur.date || newTime !== cur.start_time;
  if (['done', 'cancelled_client', 'cancelled_admin', 'no_show'].includes(cur.status) && (serviceChanged || timeChanged)) {
    throw U.err(409, 'Запись с итоговым статусом нельзя переносить или менять услугу');
  }
  const tx = db.transaction(() => {
    if (timeChanged) {
      rescheduleBooking(id, newDate, newTime, bundle || { duration_min: cur.duration_min });
    } else if (serviceChanged) {
      // состав/длительность изменились без переноса времени: пересчитать конец интервала
      const startMin = U.toMin(cur.start_time), endMin = startMin + bundle.duration_min;
      if (endMin > 24 * 60) throw U.err(400, 'Услуги не помещаются в сутки — измените время записи');
      const conflict = db.prepare(`
        SELECT id FROM bookings WHERE date=? AND id != ? AND status IN (${BUSY_STATUSES.map(() => '?').join(',')})
          AND start_time < ? AND end_time > ? LIMIT 1`)
        .get(cur.date, id, ...BUSY_STATUSES, U.toTime(endMin), U.toTime(startMin));
      if (conflict) throw U.err(409, `Новый состав услуг занимает до ${U.toTime(endMin)} и пересекается с другой записью. Измените время.`);
      db.prepare(`UPDATE bookings SET service_id=?, price=?, duration_min=?, end_time=?, updated_at=datetime('now') WHERE id=?`)
        .run(bundle.id, bundle.price, bundle.duration_min, U.toTime(endMin), id);
    }
    const name = b.name !== undefined ? U.clean(b.name, 80) : cur.client_name;
    const phone = b.phone !== undefined ? U.normPhone(b.phone) : cur.client_phone;
    if (b.phone !== undefined && !phone) throw U.err(400, 'Некорректный телефон');
    if (name.length < 2) throw U.err(400, 'Укажите имя клиента');
    db.prepare(`UPDATE bookings SET client_name=?, client_phone=?, vehicle=?, comment=?, updated_at=datetime('now') WHERE id=?`)
      .run(name, phone, b.vehicle !== undefined ? U.clean(b.vehicle, 60) : cur.vehicle,
        b.comment !== undefined ? U.clean(b.comment, 500) : cur.comment, id);
    // состав услуг заказа: при явном списке — ровно выбранный набор; цена = сумма набора
    if (newSet) {
      db.prepare('UPDATE bookings SET price=? WHERE id=?').run(bundle.price, id);
      db.prepare('DELETE FROM order_items WHERE booking_id=?').run(id);
      const ins = db.prepare('INSERT INTO order_items(booking_id,service_id,name,price,qty) VALUES(?,?,?,?,?)');
      for (const it of newSet.items) ins.run(id, it.service_id, it.name, it.price, it.qty);
    }
    return true;
  });
  tx.immediate();
  logAction(req.user.id, 'admin', 'admin_edit_booking', 'booking', id, { fields: Object.keys(b) }, req.ip);
  res.json({ ok: true });
}));

// Статус записи администратором. «В работе» ставит только мастер из своей смены.
router.post('/bookings/:id/status', U.wrap((req, res) => {
  const id = Number(req.params.id);
  const bk = db.prepare('SELECT * FROM bookings WHERE id=?').get(id);
  if (!bk) throw U.err(404, 'Запись не найдена');
  const to = String(req.body?.status || '');
  if (to === 'in_progress') throw U.err(409, 'Статус «В работе» устанавливает мастер из своей смены (это связывает заказ со сменой для расчётов)');
  const from = bk.status;
  const terminal = ['done', 'cancelled_client', 'cancelled_admin', 'no_show'];
  if (terminal.includes(from)) throw U.err(409, `Статус «${RU(from)}» итоговый и не меняется`);
  if (!['new', 'confirmed', 'arrived', 'cancelled_admin', 'no_show'].includes(to)) throw U.err(400, 'Недопустимый статус');
  if (to === 'cancelled_admin' || to === 'no_show') {
    db.prepare("UPDATE bookings SET status=?, cancel_reason=?, shift_id=NULL, master_id=NULL, master_schedule_id=NULL, updated_at=datetime('now') WHERE id=?")
      .run(to, U.clean(req.body?.reason, 200), id);
  } else {
    db.prepare("UPDATE bookings SET status=?, updated_at=datetime('now') WHERE id=?").run(to, id);
  }
  logAction(req.user.id, 'admin', 'admin_booking_status', 'booking', id, { from, to, reason: req.body?.reason || '' }, req.ip);
  res.json({ ok: true });
}));

router.post('/bookings/:id/reschedule', U.wrap((req, res) => {
  const id = Number(req.params.id);
  const cur = db.prepare('SELECT * FROM bookings WHERE id=?').get(id);
  if (!cur) throw U.err(404, 'Запись не найдена');
  if (!['new', 'confirmed'].includes(cur.status)) throw U.err(409, 'Переносить можно только записи в статусах «Новая» и «Подтверждена»');
  // длительность сохраняется (в т.ч. суммарная для заказа из нескольких услуг)
  rescheduleBooking(id, String(req.body?.date || ''), String(req.body?.time || ''), { duration_min: cur.duration_min });
  logAction(req.user.id, 'admin', 'admin_reschedule_booking', 'booking', id, { from: `${cur.date} ${cur.start_time}`, to: `${req.body?.date} ${req.body?.time}` }, req.ip);
  res.json({ ok: true });
}));

// ------------------------------------------------------------- Услуги
router.get('/services', U.wrap((req, res) => {
  res.json(db.prepare('SELECT * FROM services ORDER BY sort_order, id').all());
}));

function validateServiceBody(b, cur = {}) {
  const name = U.clean(b.name ?? cur.name, 80);
  const description = U.clean(b.description ?? cur.description, 300);
  const price = Math.round(Number(b.price ?? cur.price));
  const duration = Number(b.duration_min ?? cur.duration_min);
  const prefix = b.price_prefix ?? cur.price_prefix ?? 'exact';
  if (name.length < 2) throw U.err(400, 'Название услуги слишком короткое');
  if (!Number.isFinite(price) || price < 0 || price > 10000000) throw U.err(400, 'Некорректная цена');
  if (!Number.isInteger(duration) || duration < 5 || duration > 600) throw U.err(400, 'Длительность должна быть от 5 до 600 минут');
  if (!['exact', 'from'].includes(prefix)) throw U.err(400, 'Некорректная пометка цены');
  return { name, description, price, duration, prefix };
}

router.post('/services', U.wrap((req, res) => {
  const v = validateServiceBody(req.body || {});
  const maxSort = db.prepare('SELECT COALESCE(MAX(sort_order),0) m FROM services').get().m;
  const r = db.prepare('INSERT INTO services(name,description,price,duration_min,price_prefix,active,sort_order) VALUES(?,?,?,?,?,?,?)')
    .run(v.name, v.description, v.price, v.duration, v.prefix, req.body?.active === false ? 0 : 1, maxSort + 10);
  logAction(req.user.id, 'admin', 'service_create', 'service', r.lastInsertRowid, { name: v.name, price: v.price }, req.ip);
  res.status(201).json({ ok: true, id: r.lastInsertRowid });
}));

router.put('/services/:id', U.wrap((req, res) => {
  const id = Number(req.params.id);
  const cur = db.prepare('SELECT * FROM services WHERE id=?').get(id);
  if (!cur) throw U.err(404, 'Услуга не найдена');
  const v = validateServiceBody(req.body || {}, cur);
  const active = req.body?.active === undefined ? cur.active : (req.body.active ? 1 : 0);
  db.prepare('UPDATE services SET name=?,description=?,price=?,duration_min=?,price_prefix=?,active=?,sort_order=? WHERE id=?')
    .run(v.name, v.description, v.price, v.duration, v.prefix, active, req.body?.sort_order ?? cur.sort_order, id);
  logAction(req.user.id, 'admin', 'service_update', 'service', id, { name: v.name, price: v.price, active }, req.ip);
  res.json({ ok: true });
}));

// Порядок отображения услуг на сайте
router.post('/services/reorder', U.wrap((req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number) : null;
  if (!ids || !ids.length) throw U.err(400, 'Передайте порядок id');
  const upd = db.prepare('UPDATE services SET sort_order=? WHERE id=?');
  ids.forEach((id, i) => upd.run((i + 1) * 10, id));
  logAction(req.user.id, 'admin', 'services_reorder', 'service', '', { order: ids }, req.ip);
  res.json({ ok: true });
}));

router.delete('/services/:id', U.wrap((req, res) => {
  const id = Number(req.params.id);
  const used = db.prepare('SELECT COUNT(*) n FROM bookings WHERE service_id=?').get(id).n;
  if (used) throw U.err(409, 'Услуга используется в записях и не может быть удалена. Используйте архивацию (скрытие с сайта).');
  db.prepare('DELETE FROM services WHERE id=?').run(id);
  logAction(req.user.id, 'admin', 'service_delete', 'service', id, {}, req.ip);
  res.json({ ok: true });
}));

// ------------------------------------------------------------- Клиенты
router.get('/clients', U.wrap((req, res) => {
  const q = U.clean(req.query.q, 60);
  const rows = db.prepare(`
    SELECT u.id, u.name, u.phone, u.created_at, u.is_active,
      (SELECT COUNT(*) FROM bookings bk WHERE bk.user_id=u.id AND bk.status='done') visits,
      (SELECT COALESCE(SUM(price),0) FROM bookings bk WHERE bk.user_id=u.id AND bk.status='done') spent,
      (SELECT MAX(bk.date) FROM bookings bk WHERE bk.user_id=u.id AND bk.status='done') last_visit
    FROM users u WHERE u.role='client' ${q ? 'AND (u.name LIKE ? OR u.phone LIKE ?)' : ''}
    ORDER BY u.created_at DESC LIMIT 500`).all(...(q ? [`%${q}%`, `%${q}%`] : []));
  res.json(rows);
}));

router.get('/clients/:id', U.wrap((req, res) => {
  const u = db.prepare("SELECT id, name, phone, created_at, is_active FROM users WHERE id=? AND role='client'").get(Number(req.params.id));
  if (!u) throw U.err(404, 'Клиент не найден');
  const bookings = db.prepare(`
    SELECT bk.id, bk.date, bk.start_time, bk.status, bk.price, sv.name service_name, bk.source
    FROM bookings bk JOIN services sv ON sv.id=bk.service_id WHERE bk.user_id=? ORDER BY bk.date DESC LIMIT 100`).all(u.id);
  res.json({ ...u, bookings });
}));

router.put('/clients/:id', U.wrap((req, res) => {
  const id = Number(req.params.id);
  const u = db.prepare("SELECT * FROM users WHERE id=? AND role='client'").get(id);
  if (!u) throw U.err(404, 'Клиент не найден');
  const name = req.body?.name !== undefined ? U.clean(req.body.name, 80) : u.name;
  const phone = req.body?.phone !== undefined ? U.normPhone(req.body.phone) : u.phone;
  if (name.length < 2) throw U.err(400, 'Некорректное имя');
  if (!phone) throw U.err(400, 'Некорректный телефон');
  if (phone !== u.phone && db.prepare('SELECT id FROM users WHERE phone=?').get(phone)) throw U.err(409, 'Этот телефон уже занят другим пользователем');
  db.prepare('UPDATE users SET name=?, phone=? WHERE id=?').run(name, phone, id);
  logAction(req.user.id, 'admin', 'client_update', 'user', id, { name, phone }, req.ip);
  res.json({ ok: true });
}));

// ------------------------------------------------------------- Расписание
router.get('/schedule', U.wrap((req, res) => {
  const s = db.prepare('SELECT key, value FROM settings').all();
  const settings = Object.fromEntries(s.map(x => [x.key, x.value]));
  const exceptions = db.prepare('SELECT * FROM schedule_exceptions ORDER BY date DESC, id DESC LIMIT 200').all();
  res.json({ work_start: settings.work_start, work_end: settings.work_end, slot_step: settings.slot_step, advance_days: settings.advance_days, min_before: settings.min_before, exceptions });
}));

// Изменение рабочих часов: не удаляет записи, а возвращает список конфликтов
router.put('/schedule', U.wrap((req, res) => {
  const ws = String(req.body?.work_start || ''), we = String(req.body?.work_end || '');
  if (!U.validTime(ws) || !U.validTime(we)) throw U.err(400, 'Время должно быть в формате ЧЧ:ММ');
  if (U.toMin(ws) >= U.toMin(we)) throw U.err(400, 'Начало рабочего дня должно быть раньше окончания');
  const warnings = db.prepare(`
    SELECT bk.id, bk.date, bk.start_time, bk.end_time, bk.client_name, bk.status
    FROM bookings bk
    WHERE bk.date >= ? AND bk.status IN (${BUSY_STATUSES.map(() => '?').join(',')})
      AND (bk.start_time < ? OR bk.end_time > ?)
    ORDER BY bk.date, bk.start_time LIMIT 100`).all(U.todayStr(), ...BUSY_STATUSES, ws, we);
  const { setSetting } = require('../db/database');
  setSetting.run('work_start', ws);
  setSetting.run('work_end', we);
  logAction(req.user.id, 'admin', 'schedule_update', 'settings', '', { work_start: ws, work_end: we, conflicts: warnings.length }, req.ip);
  res.json({ ok: true, warnings: warnings.map(w => ({ ...w, status_ru: RU(w.status) })), message: warnings.length ? `График обновлён. Внимание: ${warnings.length} записей выходят за новый график — они сохранены.` : 'График обновлён.' });
}));

router.post('/schedule/exceptions', U.wrap((req, res) => {
  const b = req.body || {};
  const date = String(b.date || '');
  if (!U.validDate(date)) throw U.err(400, 'Некорректная дата');
  const kind = String(b.kind || '');
  if (!['closed', 'break', 'custom'].includes(kind)) throw U.err(400, 'Некорректный тип исключения');
  let st = null, en = null;
  if (kind !== 'closed') {
    st = String(b.start_time || ''); en = String(b.end_time || '');
    if (!U.validTime(st) || !U.validTime(en)) throw U.err(400, 'Укажите время начала и конца (ЧЧ:ММ)');
    if (U.toMin(st) >= U.toMin(en)) throw U.err(400, 'Начало должно быть раньше конца');
  }
  const r = db.prepare('INSERT INTO schedule_exceptions(date,kind,start_time,end_time,note) VALUES(?,?,?,?,?)')
    .run(date, kind, st, en, U.clean(b.note, 200));
  // предупреждение о пересечении с существующими записями
  const conflicts = kind === 'closed'
    ? db.prepare(`SELECT id, client_name, start_time FROM bookings WHERE date=? AND status IN (${BUSY_STATUSES.map(() => '?').join(',')})`).all(date, ...BUSY_STATUSES)
    : db.prepare(`SELECT id, client_name, start_time FROM bookings WHERE date=? AND start_time < ? AND end_time > ? AND status IN (${BUSY_STATUSES.map(() => '?').join(',')})`)
      .all(date, ...BUSY_STATUSES, en, st);
  logAction(req.user.id, 'admin', 'schedule_exception_add', 'schedule_exception', r.lastInsertRowid, { date, kind, st, en, conflicts: conflicts.length }, req.ip);
  res.json({ ok: true, id: r.lastInsertRowid, conflicts, message: conflicts.length ? `Добавлено, но ${conflicts.length} записей пересекаются с исключением — решите их вручную.` : 'Исключение добавлено.' });
}));

router.delete('/schedule/exceptions/:id', U.wrap((req, res) => {
  db.prepare('DELETE FROM schedule_exceptions WHERE id=?').run(Number(req.params.id));
  logAction(req.user.id, 'admin', 'schedule_exception_delete', 'schedule_exception', req.params.id, {}, req.ip);
  res.json({ ok: true });
}));

// ------------------------------------------------------------- График мастеров
// Понедельник недели, содержащей дату
const mondayOf = d => {
  const wd = (new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7;
  return U.addDays(d, -wd);
};

// Сетка недели: мастера + их смены (в том числе гибкие — произвольное время)
router.get('/master-schedule', U.wrap((req, res) => {
  const from = U.validDate(req.query.from) ? mondayOf(req.query.from) : mondayOf(U.todayStr());
  const to = U.addDays(from, 6);
  const masters = db.prepare("SELECT id, name, is_active FROM users WHERE role='master' ORDER BY is_active DESC, name").all();
  const entries = db.prepare('SELECT id, master_id, date, start_time, end_time, is_day_off, note FROM master_schedule WHERE date>=? AND date<=? ORDER BY date').all(from, to);
  res.json({ from, to, masters, entries, work_start: getSettings().work_start, work_end: getSettings().work_end });
}));

// Задать/изменить смену мастера на дату (upsert). is_day_off — выходной;
// для рабочего дня время любое (гибкий график), проверяется только корректность интервалов.
router.post('/master-schedule', U.wrap((req, res) => {
  const b = req.body || {};
  const master = db.prepare("SELECT id, name FROM users WHERE id=? AND role='master'").get(Number(b.masterId));
  if (!master) throw U.err(400, 'Мастер не найден');
  const date = String(b.date || '');
  if (!U.validDate(date)) throw U.err(400, 'Некорректная дата');
  const off = b.is_day_off ? 1 : 0;
  let st = null, en = null;
  if (!off) {
    st = String(b.start_time || '').slice(0, 5); en = String(b.end_time || '').slice(0, 5);
    if (!U.validTime(st) || !U.validTime(en)) throw U.err(400, 'Укажите время начала и конца смены (ЧЧ:ММ)');
    if (U.toMin(st) >= U.toMin(en)) throw U.err(400, 'Начало смены должно быть раньше окончания');
  }
  const r = db.prepare(`INSERT INTO master_schedule(master_id,date,start_time,end_time,is_day_off,note)
    VALUES(?,?,?,?,?,?)
    ON CONFLICT(master_id,date) DO UPDATE SET start_time=excluded.start_time, end_time=excluded.end_time,
      is_day_off=excluded.is_day_off, note=excluded.note, updated_at=datetime('now')`)
    .run(master.id, date, st, en, off, U.clean(b.note, 200));
  // предупреждение: активные записи, выходящие за границы новой смены
  const conflicts = off
    ? db.prepare(`SELECT id, client_name, start_time, end_time FROM bookings WHERE date=? AND master_id=? AND status IN (${BUSY_STATUSES.map(() => '?').join(',')})`)
      .all(date, master.id, ...BUSY_STATUSES)
    : db.prepare(`SELECT id, client_name, start_time, end_time FROM bookings WHERE date=? AND master_id=? AND status IN (${BUSY_STATUSES.map(() => '?').join(',')}) AND (start_time < ? OR end_time > ?)`)
      .all(date, master.id, ...BUSY_STATUSES, st, en);
  logAction(req.user.id, 'admin', 'master_schedule_set', 'master_schedule', r.lastInsertRowid, { master: master.name, date, off, start: st, end: en }, req.ip);
  res.json({ ok: true, conflicts, message: off
    ? (conflicts.length ? `Выходной задан, но у мастера есть активные записи на этот день (${conflicts.length}) — решите их вручную.` : 'Выходной день сохранён.')
    : (conflicts.length ? `Смена сохранена, но ${conflicts.length} записей мастера выходят за её границы — решите их вручную.` : 'Смена сохранена.') });
}));

router.delete('/master-schedule/:id', U.wrap((req, res) => {
  const row = db.prepare('SELECT id, master_id, date FROM master_schedule WHERE id=?').get(Number(req.params.id));
  if (!row) throw U.err(404, 'Запись графика не найдена');
  db.prepare('DELETE FROM master_schedule WHERE id=?').run(row.id);
  logAction(req.user.id, 'admin', 'master_schedule_delete', 'master_schedule', row.id, { date: row.date }, req.ip);
  res.json({ ok: true });
}));

// Копирование недели графика на другую неделю (с перезаписью целевой недели)
router.post('/master-schedule/copy-week', U.wrap((req, res) => {
  const from = mondayOf(String(req.body?.from || ''));
  const to = mondayOf(String(req.body?.to || ''));
  if (!U.validDate(from) || !U.validDate(to)) throw U.err(400, 'Некорректные даты недель');
  const shift = Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);
  if (!shift || shift % 7 !== 0 || Math.abs(shift) > 7 * 53) throw U.err(400, 'Копирование возможно на целое число недель');
  const src = db.prepare('SELECT master_id, date, start_time, end_time, is_day_off, note FROM master_schedule WHERE date>=? AND date<=?').all(from, U.addDays(from, 6));
  const upd = db.prepare(`INSERT INTO master_schedule(master_id,date,start_time,end_time,is_day_off,note)
    VALUES(?,?,?,?,?,?)
    ON CONFLICT(master_id,date) DO UPDATE SET start_time=excluded.start_time, end_time=excluded.end_time,
      is_day_off=excluded.is_day_off, note=excluded.note, updated_at=datetime('now')`);
  const n = db.transaction(() => {
    for (const e of src) upd.run(e.master_id, U.addDays(e.date, shift), e.start_time, e.end_time, e.is_day_off, e.note);
    return src.length;
  }).immediate();
  logAction(req.user.id, 'admin', 'master_schedule_copy', 'master_schedule', '', { from, to, copied: n }, req.ip);
  res.json({ ok: true, copied: n, message: n ? `Скопировано записей графика: ${n}.` : 'В исходной неделе графика нет — копировать нечего.' });
}));

module.exports = router;
