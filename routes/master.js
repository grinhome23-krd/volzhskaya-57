// ВОЛЖСКАЯ 57 — кабинет мастера: смены, заказы, статусы, финансы, отчёты.
// Мастер видит только свои данные (проверки на сервере). Процент и фиксированный
// платёж мастеру менять нельзя — только просмотр.
'use strict';
const express = require('express');
const sessions = require('../lib/sessions');
const { db, logAction, effectiveRate, effectivePayment } = require('../db/database');
const { queue } = require('../lib/notify');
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

// Заказы мастера: своя смена + записи на сегодня для взятия в работу
router.get('/orders', U.wrap((req, res) => {
  const shift = openShift(req.user.id);
  const today = U.todayStr();
  const orders = db.prepare(`
    SELECT bk.id, bk.date, bk.start_time, bk.end_time, bk.status, bk.client_name, bk.client_phone,
           bk.vehicle, bk.comment, bk.price, bk.shift_id, sv.name service_name, sv.duration_min,
           (SELECT GROUP_CONCAT(oi.name || ' × ' || oi.qty, '; ') FROM order_items oi WHERE oi.booking_id=bk.id) items_text,
           (SELECT COALESCE(SUM(oi.price*oi.qty),0) FROM order_items oi WHERE oi.booking_id=bk.id) items_total
    FROM bookings bk JOIN services sv ON sv.id=bk.service_id
    WHERE (bk.shift_id = ?) OR (bk.date = ? AND bk.status IN ('new','confirmed','arrived'))
    ORDER BY bk.date DESC, bk.start_time DESC LIMIT 300`).all(shift ? shift.id : -1, today);
  res.json({ shift: shift ? { id: shift.id, startedAt: shift.started_at } : null, summary: summary(shift), orders, today });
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
    db.prepare("UPDATE bookings SET status='done', price=?, updated_at=datetime('now') WHERE id=?").run(total, id);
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
