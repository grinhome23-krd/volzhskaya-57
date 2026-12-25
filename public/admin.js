const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const rub = n => new Intl.NumberFormat('ru-RU').format(n) + ' ₽';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STATUSES = [
  ['new', 'Новая'], ['confirmed', 'Подтверждена'], ['in_progress', 'В работе'],
  ['completed', 'Завершена'], ['cancelled', 'Отменена']
];
const statusName = v => (STATUSES.find(x => x[0] === v) || [v, v])[1];

async function api(url, opts = {}) {
  const r = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
  if (r.status === 401 && url !== '/api/admin/login') { showLogin(); throw Error('Требуется вход'); }
  const d = await r.json();
  if (!r.ok) throw Error(d.error || 'Ошибка');
  return d;
}

// ---------- Вход ----------
function showLogin() { $('#login').classList.remove('hidden'); $('#dashboard').classList.add('hidden'); }
function showDash() { $('#login').classList.add('hidden'); $('#dashboard').classList.remove('hidden'); refresh(); }

$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('#loginError').textContent = '';
  try {
    await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: new FormData(e.target).get('password') }) });
    e.target.reset();
    showDash();
  } catch (err) { $('#loginError').textContent = err.message; }
});
$('#logout').addEventListener('click', async () => { try { await api('/api/admin/logout', { method: 'POST' }); } catch {} location.reload(); });

// ---------- Табы ----------
$('#sideNav').addEventListener('click', e => {
  const a = e.target.closest('[data-tab]');
  if (!a) return;
  e.preventDefault();
  $$('#sideNav a').forEach(x => x.classList.toggle('active', x === a));
  ['overview', 'bookings', 'services', 'settings'].forEach(t => $('#tab-' + t).classList.toggle('hidden', t !== a.dataset.tab));
});

