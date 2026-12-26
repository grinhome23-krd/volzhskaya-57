// ВОЛЖСКАЯ 57 — кабинет мастера: смены, заказы, статусы, финансы, отчёты.
// Мастер видит только свои данные (проверки на сервере). Процент и фиксированный
// платёж мастеру менять нельзя — только просмотр.
'use strict';
const express = require('express');
const sessions = require('../lib/sessions');
const { db, logAction, effectiveRate, effectivePayment, getSettings, BUSY_STATUSES } = require('../db/database');
const { queue } = require('../lib/notify');
const { rescheduleBooking, hasPlannedMasters, scheduledMasters, assignMaster, resolveServiceSet } = require('../lib/slots');
const U = require('../lib/util');

const router = express.Router();
router.use(sessions.requireRole('master'));

const RU = s => ({ new: 'Новая', confirmed: 'Подтверждена', arrived: 'Клиент прибыл', in_progress: 'В работе', done: 'Выполнена', cancelled_client: 'Отменена клиентом', cancelled_admin: 'Отменена администратором', no_show: 'Неявка' }[s] || s);

function openShift(masterId) {
  return db.prepare("SELECT * FROM shifts WHERE master_id=? AND status='open' ORDER BY id DESC LIMIT 1").get(masterId);
}

// Сводка по смене (открытой — предварительная, закрытой — зафиксированная)
function summary(shift) {
  const today = U.todayStr();
  if (!shift) return null;
  const done = db.prepare(`
    SELECT bk.*, sv.name service_name FROM bookings bk JOIN services sv ON sv.id=bk.service_id
    WHERE bk.shift_id=? AND bk.status='done' ORDER BY bk.start_time`).all(shift.id);
  const totalWork = done.reduce((a, b) => a + b.price, 0);
  if (shift.status === 'closed') {
    const rep = shiftReportsOf(shift.id);
    const accrued = rep ? rep.accrued : Math.round(totalWork * shift.rate_percent / 100);
    return {
      shiftId: shift.id, status: 'closed', closedAt: shift.closed_at,
      totalWork, ordersDone: done.length,
      ratePercent: shift.rate_percent, accrued,
      fixedPayment: shift.fixed_payment,
      payout: rep ? rep.payout : (accrued - shift.fixed_payment)
    };
  }
  const rate = effectiveRate(shift.master_id, today);
  const fixed = effectivePayment(shift.master_id, today);
  const accrued = Math.round(totalWork * rate / 100);
  return { shiftId: shift.id, status: 'open', startedAt: shift.started_at, rateStart: shift.rate_start, paymentStart: shift.payment_start, totalWork, ordersDone: done.length, ratePercent: rate, accrued, fixedPayment: fixed, payout: accrued - fixed };
}
function shiftReportsOf(shiftId) {
  return db.prepare('SELECT * FROM shift_reports WHERE shift_id=?').get(shiftId);
}

// Профиль мастера + текущий статус смены
router.get('/me', U.wrap((req, res) => {
  const today = U.todayStr();
  const shift = openShift(req.user.id);
  res.json({
    master: { id: req.user.id, name: req.user.name, phone: U.fmtPhone(req.user.phone) },
    finance: { ratePercent: effectiveRate(req.user.id, today), fixedPayment: effectivePayment(req.user.id, today) },
    openShift: shift ? { id: shift.id, startedAt: shift.started_at, rateStart: shift.rate_start, paymentStart: shift.payment_start } : null,
    summary: summary(shift)
  });
}));

// Начать смену: фиксирует мастера, дату, время начала и настройки на этот момент
router.post('/shift/open', U.wrap((req, res) => {
  if (openShift(req.user.id)) throw U.err(409, 'У вас уже есть открытая смена. Сначала закройте её.');
  const today = U.todayStr();
  const rate = effectiveRate(req.user.id, today);
  const fixed = effectivePayment(req.user.id, today);
  const startedAt = U.nowStamp();
  const r = db.prepare("INSERT INTO shifts(master_id,started_at,status,rate_start,payment_start) VALUES(?,?,'open',?,?)")
    .run(req.user.id, startedAt, rate, fixed);
  logAction(req.user.id, 'master', 'shift_open', 'shift', r.lastInsertRowid, { startedAt, rate, fixed }, req.ip);
  res.status(201).json({ ok: true, shiftId: r.lastInsertRowid, startedAt });
}));

