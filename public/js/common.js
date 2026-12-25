// ВОЛЖСКАЯ 57 — общий клиентский код: API, форматирование, модали, тосты.
'use strict';

/* ---------- API ---------- */
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin'
  });
  let data = null;
  try { data = await res.json(); } catch { /* пустой ответ */ }
  if (!res.ok) {
    const e = new Error((data && data.error) || `Ошибка ${res.status}`);
    e.status = res.status; e.data = data;
    throw e;
  }
  return data;
}

/* ---------- Экранирование (защита от XSS) ---------- */
function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* ---------- Форматирование ---------- */
function money(n) {
  return new Intl.NumberFormat('ru-RU').format(Number(n) || 0) + ' ₽';
}
function fmtPhone(d) {
  const m = /^7(\d{3})(\d{3})(\d{2})(\d{2})$/.exec(String(d || '').replace(/\D/g, ''));
  if (m) return `+7 (${m[1]}) ${m[2]}-${m[3]}-${m[4]}`;
  return String(d || '');
}
const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
function fmtDate(ds) { // 2026-01-05 -> 05.01.2026
  const [y, m, d] = String(ds || '').split('-');
  return d && m && y ? `${d}.${m}.${y}` : ds;
}
function fmtDateHuman(ds) { // 2026-01-05 -> 5 января, пн
  const [y, m, d] = String(ds || '').split('-').map(Number);
  if (!y) return ds;
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${d} ${MONTHS[m - 1]}, ${WD[wd]}`;
}
function fmtDT(stamp) {
  const [d, t] = String(stamp || '').split(' ');
  return t ? `${fmtDate(d)}, ${t.slice(0, 5)}` : stamp;
}
function todayStr() {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const o = {}; p.forEach(x => o[x.type] = x.value);
  return `${o.year}-${o.month}-${o.day}`;
}
function nowMinMsk() {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const o = {}; p.forEach(x => o[x.type] = x.value);
  return Number(o.hour) * 60 + Number(o.minute);
}

/* ---------- Статусы ---------- */
const STATUS = {
  new: { ru: 'Новая', cls: 'st-new' },
  confirmed: { ru: 'Подтверждена', cls: 'st-confirmed' },
  arrived: { ru: 'Клиент прибыл', cls: 'st-arrived' },
  in_progress: { ru: 'В работе', cls: 'st-in_progress' },
  done: { ru: 'Выполнена', cls: 'st-done' },
  cancelled_client: { ru: 'Отменена клиентом', cls: 'st-cancelled_client' },
  cancelled_admin: { ru: 'Отменена администратором', cls: 'st-cancelled_admin' },
  no_show: { ru: 'Неявка', cls: 'st-no_show' }
};
function statusBadge(code) {
  const s = STATUS[code] || { ru: code, cls: '' };
  return `<span class="status ${s.cls}"><i></i>${esc(s.ru)}</span>`;
}

/* ---------- Тосты ---------- */
function toast(msg, type = 'ok') {
  let box = document.querySelector('.toasts');
  if (!box) { box = document.createElement('div'); box.className = 'toasts'; document.body.appendChild(box); }
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  t.textContent = msg;
  box.appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; setTimeout(() => t.remove(), 320); }, 4200);
}

/* ---------- Модальные окна ---------- */
function openModal(html, { wide = false } = {}) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal" ${wide ? 'style="max-width:820px"' : ''}>
    <button class="modal-close" aria-label="Закрыть">×</button>${html}</div>`;
  document.body.appendChild(back);
  const close = () => back.remove();
  back.addEventListener('click', e => { if (e.target === back) close(); });
  back.querySelector('.modal-close').addEventListener('click', close);
  document.addEventListener('keydown', function onEsc(e) {
    if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onEsc); }
  });
  return { el: back, close };
}
function confirmModal(title, text, { okLabel = 'Подтвердить', danger = false } = {}) {
  return new Promise(resolve => {
    const m = openModal(`
      <h3>${esc(title)}</h3>
      <p class="modal-sub">${esc(text)}</p>
      <div class="btn-row mt">
        <button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${esc(okLabel)}</button>
        <button class="btn ghost" data-cancel>Отмена</button>
      </div>`);
    m.el.querySelector('[data-ok]').addEventListener('click', () => { m.close(); resolve(true); });
    m.el.querySelector('[data-cancel]').addEventListener('click', () => { m.close(); resolve(false); });
  });
}

/* ---------- Шапка: бургер, телефон, дата ---------- */
function initHeader(publicData) {
  const burger = document.getElementById('burger');
  const nav = document.getElementById('mainNav');
  if (burger && nav) burger.addEventListener('click', () => {
    const open = nav.classList.toggle('open');
    burger.setAttribute('aria-expanded', open);
  });
  if (publicData && publicData.settings.phone) {
    const links = document.querySelectorAll('.phone-link .phone-num');
    links.forEach(a => { a.textContent = publicData.settings.phone; });
    const tel = document.querySelectorAll('.phone-tel');
    tel.forEach(a => { a.href = 'tel:' + publicData.settings.phone.replace(/\D/g, ''); });
  }
}
const yearEl = document.getElementById('year');
if (yearEl) yearEl.textContent = new Date().getFullYear();

/* ---------- Загрузка публичных данных ---------- */
async function loadPublic() {
  const r = await api('/api/public');
  return r;
}
function el(id) { return document.getElementById(id); }
