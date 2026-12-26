// ВОЛЖСКАЯ 57 — публичный API: настройки сайта, услуги, слоты, создание записи.
'use strict';
const express = require('express');
const { db, logAction, getSettings } = require('../db/database');
const { slotsForDate, createBookingTx, resolveServiceSet } = require('../lib/slots');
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

// Свободные слоты на дату. Длительность интервала: набор услуг (serviceIds=id1,id2),
// явная длительность (duration=мин) или одна услуга (serviceId).
router.get('/slots', U.wrap((req, res) => {
  const date = String(req.query.date || '');
  if (!U.validDate(date)) throw U.err(400, 'Некорректная дата');
  let duration;
  if (req.query.serviceIds) {
    duration = resolveServiceSet(String(req.query.serviceIds).split(',')).duration;
  } else if (req.query.duration !== undefined && req.query.duration !== '') {
    duration = Math.min(600, Math.max(5, Number(req.query.duration) || 30));
  } else {
    const service = db.prepare('SELECT * FROM services WHERE id=? AND active=1').get(Number(req.query.serviceId));
    if (!service) throw U.err(400, 'Услуга недоступна');
    duration = service.duration_min;
  }
  const r = slotsForDate(date, duration);
  res.json({ date, duration_min: duration, ...r });
}));

// Создание записи (гость или авторизованный клиент). Одна или несколько услуг:
// serviceIds: [id…] (первая в списке — основная), либо одиночный serviceId.
router.post('/bookings', U.wrap((req, res) => {
  const b = req.body || {};
  const set = resolveServiceSet(b.serviceIds || (b.serviceId ? [b.serviceId] : []));
  if (!set) throw U.err(400, 'Выберите хотя бы одну услугу');
  const name = U.clean(b.name, 80);
  const phone = req.user && req.user.role === 'client' && b.useProfile === true ? req.user.phone : U.normPhone(b.phone);
  if (!name || name.length < 2) throw U.err(400, 'Укажите имя');
  if (!phone) throw U.err(400, 'Укажите корректный номер телефона: +7 (XXX) XXX-XX-XX');
  const data = {
    user_id: req.user && req.user.role === 'client' ? req.user.id : null,
    client_name: name, client_phone: phone,
    vehicle: U.clean(b.vehicle, 60),
    service_id: set.bundle.id, date: String(b.date || ''), time: String(b.time || ''),
    comment: U.clean(b.comment, 500),
    service: set.bundle, items: set.items, source: 'site', created_by: req.user?.id ?? null
  };
  const id = createBookingTx(data);
  logAction(req.user?.id ?? null, req.user?.role || 'guest', 'create_booking', 'booking', id, { date: data.date, time: data.time, services: set.names }, req.ip);
  queue('email', 'booking_created', 'Новая запись на Волжская 57', `Новая запись №${id}: ${name}, ${U.fmtPhone(phone)}, ${data.date} ${data.time}, ${set.names}`, 'booking', id);
  // уведомление клиенту: MAX, если привязан, иначе SMS на номер заказа
  queue('auto', 'booking_created', 'Запись в Волжская 57',
    `Вы записаны: ${data.date} ${data.time} — ${set.names}. Заказ №${id}. Отмена и перенос — в кабинете клиента или по телефону.`,
    'booking', id, { userId: data.user_id ?? null, phone });
  const created = db.prepare(`
    SELECT bk.*, sv.name service_name FROM bookings bk JOIN services sv ON sv.id=bk.service_id WHERE bk.id=?`).get(id);
  created.items = db.prepare('SELECT id, service_id, name, price, qty FROM order_items WHERE booking_id=?').all(id);
  created.services_text = set.names;
  res.status(201).json({ ok: true, booking: created, message: 'Запись создана. Оплата на месте — наличными.' });
}));

router.get('/health', (req, res) => res.json({ ok: true, service: 'volzhskaya-57', time: U.nowStamp() }));

module.exports = router;
