// ВОЛЖСКАЯ 57 — сессии с постоянным хранением в SQLite (переживают перезапуск).
'use strict';
const crypto = require('crypto');
const { db } = require('../db/database');
const { err, nowStamp, addDays, todayStr } = require('./util');

const COOKIE = 'v57_sid';
const TTL_DAYS = 7;
const sha = t => crypto.createHash('sha256').update(t).digest('hex');

function create(userId, ip) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = addDays(todayStr(), TTL_DAYS); // хранит дату; для точности добавим время
  db.prepare('INSERT INTO sessions(token_hash,user_id,expires_at,ip) VALUES(?,?,?,?)')
    .run(sha(token), userId, expires + ' 23:59:59', ip || '');
  return token;
}
function destroy(token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha(token));
}
function destroyAllFor(userId) {
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId);
}
function purge() {
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(nowStamp());
}

// middleware: req.user = {id, role, name, phone} | null
function attach(req, res, next) {
  req.user = null;
  const raw = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='));
  if (raw) {
    const token = decodeURIComponent(raw.slice(COOKIE.length + 1));
    const row = db.prepare(`
      SELECT u.id, u.role, u.name, u.phone, u.is_active, s.token_hash, s.expires_at
      FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).get(sha(token));
    if (row) {
      if (row.expires_at < nowStamp() || !row.is_active) {
        destroy(token);
      } else {
        req.user = { id: row.id, role: row.role, name: row.name, phone: row.phone };
        req.sessionToken = token;
      }
    }
  }
  next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(err(401, 'Требуется авторизация'));
    if (roles.length && !roles.includes(req.user.role)) return next(err(403, 'Недостаточно прав'));
    next();
  };
}

function setCookie(res, token) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${TTL_DAYS * 86400}${secure}`);
}
function clearCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

setInterval(purge, 6 * 3600 * 1000).unref();

module.exports = { attach, requireRole, create, destroy, destroyAllFor, setCookie, clearCookie };
