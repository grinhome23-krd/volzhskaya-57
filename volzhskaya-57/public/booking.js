const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const rub = n => new Intl.NumberFormat('ru-RU').format(n) + ' ₽';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const moscowFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' });
const WHEEL_ICON = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 3v5M12 16v5M3 12h5M16 12h5M5.9 5.9l3.2 3.2M14.9 14.9l3.2 3.2M18.1 5.9l-3.2 3.2M9.1 14.9l-3.2 3.2"/></svg>';

const state = { service: null, vehicle: '', dia: '', date: '', time: '', name: '', phone: '', comment: '' };
let services = [];
let step = 1;
const TOTAL = 5;

const moscowToday = () => moscowFmt.format(new Date());
function moscowOffset(n) { const d = new Date(); d.setDate(d.getDate() + n); return moscowFmt.format(d); }
function humanDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', weekday: 'long' });
}
function fmtTimeRange(t, dur) {
  const [h, m] = t.split(':').map(Number);
  const start = h * 60 + m, end = start + dur;
  return `${t} — ${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
}

// ---------- Загрузка услуг ----------
async function loadServices() {
  const d = await (await fetch('/api/public')).json();
  services = d.services;
  if (d.settings?.phone) {
    $('#headerPhone').hidden = false;
    $('#headerPhone').href = 'tel:' + d.settings.phone.replace(/[^\d+]/g, '');
    $('#headerPhoneText').textContent = d.settings.phone;
  }
  $('#svcCards').innerHTML = services.map(x => `
    <label class="svc-card" data-id="${x.id}">
      <input type="radio" name="serviceId" value="${x.id}">
      <span class="ic">${WHEEL_ICON}</span>
      <span class="svc-info"><b>${esc(x.name)}</b>
        <span class="sp"><span class="p">${rub(x.price)}</span><span class="d">~${x.duration} мин</span></span>
      </span>
    </label>`).join('');
  $$('.svc-card').forEach(card => card.addEventListener('click', () => {
    $$('.svc-card').forEach(c => c.classList.remove('selected'));
    card.classList.add('selected');
    card.querySelector('input').checked = true;
    state.service = services.find(x => x.id === Number(card.dataset.id));
    updateSummary();
    loadSlots();
  }));
  // Предвыбор услуги из параметра ?service=
  const pre = Number(new URLSearchParams(location.search).get('service'));
  if (pre) {
    const card = $(`.svc-card[data-id="${pre}"]`);
    if (card) card.click();
  }
}

// ---------- Даты ----------
function initDates() {
  const today = moscowToday();
  const di = $('#dateInput');
  di.min = today;
  const maxD = new Date(); maxD.setDate(maxD.getDate() + 90); di.max = moscowFmt.format(maxD);
  const names = ['Сегодня', 'Завтра'];
  $('#quickDates').innerHTML = [0, 1, 2, 3, 4].map(i => {
    const iso = moscowOffset(i);
    const wd = new Date(Date.UTC(...iso.split('-').map((v, j) => j === 1 ? v - 1 : +v))).toLocaleDateString('ru-RU', { weekday: 'short' });
    const label = names[i] || wd;
    const dd = iso.slice(8, 10) + '.' + iso.slice(5, 7);
    return `<button type="button" class="quick-date" data-date="${iso}"><b>${label}</b><span>${dd}</span></button>`;
  }).join('');
  $$('.quick-date').forEach(b => b.addEventListener('click', () => {
    $$('.quick-date').forEach(x => x.classList.remove('selected'));
    b.classList.add('selected');
    state.date = b.dataset.date;
    di.value = state.date;
    state.time = '';
    updateSummary();
    loadSlots();
  }));
  di.addEventListener('change', () => {
    state.date = di.value || '';
    $$('.quick-date').forEach(x => x.classList.toggle('selected', x.dataset.date === state.date));
    state.time = '';
    updateSummary();
    loadSlots();
  });
}

async function loadSlots() {
  const grid = $('#timeGrid');
  if (!state.service || !state.date) { grid.innerHTML = '<span class="muted">Сначала выберите услугу и дату</span>'; return; }
  grid.innerHTML = '<span class="muted">Загружаем свободное время…</span>';
  try {
    const r = await fetch(`/api/slots?date=${encodeURIComponent(state.date)}&serviceId=${state.service.id}`);
    const d = await r.json();
    if (!r.ok) { grid.innerHTML = `<span class="form-error">${esc(d.error || 'Ошибка загрузки')}</span>`; return; }
    if (!d.slots?.length) { grid.innerHTML = '<span class="muted">На эту дату свободного времени нет — выберите другую дату.</span>'; return; }
    grid.innerHTML = d.slots.map(t => `<button type="button" class="time-slot" data-t="${t}">${t}</button>`).join('');
    $$('.time-slot').forEach(b => b.addEventListener('click', () => {
      $$('.time-slot').forEach(x => x.classList.remove('selected'));
      b.classList.add('selected');
      state.time = b.dataset.t;
      updateSummary();
    }));
    if (state.time) {
      const keep = $(`.time-slot[data-t="${state.time}"]`);
      if (keep) keep.classList.add('selected'); else state.time = '';
    }
  } catch { grid.innerHTML = '<span class="muted">Ошибка сети. Попробуйте ещё раз.</span>'; }
}

// ---------- Телефон ----------
$('#phoneInput').addEventListener('input', e => {
  let d = e.target.value.replace(/\D/g, '');
  if (d.startsWith('8')) d = '7' + d.slice(1);
  if (d.length === 10 && !d.startsWith('7')) d = '7' + d; // номер без кода страны — считаем российским
  let out = '';
  if (d.startsWith('7')) {
    d = d.slice(0, 11);
    const rest = d.slice(1);
    out = '+7' + (rest.length ? ' (' + rest.slice(0, 3) : '');
    if (rest.length >= 3) out += ')';
    if (rest.length > 3) out += ' ' + rest.slice(3, 6);
    if (rest.length > 6) out += '-' + rest.slice(6, 8);
    if (rest.length > 8) out += '-' + rest.slice(8, 10);
  } else {
    out = d ? '+' + d.slice(0, 15) : '';
  }
  e.target.value = out;
});

// ---------- Диаметр ----------
$$('#diaChips .chip').forEach(c => c.addEventListener('click', () => {
  $$('#diaChips .chip').forEach(x => x.classList.remove('selected'));
  c.classList.add('selected');
  state.dia = c.dataset.dia;
}));

// ---------- Сводка ----------
function updateSummary() {
  $('#sumService').textContent = state.service ? state.service.name : '—';
  const veh = document.querySelector('[name="vehicle"]').value.trim();
  $('#sumVehicle').textContent = veh ? veh + (state.dia ? ', ' + state.dia : '') : (state.dia || '—');
  $('#sumDate').textContent = state.date ? humanDate(state.date) : '—';
  $('#sumTime').textContent = state.time && state.service ? fmtTimeRange(state.time, state.service.duration) : (state.time || '—');
  $('#sumDuration').textContent = state.service ? '~' + state.service.duration + ' мин' : '—';
  $('#sumPrice').textContent = state.service ? rub(state.service.price) : '—';
}

// ---------- Шаги ----------
function showStep(n) {
  step = n;
  $$('.step-panel').forEach(p => p.classList.toggle('hidden', Number(p.dataset.panel) !== n));
  $$('#steps .step').forEach(s => {
    const k = Number(s.dataset.step);
    s.classList.toggle('active', k === n);
    s.classList.toggle('done', k < n);
    s.querySelector('.dot').textContent = k < n ? '✓' : k;
  });
  $('#btnBack').disabled = n === 1;
  $('#btnNext').textContent = n === TOTAL ? 'Подтвердить запись ✓' : 'Далее →';
  $('#wizardActions').classList.toggle('hidden', n === TOTAL && false);
  updateSummary();
  document.querySelector('.booking-hero').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function err(i, msg) { $('#err' + i).textContent = msg || ''; }

function validate(n) {
  let ok = true;
  if (n === 1 && !state.service) { err(1, 'Выберите услугу, чтобы продолжить'); ok = false; }
  if (n === 3) {
    if (!state.date) { err(3, 'Выберите дату'); ok = false; }
    else if (!state.time) { err(3, 'Выберите свободное время'); ok = false; }
  }
  if (n === 4) {
    state.name = document.querySelector('[name="customerName"]').value.trim();
    state.phone = document.querySelector('[name="phone"]').value.trim();
    state.comment = document.querySelector('[name="comment"]').value.trim();
    state.vehicle = document.querySelector('[name="vehicle"]').value.trim();
    if (!state.name) { err(4, 'Укажите имя'); ok = false; }
    else if (state.phone.replace(/\D/g, '').length < 10) { err(4, 'Укажите корректный телефон'); ok = false; }
  }
  if (ok) err(n, '');
  return ok;
}

function renderFinal() {
  $('#finalSummary').innerHTML = `
    <div class="row"><span>Услуга</span><b>${esc(state.service.name)} · ${rub(state.service.price)}</b></div>
    <div class="row"><span>Автомобиль</span><b>${esc(state.vehicle || 'не указан')}${state.dia ? ', ' + esc(state.dia) : ''}</b></div>
    <div class="row"><span>Дата</span><b>${esc(humanDate(state.date))}</b></div>
    <div class="row"><span>Время</span><b>${esc(fmtTimeRange(state.time, state.service.duration))}</b></div>
    <div class="row"><span>Имя</span><b>${esc(state.name)}</b></div>
    <div class="row"><span>Телефон</span><b>${esc(state.phone)}</b></div>
    ${state.comment ? `<div class="row"><span>Комментарий</span><b>${esc(state.comment)}</b></div>` : ''}
    <div class="total"><span>Стоимость</span><b>${rub(state.service.price)}</b></div>`;
}

$('#btnBack').addEventListener('click', () => { if (step > 1) showStep(step - 1); });
$('#btnNext').addEventListener('click', async () => {
  if (!validate(step)) return;
  if (step < TOTAL) { renderFinalIfReady(); showStep(step + 1); return; }
  // Подтверждение (шаг 5)
  $('#btnNext').disabled = true;
  err(5, '');
  const payload = {
    customerName: state.name,
    phone: state.phone,
    vehicle: state.vehicle,
    serviceId: state.service.id,
    date: state.date,
    time: state.time,
    comment: [state.dia ? 'Диаметр дисков: ' + state.dia : '', state.comment].filter(Boolean).join('. ')
  };
  try {
    const r = await fetch('/api/bookings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const d = await r.json();
    if (!r.ok) {
      err(5, d.error || 'Не удалось отправить заявку');
      $('#btnNext').disabled = false;
      return;
    }
    $('#successId').textContent = '№ ' + String(d.id).padStart(4, '0');
    $('#wizardForm').classList.add('hidden');
    $('#successBox').classList.remove('hidden');
    document.querySelector('.booking-title').textContent = 'Готово!';
    document.querySelector('.booking-sub').textContent = 'Заявка принята — мы перезвоним, чтобы подтвердить визит.';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch {
    err(5, 'Ошибка сети. Проверьте соединение и попробуйте снова.');
    $('#btnNext').disabled = false;
  }
});

function renderFinalIfReady() { if (step + 1 === TOTAL) renderFinal(); }

$('#year').textContent = new Date().getFullYear();
loadServices().then(() => {
  initDates();
  const today = moscowToday();
  const first = $('.quick-date[data-date="' + today + '"]');
  if (first) first.click();
  updateSummary();
  showStep(1);
  if (state.service) showStep(1);
});
