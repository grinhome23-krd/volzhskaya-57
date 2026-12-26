// Кабинет клиента: вход/регистрация, ближайшая запись, текущие записи, история,
// отмена и перенос (перенос освобождает старый интервал и резервирует новый).
'use strict';

const st = { user: null, upcoming: [], history: [] };

initHeader();

(async () => {
  const me = await api('/api/auth/me').catch(() => ({ user: null }));
  if (me.user && me.user.role === 'client') enterCab(me.user);
  else showAuth();
  // возврат из OAuth-провайдера
  const q = new URLSearchParams(location.search);
  if (q.get('oauth') === 'ok') { toast('Вход выполнен через внешний сервис.'); history.replaceState(null, '', '/client.html'); }
  if (q.get('oauth') === 'error') { toast('Вход через сервис не удался: ' + (q.get('message') || 'попробуйте ещё раз'), 'err'); history.replaceState(null, '', '/client.html'); }
})();

function showAuth() {
  el('authSection').classList.remove('hidden');
  el('cabSection').classList.add('hidden');
  el('logoutBtn').classList.add('hidden');
  el('whoBox').hidden = true;
  renderOAuthButtons();
}

/* ---------- Вкладки: SMS-код / пароль / регистрация ---------- */
const TABS = { code: ['tabCode', 'codeForm'], login: ['tabLogin', 'loginForm'], register: ['tabRegister', 'regForm'] };
el('tabCode').addEventListener('click', () => switchTab('code'));
el('tabLogin').addEventListener('click', () => switchTab('login'));
el('tabRegister').addEventListener('click', () => switchTab('register'));
function switchTab(name) {
  for (const [key, [btn, form]] of Object.entries(TABS)) {
    el(btn).classList.toggle('active', key === name);
    el(form).classList.toggle('hidden', key !== name);
  }
}

/* ---------- Вход по SMS-коду ---------- */
el('requestCode').addEventListener('click', async () => {
  el('codeErr').textContent = '';
  const phone = el('codePhone').value.trim();
  if (phone.replace(/\D/g, '').length !== 11) { el('codeErr').textContent = 'Введите телефон в формате +7 (XXX) XXX-XX-XX'; return; }
  el('requestCode').disabled = true;
  try {
    const r = await api('/api/auth/request-code', { method: 'POST', body: { phone } });
    el('codeHint').textContent = r.message + (r.dev_code ? ` — код: ${r.dev_code}` : '');
    el('codeValue').focus();
    toast(r.message);
  } catch (e) { el('codeErr').textContent = e.message; }
  el('requestCode').disabled = false;
});
el('codeForm').addEventListener('submit', async e => {
  e.preventDefault();
  el('codeErr').textContent = '';
  try {
    const r = await api('/api/auth/login-code', { method: 'POST', body: {
      phone: el('codePhone').value.trim(),
      code: el('codeValue').value.trim(),
      name: el('codeName').value.trim()
    } });
    if (r.created) toast('Кабинет создан. Добро пожаловать!');
    enterCab(r.user);
  } catch (err) { el('codeErr').textContent = err.message; }
});

/* ---------- Вход через российские сервисы (VK ID / Yandex ID / Госуслуги) ---------- */
async function renderOAuthButtons() {
  const box = el('oauthBtns');
  try {
    const r = await api('/api/auth/oauth/providers');
    const btns = r.providers.filter(p => p.configured)
      .map(p => `<a class="btn ghost small" href="/api/auth/oauth/${p.code}/start">${esc(p.name)}</a>`).join('');
    box.innerHTML = btns || `<span class="muted small">Внешние сервисы входа не подключены — используйте SMS-код или пароль.</span>`;
  } catch { box.innerHTML = `<span class="muted small">Сервисы входа недоступны.</span>`; }
}

el('loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  el('loginErr').textContent = '';
  try {
    const r = await api('/api/auth/login', { method: 'POST', body: { phone: el('loginPhone').value.trim(), password: el('loginPassword').value } });
    if (r.user.role !== 'client') { el('loginErr').textContent = 'Это кабинет для клиентов. Мастера и администраторы входят в своих кабинетах.'; return; }
    enterCab(r.user);
  } catch (err) { el('loginErr').textContent = err.message; }
});

el('regForm').addEventListener('submit', async e => {
  e.preventDefault();
  el('regErr').textContent = '';
  try {
    const r = await api('/api/auth/register', { method: 'POST', body: { name: el('regName').value.trim(), phone: el('regPhone').value.trim(), password: el('regPassword').value } });
    enterCab(r.user);
    toast('Кабинет создан. Добро пожаловать!');
  } catch (err) { el('regErr').textContent = err.message; }
});