// Заказы мастера: своя смена + заказы, закреплённые за ним графиком,
// + записи на сегодня для взятия в работу
router.get('/orders', U.wrap((req, res) => {
  const shift = openShift(req.user.id);
  const today = U.todayStr();
  const orders = db.prepare(`
    SELECT bk.id, bk.date, bk.start_time, bk.end_time, bk.status, bk.client_name, bk.client_phone,
           bk.vehicle, bk.comment, bk.price, bk.shift_id, bk.master_id, bk.source, sv.name service_name, sv.duration_min,
           (SELECT GROUP_CONCAT(oi.name || ' × ' || oi.qty, '; ') FROM order_items oi WHERE oi.booking_id=bk.id) items_text,
           (SELECT COALESCE(SUM(oi.price*oi.qty),0) FROM order_items oi WHERE oi.booking_id=bk.id) items_total
    FROM bookings bk JOIN services sv ON sv.id=bk.service_id
    WHERE (bk.shift_id = ?) OR (bk.master_id = ?) OR (bk.date = ? AND bk.status IN ('new','confirmed','arrived'))
    ORDER BY bk.date DESC, bk.start_time DESC LIMIT 300`).all(shift ? shift.id : -1, req.user.id, today);
  res.json({ shift: shift ? { id: shift.id, startedAt: shift.started_at } : null, summary: summary(shift), orders, today });
}));

// Мой график на ближайшие 14 дней (смены задаёт администратор)
router.get('/schedule', U.wrap((req, res) => {
  const today = U.todayStr();
  const rows = db.prepare(`
    SELECT date, start_time, end_time, is_day_off, note FROM master_schedule
    WHERE master_id=? AND date>=? AND date<=? ORDER BY date`).all(req.user.id, today, U.addDays(today, 13));
  res.json({ from: today, to: U.addDays(today, 13), entries: rows });
}));

