// ВОЛЖСКАЯ 57 — админ-панель, часть 2: мастера, смены и отчёты, финансы, оплата, уведомления, журнал, настройки.
'use strict';
const express = require('express');
const sessions = require('../lib/sessions');
const { db, logAction, effectiveRate, effectivePayment, getSettings, setSetting } = require('../db/database');
const notify = require('../lib/notify');
const U = require('../lib/util');

const router = express.Router();
router.use(sessions.requireRole('admin'));

// ------------------------------------------------------------- Мастера
router.get('/masters', U.wrap((req, res) => {
  const today = U.todayStr();
  const rows = db.prepare(`
    SELECT u.id, u.name, u.phone, u.created_at, u.is_active,
      (SELECT s.started_at FROM shifts s WHERE s.master_id=u.id AND s.status='open' LIMIT 1) open_shift_started_at,
      (SELECT COUNT(*) FROM bookings bk WHERE bk.master_id=u.id AND bk.status='done') orders_done,
      (SELECT COALESCE(SUM(price),0) FROM bookings bk WHERE bk.master_id=u.id AND bk.status='done') earned_total
    FROM users u WHERE u.role='master' ORDER BY u.name`).all();
  res.json(rows.map(r => ({ ...r, ratePercent: effectiveRate(r.id, today), fixedPayment: effectivePayment(r.id, today), phone_fmt: U.fmtPhone(r.phone) })));
}));

router.post('/masters', U.wrap((req, res) => {
  const b = req.body || {};
  const name = U.clean(b.name, 80);
  const phone = U.normPhone(b.phone);
  const password = String(b.password || '');
  if (name.length < 2) throw U.err(400, 'Укажите имя мастера');
  if (!phone) throw U.err(400, 'Некорректный телефон');
  if (password.length < 6) throw U.err(400, 'Пароль не короче 6 символов');
  if (db.prepare('SELECT id FROM users WHERE phone=?').get(phone)) throw U.err(409, 'Пользователь с таким телефоном уже существует');
  const tx = db.transaction(() => {
    const r = db.prepare("INSERT INTO users(role,phone,password_hash,name) VALUES('master',?,?,?)").run(phone, U.hashPassword(password), name);
    if (b.ratePercent !== undefined && b.ratePercent !== null && b.ratePercent !== '') {
      const p = Number(b.ratePercent);
      if (!Number.isFinite(p) || p < 0 || p > 100) throw U.err(400, 'Процент должен быть от 0 до 100');
      db.prepare('INSERT INTO rate_history(master_id,rate_percent,effective_from,created_by) VALUES(?,?,?,?)').run(r.lastInsertRowid, p, U.todayStr(), req.user.id);
    }
    if (b.fixedPayment !== undefined && b.fixedPayment !== null && b.fixedPayment !== '') {
      const a = Math.round(Number(b.fixedPayment));
      if (!Number.isFinite(a) || a < 0) throw U.err(400, 'Некорректный фиксированный платёж');
      db.prepare('INSERT INTO payment_history(master_id,amount,effective_from,created_by) VALUES(?,?,?,?)').run(r.lastInsertRowid, a, U.todayStr(), req.user.id);
    }
    return r.lastInsertRowid;
  });
  const id = tx.immediate();
  logAction(req.user.id, 'admin', 'master_create', 'user', id, { name, phone }, req.ip);
  res.status(201).json({ ok: true, id });
}));