el('logoutBtn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  st.user = null;
  showAuth();
});

function enterCab(user) {
  st.user = user;
  el('authSection').classList.add('hidden');
  el('cabSection').classList.remove('hidden');
  el('logoutBtn').classList.remove('hidden');
  el('whoBox').hidden = false;
  el('whoName').textContent = user.name;
  refresh();
}

async function refresh() {
  const [upcoming, history, profile] = await Promise.all([
    api('/api/client/bookings/upcoming'), api('/api/client/bookings/history'), api('/api/client/profile')
  ]);
  st.upcoming = upcoming; st.history = history;
  el('helloName').textContent = `Привет, ${profile.name}!`;
  el('helloPhone').textContent = fmtPhone(profile.phone);
  el('visitsInfo').innerHTML = profile.visits
    ? `<span class="tag acc">Визитов: ${profile.visits}</span> <span class="tag">Потрачено: ${money(profile.spent)}</span>`
    : `<span class="tag">Пока нет визитов</span>`;
  renderNearest(upcoming);
  renderUpcoming(upcoming);
  renderHistory(history);
  loadMax();
}

/* ---------- Уведомления: MAX / SMS ---------- */
async function loadMax() {
  const box = el('maxState'), text = el('maxText'), btns = el('maxBtns'), codeBox = el('maxCodeBox');
  try {
    const s = await api('/api/client/max/status');
    if (s.linked) {
      box.innerHTML = `<span class="tag acc">MAX привязан</span>`;
      text.textContent = 'Уведомления о ваших записях приходят в MAX. Отвечать на сообщения бота не нужно.';
      btns.innerHTML = `<button class="btn ghost small" id="maxUnlink">Отвязать MAX</button>`;
      el('maxUnlink').addEventListener('click', async () => {
        await api('/api/client/max/unlink', { method: 'POST' }).catch(() => {});
        toast('MAX отвязан — уведомления будут приходить по SMS.');
        loadMax();
      });
    } else {
      box.innerHTML = `<span class="tag">SMS на ${esc(fmtPhone(st.user?.phone || ''))}</span>`;
      text.textContent = 'Пока уведомления приходят SMS на ваш номер. Привяжите мессенджер MAX — и уведомления будут приходить туда (быстрее и без платы за SMS).';
      btns.innerHTML = `<button class="btn ghost small" id="maxLink">Привязать MAX</button>`;
      el('maxLink').addEventListener('click', async () => {
        codeBox.innerHTML = '';
        try {
          const r = await api('/api/client/max/link', { method: 'POST' });
          codeBox.innerHTML = `
            <div class="report-box" style="margin-top:10px">
              <p style="margin:0 0 6px">1. Откройте ${r.bot_link ? `<a href="${esc(r.bot_link)}" style="color:var(--accent)">бота в MAX</a>` : 'бота в MAX (ссылку выдаёт администратор)'}.</p>
              <p style="margin:0 0 6px">2. Отправьте команду: <b>/start ${esc(r.code)}</b></p>
              <p class="muted small" style="margin:0">Код действует 15 минут. После привязки уведомления будут приходить в MAX.</p>
            </div>`;
        } catch (e) { toast(e.message, 'err'); }
      });
    }
  } catch {
    box.innerHTML = `<span class="tag">SMS</span>`;
    text.textContent = 'Уведомления о записях приходят SMS на номер телефона.';
    btns.innerHTML = '';
    codeBox.innerHTML = '';
  }
}

/* ---------- Подпись состава заказа: «Монтаж шин» или «Монтаж шин + ещё 2» ---------- */
function svcListTitle(b) {
  const parts = b.items_text ? b.items_text.split(';').map(x => x.trim()).filter(Boolean) : [b.service_name];
  return { main: esc(parts[0]), extra: parts.length > 1 ? ` <span class="tag acc">+${parts.length - 1} ${parts.length === 2 ? 'услуга' : 'услуги'}</span>` : '' };
}