// Мастер сам создаёт заказ (поступил по телефону или клиент пришёл лично).
// Одна или несколько услуг: serviceIds — список id (первая — основная).
// Проверка занятости выполняется, требования слотов сайта (график/окна) не применяются —
// мастер физически на месте и отвечает за приём.
router.post('/bookings', U.wrap((req, res) => {
  const b = req.body || {};
  const set = resolveServiceSet(b.serviceIds || (b.serviceId ? [b.serviceId] : []));
  if (!set) throw U.err(400, 'Выберите хотя бы одну услугу');
  const name = U.clean(b.name, 80);
  if (name.length < 2) throw U.err(400, 'Укажите имя клиента');
  const phone = U.normPhone(b.phone);
  if (!phone) throw U.err(400, 'Некорректный телефон: +7 (XXX) XXX-XX-XX');
  const channel = b.channel === 'walkin' ? 'walkin' : 'phone';
  const date = String(b.date || '');
  if (!U.validDate(date)) throw U.err(400, 'Некорректная дата');
  const today = U.todayStr();
  if (date < today) throw U.err(400, 'Дата заказа не может быть в прошлом');
  if (date > U.addDays(today, Math.max(1, Number(getSettings().advance_days) || 30))) {
    throw U.err(400, `Заказ возможен не дальше чем на ${getSettings().advance_days} дней вперёд`);
  }
  let startMin;
  if (b.time) {
    if (!U.validTime(b.time)) throw U.err(400, 'Некорректное время');
    startMin = U.toMin(b.time);
  } else {
    startMin = Math.floor(U.nowMinutes() / 5) * 5; // «клиент в мастерской, прямо сейчас»
  }
  const endMin = startMin + set.duration;
  if (endMin > 24 * 60) throw U.err(400, 'Заказ выходит за пределы суток — укажите другое время');
  const conflict = db.prepare(`
    SELECT id, start_time, end_time, client_name FROM bookings
    WHERE date = ? AND status IN ('new','confirmed','arrived','in_progress')
      AND start_time < ? AND end_time > ? LIMIT 1`)
    .get(date, U.toTime(endMin), U.toTime(startMin));
  if (conflict) {
    throw U.err(409, `Интервал пересекается с заказом №${conflict.id} (${conflict.start_time}–${conflict.end_time}, ${conflict.client_name}). Выберите другое время.`);
  }
  // привязка к текущей смене — если заказ на сегодня и смена открыта;
  // к смене из графика — если на дату запланирована смена этого мастера
  const shift = openShift(req.user.id);
  const shiftId = shift && date === today ? shift.id : null;
  const sched = db.prepare(`
    SELECT id FROM master_schedule
    WHERE master_id=? AND date=? AND is_day_off=0 AND start_time<=? AND end_time>=?`)
    .get(req.user.id, date, U.toTime(startMin), U.toTime(endMin));
  const clientId = db.prepare("SELECT id FROM users WHERE role='client' AND phone=?").get(phone)?.id ?? null;
  const insertTx = db.transaction(() => {
    const rid = db.prepare(`
      INSERT INTO bookings(user_id, client_name, client_phone, vehicle, service_id, date, start_time, end_time, duration_min, status, comment, price, source, created_by, shift_id, master_id, master_schedule_id)
      VALUES(?,?,?,?,?,?,?,?,?,'confirmed',?,?,?,?,?,?,?)`)
      .run(clientId, name, phone, U.clean(b.vehicle, 60), set.bundle.id, date, U.toTime(startMin), U.toTime(endMin), set.duration,
        U.clean(b.comment, 500), set.price, channel, req.user.id, shiftId, req.user.id, sched?.id ?? null).lastInsertRowid;
    const ins = db.prepare('INSERT INTO order_items(booking_id,service_id,name,price,qty) VALUES(?,?,?,?,?)');
    for (const it of set.items) ins.run(rid, it.service_id, it.name, it.price, it.qty);
    return rid;
  });
  const id2 = insertTx.immediate();
  logAction(req.user.id, 'master', 'master_create_order', 'booking', id2, { channel, date, time: U.toTime(startMin), client: name, services: set.names }, req.ip);
  queue('email', 'booking_created', 'Новый заказ от мастера — Волжская 57', `Мастер ${req.user.name} создал заказ №${id2} (${channel === 'phone' ? 'телефон' : 'лично'}): ${name}, ${U.fmtPhone(phone)}, ${date} ${U.toTime(startMin)}, ${set.names}.`, 'booking', id2);
  // уведомление клиенту: MAX, если привязан, иначе SMS (канал 'auto' выбирает сам)
  queue('auto', 'booking_created', 'Запись в Волжская 57',
    `Вы записаны: ${date} ${U.toTime(startMin)} — ${set.names}. Заказ №${id2} у мастера ${req.user.name}. Отмена/перенос: в кабинете или по телефону.`,
    'booking', id2, { userId: clientId, phone });
  const created = db.prepare(`
    SELECT bk.*, sv.name service_name FROM bookings bk JOIN services sv ON sv.id=bk.service_id WHERE bk.id=?`).get(id2);
  created.items = db.prepare('SELECT id, service_id, name, price, qty FROM order_items WHERE booking_id=?').all(id2);
  created.services_text = set.names;
  res.status(201).json({ ok: true, booking: created, message: 'Заказ создан и закреплён за вами.' });
}));

// Заказы в смене мастера: провал в заказ (детали + допустимые переходы статуса)
function ensureVisible(req, bk) {
  const shift = openShift(req.user.id);
  const mine = bk.master_id === req.user.id
    || (shift && bk.shift_id === shift.id)
    || (bk.date === U.todayStr() && ['new', 'confirmed', 'arrived'].includes(bk.status));
  if (!mine) throw U.err(404, 'Заказ не найден в вашей смене');
}

