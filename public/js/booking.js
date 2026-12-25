// Онлайн-запись: услуга → дата/время → контакты → подтверждение → успех.
'use strict';

const st = { step: 1, services: [], service: null, date: null, time: null, me: null, payments: [] };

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

function updateSummary() {
  el('sumSvc').textContent = st.service ? st.service.name : '—';
  el('sumTime').textContent = st.date ? `${fmtDateHuman(st.date)}${st.time ? ', ' + st.time : ''}` : '—';
  el('sumDur').textContent = st.service ? `~${st.service.duration_min} мин` : '—';
  el('sumPrice').textContent = st.service ? `${st.service.price_prefix === 'from' ? 'от ' : ''}${money(st.service.price)}` : '—';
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

  // Услуги
  const pick = el('svcPick');
  if (!st.services.length) {
    pick.innerHTML = `<div class="empty w100">Онлайн-запись пока недоступна: услуги не настроены. Позвоните нам.</div>`;
  } else {
    pick.innerHTML = st.services.map(s => `
      <div class="svc-pick-card" data-id="${s.id}" tabindex="0" role="button" aria-pressed="false">
        <h4>${esc(s.name)}</h4>
        <span class="muted">${esc(s.description || '')}</span>
        <span class="svc-price">${s.price_prefix === 'from' ? 'от ' : ''}${money(s.price)}</span>
        <span class="muted">~${s.duration_min} мин</span>
      </div>`).join('');
    const preselect = Number(params.get('service'));
    pick.querySelectorAll('.svc-pick-card').forEach(card => {
      card.addEventListener('click', () => selectService(Number(card.dataset.id)));
      card.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectService(Number(card.dataset.id)); } });
    });
    if (preselect) selectService(preselect);
  }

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

function selectService(id) {
  st.service = st.services.find(s => s.id === id) || null;
  document.querySelectorAll('.svc-pick-card').forEach(c => {
    const sel = Number(c.dataset.id) === id;
    c.classList.toggle('selected', sel);
    c.setAttribute('aria-pressed', sel);
  });
  el('next1').disabled = !st.service;
  el('err1').textContent = '';
  updateSummary();
}

el('next1').addEventListener('click', () => {
  if (!st.service) { el('err1').textContent = 'Выберите услугу'; return; }
  el('svcName2').textContent = st.service.name;
  el('svcDur2').textContent = st.service.duration_min;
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
    const r = await api(`/api/slots?date=${date}&serviceId=${st.service.id}`);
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
  if (digits.length !== 11 || !/^7|8/.test(digits)) { el('err3').textContent = 'Укажите телефон в формате +7 (XXX) XXX-XX-XX'; return; }
  el('err3').textContent = '';
  const card = el('confirmCard');
  card.innerHTML = `
    <div class="summary-row"><span>Услуга</span><span>${esc(st.service.name)}</span></div>
    <div class="summary-row"><span>Дата</span><span>${fmtDateHuman(st.date)}</span></div>
    <div class="summary-row"><span>Время</span><span>${st.time}–${endOf()}</span></div>
    <div class="summary-row"><span>Имя</span><span>${esc(name)}</span></div>
    <div class="summary-row"><span>Телефон</span><span>${esc(phone)}</span></div>
    ${el('cVehicle').value.trim() ? `<div class="summary-row"><span>Авто</span><span>${esc(el('cVehicle').value.trim())}</span></div>` : ''}
    <div class="summary-row total"><span>К оплате</span><span>${st.service.price_prefix === 'from' ? 'от ' : ''}${money(st.service.price)}</span></div>`;
  showStep(4);
});

function endOf() {
  const m = Number(st.time.slice(0, 2)) * 60 + Number(st.time.slice(3)) + st.service.duration_min;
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
        serviceId: st.service.id,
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
    el('successDetails').innerHTML = `
      <div class="summary-row"><span>Услуга</span><span>${esc(b.service_name)}</span></div>
      <div class="summary-row"><span>Дата</span><span>${fmtDateHuman(b.date)}</span></div>
      <div class="summary-row"><span>Время</span><span>${b.start_time}</span></div>
      <div class="summary-row"><span>Стоимость</span><span>${money(b.price)}</span></div>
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