// ---------- Обзор ----------
function statCard(icon, label, value, sub) {
  return `<div class="stat-card"><div class="lbl">${icon} ${label}</div><div class="val">${value}</div><div class="sub">${sub}</div></div>`;
}
function buildChart(daily) {
  const W = 640, H = 230, L = 38, R = 14, T = 16, B = 30;
  const max = Math.max(...daily.map(d => d.count), 1);
  const iw = W - L - R, ih = H - T - B;
  const px = i => L + (daily.length === 1 ? iw / 2 : i * iw / (daily.length - 1));
  const py = c => T + ih - (c / max) * ih;
  const pts = daily.map((d, i) => `${px(i).toFixed(1)},${py(d.count).toFixed(1)}`);
  const grid = [0, .5, 1].map(k => {
    const y = T + ih - k * ih;
    return `<line x1="${L}" y1="${y}" x2="${W - R}" y2="${y}" stroke="#2a312b" stroke-width="1"/>
      <text x="${L - 8}" y="${y + 4}" fill="#6f7a70" font-size="10" text-anchor="end">${Math.round(max * k)}</text>`;
  }).join('');
  const labels = daily.map((d, i) => i % 2 === 0
    ? `<text x="${px(i)}" y="${H - 8}" fill="#6f7a70" font-size="10" text-anchor="middle">${d.date.slice(8, 10)}.${d.date.slice(5, 7)}</text>` : '').join('');
  const dots = daily.map((d, i) => `<circle cx="${px(i)}" cy="${py(d.count)}" r="3" fill="#ffd400"/>`).join('');
  $('#chart').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Записи за 14 дней">
    ${grid}
    <polygon points="${px(0).toFixed(1)},${T + ih} ${pts.join(' ')} ${px(daily.length - 1).toFixed(1)},${T + ih}" fill="rgba(255,212,0,.12)"/>
    <polyline points="${pts.join(' ')}" fill="none" stroke="#ffd400" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
    ${dots}${labels}</svg>`;
}

async function loadStats() {
  const s = await api('/api/admin/stats');
  const ic = {
    rub: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 21V4h6a4 4 0 0 1 0 8H6h8a3 3 0 0 1 0 6h-8"/></svg>',
    cal: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 2v4M16 2v4"/><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M3 10h18"/></svg>',
    clock: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
    check: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="20 6 9 17 4 12"/></svg>'
  };
  $('#statCards').innerHTML =
    statCard(ic.rub, 'Выручка за месяц', rub(s.monthRevenue), 'по завершённым заявкам') +
    statCard(ic.cal, 'Записей за месяц', String(s.monthCount), `новых за сегодня: ${s.todayNew}`) +
    statCard(ic.clock, 'Записей сегодня', String(s.today), `в работе: ${s.inProgress} · ждут: ${s.awaiting}`) +
    statCard(ic.check, 'Средний чек', rub(s.avgCheck), 'текущий месяц');
  buildChart(s.daily);
  $('#popular').innerHTML = s.popular.length
    ? s.popular.map(p => `<div class="bar-row"><span>${esc(p.name)}</span><span class="pct">${p.pct}% · ${p.count}</span><div class="track"><div class="fill" data-w="${p.pct}"></div></div></div>`).join('')
    : '<p class="muted">Пока нет записей за последние 30 дней.</p>';
  $$('#popular .fill').forEach(f => { f.style.width = (f.dataset.w || 0) + '%'; });
}

// ---------- Заявки ----------
function bookingRow(x, withSelect) {
  const sel = `<select data-id="${x.id}" class="statusSelect" aria-label="Статус заявки">
      ${STATUSES.map(([v, n]) => `<option value="${v}" ${x.status === v ? 'selected' : ''}>${n}</option>`).join('')}
    </select>`;
  return `<tr>
    <td>${esc(x.booking_date)}<span class="sub">${esc(x.booking_time)}</span></td>
    <td>${esc(x.customer_name)}<span class="sub">${esc(x.vehicle || '')}</span></td>
    <td>${esc(x.phone)}</td>
    <td>${esc(x.service_name)}<span class="sub">${rub(x.service_price)}</span></td>
    <td>${esc(x.comment || '')}</td>
    <td>${withSelect ? sel : `<span class="badge-status ${esc(x.status)}">${statusName(x.status)}</span>`}</td>
  </tr>`;
}
const headCells = `<tr><th>Дата</th><th>Клиент</th><th>Телефон</th><th>Услуга</th><th>Комментарий</th><th>Статус</th></tr>`;

async function loadBookings() {
  const date = $('#filterDate').value, status = $('#filterStatus').value;
  const q = new URLSearchParams();
  if (date) q.set('date', date);
  if (status) q.set('status', status);
  const rows = await api('/api/admin/bookings?' + q.toString());
  $('#bookingsTable').innerHTML = rows.length
    ? `<table><thead>${headCells}</thead><tbody>${rows.map(x => bookingRow(x, true)).join('')}</tbody></table>`
    : '<p class="muted pad">Записей не найдено.</p>';
}

async function loadLatest() {
  const rows = await api('/api/admin/bookings');
  $('#latestBookings').innerHTML = rows.length
    ? `<table><thead>${headCells}</thead><tbody>${rows.slice(0, 5).map(x => bookingRow(x, false)).join('')}</tbody></table>`
    : '<p class="muted pad">Пока нет заявок.</p>';
}

['filterDate', 'filterStatus'].forEach(id => $('#' + id).addEventListener('change', loadBookings));
$('#resetFilters').addEventListener('click', () => { $('#filterDate').value = ''; $('#filterStatus').value = ''; loadBookings(); });
$('#bookingsTable').addEventListener('change', async e => {
  const sel = e.target.closest('.statusSelect');
  if (!sel) return;
  try { await api('/api/admin/bookings/' + sel.dataset.id, { method: 'PATCH', body: JSON.stringify({ status: sel.value }) }); }
  catch (err) { alert(err.message); }
  loadBookings();
});

// ---------- Услуги ----------
async function loadServices() {
  const rows = await api('/api/admin/services');
  $('#servicesAdmin').innerHTML = rows.map(x => `
    <div class="svc-admin-row">
      <div class="name"><b>${esc(x.name)}</b><span>${esc(x.description || '')}</span></div>
      <div>${rub(x.price)}</div>
      <div>${x.duration} мин</div>
      <button class="toggle-btn ${x.active ? 'on' : ''}" data-toggle="${x.id}" data-active="${x.active}">${x.active ? 'Активна' : 'Скрыта'}</button>
      <button class="btn ghost small" data-edit="${x.id}">Изменить</button>
    </div>`).join('');
}

$('#servicesAdmin').addEventListener('click', async e => {
  const t = e.target.closest('[data-toggle]'), ed = e.target.closest('[data-edit]');
  if (t) {
    try { await api('/api/admin/services/' + t.dataset.toggle, { method: 'PATCH', body: JSON.stringify({ active: t.dataset.active !== '1' }) }); }
    catch (err) { alert(err.message); }
    loadServices();
  }
  if (ed) {
    const s = (await api('/api/admin/services')).find(x => x.id === Number(ed.dataset.edit));
    const f = $('#editForm');
    f.name.value = s.name; f.price.value = s.price; f.description.value = s.description || ''; f.duration.value = s.duration;
    $('#editPanel').classList.remove('hidden');
    $('#editPanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
    $('#editForm').dataset.id = s.id;
  }
});
$('#cancelEdit').addEventListener('click', () => { $('#editPanel').classList.add('hidden'); });
$('#editForm').addEventListener('submit', async e => {
  e.preventDefault();
  const id = e.target.dataset.id;
  const data = Object.fromEntries(new FormData(e.target).entries());
  try {
    await api('/api/admin/services/' + id, { method: 'PATCH', body: JSON.stringify(data) });
    $('#editPanel').classList.add('hidden');
    loadServices();
  } catch (err) { alert(err.message); }
});
$('#serviceForm').addEventListener('submit', async e => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target).entries());
  try {
    await api('/api/admin/services', { method: 'POST', body: JSON.stringify(data) });
    e.target.reset();
    loadServices();
  } catch (err) { alert(err.message); }
});

// ---------- Настройки ----------
async function loadSettings() {
  const st = await api('/api/admin/settings');
  $('#settingsForm').querySelectorAll('[name]').forEach(x => { x.value = st[x.name] || ''; });
}
$('#settingsForm').addEventListener('submit', async e => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target).entries());
  try { await api('/api/admin/settings', { method: 'PUT', body: JSON.stringify(data) }); alert('Настройки сохранены'); }
  catch (err) { alert(err.message); }
});

// ---------- Обновление ----------
async function refresh() {
  try {
    await Promise.all([loadStats(), loadLatest(), loadBookings(), loadServices(), loadSettings()]);
  } catch {}
}

api('/api/admin/me').then(me => { if (me.authenticated) showDash(); else showLogin(); }).catch(showLogin);