router.get('/orders/:id', U.wrap((req, res) => {
  const bk = db.prepare(`
    SELECT bk.*, sv.name service_name, sv.duration_min, u.name master_name
    FROM bookings bk JOIN services sv ON sv.id=bk.service_id LEFT JOIN users u ON u.id=bk.master_id
    WHERE bk.id=?`).get(Number(req.params.id));
  if (!bk) throw U.err(404, 'Заказ не найден');
  ensureVisible(req, bk);
  const items = db.prepare('SELECT id, service_id, name, price, qty FROM order_items WHERE booking_id=?').all(bk.id);
  const terminal = ['done', 'cancelled_client', 'cancelled_admin', 'no_show'];
  res.json({
    booking: bk, items,
    transitions: TRANSITIONS[bk.status] || [],
    canEdit: !terminal.includes(bk.status),
    canEditItems: ['new', 'confirmed', 'arrived', 'in_progress'].includes(bk.status)
  });
}));

// Редактирование заказа (клиент изменил набор услуг или время записи).
// Время/дата — через общую транзакцию слотов (проверка занятости и графика);
// только услуга — пересчёт длительности, конца интервала и привязки к смене.
router.put('/orders/:id', U.wrap((req, res) => {
  const id = Number(req.params.id);
  const bk = db.prepare('SELECT bk.* FROM bookings bk WHERE bk.id=?').get(id);
  if (!bk) throw U.err(404, 'Заказ не найден');
  ensureVisible(req, bk);
  if (['done', 'cancelled_client', 'cancelled_admin', 'no_show'].includes(bk.status)) {
    throw U.err(409, `Заказ в итоговом статусе «${RU(bk.status)}» не редактируется`);
  }
  const b = req.body || {};
  const newDate = b.date !== undefined ? String(b.date) : bk.date;
  const newTime = b.time !== undefined ? String(b.time) : bk.start_time;
  // набор услуг: serviceIds (несколько) или одиночный serviceId; не передан — без изменений.
  // requireActive: false — в составе заказа может быть уже архивная услуга, её сохраняем
  const newSet = b.serviceIds !== undefined ? resolveServiceSet(b.serviceIds, { requireActive: false })
    : (b.serviceId !== undefined ? resolveServiceSet([b.serviceId], { requireActive: false }) : null);
  const bundle = newSet ? newSet.bundle : null;
  const vehicle = b.vehicle !== undefined ? U.clean(b.vehicle, 60) : bk.vehicle;
  const comment = b.comment !== undefined ? U.clean(b.comment, 500) : bk.comment;
  const name = b.name !== undefined ? U.clean(b.name, 80) : bk.client_name;
  if (name.length < 2) throw U.err(400, 'Имя клиента не может быть пустым');
  const dateChanged = newDate !== bk.date, timeChanged = newTime !== bk.start_time;
  const svcChanged = !!bundle && (bundle.id !== bk.service_id || bundle.duration_min !== bk.duration_min);

  if (dateChanged || timeChanged) {
    rescheduleBooking(id, newDate, newTime, bundle || { duration_min: bk.duration_min });
    // слот мог быть перезакреплён графиком за другим мастером; если график никого
    // не назначил (день без графика) — возвращаем заказ автору правки
    const after = db.prepare('SELECT master_id FROM bookings WHERE id=?').get(id);
    if (!after.master_id && bk.master_id === req.user.id) {
      db.prepare('UPDATE bookings SET master_id=? WHERE id=?').run(req.user.id, id);
    }
  } else if (svcChanged) {
    const startMin = U.toMin(bk.start_time), endMin = startMin + bundle.duration_min;
    if (endMin > 24 * 60) throw U.err(400, 'Услуга не помещается в сутки — измените время записи');
    const conflict = db.prepare(`
      SELECT id, start_time, end_time, client_name FROM bookings
      WHERE date=? AND id != ? AND status IN (${BUSY_STATUSES.map(() => '?').join(',')})
        AND start_time < ? AND end_time > ? LIMIT 1`)
      .get(bk.date, id, ...BUSY_STATUSES, U.toTime(endMin), U.toTime(startMin));
    if (conflict) {
      throw U.err(409, `Услуга занимает до ${U.toTime(endMin)} и пересекается с заказом №${conflict.id} (${conflict.start_time}–${conflict.end_time}, ${conflict.client_name}). Измените время записи.`);
    }
    if (hasPlannedMasters(bk.date) && !scheduledMasters(bk.date).some(ms => startMin >= ms.s && endMin <= ms.e)) {
      throw U.err(409, 'Услуга не помещается в запланированную смену мастера. Измените время записи или обратитесь к администратору для правки графика.');
    }
    const assigned = assignMaster(bk.date, startMin, endMin);
    db.prepare(`UPDATE bookings SET service_id=?, price=?, duration_min=?, end_time=?, master_id=?, master_schedule_id=?, updated_at=datetime('now') WHERE id=?`)
      .run(bundle.id, bundle.price, bundle.duration_min, U.toTime(endMin),
        assigned.masterId ?? bk.master_id, assigned.scheduleId ?? bk.master_schedule_id, id);
  }
  // состав услуг заказа: при явном списке — ровно выбранный набор (order_items перезаписывается),
  // итоговая цена = сумма цен выбранного набора
  if (newSet) {
    db.prepare("UPDATE bookings SET price=?, updated_at=datetime('now') WHERE id=?").run(bundle.price, id);
    db.prepare('DELETE FROM order_items WHERE booking_id=?').run(id);
    const insItem = db.prepare('INSERT INTO order_items(booking_id,service_id,name,price,qty) VALUES(?,?,?,?,?)');
    for (const it of newSet.items) insItem.run(id, it.service_id, it.name, it.price, it.qty);
  }
  db.prepare("UPDATE bookings SET vehicle=?, comment=?, client_name=?, updated_at=datetime('now') WHERE id=?")
    .run(vehicle, comment, name, id);
  logAction(req.user.id, 'master', 'order_edit', 'booking', id, {
    was: `${bk.date} ${bk.start_time} ${bk.service_id}`, now: `${newDate} ${newTime} ${bundle ? bundle.id : bk.service_id}`
  }, req.ip);
  if (dateChanged || timeChanged || svcChanged) {
    const upd = db.prepare('SELECT bk.*, sv.name service_name FROM bookings bk JOIN services sv ON sv.id=bk.service_id WHERE bk.id=?').get(id);
    queue('auto', 'booking_updated', 'Изменение записи — Волжская 57',
      `Ваша запись №${id} изменена: ${upd.date} ${upd.start_time}, ${newSet ? newSet.names : upd.service_name}. Если это ошибка — позвоните нам.`,
      'booking', id, { userId: bk.user_id, phone: bk.client_phone });
  }
  const updated = db.prepare(`
    SELECT bk.*, sv.name service_name, sv.duration_min FROM bookings bk JOIN services sv ON sv.id=bk.service_id WHERE bk.id=?`).get(id);
  res.json({ ok: true, booking: updated, items: db.prepare('SELECT id, service_id, name, price, qty FROM order_items WHERE booking_id=?').all(id) });
}));

