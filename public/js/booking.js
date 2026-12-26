// Онлайн-запись: услуги (одна или несколько) → дата/время → контакты → подтверждение → успех.
'use strict';

const st = { step: 1, services: [], selected: [], date: null, time: null, me: null, payments: [] };

/* ---------- Вычисления по выбранным услугам ---------- */
function selServices() { return st.selected.map(id => st.services.find(s => s.id === id)).filter(Boolean); }
function selDuration() { return selServices().reduce((a, s) => a + s.duration_min, 0); }
function selPrice() { return selServices().reduce((a, s) => a + s.price, 0); }
function selHasFrom() { return selServices().some(s => s.price_prefix === 'from'); }
function selPriceText() { return `${selHasFrom() ? 'от ' : ''}${money(selPrice())}`; }
function svcPriceText(s) { return `${s.price_prefix === 'from' ? 'от ' : ''}${money(s.price)}`; }

function showStep(n) {
  st.step = n;
  document.querySelectorAll('.step-panel').forEach(p => p.classList.toggle('hidden', Number(p.dataset.panel) !== n));
  document.querySelectorAll('#steps .step').forEach(s => {
    const i = Number(s.dataset.step);
    s.classList.toggle('active', i === n);
    s.classList.toggle('done', i < n);
  });
  document.querySelector('.booking-hero').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* ---------- Боковая сводка ---------- */
function updateSummary() {
  const list = el('sumSvcList');
  const sel = selServices();
  list.innerHTML = sel.length
    ? sel.map(s => `<div class="summary-row"><span class="svc-line">${esc(s.name)}</span><span>${svcPriceText(s)}</span></div>`).join('')
    : `<div class="summary-row"><span>Услуги</span><span>—</span></div>`;
  el('sumTime').textContent = st.date ? `${fmtDateHuman(st.date)}${st.time ? ', ' + st.time : ''}` : '—';
  el('sumDur').textContent = sel.length ? `~${selDuration()} мин` : '—';
  el('sumPrice').textContent = sel.length ? selPriceText() : '—';
  // счётчик на шаге 1
  const cnt = el('pickCounter');
  if (cnt) {
    cnt.className = 'pick-counter' + (sel.length ? ' filled' : '');
    cnt.textContent = sel.length
      ? `${sel.length === 1 ? 'Выбрана' : 'Выбрано'} ${sel.length} ${plural(sel.length, 'услуга', 'услуги', 'услуг')} · ${selDuration()} мин · ${selPriceText()}`
      : 'Ничего не выбрано';
  }
}

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}