/* ---------- Ближайшая запись (жёлтый акцент) ---------- */
function renderNearest(list) {
  const box = el('nearestBox');
  if (!list.length) {
    box.innerHTML = `<div class="panel accent kpi"><div class="kpi-label">Ближайшая запись</div>
      <p class="muted">Записей нет. <a href="/booking.html" style="color:var(--accent);font-weight:700">Записаться →</a></p></div>`;
    return;
  }
  const b = list[0];
  const t = svcListTitle(b);
  box.innerHTML = `
    <div class="panel accent kpi">
      <div class="flex-between">
        <div class="kpi-label">Ближайшая запись · №${b.id}</div>
        ${statusBadge(b.status)}
      </div>
      <div class="kpi-value acc">${fmtDateHuman(b.date)}, ${b.start_time}</div>
      <div class="kpi-sub">${t.main}${t.extra} · ${b.price_prefix === 'from' ? 'от ' : ''}${money(b.price)} · ~${b.duration_min} мин ${b.vehicle ? '· ' + esc(b.vehicle) : ''}</div>
    </div>`;
}

/* ---------- Список текущих ---------- */
function renderUpcoming(list) {
  const box = el('upcomingList');
  if (!list.length) { box.innerHTML = `<div class="empty">Активных записей нет — самое время выбрать услугу.</div>`; return; }
  box.innerHTML = list.map(b => {
    const t = svcListTitle(b);
    return `
    <div class="order-row">
      <div class="o-head">
        <div>
          <div class="o-title">№${b.id} · ${t.main}${t.extra}</div>
          <div class="o-meta">
            <span>📅 ${fmtDateHuman(b.date)}, ${b.start_time}–${b.end_time}</span>
            <span>💰 ${b.price_prefix === 'from' ? 'от ' : ''}${money(b.price)}</span>
            ${b.vehicle ? `<span>🚗 ${esc(b.vehicle)}</span>` : ''}
          </div>
        </div>
        ${statusBadge(b.status)}
      </div>
      ${b.items_text && b.items_text.includes(';') ? `<div class="o-comment">В составе заказа: ${esc(b.items_text.split(';').join(' · '))}</div>` : ''}
      ${b.comment ? `<div class="o-comment">Комментарий: ${esc(b.comment)}</div>` : ''}
      <div class="order-actions">
        ${b.canReschedule ? `<button class="btn ghost small" data-resched="${b.id}" data-dur="${b.duration_min}">Перенести</button>` : ''}
        ${b.canCancel ? `<button class="btn danger small" data-cancel="${b.id}">Отменить</button>` : ''}
        <button class="btn ghost small" data-details="${b.id}">Подробнее</button>
      </div>
    </div>`;
  }).join('');
  box.querySelectorAll('[data-cancel]').forEach(btn => btn.addEventListener('click', () => cancelBooking(Number(btn.dataset.cancel))));
  box.querySelectorAll('[data-resched]').forEach(btn => btn.addEventListener('click', () => rescheduleModal(Number(btn.dataset.resched), Number(btn.dataset.dur))));
  box.querySelectorAll('[data-details]').forEach(btn => btn.addEventListener('click', () => detailsModal(Number(btn.dataset.details))));
}

async function detailsModal(id) {
  try {
    const b = await api(`/api/client/bookings/${id}`);
    const m = openModal(`
      <h3>Запись №${b.id}</h3>
      <p class="modal-sub">${fmtDateHuman(b.date)}, ${b.start_time}–${b.end_time}</p>
      ${(b.items && b.items.length ? b.items : [{ name: b.service_name, price: b.price, qty: 1 }]).map(i =>
        `<div class="summary-row"><span class="svc-line">${esc(i.name)}${i.qty > 1 ? ` × ${i.qty}` : ''}</span><span>${money(i.price * i.qty)}</span></div>`).join('')}
      <div class="summary-row"><span>Длительность</span><span>~${b.duration_min} мин</span></div>
      <div class="summary-row total"><span>Стоимость</span><span>${b.price_prefix === 'from' ? 'от ' : ''}${money(b.price)}</span></div>
      <div class="summary-row"><span>Статус</span><span>${statusBadge(b.status)}</span></div>
      ${b.vehicle ? `<div class="summary-row"><span>Авто</span><span>${esc(b.vehicle)}</span></div>` : ''}
      ${b.comment ? `<div class="summary-row"><span>Комментарий</span><span>${esc(b.comment)}</span></div>` : ''}
      ${b.cancel_reason ? `<div class="summary-row"><span>Причина отмены</span><span>${esc(b.cancel_reason)}</span></div>` : ''}`);
    return m;
  } catch (e) { toast(e.message, 'err'); }
}

async function cancelBooking(id) {
  const ok = await confirmModal('Отменить запись?', 'Интервал будет освобождён для других клиентов. Действие нельзя отменить.', { okLabel: 'Да, отменить', danger: true });
  if (!ok) return;
  try {
    await api(`/api/client/bookings/${id}/cancel`, { method: 'POST' });
    toast('Запись отменена, время освобождено.');
    refresh();
  } catch (e) { toast(e.message, 'err'); }
}