// Состав дополнительно выполненных работ (до завершения заказа; при завершении
// мастер подтверждает итоговый состав — он и попадает в отчёт и финансы)
router.put('/orders/:id/items', U.wrap((req, res) => {
  const id = Number(req.params.id);
  const bk = db.prepare('SELECT * FROM bookings WHERE id=?').get(id);
  if (!bk) throw U.err(404, 'Заказ не найден');
  ensureVisible(req, bk);
  if (!['new', 'confirmed', 'arrived', 'in_progress'].includes(bk.status)) {
    throw U.err(409, 'Состав работ меняется только у заказа в работе; у завершённого он зафиксирован отчётом смены');
  }
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  if (items.length > 50) throw U.err(400, 'Слишком много позиций');
  const tx = db.transaction(() => {
    const prepared = [];
    for (const it of items) {
      const svc = db.prepare('SELECT * FROM services WHERE id=?').get(Number(it.serviceId));
      if (!svc) throw U.err(400, 'Услуга из списка не найдена');
      const qty = Math.max(1, Math.min(50, Number(it.qty) || 1));
      prepared.push({ serviceId: svc.id, name: svc.name, price: svc.price, qty });
    }
    db.prepare('DELETE FROM order_items WHERE booking_id=?').run(id);
    const ins = db.prepare('INSERT INTO order_items(booking_id,service_id,name,price,qty) VALUES(?,?,?,?,?)');
    for (const p of prepared) ins.run(id, p.serviceId, p.name, p.price, p.qty);
    return prepared;
  });
  const prepared = tx.immediate();
  logAction(req.user.id, 'master', 'order_items_edit', 'booking', id, { count: prepared.length }, req.ip);
  res.json({ ok: true, items: db.prepare('SELECT id, service_id, name, price, qty FROM order_items WHERE booking_id=?').all(id) });
}));