(async () => {
  initHeader();
  const params = new URLSearchParams(location.search);
  try {
    const pub = await loadPublic();
    st.services = pub.services;
    st.payments = pub.payments || [];
    if (st.payments.length) {
      el('payNote').textContent = 'Оплата на месте после выполнения работ — ' + st.payments.map(p => p.name.toLowerCase()).join(', ') + '.';
    }
  } catch { /* некритично */ }

  // Кто вошёл: предзаполняем контакты клиенту
  try {
    const me = await api('/api/auth/me');
    st.me = me.user && me.user.role === 'client' ? me.user : null;
    if (st.me) {
      el('cName').value = st.me.name;
      el('cPhone').value = fmtPhone(st.me.phone);
      el('cPhone').readOnly = true;
    }
  } catch { /* не вошёл */ }

  // Услуги: карточки с мультивыбором
  const pick = el('svcPick');
  if (!st.services.length) {
    pick.innerHTML = `<div class="empty w100">Онлайн-запись пока недоступна: услуги не настроены. Позвоните нам.</div>`;
  } else {
    pick.innerHTML = st.services.map(s => `
      <div class="svc-pick-card" data-id="${s.id}" tabindex="0" role="button" aria-pressed="false">
        <span class="pick-check" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span>
        <h4>${esc(s.name)}</h4>
        <span class="muted">${esc(s.description || '')}</span>
        <span class="pick-foot"><span class="svc-price">${svcPriceText(s)}</span><span class="pick-dur">~${s.duration_min} мин</span></span>
      </div>`).join('');
    pick.querySelectorAll('.svc-pick-card').forEach(card => {
      card.addEventListener('click', () => toggleService(Number(card.dataset.id)));
      card.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleService(Number(card.dataset.id)); } });
    });
    // предвыбор из ссылки (?service=12 или ?services=12,15)
    const pre = params.get('services') || params.get('service');
    if (pre) pre.split(',').map(Number).filter(Boolean).forEach(id => toggleService(id, true));
  }
  updateSummary();

  // Дата: ближайшие N дней чипами
  const advance = 30;
  const chips = el('dateChips');
  const dates = [];
  for (let i = 0; i < advance; i++) {
    const [y, m, d] = todayStr().split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + i));
    dates.push(dt.toISOString().slice(0, 10));
  }
  chips.innerHTML = dates.map(d => {
    const [, , day] = d.split('-');
    return `<button type="button" class="date-chip" data-date="${d}"><b>${Number(day)} ${MONTHS[Number(d.split('-')[1]) - 1].slice(0, 3)}</b><span>${WD[new Date(d + 'T00:00:00Z').getUTCDay()]}</span></button>`;
  }).join('');
  chips.querySelectorAll('.date-chip').forEach(c => c.addEventListener('click', () => pickDate(c.dataset.date)));
})();

function toggleService(id, force) {
  const i = st.selected.indexOf(id);
  if (i >= 0 && !force) st.selected.splice(i, 1);
  else if (i < 0) st.selected.push(id);
  document.querySelectorAll('.svc-pick-card').forEach(c => {
    const sel = st.selected.includes(Number(c.dataset.id));
    c.classList.toggle('selected', sel);
    c.setAttribute('aria-pressed', sel);
  });
  el('next1').disabled = !st.selected.length;
  el('err1').textContent = '';
  updateSummary();
}

el('next1').addEventListener('click', () => {
  if (!st.selected.length) { el('err1').textContent = 'Выберите хотя бы одну услугу'; return; }
  el('svcDur2').textContent = selDuration();
  showStep(2);
  loadSlots(todayStr());
  const firstChip = document.querySelector(`.date-chip[data-date="${todayStr()}"]`);
  if (firstChip) document.querySelectorAll('.date-chip').forEach(c => c.classList.toggle('selected', c === firstChip));
});

el('back2').addEventListener('click', () => showStep(1));
el('back3').addEventListener('click', () => showStep(2));
el('back4').addEventListener('click', () => showStep(3));

async function pickDate(date) {
  document.querySelectorAll('.date-chip').forEach(c => c.classList.toggle('selected', c.dataset.date === date));
  st.date = date; st.time = null;
  el('next2').disabled = true;
  updateSummary();
  await loadSlots(date);
}

async function loadSlots(date) {
  const grid = el('slotGrid');
  el('err2').textContent = '';
  grid.innerHTML = `<div class="loading-block w100"><div class="spinner"></div></div>`;
  try {
    const r = await api(`/api/slots?date=${date}&serviceIds=${st.selected.join(',')}`);
    if (r.closed) {
      grid.innerHTML = `<div class="empty w100">На ${fmtDateHuman(date)} запись закрыта${r.reason ? ': ' + esc(r.reason) : ''}. Выберите другой день.</div>`;
      return;
    }
    if (!r.slots.length) {
      grid.innerHTML = `<div class="empty w100">На этот день свободного времени нет${date === todayStr() ? ' (или оно уже прошло)' : ''}. Выберите другой день.</div>`;
      return;
    }
    grid.innerHTML = r.slots.map(t => `<button type="button" class="slot" data-time="${t}">${t}</button>`).join('');
    grid.querySelectorAll('.slot').forEach(b => b.addEventListener('click', () => {
      grid.querySelectorAll('.slot').forEach(x => x.classList.remove('selected'));
      b.classList.add('selected');
      st.time = b.dataset.time;
      el('next2').disabled = false;
      updateSummary();
    }));
  } catch (e) {
    grid.innerHTML = `<div class="empty w100">${esc(e.message)}</div>`;
  }
}