/* ---------- Перенос (длительность заказа сохраняется) ---------- */
function rescheduleModal(id, durationMin) {
  const today = todayStr();
  const m = openModal(`
    <h3>Перенос записи</h3>
    <p class="modal-sub">Старое время освободится, новое — зарезервируется автоматически (займёт ~${durationMin} мин).</p>
    <div class="date-quick" id="mDateChips"></div>
    <div class="slot-grid" id="mSlots"><div class="loading-block"><div class="spinner"></div></div></div>
    <p class="form-error" id="mErr"></p>
    <div class="btn-row mt"><button class="btn primary" id="mConfirm" disabled>Перенести</button></div>`);
  let selDate = null, selTime = null;
  const chips = m.el.querySelector('#mDateChips');
  for (let i = 0; i < 30; i++) {
    const [y, mo, d] = today.split('-').map(Number);
    const dt = new Date(Date.UTC(y, mo - 1, d + i)).toISOString().slice(0, 10);
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'date-chip'; b.dataset.date = dt;
    b.innerHTML = `<b>${Number(dt.slice(8))} ${MONTHS[Number(dt.slice(5, 7)) - 1].slice(0, 3)}</b><span>${WD[new Date(dt + 'T00:00:00Z').getUTCDay()]}</span>`;
    b.addEventListener('click', () => {
      chips.querySelectorAll('.date-chip').forEach(x => x.classList.remove('selected'));
      b.classList.add('selected'); selDate = dt; selTime = null;
      m.el.querySelector('#mConfirm').disabled = true;
      loadM(date);
    });
    chips.appendChild(b);
  }
  const loadM = async date => {
    const slotBox = m.el.querySelector('#mSlots');
    slotBox.innerHTML = `<div class="loading-block"><div class="spinner"></div></div>`;
    try {
      const r = await api(`/api/slots?date=${date}&duration=${durationMin}`);
      if (r.closed) { slotBox.innerHTML = `<div class="empty">День закрыт: ${esc(r.reason || '')}</div>`; return; }
      if (!r.slots.length) { slotBox.innerHTML = `<div class="empty">Свободных слотов нет</div>`; return; }
      slotBox.innerHTML = r.slots.map(t => `<button type="button" class="slot" data-t="${t}">${t}</button>`).join('');
      slotBox.querySelectorAll('.slot').forEach(sb => sb.addEventListener('click', () => {
        slotBox.querySelectorAll('.slot').forEach(x => x.classList.remove('selected'));
        sb.classList.add('selected'); selTime = sb.dataset.t;
        m.el.querySelector('#mConfirm').disabled = false;
      }));
    } catch (e) { slotBox.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  };
  const first = chips.querySelector('.date-chip');
  if (first) { first.classList.add('selected'); selDate = first.dataset.date; loadM(selDate); }
  m.el.querySelector('#mConfirm').addEventListener('click', async () => {
    try {
      await api(`/api/client/bookings/${id}/reschedule`, { method: 'POST', body: { date: selDate, time: selTime } });
      m.close();
      toast(`Запись перенесена: ${fmtDate(selDate)} ${selTime}`);
      refresh();
    } catch (e) {
      m.el.querySelector('#mErr').textContent = e.message;
      if (e.status === 409) loadM(selDate); // слот заняли — обновим
    }
  });
}

/* ---------- История ---------- */
function renderHistory(list) {
  const box = el('historyList');
  if (!list.length) { box.innerHTML = `<div class="empty">История появится после первого визита.</div>`; return; }
  box.innerHTML = `<div class="table-wrap"><table class="tbl">
    <thead><tr><th>Дата</th><th>Услуги</th><th>Стоимость</th><th>Статус</th><th></th></tr></thead>
    <tbody>${list.map(b => {
      const t = svcListTitle(b);
      return `
      <tr>
        <td>${fmtDate(b.date)}, ${b.start_time}</td>
        <td>${t.main}${t.extra}${b.vehicle ? `<br><span class="muted small">${esc(b.vehicle)}</span>` : ''}</td>
        <td class="num">${money(b.price)}</td>
        <td>${statusBadge(b.status)}</td>
        <td><button class="btn ghost small" data-details="${b.id}">Детали</button></td>
      </tr>`;
    }).join('')}</tbody>
  </table></div>`;
  box.querySelectorAll('[data-details]').forEach(btn => btn.addEventListener('click', () => detailsModal(Number(btn.dataset.details))));
}