// Смена статуса заказа в рамках полномочий мастера
const TRANSITIONS = {
  new: ['confirmed', 'arrived', 'no_show'],
  confirmed: ['arrived', 'no_show'],
  arrived: ['in_progress', 'no_show']
};
router.post('/orders/:id/status', U.wrap((req, res) => {
  const id = Number(req.params.id);
  const to = String(req.body?.status || '');
  const bk = db.prepare('SELECT * FROM bookings WHERE id=?').get(id);
  if (!bk) throw U.err(404, 'Заказ не найден');
  const allowed = TRANSITIONS[bk.status] || [];
  if (!allowed.includes(to)) {
    throw U.err(409, `Недопустимый переход статуса: «${RU(bk.status)}» → «${RU(to)}»`);
  }
  const shift = openShift(req.user.id);
  if (to === 'in_progress') {
    if (!shift) throw U.err(409, 'Чтобы взять заказ в работу, начните смену');
    db.prepare("UPDATE bookings SET status='in_progress', shift_id=?, master_id=?, updated_at=datetime('now') WHERE id=?")
      .run(shift.id, req.user.id, id);
  } else if (to === 'arrived' && !shift) {
    // отметить прибытие можно и до начала смены — заказ ещё не привязан к смене
    db.prepare("UPDATE bookings SET status='arrived', updated_at=datetime('now') WHERE id=?").run(id);
  } else {
    db.prepare('UPDATE bookings SET status=?, updated_at=datetime(\'now\') WHERE id=?').run(to, id);
  }
  logAction(req.user.id, 'master', 'order_status', 'booking', id, { from: bk.status, to }, req.ip);
  res.json({ ok: true });
}));

// Завершение заказа: подтверждение фактически выполненных услуг и стоимости
router.post('/orders/:id/complete', U.wrap((req, res) => {
  const id = Number(req.params.id);
  const bk = db.prepare('SELECT * FROM bookings WHERE id=?').get(id);
  if (!bk) throw U.err(404, 'Заказ не найден');
  if (bk.status !== 'in_progress') throw U.err(409, 'Завершить можно только заказ в статусе «В работе»');
  if (bk.shift_id !== openShift(req.user.id)?.id) throw U.err(409, 'Заказ привязан к другой смене');
  const items = Array.isArray(req.body?.items) ? req.body.items : null;
  if (!items || !items.length) throw U.err(400, 'Подтвердите хотя бы одну фактически выполненную услугу');
  const tx = db.transaction(() => {
    let total = 0;
    const prepared = [];
    for (const it of items) {
      const qty = Math.max(1, Math.min(50, Number(it.qty) || 1));
      const svc = db.prepare('SELECT * FROM services WHERE id=?').get(Number(it.serviceId));
      if (!svc) throw U.err(400, 'Услуга из списка не найдена');
      total += svc.price * qty;
      prepared.push({ serviceId: svc.id, name: svc.name, price: svc.price, qty });
    }
    db.prepare('DELETE FROM order_items WHERE booking_id=?').run(id);
    const ins = db.prepare('INSERT INTO order_items(booking_id,service_id,name,price,qty) VALUES(?,?,?,?,?)');
    for (const p of prepared) ins.run(id, p.serviceId, p.name, p.price, p.qty);
    db.prepare("UPDATE bookings SET status='done', done_date=?, price=?, updated_at=datetime('now') WHERE id=?").run(U.todayStr(), total, id);
    return total;
  });
  const total = tx.immediate();
  logAction(req.user.id, 'master', 'order_complete', 'booking', id, { total, items: items.length }, req.ip);
  res.json({ ok: true, total });
}));