router.put('/masters/:id', U.wrap((req, res) => {
  const id = Number(req.params.id);
  const u = db.prepare("SELECT * FROM users WHERE id=? AND role='master'").get(id);
  if (!u) throw U.err(404, 'Мастер не найден');
  const name = req.body?.name !== undefined ? U.clean(req.body.name, 80) : u.name;
  const phone = req.body?.phone !== undefined ? U.normPhone(req.body.phone) : u.phone;
  if (name.length < 2) throw U.err(400, 'Некорректное имя');
  if (!phone) throw U.err(400, 'Некорректный телефон');
  if (phone !== u.phone && db.prepare('SELECT id FROM users WHERE phone=?').get(phone)) throw U.err(409, 'Телефон уже занят');
  const isActive = req.body?.is_active === undefined ? u.is_active : (req.body.is_active ? 1 : 0);
  db.prepare('UPDATE users SET name=?, phone=?, is_active=? WHERE id=?').run(name, phone, isActive, id);
  if (!isActive) sessions.destroyAllFor(id); // блокировка — мгновенный выход из всех сессий
  logAction(req.user.id, 'admin', 'master_update', 'user', id, { name, phone, is_active: isActive }, req.ip);
  res.json({ ok: true });
}));

router.post('/masters/:id/reset-password', U.wrap((req, res) => {
  const id = Number(req.params.id);
  const u = db.prepare("SELECT * FROM users WHERE id=? AND role='master'").get(id);
  if (!u) throw U.err(404, 'Мастер не найден');
  const password = String(req.body?.password || '');
  if (password.length < 6) throw U.err(400, 'Пароль не короче 6 символов');
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(U.hashPassword(password), id);
  sessions.destroyAllFor(id);
  logAction(req.user.id, 'admin', 'master_reset_password', 'user', id, {}, req.ip);
  res.json({ ok: true });
}));

// Процент вознаграждения: запись в историю с датой начала действия
router.post('/masters/:id/rate', U.wrap((req, res) => {
  const id = Number(req.params.id);
  const u = db.prepare("SELECT * FROM users WHERE id=? AND role='master'").get(id);
  if (!u) throw U.err(404, 'Мастер не найден');
  const p = Number(req.body?.ratePercent);
  const from = String(req.body?.effective_from || U.todayStr());
  if (!Number.isFinite(p) || p < 0 || p > 100) throw U.err(400, 'Процент должен быть числом от 0 до 100');
  if (!U.validDate(from)) throw U.err(400, 'Некорректная дата начала действия');
  db.prepare('INSERT INTO rate_history(master_id,rate_percent,effective_from,created_by) VALUES(?,?,?,?)').run(id, p, from, req.user.id);
  logAction(req.user.id, 'admin', 'master_rate_set', 'user', id, { percent: p, effective_from: from }, req.ip);
  res.json({ ok: true });
}));

// Фиксированный платёж: дата начала действия + сохранение истории
router.post('/masters/:id/fixed-payment', U.wrap((req, res) => {
  const id = Number(req.params.id);
  const u = db.prepare("SELECT * FROM users WHERE id=? AND role='master'").get(id);
  if (!u) throw U.err(404, 'Мастер не найден');
  const a = Math.round(Number(req.body?.amount));
  const from = String(req.body?.effective_from || U.todayStr());
  if (!Number.isFinite(a) || a < 0 || a > 10000000) throw U.err(400, 'Некорректная сумма');
  if (!U.validDate(from)) throw U.err(400, 'Некорректная дата начала действия');
  db.prepare('INSERT INTO payment_history(master_id,amount,effective_from,created_by) VALUES(?,?,?,?)').run(id, a, from, req.user.id);
  logAction(req.user.id, 'admin', 'master_payment_set', 'user', id, { amount: a, effective_from: from }, req.ip);
  res.json({ ok: true });
}));

router.get('/masters/:id/settings-history', U.wrap((req, res) => {
  const id = Number(req.params.id);
  const rates = db.prepare(`SELECT h.id, h.rate_percent, h.effective_from, h.created_at, u.name set_by FROM rate_history h LEFT JOIN users u ON u.id=h.created_by WHERE h.master_id=? ORDER BY h.effective_from DESC, h.id DESC`).all(id);
  const pays = db.prepare(`SELECT h.id, h.amount, h.effective_from, h.created_at, u.name set_by FROM payment_history h LEFT JOIN users u ON u.id=h.created_by WHERE h.master_id=? ORDER BY h.effective_from DESC, h.id DESC`).all(id);
  res.json({ rates, payments: pays });
}));

