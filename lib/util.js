// ВОЛЖСКАЯ 57 — общие утилиты сервера: время (Europe/Moscow), валидация, ошибки.
'use strict';
const { db } = require('../db/database');

const TZ = process.env.TZ_TIMEZONE || 'Europe/Moscow';

const partsFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
function mskParts(d = new Date()) {
  const p = {};
  for (const { type, value } of partsFmt.formatToParts(d)) p[type] = value;
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
const todayStr = () => mskParts().date;
const nowMinutes = () => { const p = mskParts(); return toMin(p.time); };
const nowStamp = () => { const p = mskParts(); return `${p.date} ${p.time}`; };

const toMin = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const toTime = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const addDays = (dateStr, n) => {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
};
const weekday = dateStr => new Date(dateStr + 'T00:00:00Z').getUTCDay(); // 0=вс

class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
const err = (status, message, extra) => new HttpError(status, message, extra);

// --- валидация ---
const RE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RE_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const validDate = s => RE_DATE.test(s || '') && !Number.isNaN(Date.parse(s + 'T00:00:00Z'));
const validTime = s => RE_TIME.test(s || '');
const clean = (s, max = 160) => String(s ?? '').trim().slice(0, max);
// Телефон: российский мобильный (11 цифр, начинается с 7 или 8). Возвращает нормализованный вид 7XXXXXXXXXX или null.
function normPhone(raw) {
  let d = String(raw ?? '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
  if (d.length === 10) d = '7' + d;
  if (!/^7[3489]\d{9}$/.test(d)) return null;
  return d;
}
const fmtPhone = d => { // 7XXXXXXXXXX -> +7 (XXX) XXX-XX-XX
  const m = /^7(\d{3})(\d{3})(\d{2})(\d{2})$/.exec(d || '');
  return m ? `+7 (${m[1]}) ${m[2]}-${m[3]}-${m[4]}` : (d || '');
};

// Пароли: scrypt (встроенный в Node), формат scrypt$N$salt$hash
const crypto = require('crypto');
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, SCRYPT.keylen, SCRYPT).toString('hex');
  return `scrypt$${SCRYPT.N}$${salt}$${hash}`;
}
function verifyPassword(password, stored) {
  try {
    const [tag, n, salt, hash] = String(stored).split('$');
    if (tag !== 'scrypt') return false;
    const test = crypto.scryptSync(String(password), salt, SCRYPT.keylen, { N: Number(n), r: SCRYPT.r, p: SCRYPT.p });
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), test);
  } catch { return false; }
}

// rate-limit попыток входа: не более 5 за 15 минут на IP+цель
const attempts = new Map();
function rateLimit(key) {
  const now = Date.now();
  const rec = attempts.get(key);
  if (rec && now - rec.start < 15 * 60 * 1000 && rec.count >= 5) {
    throw err(429, 'Слишком много попыток входа. Повторите через 15 минут.');
  }
}
function registerFail(key) {
  const now = Date.now();
  const rec = attempts.get(key);
  if (!rec || now - rec.start >= 15 * 60 * 1000) attempts.set(key, { start: now, count: 1 });
  else rec.count += 1;
}
function registerSuccess(key) { attempts.delete(key); }

// Обёртка маршрутов: ошибки HttpError -> JSON
const wrap = fn => (req, res, next) => { try { const r = fn(req, res, next); if (r && typeof r.catch === 'function') r.catch(next); } catch (e) { next(e); } };

module.exports = {
  TZ, mskParts, todayStr, nowMinutes, nowStamp, toMin, toTime, addDays, weekday,
  HttpError, err, validDate, validTime, clean, normPhone, fmtPhone,
  hashPassword, verifyPassword, rateLimit, registerFail, registerSuccess, wrap, db
};