// Предварительный отчёт по открытой смене (расшифровка начислений)
router.get('/shift/preview', U.wrap((req, res) => {
  const shift = openShift(req.user.id);
  if (!shift) throw U.err(409, 'Нет открытой смены');
  res.json(buildReport(shift, U.nowStamp(), false));
}));

// Закрытие смены с проверками; отчёт неизменяем и неповторяем
router.post('/shift/close', U.wrap((req, res) => {
  const shift = openShift(req.user.id);
  if (!shift) {
    // смена могла быть закрыта ранее — если есть отчёт, не создаём дубликат
    const last = db.prepare("SELECT * FROM shifts WHERE master_id=? ORDER BY id DESC LIMIT 1").get(req.user.id);
    if (last && last.status === 'closed') {
      const rep = shiftReportsOf(last.id);
      return res.json({ ok: true, alreadyClosed: true, report: rep ? JSON.parse(rep.payload) : null, reportId: rep?.id ?? null });
    }
    throw U.err(409, 'Нет открытой смены');
  }
  // проверки незавершённых заказов
  const problems = db.prepare(`
    SELECT bk.id, bk.date, bk.start_time, bk.status, bk.client_name, sv.name service_name
    FROM bookings bk JOIN services sv ON sv.id=bk.service_id
    WHERE bk.shift_id=? AND bk.status IN ('new','confirmed','arrived','in_progress')`).all(shift.id);
  if (problems.length) {
    throw U.err(409, 'Смена не может быть закрыта: есть незавершённые заказы', { problems });
  }
  const closedAt = U.nowStamp();
  const tx = db.transaction(() => {
    const report = buildReport(shift, closedAt, true);
    const exists = shiftReportsOf(shift.id);
    if (exists) return { duplicate: true, rep: exists }; // защита от повторного закрытия
    const r = db.prepare(`INSERT INTO shift_reports(shift_id,master_id,closed_at,total_work_cost,orders_count,accrued,fixed_payment,payout,payload)
      VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(shift.id, req.user.id, closedAt, report.totals.totalWorkCost, report.totals.ordersCount, report.totals.accrued, report.totals.fixedPayment, report.totals.payout, JSON.stringify(report));
    db.prepare("UPDATE shifts SET status='closed', closed_at=?, rate_percent=?, fixed_payment=? WHERE id=?")
      .run(closedAt, report.totals.ratePercent, report.totals.fixedPayment, shift.id);
    return { duplicate: false, repId: r.lastInsertRowid, report };
  });
  const resTx = tx.immediate();
  if (resTx.duplicate) {
    return res.json({ ok: true, alreadyClosed: true, report: JSON.parse(resTx.rep.payload), reportId: resTx.rep.id });
  }
  logAction(req.user.id, 'master', 'shift_close', 'shift', shift.id, { closedAt, payout: resTx.report.totals.payout }, req.ip);
  queue('email', 'shift_closed', 'Смена закрыта — Волжская 57', `Мастер ${req.user.name} закрыл смену. Работы: ${resTx.report.totals.totalWorkCost} ₽, к выплате: ${resTx.report.totals.payout} ₽.`, 'shift', shift.id);
  queue('telegram', 'shift_closed', 'Смена закрыта — Волжская 57', `Мастер ${req.user.name} закрыл смену. Работы: ${resTx.report.totals.totalWorkCost} ₽, к выплате: ${resTx.report.totals.payout} ₽.`, 'shift', shift.id);
  res.json({ ok: true, report: resTx.report, reportId: resTx.repId });
}));

// Формирование отчёта (замораживается при закрытии)
function buildReport(shift, closedAt, freeze) {
  const startedAt = shift.started_at;
  const date = startedAt.slice(0, 10);
  const master = db.prepare('SELECT name FROM users WHERE id=?').get(shift.master_id);
  const orders = db.prepare(`
    SELECT bk.id, bk.date, bk.start_time, bk.end_time, bk.status, bk.client_name, bk.client_phone, bk.vehicle, bk.price, sv.name service_name
    FROM bookings bk JOIN services sv ON sv.id=bk.service_id WHERE bk.shift_id=? ORDER BY bk.start_time`).all(shift.id);
  const withItems = orders.map(o => ({
    ...o,
    items: db.prepare('SELECT name, price, qty FROM order_items WHERE booking_id=?').all(o.id)
  }));
  const done = withItems.filter(o => o.status === 'done');
  const cancelled = withItems.filter(o => o.status.startsWith('cancelled'));
  const others = withItems.filter(o => ['new', 'confirmed', 'arrived', 'in_progress'].includes(o.status));
  const totalWork = done.reduce((a, o) => a + o.price, 0);
  // при закрытии применяются настройки, действующие на момент закрытия (ТЗ 7.5)
  const rate = freeze ? effectiveRate(shift.master_id, closedAt.slice(0, 10)) : effectiveRate(shift.master_id, U.todayStr());
  const fixed = freeze ? effectivePayment(shift.master_id, closedAt.slice(0, 10)) : effectivePayment(shift.master_id, U.todayStr());
  const accrued = Math.round(totalWork * rate / 100);
  const payout = accrued - fixed;
  const startMin = U.toMin(startedAt.slice(11)), endMin = U.toMin(closedAt.slice(11));
  const duration = Math.max(0, endMin - startMin);
  return {
    kind: freeze ? 'final' : 'preview',
    master: { id: shift.master_id, name: master.name },
    date, startedAt, closedAt, durationMin: duration,
    orders: done.map(o => ({ id: o.id, time: o.start_time, client: o.client_name, phone: o.client_phone, items: o.items, total: o.price, status: RU(o.status) })),
    cancelled: cancelled.map(o => ({ id: o.id, time: o.start_time, client: o.client_name, service: o.service_name, status: RU(o.status) })),
    unfinished: freeze ? [] : others.map(o => ({ id: o.id, time: o.start_time, client: o.client_name, service: o.service_name, status: RU(o.status) })),
    totals: {
      ordersCount: done.length, totalWorkCost: totalWork,
      ratePercent: rate, accrued, fixedPayment: fixed, payout
    }
  };
}

// История закрытых смен
router.get('/shifts/history', U.wrap((req, res) => {
  const rows = db.prepare(`
    SELECT s.id, s.started_at, s.closed_at, s.rate_percent, s.fixed_payment,
           r.total_work_cost, r.accrued, r.payout, r.orders_count
    FROM shifts s LEFT JOIN shift_reports r ON r.shift_id=s.id
    WHERE s.master_id=? AND s.status='closed' ORDER BY s.started_at DESC LIMIT 100`).all(req.user.id);
  res.json(rows);
}));

// Свой отчёт закрытой смены
router.get('/shifts/:id/report', U.wrap((req, res) => {
  const s = db.prepare('SELECT * FROM shifts WHERE id=? AND master_id=?').get(Number(req.params.id), req.user.id);
  if (!s) throw U.err(404, 'Смена не найдена');
  const rep = shiftReportsOf(s.id);
  if (!rep) throw U.err(404, 'Отчёт по этой смене ещё не сформирован');
  res.json({ id: rep.id, report: JSON.parse(rep.payload) });
}));

module.exports = router;
