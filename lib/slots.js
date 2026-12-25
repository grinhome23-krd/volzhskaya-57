// ВОЛЖСКАЯ 57 — расписание поста: слоты, исключения, атомарное бронирование.
// Один пост: пересечения невозможны благодаря транзакции BEGIN IMMEDIATE.
'use strict';
const { db, getSettings, BUSY_STATUSES } = require('../db/database');
const { toMin, toTime, todayStr, nowMinutes, validDate, validTime, err } = require('./util');

// Окно работы на дату с учётом исключений расписания
function dayWindow(dateStr) {
  const s = getSettings();
  let open = s.work_start || '09:00', close = s.work_end || '21:00';
  let closed = false, reason = '';
  const exs = db.prepare('SELECT * FROM schedule_exceptions WHERE date=? ORDER BY id').all(dateStr);
  const breaks = [];
  for (const e of exs) {
    if (e.kind === 'closed') { closed = true; reason = e.note || 'День закрыт администратором'; }
    else if (e.kind === 'custom' && e.start_time && e.end_time) { open = e.start_time; close = e.end_time; }
    else if (e.kind === 'break' && e.start_time && e.end_time) breaks.push([toMin(e.start_time), toMin(e.end_time), e.note]);
  }
  return { open: toMin(open), close: toMin(close), closed, reason, breaks };
}

// Занятые интервалы поста на дату (активные статусы)
function busyIntervals(dateStr) {
  return db.prepare(`
    SELECT id, start_time, end_time, client_name, service_id FROM bookings
    WHERE date = ? AND status IN (${BUSY_STATUSES.map(() => '?').join(',')})
    ORDER BY start_time`).all(dateStr, ...BUSY_STATUSES)
    .map(b => ({ ...b, s: toMin(b.start_time), e: toMin(b.end_time) }));
}

function overlaps(a1, a2, b1, b2) { return a1 < b2 && b1 < a2; }

// Свободные слоты на дату под услугу заданной длительности
function slotsForDate(dateStr, durationMin) {
  const w = dayWindow(dateStr);
  if (w.closed) return { closed: true, reason: w.reason, slots: [] };
  const s = getSettings();
  const step = Math.max(5, Number(s.slot_step) || 15);
  const busy = busyIntervals(dateStr);
  const isToday = dateStr === todayStr();
  const notBefore = isToday ? nowMinutes() + (Number(s.min_before) || 30) : -1;
  const slots = [];
  for (let m = w.open; m + durationMin <= w.close; m += step) {
    if (m < notBefore) continue;
    if (w.breaks.some(([b1, b2]) => overlaps(m, m + durationMin, b1, b2))) continue;
    if (busy.some(b => overlaps(m, m + durationMin, b.s, b.e))) continue;
    slots.push(toTime(m));
  }
  return { closed: false, slots, open: toTime(w.open), close: toTime(w.close) };
}

// Проверки одной брони вне транзакции (ошибки валидации) — возвращает {date, startMin, endMin, service}
function validateBooking({ date, time, service, bookingId = null }) {
  if (!validDate(date)) throw err(400, 'Некорректная дата');
  if (!validTime(time)) throw err(400, 'Некорректное время');
  const s = getSettings();
  const today = todayStr();
  if (date < today) throw err(400, 'Нельзя записать на прошедшую дату');
  if (s.advance_days && date > addDaysISO(today, Number(s.advance_days))) {
    throw err(400, `Запись возможна не дальше чем на ${s.advance_days} дней вперёд`);
  }
  const w = dayWindow(date);
  const startMin = toMin(time), endMin = startMin + service.duration_min;
  if (w.closed) throw err(409, w.reason || 'Эта дата закрыта для записи');
  if (startMin < w.open || endMin > w.close) {
    throw err(400, `Время вне графика работы (${w.open}-${w.close}). Услуга занимает ${service.duration_min} мин.`);
  }
  if (w.breaks.some(([b1, b2]) => overlaps(startMin, endMin, b1, b2))) {
    throw err(409, 'Выбранное время попадает на технический перерыв');
  }
  if (date === today && startMin < nowMinutes() + (Number(s.min_before) || 30)) {
    throw err(400, 'На сегодня это время уже прошло или осталось слишком мало времени на подготовку поста');
  }
  return { startMin, endMin };
}

function addDaysISO(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

// Транзакция создания записи: BEGIN IMMEDIATE блокирует запись на время проверки,
// что технически исключает двойную бронь при одновременных запросах.
const createBookingTx = data => db.transaction(d => {
  const { startMin, endMin } = validateBooking(d);
  const conflict = db.prepare(`
    SELECT id FROM bookings WHERE date = ? AND status IN (${BUSY_STATUSES.map(() => '?').join(',')})
      AND start_time < ? AND end_time > ? LIMIT 1`)
    .get(d.date, ...BUSY_STATUSES, toTime(endMin), toTime(startMin));
  if (conflict) throw err(409, 'Это время уже занято другой записью. Выберите свободный интервал.');
  return db.prepare(`
    INSERT INTO bookings(user_id, client_name, client_phone, vehicle, service_id, date, start_time, end_time, duration_min, comment, price, source, created_by)
    VALUES(@user_id, @client_name, @client_phone, @vehicle, @service_id, @date, @start_time, @end_time, @duration_min, @comment, @price, @source, @created_by)`)
    .run({
      user_id: d.user_id ?? null, client_name: d.client_name, client_phone: d.client_phone,
      vehicle: d.vehicle || '', service_id: d.service_id, date: d.date,
      start_time: toTime(startMin), end_time: toTime(endMin), duration_min: d.service.duration_min,
      comment: d.comment || '', price: d.service.price, source: d.source || 'site', created_by: d.created_by ?? null
    }).lastInsertRowid;
}).immediate(data);

// Атомарный перенос: старый интервал освобождается, новый резервируется в одной транзакции
function rescheduleBooking(bookingId, newDate, newTime, service) {
  const tx = db.transaction(() => {
    const cur = db.prepare('SELECT * FROM bookings WHERE id=?').get(bookingId);
    if (!cur) throw err(404, 'Запись не найдена');
    if (!['new', 'confirmed'].includes(cur.status)) {
      throw err(409, 'Переносить можно только записи в статусах «Новая» и «Подтверждена»');
    }
    const v = validateBooking({ date: newDate, time: newTime, service: service || { duration_min: cur.duration_min } });
    const endMin = v.endMin;
    const conflict = db.prepare(`
      SELECT id FROM bookings WHERE date = ? AND id != ? AND status IN (${BUSY_STATUSES.map(() => '?').join(',')})
        AND start_time < ? AND end_time > ? LIMIT 1`)
      .get(newDate, bookingId, ...BUSY_STATUSES, toTime(endMin), toTime(v.startMin));
    if (conflict) throw err(409, 'Новое время уже занято другой записью. Выберите свободный интервал.');
    db.prepare(`UPDATE bookings SET date=?, start_time=?, end_time=?, duration_min=?, updated_at=datetime('now') WHERE id=?`)
      .run(newDate, toTime(v.startMin), toTime(endMin), service ? service.duration_min : cur.duration_min, bookingId);
    return true;
  });
  return tx.immediate();
}

// Освобождение интервала — отмена
function cancelBooking(bookingId, status, reason) {
  db.prepare(`UPDATE bookings SET status=?, cancel_reason=?, shift_id=NULL, master_id=NULL, updated_at=datetime('now') WHERE id=?`)
    .run(status, reason || '', bookingId);
}

module.exports = { dayWindow, busyIntervals, slotsForDate, validateBooking, createBookingTx, rescheduleBooking, cancelBooking };
