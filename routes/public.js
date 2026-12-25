// ВОЛЖСКАЯ 57 — публичный API: настройки сайта, услуги, слоты, создание записи.
'use strict';
const express = require('express');
const { db, logAction, getSettings } = require('../db/database');
const { slotsForDate, createBookingTx } = require('../lib/slots');
const { queue } = require('../lib/notify');
const U = require('../lib/util');

const router = express.Router();

const activeServices = () => db.prepare('SELECT id,name,description,price,duration_min,price_prefix FROM services WHERE active=1 ORDER BY sort_order,id').all();

// Настройки сайта и активные услуги (главная страница, запись, шапки кабинетов)
router.get('/public', U.wrap((req, res) => {
  const s = getSettings();
  const payments = db.prepare('SELECT code,name,description,is_enabled,is_configured FROM payment_methods ORDER BY sort').all()
    .filter(p => p.is_enabled && (p.code === 'cash' || p.is_configured))
    .map(p => ({ code: p.code, name: p.name, description: p.description }));
  res.json({
    settings: { site_name: s.site_name, address: s.address, phone: s.phone, work_start: s.work_start, work_end: s.work_end },
    services: activeServices(),
    payments
  });
}));

// Свободные слоты на дату
router.get('/slots', U.wrap((req, res) => {
  const date = String(req.query.date || '');
  const serviceId = Number(req.query.serviceId);
  if (!U.validDate(date)) throw U.err(400, 'Некорректная дата');
  const service = db.prepare('SELECT * FROM services WHERE id=? AND active=1').get(serviceId);
  if (!service) throw U.err(400, 'Услуга недоступна');
  const r = slotsForDate(date, service.duration_min);
  res.json({ date, duration_min: service.duration_min, ...r });
}));

// Создание записи (гость или авторизованный клиент)
router.post('/bookings', U.wrap((req, res) => {
  const b = req.body || {};
  const service = db.prepare('SELECT * FROM services WHERE id=? AND active=1').get(Number(b.serviceId));
  if (!service) throw U.err(400, 'Выберите услугу из списка');
  const name = U.clean(b.name, 80);
  const phone = req.user && req.user.role === 'client' && b.useProfile === true ? req.user.phone : U.normPhone(b.phone);
  if (!name || name.length < 2) throw U.err(400, 'Укажите имя');
  if (!phone) throw U.err(400, 'Укажите корректный номер телефона: +7 (XXX) XXX-XX-XX');
  const data = {
    user_id: req.user && req.user.role === 'client' ? req.user.id : null,
    client_name: name, client_phone: phone,
    vehicle: U.clean(b.vehicle, 60),
    service_id: service.id, date: String(b.date || ''), time: String(b.time || ''),
    comment: U.clean(b.comment, 500),
    service, source: 'site', created_by: req.user?.id ?? null
  };
  const id = createBookingTx(data);
  logAction(req.user?.id ?? null, req.user?.role || 'guest', 'create_booking', 'booking', id, { date: data.date, time: data.time, service: service.name }, req.ip);
  queue('email', 'booking_created', 'Новая запись на Волжская 57', `Новая запись №${id}: ${name}, ${U.fmtPhone(phone)}, ${data.date} ${data.time}, ${service.name}`, 'booking', id);
  // уведомление клиенту: MAX, если привязан, иначе SMS на номер заказа
  queue('auto', 'booking_created', 'Запись в Волжская 57',
    `Вы записаны: ${data.date} ${data.time} — ${service.name}. Заказ №${id}. Отмена и перенос — в кабинете клиента или по телефону.`,
    'booking', id, { userId: data.user_id ?? null, phone });
  const created = db.prepare(`
    SELECT bk.*, sv.name service_name FROM bookings bk JOIN services sv ON sv.id=bk.service_id WHERE bk.id=?`).get(id);
  res.status(201).json({ ok: true, booking: created, message: 'Запись создана. Оплата на месте — наличными.' });
}));

router.get('/health', (req, res) => res.json({ ok: true, service: 'volzhskaya-57', time: U.nowStamp() }));

module.exports = router;
