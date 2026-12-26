// ВОЛЖСКАЯ 57 — личный кабинет клиента. Все данные строго по user_id:
// чужие записи недоступны (проверка на сервере, 404 при попытке чужого id).
'use strict';
const express = require('express');
const sessions = require('../lib/sessions');
const { db, logAction } = require('../db/database');
const { rescheduleBooking, cancelBooking } = require('../lib/slots');
const { queue } = require('../lib/notify');
const U = require('../lib/util');

const router = express.Router();
router.use(sessions.requireRole('client'));

const OWN_SQL = `
  SELECT bk.id, bk.date, bk.start_time, bk.end_time, bk.duration_min, bk.status, bk.comment, bk.price,
         bk.vehicle, bk.cancel_reason, bk.created_at,
         sv.name service_name, sv.id service_id, sv.price_prefix,
         (SELECT COUNT(*) FROM order_items oi WHERE oi.booking_id=bk.id) items_count,
         (SELECT GROUP_CONCAT(oi.name, '; ') FROM order_items oi WHERE oi.booking_id=bk.id) items_text
  FROM bookings bk JOIN services sv ON sv.id=bk.service_id
  WHERE bk.user_id = ?`;
const isFuture = b => b.date > U.todayStr() || (b.date === U.todayStr() && U.toMin(b.start_time) >= U.nowMinutes());

// Текущие записи
router.get('/bookings/upcoming', U.wrap((req, res) => {
  const rows = db.prepare(`${OWN_SQL} AND bk.status IN ('new','confirmed','arrived','in_progress') ORDER BY bk.date, bk.start_time`).all(req.user.id);
  res.json(rows);
}));

// История посещений (завершённые, отменённые, неявка)
router.get('/bookings/history', U.wrap((req, res) => {
  const rows = db.prepare(`${OWN_SQL} AND bk.status IN ('done','cancelled_client','cancelled_admin','no_show') ORDER BY bk.date DESC, bk.start_time DESC LIMIT 200`).all(req.user.id);
  res.json(rows);
}));

// Одна запись — только своя
router.get('/bookings/:id', U.wrap((req, res) => {
  const row = db.prepare(`${OWN_SQL} AND bk.id=?`).get(req.user.id, Number(req.params.id));
  if (!row) throw U.err(404, 'Запись не найдена');
  const items = db.prepare('SELECT name, price, qty FROM order_items WHERE booking_id=?').all(row.id);
  const editable = ['new', 'confirmed'].includes(row.status) && isFuture(row);
  res.json({ ...row, items, canCancel: editable, canReschedule: editable });
}));

// Отмена своей записи (освобождает интервал)
router.post('/bookings/:id/cancel', U.wrap((req, res) => {
  const row = db.prepare('SELECT * FROM bookings WHERE id=? AND user_id=?').get(Number(req.params.id), req.user.id);
  if (!row) throw U.err(404, 'Запись не найдена');
  if (!['new', 'confirmed'].includes(row.status)) throw U.err(409, 'Эту запись уже нельзя отменить: статус «' + ruStatus(row.status) + '»');
  if (!isFuture(row)) throw U.err(409, 'Нельзя отменить запись на прошедшее время');
  cancelBooking(row.id, 'cancelled_client', U.clean(req.body?.reason, 200));
  logAction(req.user.id, 'client', 'cancel_booking', 'booking', row.id, { date: row.date, time: row.start_time }, req.ip);
  queue('email', 'booking_cancelled', 'Отмена записи — Волжская 57', `Запись №${row.id} отменена клиентом (${row.date} ${row.start_time}).`, 'booking', row.id);
  res.json({ ok: true });
}));

