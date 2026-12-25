// ВОЛЖСКАЯ 57 — регистрация и вход (клиент / мастер / админ), профиль.
'use strict';
const express = require('express');
const { db, logAction } = require('../db/database');
const sessions = require('../lib/sessions');
const U = require('../lib/util');

const router = express.Router();

// Регистрация клиента: идентификатор — номер телефона. SMS-провайдер не подключён,
// поэтому используется пароль (имитация SMS запрещена ТЗ).
router.post('/register', U.wrap((req, res) => {
  const b = req.body || {};
  const phone = U.normPhone(b.phone);
  const name = U.clean(b.name, 80);
  const password = String(b.password || '');
  if (!name || name.length < 2) throw U.err(400, 'Укажите имя (минимум 2 символа)');
  if (!phone) throw U.err(400, 'Укажите корректный номер телефона: +7 (XXX) XXX-XX-XX');
  if (password.length < 6) throw U.err(400, 'Пароль должен быть не короче 6 символов');
  const exists = db.prepare('SELECT id FROM users WHERE phone=?').get(phone);
  if (exists) throw U.err(409, 'Пользователь с таким телефоном уже зарегистрирован. Войдите в кабинет.');
  const r = db.prepare("INSERT INTO users(role,phone,password_hash,name) VALUES('client',?,?,?)")
    .run(phone, U.hashPassword(password), name);
  logAction(r.lastInsertRowid, 'client', 'register', 'user', r.lastInsertRowid, { phone }, req.ip);
  const token = sessions.create(r.lastInsertRowid, req.ip);
  sessions.setCookie(res, token);
  res.status(201).json({ user: { id: r.lastInsertRowid, role: 'client', name, phone } });
}));

// Вход для всех ролей по телефону и паролю
router.post('/login', U.wrap((req, res) => {
  const b = req.body || {};
  const key = `login:${req.ip}:${String(b.phone || '').slice(0, 20)}`;
  U.rateLimit(key);
  const rawPhone = String(b.phone || '').trim().toLowerCase();
  const password = String(b.password || '');
  const normPhone = U.normPhone(rawPhone);
  const user = db.prepare('SELECT * FROM users WHERE phone=?').get(rawPhone)
    || (normPhone ? db.prepare('SELECT * FROM users WHERE phone=?').get(normPhone) : null);
  if (!user || !U.verifyPassword(password, user.password_hash)) {
    U.registerFail(key);
    throw U.err(401, 'Неверный телефон или пароль');
  }
  if (!user.is_active) {
    U.registerFail(key);
    throw U.err(403, 'Учётная запись заблокирована. Обратитесь к администратору.');
  }
  U.registerSuccess(key);
  const token = sessions.create(user.id, req.ip);
  sessions.setCookie(res, token);
  logAction(user.id, user.role, 'login', 'user', user.id, {}, req.ip);
  res.json({ user: { id: user.id, role: user.role, name: user.name, phone: user.phone } });
}));

router.post('/logout', U.wrap((req, res) => {
  sessions.destroy(req.sessionToken);
  sessions.clearCookie(res);
  res.json({ ok: true });
}));

router.get('/me', U.wrap((req, res) => {
  res.json({ user: req.user });
}));

// Смена пароля (любая роль, требует текущий пароль)
router.post('/change-password', sessions.requireRole(), U.wrap((req, res) => {
  const { current, next } = req.body || {};
  const user = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
  if (!U.verifyPassword(String(current || ''), user.password_hash)) throw U.err(400, 'Текущий пароль неверен');
  if (String(next || '').length < 6) throw U.err(400, 'Новый пароль должен быть не короче 6 символов');
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(U.hashPassword(String(next)), user.id);
  logAction(user.id, user.role, 'change_password', 'user', user.id, {}, req.ip);
  res.json({ ok: true });
}));

// Клиент может изменить своё имя
router.patch('/profile', sessions.requireRole('client'), U.wrap((req, res) => {
  const name = U.clean(req.body?.name, 80);
  if (name.length < 2) throw U.err(400, 'Укажите имя (минимум 2 символа)');
  db.prepare('UPDATE users SET name=? WHERE id=?').run(name, req.user.id);
  logAction(req.user.id, 'client', 'update_profile', 'user', req.user.id, { name }, req.ip);
  res.json({ ok: true, name });
}));

module.exports = router;