el('next2').addEventListener('click', () => {
  if (!st.time) { el('err2').textContent = 'Выберите время'; return; }
  showStep(3);
});

el('next3').addEventListener('click', () => {
  const name = el('cName').value.trim();
  const phone = el('cPhone').value.trim();
  const digits = phone.replace(/\D/g, '');
  if (name.length < 2) { el('err3').textContent = 'Укажите имя'; return; }
  if (!/^\d{11}$/.test(digits)) { el('err3').textContent = 'Укажите телефон в формате +7 (XXX) XXX-XX-XX'; return; }
  el('err3').textContent = '';
  const card = el('confirmCard');
  card.innerHTML = `
    ${selServices().map(s => `<div class="summary-row"><span class="svc-line">${esc(s.name)}</span><span>${svcPriceText(s)}</span></div>`).join('')}
    <div class="summary-row"><span>Дата</span><span>${fmtDateHuman(st.date)}</span></div>
    <div class="summary-row"><span>Время</span><span>${st.time}–${endOf()}</span></div>
    <div class="summary-row"><span>Имя</span><span>${esc(name)}</span></div>
    <div class="summary-row"><span>Телефон</span><span>${esc(phone)}</span></div>
    ${el('cVehicle').value.trim() ? `<div class="summary-row"><span>Авто</span><span>${esc(el('cVehicle').value.trim())}</span></div>` : ''}
    <div class="summary-row total"><span>К оплате</span><span>${selPriceText()}</span></div>`;
  showStep(4);
});

function endOf() {
  const m = Number(st.time.slice(0, 2)) * 60 + Number(st.time.slice(3)) + selDuration();
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

el('confirmBtn').addEventListener('click', async () => {
  const btn = el('confirmBtn');
  btn.disabled = true;
  el('err4').textContent = '';
  try {
    const r = await api('/api/bookings', {
      method: 'POST',
      body: {
        name: el('cName').value.trim(),
        phone: st.me ? null : el('cPhone').value.trim(),
        useProfile: !!st.me,
        vehicle: el('cVehicle').value.trim(),
        comment: el('cComment').value.trim(),
        serviceIds: st.selected.slice(),
        date: st.date,
        time: st.time
      }
    });
    const b = r.booking;
    document.getElementById('wizardGrid').classList.add('hidden');
    document.querySelector('.booking-hero .steps').classList.add('hidden');
    document.querySelector('.booking-title').textContent = 'Запись оформлена';
    el('successCard').classList.remove('hidden');
    el('successMsg').textContent = `Номер записи: №${b.id}. Мы будем ждать вас — пост зарезервирован.`;
    const items = Array.isArray(b.items) && b.items.length ? b.items : null;
    el('successDetails').innerHTML = `
      ${(items || selServices()).map(s => `<div class="summary-row"><span class="svc-line">${esc(s.name)}</span><span>${svcPriceText(s)}</span></div>`).join('')}
      <div class="summary-row"><span>Дата</span><span>${fmtDateHuman(b.date)}</span></div>
      <div class="summary-row"><span>Время</span><span>${b.start_time}</span></div>
      <div class="summary-row total"><span>Стоимость</span><span>${money(b.price)}</span></div>
      <div class="summary-row"><span>Статус</span><span>${statusBadge(b.status)}</span></div>
      <div class="summary-row"><span>Оплата</span><span>наличными на месте</span></div>`;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (e) {
    el('err4').textContent = e.message;
    toast(e.message, 'err');
    if (e.status === 409) { // интервал мог занять — обновляем слоты
      showStep(2);
      loadSlots(st.date);
    }
  } finally {
    btn.disabled = false;
  }
});