router.get('/masters/:id/shifts', U.wrap((req, res) => {
  const rows = db.prepare(`
    SELECT s.*, r.total_work_cost, r.accrued, r.payout, r.orders_count
    FROM shifts s LEFT JOIN shift_reports r ON r.shift_id=s.id
    WHERE s.master_id=? ORDER BY s.started_at DESC LIMIT 100`).all(Number(req.params.id));
  res.json(rows);
}));

// ------------------------------------------------------------- Смены и отчёты
router.get('/shifts', U.wrap((req, res) => {
  const { masterId, status } = req.query;
  const where = [], args = [];
  if (masterId) { where.push('s.master_id=?'); args.push(Number(masterId)); }
  if (status) { where.push('s.status=?'); args.push(String(status)); }
  const rows = db.prepare(`
    SELECT s.id, s.master_id, u.name master_name, s.started_at, s.closed_at, s.status,
           s.rate_percent, s.fixed_payment, r.total_work_cost, r.accrued, r.payout, r.orders_count
    FROM shifts s JOIN users u ON u.id=s.master_id LEFT JOIN shift_reports r ON r.shift_id=s.id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY s.started_at DESC LIMIT 200`).all(...args);
  res.json(rows);
}));

router.get('/shifts/:id/report', U.wrap((req, res) => {
  const rep = db.prepare(`
    SELECT r.*, u.name master_name FROM shift_reports r JOIN users u ON u.id=r.master_id WHERE r.shift_id=?`)
    .get(Number(req.params.id));
  if (!rep) throw U.err(404, 'Отчёт по этой смене ещё не сформирован');
  res.json({ id: rep.id, masterName: rep.master_name, closedAt: rep.closed_at, report: JSON.parse(rep.payload) });
}));

// ------------------------------------------------------------- Финансовые отчёты
// Показатели считаются из зафиксированных отчётов закрытых смен (не пересчитываются).
router.get('/reports/finance', U.wrap((req, res) => {
  const today = U.todayStr();
  const q = req.query;
  let from = q.from, to = q.to;
  if (q.period === 'day') { from = to = q.date || today; }
  else if (q.period === 'week') { to = today; from = U.addDays(today, -6); }
  else if (q.period === 'month') { to = today; from = today.slice(0, 8) + '01'; }
  else if (q.period === 'all') { from = '0000-01-01'; to = '9999-12-31'; }
  if (!from || !U.validDate(from)) from = today.slice(0, 8) + '01';
  if (!to || !U.validDate(to)) to = today;
  const masterId = Number(q.masterId) || null;
  let sql = `
    SELECT r.id, r.shift_id, r.master_id, u.name master_name, r.closed_at,
           s.started_at, s.closed_at shift_closed_at, r.total_work_cost, r.orders_count,
           r.accrued, r.fixed_payment, r.payout
    FROM shift_reports r JOIN users u ON u.id=r.master_id JOIN shifts s ON s.id=r.shift_id
    WHERE r.closed_at >= ? AND r.closed_at <= ?`;
  const args = [from + ' 00:00:00', to + ' 23:59:59'];
  if (masterId) { sql += ' AND r.master_id=?'; args.push(masterId); }
  sql += ' ORDER BY r.closed_at DESC';
  const shifts = db.prepare(sql).all(...args);
  const totals = shifts.reduce((a, s) => ({
    totalWorkCost: a.totalWorkCost + s.total_work_cost,
    ordersCount: a.ordersCount + s.orders_count,
    accrued: a.accrued + s.accrued,
    fixedPayments: a.fixedPayments + s.fixed_payment,
    payout: a.payout + s.payout
  }), { totalWorkCost: 0, ordersCount: 0, accrued: 0, fixedPayments: 0, payout: 0 });
  // по мастерам
  const byMaster = {};
  for (const s of shifts) {
    const m = byMaster[s.master_id] ??= { master_id: s.master_id, master_name: s.master_name, shifts: 0, totalWorkCost: 0, ordersCount: 0, accrued: 0, fixedPayments: 0, payout: 0 };
    m.shifts++; m.totalWorkCost += s.total_work_cost; m.ordersCount += s.orders_count;
    m.accrued += s.accrued; m.fixedPayments += s.fixed_payment; m.payout += s.payout;
  }
  // выполненные заказы периода (по дате выполнения)
  let ordersSql = `
    SELECT bk.id, bk.date, bk.start_time, bk.price, bk.client_name, sv.name service_name, u.name master_name
    FROM bookings bk JOIN services sv ON sv.id=bk.service_id LEFT JOIN users u ON u.id=bk.master_id
    WHERE bk.status='done' AND bk.date>=? AND bk.date<=?`;
  const ordersArgs = [from, to];
  if (masterId) { ordersSql += ' AND bk.master_id=?'; ordersArgs.push(masterId); }
  ordersSql += ' ORDER BY bk.date DESC LIMIT 500';
  const orders = db.prepare(ordersSql).all(...ordersArgs);
  res.json({ from, to, totals, byMaster: Object.values(byMaster), shifts, orders });
}));

