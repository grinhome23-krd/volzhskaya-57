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

/* ---------- Маска телефона: всегда +7, даже если клиент начал вводить с 8 ---------- */
// Правила: ведущая 8 или 7 (код страны) убирается и заменяется на +7;
// номер из 10 цифр (без кода страны) дополняется до +7.
function formatPhoneRu(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (!d) return '';
  d = d.replace(/^[78]+/, '');      // «8918…», «+7918…», «7918…», «8 918…» → «918…»
  d = ('7' + d).slice(0, 11);       // код страны +7 добавляется всегда
  const p = d.slice(1);             // 10 значащих цифр
  let out = '+7';
  if (p.length) out += ' (' + p.slice(0, 3);
  if (p.length >= 3) out += ')';
  if (p.length > 3) out += ' ' + p.slice(3, 6);
  if (p.length > 6) out += '-' + p.slice(6, 8);
  if (p.length > 8) out += '-' + p.slice(8, 10);
  return out;
}
// Полностью очищенное поле остаётся пустым; при вводе маска достраивается сама.
function initPhoneMask(input) {
  if (!input || input.dataset.phoneMasked) return;
  input.dataset.phoneMasked = '1';
  input.addEventListener('input', () => {
    const digits = input.value.replace(/\D/g, '');
    input.value = digits ? formatPhoneRu(input.value) : '';
    input.dispatchEvent(new Event('phone-masked', { bubbles: false }));
  });
}
// Автоприменение ко всем статическим полям телефона (inputmode="tel")
document.querySelectorAll('input[inputmode="tel"]').forEach(initPhoneMask);

/* ---------- Источник заказа ---------- */
const SOURCE_RU = { site: 'сайт', admin: 'админ', phone: 'телефон', walkin: 'лично' };
function sourceTag(code) {
  const ru = SOURCE_RU[code] || code || '';
  const cls = code === 'admin' || code === 'phone' || code === 'walkin' ? 'tag acc' : 'tag';
  return `<span class="${cls}">${esc(ru)}</span>`;
}

/* ---------- Мультивыбор услуг (общий для админки и мастера) ---------- */
// Список услуг с чекбоксами и живым итогом. pfx — префикс id, уникальный в рамках модалки.
function svcMultiList(services, selectedIds, pfx) {
  return `<div class="msvc-list" id="${pfx}List">${services.map(s => `
    <label class="msvc-row ${selectedIds.includes(s.id) ? 'checked' : ''}">
      <input type="checkbox" data-sid="${s.id}" data-price="${s.price}" ${selectedIds.includes(s.id) ? 'checked' : ''}>
      <span class="msvc-name"><b>${esc(s.name)}</b><span class="muted small">${s.duration_min ? '~' + s.duration_min + ' мин' : 'услуга в архиве'}</span></span>
      <span class="msvc-price">${s.price_prefix === 'from' ? 'от ' : ''}${money(s.price)}</span>
    </label>`).join('')}</div>
    <div class="money-line hl"><span>Итого за услуги</span><span class="val" id="${pfx}Total">0 ₽</span></div>`;
}
// Подключает пересчёт итога; возвращает геттер текущего выбора (массив id в порядке списка)
function wireSvcMultiList(root, pfx) {
  const recount = () => {
    let total = 0;
    root.querySelectorAll(`#${pfx}List input[type=checkbox]`).forEach(chk => {
      chk.closest('.msvc-row').classList.toggle('checked', chk.checked);
      if (chk.checked) total += Number(chk.dataset.price);
    });
    root.querySelector(`#${pfx}Total`).textContent = money(total);
  };
  root.querySelectorAll(`#${pfx}List input[type=checkbox]`).forEach(chk => chk.addEventListener('change', recount));
  recount();
  return () => [...root.querySelectorAll(`#${pfx}List input:checked`)].map(c => Number(c.dataset.sid));
}
// Активные услуги + услуги, уже входящие в заказ (могут быть в архиве — состав сохраняем)
function mergeServices(active, items) {
  const known = new Set(active.map(s => s.id));
  const extra = (items || []).filter(i => i.service_id && !known.has(i.service_id))
    .map(i => ({ id: i.service_id, name: i.name, price: i.price, duration_min: 0, price_prefix: 'exact' }));
  return [...active, ...extra];
}