// Перенос своей записи: старый интервал освобождается, новый резервируется атомарно
router.post('/bookings/:id/reschedule', U.wrap((req, res) => {
  const row = db.prepare('SELECT * FROM bookings WHERE id=? AND user_id=?').get(Number(req.params.id), req.user.id);
  if (!row) throw U.err(404, 'Запись не найдена');
  if (!['new', 'confirmed'].includes(row.status)) throw U.err(409, 'Переносить можно только записи в статусах «Новая» и «Подтверждена»');
  if (!isFuture(row)) throw U.err(409, 'Нельзя перенести запись на прошедшее время');
  const { date, time } = req.body || {};
  // длительность сохраняется (в т.ч. суммарная для заказа из нескольких услуг)
  rescheduleBooking(row.id, String(date || ''), String(time || ''), { duration_min: row.duration_min });
  logAction(req.user.id, 'client', 'reschedule_booking', 'booking', row.id, { from: `${row.date} ${row.start_time}`, to: `${date} ${time}` }, req.ip);
  queue('email', 'booking_rescheduled', 'Перенос записи — Волжская 57', `Запись №${row.id} перенесена: ${row.date} ${row.start_time} → ${date} ${time}.`, 'booking', row.id);
  const updated = db.prepare('SELECT * FROM bookings WHERE id=?').get(row.id);
  res.json({ ok: true, booking: updated });
}));

// Профиль: имя, телефон, статистика посещений
router.get('/profile', U.wrap((req, res) => {
  const visits = db.prepare("SELECT COUNT(*) n FROM bookings WHERE user_id=? AND status='done'").get(req.user.id).n;
  const spent = db.prepare("SELECT COALESCE(SUM(price),0) v FROM bookings WHERE user_id=? AND status='done'").get(req.user.id).v;
  res.json({ id: req.user.id, name: req.user.name, phone: req.user.phone, visits, spent, registered: db.prepare('SELECT created_at FROM users WHERE id=?').get(req.user.id).created_at });
}));

function ruStatus(s) {
  return { new: 'Новая', confirmed: 'Подтверждена', arrived: 'Клиент прибыл', in_progress: 'В работе', done: 'Выполнена', cancelled_client: 'Отменена клиентом', cancelled_admin: 'Отменена администратором', no_show: 'Неявка' }[s] || s;
}

// ------------------------------------------------------------- Привязка мессенджера MAX
// Клиент получает одноразовый код и отправляет его боту MAX (/start КОД);
// вебхук бота (routes/integrations.js) подтверждает привязку. Уведомления о заказах
// после привязки уходят в MAX, до привязки — SMS на номер телефона.
router.get('/max/status', U.wrap((req, res) => {
  const u = db.prepare('SELECT max_user_id FROM users WHERE id=?').get(req.user.id);
  res.json({ linked: Boolean(u?.max_user_id), maxUserId: u?.max_user_id || '' });
}));

router.post('/max/link', U.wrap((req, res) => {
  const s = db.prepare("SELECT value FROM settings WHERE key='notify_max_enabled'").get();
  const botLink = db.prepare("SELECT value FROM settings WHERE key='notify_max_bot_link'").get()?.value || '';
  if (!s || s.value !== '1') {
    throw U.err(503, 'Уведомления в MAX пока не подключены — администратор не настроил бота. Уведомления придут по SMS.');
  }
  const crypto = require('crypto');
  const code = crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, 6); // 6 символов A-Z0-9-подобных
  db.prepare("DELETE FROM auth_codes WHERE user_id=? AND purpose='max_link'").run(req.user.id);
  db.prepare(`INSERT INTO auth_codes(phone, code_hash, purpose, user_id, expires_at)
    VALUES(?,?, 'max_link', ?, datetime('now', '+15 minutes'))`)
    .run(req.user.phone, require('crypto').createHash('sha256').update(code + '|' + (process.env.SESSION_SECRET || 'v57')).digest('hex'), req.user.id);
  logAction(req.user.id, 'client', 'max_link_code', 'user', req.user.id, {}, req.ip);
  res.json({
    ok: true, code, expires_in: 15 * 60,
    bot_link: botLink || null,
    deep_link: botLink ? botLink + (botLink.includes('?') ? '&' : '?') + 'start=' + code : null,
    message: 'Откройте бота MAX и отправьте команду: /start ' + code
  });
}));

router.post('/max/unlink', U.wrap((req, res) => {
  db.prepare('UPDATE users SET max_user_id=? WHERE id=?').run('', req.user.id);
  logAction(req.user.id, 'client', 'max_unlink', 'user', req.user.id, {}, req.ip);
  res.json({ ok: true });
}));

module.exports = router;