// Экспорт CSV (Excel-совместимый, разделитель ;)
router.get('/reports/finance.csv', U.wrap((req, res) => {
  const today = U.todayStr();
  let from = req.query.from || today.slice(0, 8) + '01';
  let to = req.query.to || today;
  if (!U.validDate(from)) from = today;
  if (!U.validDate(to)) to = today;
  const masterId = Number(req.query.masterId) || null;
  const rows = db.prepare(`
    SELECT r.closed_at, u.name master_name, s.started_at, r.total_work_cost, r.orders_count,
           r.accrued, r.fixed_payment, r.payout
    FROM shift_reports r JOIN users u ON u.id=r.master_id JOIN shifts s ON s.id=r.shift_id
    WHERE r.closed_at>=? AND r.closed_at<=? ${masterId ? 'AND r.master_id=?' : ''}
    ORDER BY r.closed_at DESC`).all(from + ' 00:00:00', to + ' 23:59:59', ...(masterId ? [masterId] : []));
  const head = ['Дата закрытия', 'Мастер', 'Начало смены', 'Стоимость работ', 'Заказов', 'Начислено', 'Фикс. платёж', 'К выплате'];
  const lines = [head.join(';')];
  for (const r of rows) {
    lines.push([r.closed_at, r.master_name, r.started_at, r.total_work_cost, r.orders_count, r.accrued, r.fixed_payment, r.payout].join(';'));
  }
  const totals = rows.reduce((a, r) => [a[0] + r.total_work_cost, a[1] + r.orders_count, a[2] + r.accrued, a[3] + r.fixed_payment, a[4] + r.payout], [0, 0, 0, 0, 0]);
  lines.push(['ИТОГО', '', '', totals[0], totals[1], totals[2], totals[3], totals[4]].join(';'));
  const bom = '\uFEFF';
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="finance_${from}_${to}.csv"`);
  res.send(bom + lines.join('\n'));
}));

// ------------------------------------------------------------- Оплата
const PAYMENT_REQUIRED_FIELDS = {
  card: [], sbp: [], yookassa: ['shopId', 'secretKey'], yandex_pay: ['merchantId'], sberpay: ['merchantId', 'token']
};
const maskCfg = (code, cfg) => {
  const out = { ...cfg };
  for (const [k, v] of Object.entries(cfg)) {
    if (/key|token|secret|pass/i.test(k) && String(v).length > 4) out[k] = String(v).slice(0, 2) + '••••' + String(v).slice(-2);
  }
  return out;
};

router.get('/payment', U.wrap((req, res) => {
  const rows = db.prepare('SELECT * FROM payment_methods ORDER BY sort').all();
  res.json(rows.map(r => ({ code: r.code, name: r.name, description: r.description, is_enabled: !!r.is_enabled, is_configured: !!r.is_configured, config: maskCfg(r.code, JSON.parse(r.config || '{}')), requiredFields: PAYMENT_REQUIRED_FIELDS[r.code] || [] })));
}));

router.put('/payment/:code', U.wrap((req, res) => {
  const code = String(req.params.code);
  const row = db.prepare('SELECT * FROM payment_methods WHERE code=?').get(code);
  if (!row) throw U.err(404, 'Способ оплаты не найден');
  const cur = JSON.parse(row.config || '{}');
  const cfg = { ...cur, ...(req.body?.config && typeof req.body.config === 'object' ? req.body.config : {}) };
  const isEnabled = req.body?.is_enabled === undefined ? row.is_enabled : (req.body.is_enabled ? 1 : 0);
  if (code !== 'cash' && isEnabled) {
    const missing = (PAYMENT_REQUIRED_FIELDS[code] || []).filter(f => !cfg[f]);
    if (missing.length) throw U.err(400, `Нельзя включить: не заполнены ключи (${missing.join(', ')}). Пока договор с провайдером не подписан, способ остаётся выключенным.`);
  }
  db.prepare('UPDATE payment_methods SET config=?, is_enabled=? WHERE code=?').run(JSON.stringify(cfg), isEnabled, code);
  logAction(req.user.id, 'admin', 'payment_update', 'payment', code, { enabled: !!isEnabled }, req.ip);
  res.json({ ok: true });
}));

// Проверка конфигурации способа оплаты — честный результат, без имитации работы
router.post('/payment/:code/test', U.wrap((req, res) => {
  const code = String(req.params.code);
  const row = db.prepare('SELECT * FROM payment_methods WHERE code=?').get(code);
  if (!row) throw U.err(404, 'Способ оплаты не найден');
  if (code === 'cash') {
    return res.json({ ok: true, configured: true, message: 'Наличные: интеграция не требуется, способ доступен клиенту.' });
  }
  const cfg = JSON.parse(row.config || '{}');
  const missing = (PAYMENT_REQUIRED_FIELDS[code] || []).filter(f => !cfg[f]);
  if (missing.length) {
    return res.json({ ok: false, configured: false, message: `Конфигурация неполная: не заполнены ${missing.join(', ')}.` });
  }
  db.prepare('UPDATE payment_methods SET is_configured=0 WHERE code=?').run(code);
  return res.json({ ok: false, configured: false, message: 'Ключи сохранены, но реальное подключение к провайдеру не выполнено: требуется договор и активация интеграции. Способ остаётся скрытым от клиентов.' });
}));

// ------------------------------------------------------------- Уведомления
router.get('/notifications', U.wrap((req, res) => {
  const rows = db.prepare('SELECT * FROM notifications ORDER BY id DESC LIMIT 100').all();
  const counts = db.prepare(`SELECT status, COUNT(*) n FROM notifications GROUP BY status`).all().reduce((a, x) => (a[x.status] = x.n, a), {});
  res.json({ rows, counts, channels: notify.channelStatus(), settings: { ...getSettings() } });
}));

router.put('/notifications/settings', U.wrap((req, res) => {
  const allowed = ['notify_email_enabled', 'notify_email_host', 'notify_email_port', 'notify_email_user', 'notify_email_pass', 'notify_email_from', 'notify_email_to', 'notify_telegram_enabled', 'notify_telegram_token', 'notify_telegram_chat', 'notify_sms_enabled', 'notify_sms_provider', 'notify_sms_api_key', 'notify_sms_login', 'notify_sms_sender', 'notify_sms_test_phone', 'notify_max_enabled', 'notify_max_token', 'notify_max_test_user_id', 'notify_max_bot_link'];
  for (const k of allowed) {
    if (req.body?.[k] !== undefined) {
      let v = String(req.body[k]);
      if (k.endsWith('_enabled')) v = (v === '1' || v === 'true' || v === true) ? '1' : '0';
      if (k === 'notify_sms_provider' && !['smsru', 'smsc'].includes(v)) throw U.err(400, 'Провайдер SMS: smsru или smsc');
      if (v.length > 300) throw U.err(400, 'Значение слишком длинное');
      setSetting.run(k, v);
    }
  }
  // секрет вебхука MAX: генерируется один раз, не редактируется через форму
  if (!getSettings().notify_max_webhook_secret) {
    setSetting.run('notify_max_webhook_secret', require('crypto').randomBytes(12).toString('hex'));
  }
  logAction(req.user.id, 'admin', 'notification_settings', 'settings', '', { channels: ['email', 'telegram', 'sms', 'max'] }, req.ip);
  res.json({ ok: true, channels: notify.channelStatus() });
}));

router.post('/notifications/drain', U.wrap(async (req, res) => {
  const summary = await notify.drainQueue();
  logAction(req.user.id, 'admin', 'notifications_drain', 'notifications', '', summary, req.ip);
  res.json({ ok: true, summary });
}));

router.post('/notifications/test', U.wrap(async (req, res) => {
  const channel = String(req.body?.channel || '');
  const result = await notify.testChannel(channel);
  logAction(req.user.id, 'admin', 'notification_test', 'notifications', '', { channel, ok: result.ok }, req.ip);
  res.json(result);
}));

// ------------------------------------------------------------- Журнал действий
router.get('/log', U.wrap((req, res) => {
  const limit = Math.min(500, Number(req.query.limit) || 150);
  const rows = db.prepare(`
    SELECT l.*, u.name user_name FROM action_log l LEFT JOIN users u ON u.id=l.user_id
    ORDER BY l.id DESC LIMIT ?`).all(limit);
  res.json(rows);
}));

// ------------------------------------------------------------- Настройки сайта
router.get('/settings', U.wrap((req, res) => {
  const s = getSettings();
  res.json({
    site_name: s.site_name, address: s.address, phone: s.phone,
    work_start: s.work_start, work_end: s.work_end,
    slot_step: s.slot_step, advance_days: s.advance_days, min_before: s.min_before
  });
}));

router.put('/settings', U.wrap((req, res) => {
  const b = req.body || {};
  if (b.site_name !== undefined) setSetting.run('site_name', U.clean(b.site_name, 120));
  if (b.address !== undefined) setSetting.run('address', U.clean(b.address, 200));
  if (b.phone !== undefined) setSetting.run('phone', U.clean(b.phone, 30));
  if (b.slot_step !== undefined) {
    const v = Number(b.slot_step);
    if (!Number.isInteger(v) || v < 5 || v > 120) throw U.err(400, 'Шаг слотов: от 5 до 120 минут');
    setSetting.run('slot_step', String(v));
  }
  if (b.advance_days !== undefined) {
    const v = Number(b.advance_days);
    if (!Number.isInteger(v) || v < 1 || v > 365) throw U.err(400, 'Горизонт записи: от 1 до 365 дней');
    setSetting.run('advance_days', String(v));
  }
  if (b.min_before !== undefined) {
    const v = Number(b.min_before);
    if (!Number.isInteger(v) || v < 0 || v > 240) throw U.err(400, 'Минимальный запас: 0–240 минут');
    setSetting.run('min_before', String(v));
  }
  logAction(req.user.id, 'admin', 'settings_update', 'settings', '', b, req.ip);
  res.json({ ok: true, settings: db.prepare('SELECT key,value FROM settings WHERE key IN (\'site_name\',\'address\',\'phone\',\'work_start\',\'work_end\',\'slot_step\',\'advance_days\',\'min_before\')').all() });
}));

module.exports = router;
