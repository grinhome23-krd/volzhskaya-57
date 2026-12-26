// Административная панель, часть 1: каркас, обзор, записи, услуги, клиенты, расписание.
// Часть 2 (admin2.js): мастера, смены, финансы, оплата, уведомления, журнал, настройки.
'use strict';

window.A = { sections: {} };

(async () => {
  const me = await api('/api/auth/me').catch(() => ({ user: null }));
  if (me.user && me.user.role === 'admin') enterAdmin(me.user);
  else showLogin();
})();

function showLogin() {
  el('loginSection').classList.remove('hidden');
  el('adminApp').classList.add('hidden');
  el('logoutBtn').classList.add('hidden');
}
el('loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  el('loginErr').textContent = '';
  try {
    const r = await api('/api/auth/login', { method: 'POST', body: { phone: el('loginPhone').value.trim(), password: el('loginPassword').value } });
    if (r.user.role !== 'admin') { el('loginErr').textContent = 'Вход только для администратора.'; return; }
    enterAdmin(r.user);
  } catch (err) { el('loginErr').textContent = err.message; }
});
el('logoutBtn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  showLogin();
});

function enterAdmin(user) {
  el('loginSection').classList.add('hidden');
  el('adminApp').classList.remove('hidden');
  el('logoutBtn').classList.remove('hidden');
  el('whoBox').hidden = false;
  el('whoName').textContent = user.name;
  document.querySelectorAll('#sideNav a[data-sec]').forEach(a => a.addEventListener('click', e => {
    document.querySelectorAll('#sideNav a').forEach(x => x.classList.remove('active'));
    a.classList.add('active');
  }));
  window.addEventListener('hashchange', route);
  route();
}

function route() {
  const sec = (location.hash || '#dashboard').slice(1);
  const fn = A.sections[sec] || A.sections.dashboard;
  document.querySelectorAll('#sideNav a[data-sec]').forEach(a => a.classList.toggle('active', a.dataset.sec === (A.sections[sec] ? sec : 'dashboard')));
  const box = el('tabContent');
  box.innerHTML = `<div class="loading-block"><div class="spinner"></div></div>`;
  Promise.resolve(fn(box)).catch(e => {
    if (e.status === 401) showLogin();
    else box.innerHTML = `<div class="empty">Ошибка: ${esc(e.message)}</div>`;
  });
}
A.route = route;

/* ================================ ОБЗОР ================================ */
A.sections.dashboard = async box => {
  const d = await api('/api/admin/dashboard');
  const nb = d.nextBooking;
  box.innerHTML = `
    <div class="cab-head"><h1>Обзор</h1><span class="muted small">Показатели за ${fmtDate(d.today)} · время сервера МСК</span></div>
    ${d.totalBookings === 0 ? `<div class="panel mb hint-box"><b>Записей пока нет.</b> Метрики «на сегодня» станут ненулевыми, когда появятся заказы с датой на сегодня. Создайте запись через сайт или кнопку «+ Создать запись» на вкладке «Записи», либо загрузите демонстрационные данные: <code>npm run demo-data</code>.</div>` : ''}
    <div class="cab-grid">
      <div class="kpi accent"><div class="kpi-label">Записей на сегодня</div><div class="kpi-value">${d.bookingsToday}</div><div class="kpi-sub">новых без ответа: ${d.newCount}</div></div>
      <div class="kpi"><div class="kpi-label">Выполнено заказов сегодня</div><div class="kpi-value">${d.doneToday}</div><div class="kpi-sub">выручка за сегодня: ${money(d.revenueToday)}</div></div>
      <div class="kpi"><div class="kpi-label">Загрузка поста сегодня</div><div class="kpi-value acc">${d.postLoadPercent}%</div><div class="kpi-sub">${d.busyMinutes} из ${d.openMinutes} минут · вкл. выполненные</div></div>
      <div class="kpi"><div class="kpi-label">Выручка за месяц</div><div class="kpi-value">${money(d.monthRevenue)}</div><div class="kpi-sub">по выполненным заказам</div></div>
      <div class="kpi"><div class="kpi-label">Записей в системе</div><div class="kpi-value">${d.totalBookings}</div><div class="kpi-sub">из них выполнено: ${d.totalDone}</div></div>
      <div class="kpi"><div class="kpi-label">Ближайшая запись</div><div class="kpi-value ${nb ? 'acc' : ''}" style="${nb ? 'font-size:19px;line-height:1.3' : ''}">${nb ? fmtDateHuman(nb.date) + ', ' + nb.start_time : '—'}</div><div class="kpi-sub">${nb ? esc(nb.client_name) + ' · ' + esc(nb.service_name) : 'активных записей нет'}</div></div>
      <div class="kpi"><div class="kpi-label">Активных мастеров</div><div class="kpi-value">${d.masters}</div></div>
      <div class="kpi"><div class="kpi-label">Открытых смен</div><div class="kpi-value">${d.openShifts.length}</div></div>
    </div>
    <div class="panel mb">
      <div class="chart-head">
        <div><div class="eyebrow">Заказы и доходы</div><p class="muted small">Столбцы — выручка по выполненным заказам (день выполнения) · линия — число записей за день</p></div>
        <div class="seg" id="chartRange">
          <button data-days="7">7 дней</button>
          <button data-days="30" class="active">30 дней</button>
          <button data-days="90">90 дней</button>
          <button data-days="180">Полгода</button>
        </div>
      </div>
      <div class="chart-kpis" id="chartKpis"></div>
      <div class="chart-box" id="chartBox"><div class="loading-block"><div class="spinner"></div></div></div>
      <div class="chart-top" id="chartTop"></div>
    </div>
    <div class="panel mb">
      <div class="eyebrow">Открытые смены</div>
      ${d.openShifts.length ? d.openShifts.map(s => `<div class="money-line"><span>${esc(s.master_name)}</span><span class="val">с ${fmtDT(s.started_at)}</span></div>`).join('') : '<p class="muted">Нет открытых смен</p>'}
    </div>
    <div class="panel mb">
      <div class="eyebrow">Последние закрытые смены</div>
      ${d.lastClosed.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Мастер</th><th>Начало</th><th>Закрыта</th><th>Работы</th><th>К выплате</th></tr></thead><tbody>
        ${d.lastClosed.map(s => `<tr><td>${esc(s.master_name)}</td><td>${fmtDT(s.started_at)}</td><td>${fmtDT(s.closed_at)}</td><td class="num">${s.total_work_cost != null ? money(s.total_work_cost) : '—'}</td><td class="num" style="color:var(--accent)">${s.payout != null ? money(s.payout) : '—'}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">Смены ещё не закрывались</p>'}
    </div>
    <div class="panel">
      <div class="eyebrow">Последние записи</div>
      ${d.lastBookings.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>№</th><th>Дата</th><th>Клиент</th><th>Услуги</th><th>Источник</th><th>Статус</th></tr></thead><tbody>
        ${d.lastBookings.map(b => `<tr><td>${b.id}</td><td>${fmtDate(b.date)} ${b.start_time}</td><td>${esc(b.client_name)}</td><td>${esc(b.service_name)}${b.items_text && b.items_text.includes(';') ? ` <span class="muted small">+${b.items_text.split(';').length - 1}</span>` : ''}</td><td>${sourceTag(b.source)}</td><td>${statusBadge(b.status)}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">Записей пока нет</p>'}
    </div>`;
  el('chartRange').querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
    el('chartRange').querySelectorAll('button').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    loadAnalytics(Number(b.dataset.days));
  }));
  loadAnalytics(30);
};

/* ---------- График «Заказы и доходы» (SVG, без внешних библиотек) ---------- */
async function loadAnalytics(days) {
  const box = el('chartBox');
  if (!box) return;
  box.innerHTML = `<div class="loading-block"><div class="spinner"></div></div>`;
  try {
    const data = await api(`/api/admin/analytics?days=${days}`);
    A.analyticsData = data;
    renderChartKpis(data);
    renderChart(box, data);
    renderChartTop(data);
  } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}

function renderChartKpis(data) {
  const t = data.totals;
  el('chartKpis').innerHTML = `
    <div class="ckpi"><span class="ckpi-v">${money(t.revenue)}</span><span class="ckpi-l">доход за ${data.days} ${pluralDays(data.days)}</span></div>
    <div class="ckpi"><span class="ckpi-v">${t.orders}</span><span class="ckpi-l">заказов всего</span></div>
    <div class="ckpi"><span class="ckpi-v">${t.done}</span><span class="ckpi-l">выполнено</span></div>
    <div class="ckpi"><span class="ckpi-v">${money(data.avgCheck)}</span><span class="ckpi-l">средний чек</span></div>`;
}
function pluralDays(n) { const m10 = n % 10, m100 = n % 100; return m10 === 1 && m100 !== 11 ? 'день' : (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? 'дня' : 'дней'); }

function renderChartTop(data) {
  const box = el('chartTop');
  if (!data.topServices || !data.topServices.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="chart-top-label">Популярные услуги за период:</div><div class="chart-top-chips">${data.topServices.map(s =>
    `<span class="tag acc">${esc(s.name)} · ${s.n} шт · ${money(s.sum)}</span>`).join('')}</div>`;
}

function niceCeil(v) {
  if (v <= 5) return 5;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
function fmtShort(v) {
  if (v >= 1000000) return (v / 1000000).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' млн';
  if (v >= 1000) return (v / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 0 }) + ' тыс';
  return String(v);
}

function renderChart(box, data) {
  const series = data.series;
  const W = Math.max(320, box.clientWidth || 680), H = 300;
  const pad = { l: 48, r: 42, t: 16, b: 32 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const n = series.length;
  const maxRev = Math.max(...series.map(s => s.revenue), 1);
  const maxOrd = Math.max(...series.map(s => s.orders), 1);
  const niceRev = niceCeil(maxRev), niceOrd = niceCeil(maxOrd);
  const yRev = v => pad.t + ih - (v / niceRev) * ih;
  const yOrd = v => pad.t + ih - (v / niceOrd) * ih;
  const bw = iw / n;
  const barW = Math.max(2, Math.min(28, bw * 0.6));
  const xC = i => pad.l + bw * i + bw / 2;
  const hasData = data.totals.orders > 0;

  // сетка по выручке (4 деления)
  let grid = '';
  for (let g = 0; g <= 4; g++) {
    const v = niceRev * g / 4, y = yRev(v);
    grid += `<line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="rgba(64,74,66,.55)" stroke-width="1" ${g === 0 ? '' : 'stroke-dasharray="3 5"'}/>` +
      `<text x="${pad.l - 8}" y="${y + 4}" text-anchor="end" class="c-axis">${fmtShort(v)}</text>`;
  }
  // правая ось — заказы
  for (let g = 0; g <= 2; g++) {
    const v = niceOrd * g / 2;
    grid += `<text x="${W - pad.r + 8}" y="${yOrd(v) + 4}" text-anchor="start" class="c-axis">${v}</text>`;
  }
  // столбцы выручки
  let bars = '';
  series.forEach((s, i) => {
    if (s.revenue <= 0) return;
    const h = Math.max(2, pad.t + ih - yRev(s.revenue));
    bars += `<rect class="c-bar" x="${(xC(i) - barW / 2).toFixed(1)}" y="${yRev(s.revenue).toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3"><title>${fmtDate(s.date)}: ${money(s.revenue)}, заказов: ${s.orders}</title></rect>`;
  });
  // линия заказов
  const pts = series.map((s, i) => `${xC(i).toFixed(1)},${yOrd(s.orders).toFixed(1)}`);
  const line = hasData ? `<polyline points="${pts.join(' ')}" fill="none" stroke="var(--text)" stroke-width="1.8" stroke-opacity=".85" stroke-linejoin="round"/>` +
    series.map((s, i) => `<circle cx="${xC(i).toFixed(1)}" cy="${yOrd(s.orders).toFixed(1)}" r="${n > 60 ? 2 : 3}" fill="var(--bg)" stroke="var(--text)" stroke-width="1.6"/>`).join('') : '';
  // подписи дат (не больше 9)
  const step = Math.max(1, Math.ceil(n / 9));
  let xLabels = '';
  series.forEach((s, i) => {
    if (i % step && i !== n - 1) return;
    xLabels += `<text x="${xC(i).toFixed(1)}" y="${H - 10}" text-anchor="middle" class="c-axis">${s.date.slice(8)}.${s.date.slice(5, 7)}</text>`;
  });
  // зоны наведения с тултипом
  const hit = series.map((s, i) => `<rect class="c-hit" data-i="${i}" x="${(pad.l + bw * i).toFixed(1)}" y="${pad.t}" width="${bw.toFixed(1)}" height="${ih}" fill="transparent"/>`).join('');
  // подсказка, если за период данных нет (например, все записи на будущие даты)
  const note = (data.totals.orders === 0 && data.totals.done === 0)
    ? `<p class="muted small chart-note">За период ${fmtDate(data.from)} – ${fmtDate(data.to)} заказов не было${data.futureBookings ? `. Активные записи на будущие даты (${data.futureBookings} шт., ближайшая — ${fmtDateHuman(data.nearestFuture)}) в график не входят: доход показывается по дню выполнения заказа. Список записей — на вкладке «Записи»` : ''}.</p>`
    : '';

  box.innerHTML = `
    <div class="chart-legend"><span><i class="lg-bar"></i>Доход, ₽</span><span><i class="lg-line"></i>Заказов за день</span></div>
    <div class="chart-svg-wrap">
      <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="График заказов и доходов за ${data.days} дней">
        ${grid}${bars}${line}${xLabels}${hit}
      </svg>
      <div class="chart-tip" id="chartTip" hidden></div>
    </div>${note}`;
  // тултип
  const tip = box.querySelector('#chartTip');
  box.querySelectorAll('.c-hit').forEach(r => {
    r.addEventListener('mousemove', e => {
      const s = series[Number(r.dataset.i)];
      tip.hidden = false;
      tip.innerHTML = `<b>${fmtDateHuman(s.date)}</b><span>Доход: <b>${money(s.revenue)}</b></span><span>Заказов: <b>${s.orders}</b>${s.done ? ` · выполнено: ${s.done}` : ''}</span>`;
      const wrap = box.querySelector('.chart-svg-wrap').getBoundingClientRect();
      let x = e.clientX - wrap.left + 14;
      if (x + 190 > wrap.width) x = e.clientX - wrap.left - 196;
      tip.style.left = x + 'px';
      tip.style.top = (e.clientY - wrap.top - 10) + 'px';
    });
    r.addEventListener('mouseleave', () => { tip.hidden = true; });
  });
}
// перерисовка графика при изменении ширины окна
window.addEventListener('resize', (() => {
  let t = null;
  return () => {
    clearTimeout(t);
    t = setTimeout(() => {
      const box = el('chartBox');
      if (box && A.analyticsData && document.contains(box)) renderChart(box, A.analyticsData);
    }, 250);
  };
})());

/* ================================ ЗАПИСИ ================================ */
A.sections.bookings = async box => {
  box.innerHTML = `
    <div class="cab-head"><h1>Записи</h1><div class="btn-row"><button class="btn primary" id="newBooking">+ Создать запись</button></div></div>
    <div class="filters">
      <label class="field">С даты<input type="date" id="fFrom"></label>
      <label class="field">По дату<input type="date" id="fTo"></label>
      <label class="field">Статус<select id="fStatus">
        <option value="">Все статусы</option>
        ${Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v.ru}</option>`).join('')}
      </select></label>
      <label class="field">Поиск (имя/телефон)<input id="fQ" placeholder="Иванов, +7…"></label>
      <button class="btn ghost" id="fApply">Применить</button>
    </div>
    <div id="bkList"></div>`;
  const load = async () => {
    const p = new URLSearchParams();
    if (el('fFrom').value) p.set('from', el('fFrom').value);
    if (el('fTo').value) p.set('to', el('fTo').value);
    if (el('fStatus').value) p.set('status', el('fStatus').value);
    if (el('fQ').value.trim()) p.set('q', el('fQ').value.trim());
    const rows = await api('/api/admin/bookings?' + p.toString());
    renderBookings(rows);
  };
  const renderBookings = rows => {
    const list = el('bkList');
    if (!rows.length) { list.innerHTML = `<div class="empty">Записей по фильтру нет.</div>`; return; }
    list.innerHTML = `<div class="table-wrap"><table class="tbl">
      <thead><tr><th>№</th><th>Дата и время</th><th>Клиент</th><th>Услуги</th><th>Цена</th><th>Мастер</th><th>Источник</th><th>Статус</th><th>Действия</th></tr></thead>
      <tbody>${rows.map(b => `
        <tr>
          <td>${b.id}</td>
          <td>${fmtDate(b.date)}, ${b.start_time}–${b.end_time}</td>
          <td>${esc(b.client_name)}<br><span class="muted small">${fmtPhone(b.client_phone)}</span></td>
          <td>${esc(b.items_text || b.service_name)}${b.items_text && b.items_text.includes(';') ? ` <span class="muted small">${b.items_text.split(';').length} услуг</span>` : ''}</td>
          <td class="num">${money(b.items_total || b.price)}</td>
          <td>${b.master_name ? esc(b.master_name) : '<span class="muted">—</span>'}</td>
          <td><span class="tag ${b.source === 'site' ? '' : 'acc'}">${SOURCE_RU[b.source] || b.source}</span></td>
          <td>${statusBadge(b.status)}</td>
          <td>
            <div class="btn-row">
              <button class="btn ghost small" data-edit="${b.id}">✎</button>
              ${['new', 'confirmed', 'arrived', 'in_progress'].includes(b.status) ? `<button class="btn ghost small" data-status="${b.id}" title="Изменить статус">≡</button><button class="btn danger small" data-cancel="${b.id}" title="Отменить">×</button>` : ''}
            </div>
          </td>
        </tr>`).join('')}</tbody></table></div>`;
    list.querySelectorAll('[data-edit]').forEach(btn => btn.addEventListener('click', () => editBookingModal(Number(btn.dataset.edit))));
    list.querySelectorAll('[data-status]').forEach(btn => btn.addEventListener('click', () => bookingStatusModal(Number(btn.dataset.status))));
    list.querySelectorAll('[data-cancel]').forEach(btn => btn.addEventListener('click', () => cancelAdminModal(Number(btn.dataset.cancel))));
  };
  el('fApply').addEventListener('click', load);
  el('newBooking').addEventListener('click', newBookingModal);
  await load();
};

async function newBookingModal() {
  const pub = await loadPublic();
  const m = openModal(`
    <h3>Создать запись</h3>
    <p class="modal-sub">Запись создаётся с проверкой занятости поста. Мастер закрепляется автоматически по графику смен (если на дату есть запланированные смены).</p>
    <div class="form-grid one">
      <div class="field">Услуги (можно выбрать несколько)
        ${svcMultiList(pub.services, [], 'nSvc')}
      </div>
      <label class="field">Дата<input type="date" id="nDate" min="${todayStr()}"></label>
      <label class="field">Свободное время<select id="nTime"><option value="">— выберите дату —</option></select></label>
      <label class="field">Имя клиента<input id="nName" maxlength="80"></label>
      <label class="field">Телефон<input id="nPhone" inputmode="tel" maxlength="20" placeholder="+7 (___) ___-__-__"></label>
      <label class="field">Авто<input id="nVehicle" maxlength="60"></label>
      <label class="field">Комментарий<textarea id="nComment" rows="2" maxlength="500"></textarea></label>
      <label class="checkline"><input type="checkbox" id="nBind" checked><span>Связать с кабинетом клиента, если он зарегистрирован с этим телефоном</span></label>
    </div>
    <p class="form-error" id="nErr"></p>
    <div class="btn-row mt"><button class="btn primary" id="nOk">Создать</button></div>`);
  initPhoneMask(m.el.querySelector('#nPhone'));
  const getSelected = wireSvcMultiList(m.el, 'nSvc');
  const loadSlots = async () => {
    const date = m.el.querySelector('#nDate').value;
    const ids = getSelected();
    const timeSel = m.el.querySelector('#nTime');
    timeSel.innerHTML = `<option value="">— выберите дату и услуги —</option>`;
    if (!date || !ids.length) return;
    try {
      const r = await api(`/api/slots?date=${date}&serviceIds=${ids.join(',')}`);
      timeSel.innerHTML = r.closed ? `<option value="">${esc(r.reason || 'День закрыт')}</option>`
        : r.slots.length ? r.slots.map(t => `<option value="${t}">${t}</option>`).join('')
        : `<option value="">Свободных слотов нет</option>`;
    } catch (e) { timeSel.innerHTML = `<option value="">${esc(e.message)}</option>`; }
  };
  m.el.querySelector('#nDate').addEventListener('change', loadSlots);
  m.el.querySelectorAll('#nSvcList input').forEach(c => c.addEventListener('change', loadSlots));
  m.el.querySelector('#nOk').addEventListener('click', async () => {
    const ids = getSelected();
    if (!ids.length) { m.el.querySelector('#nErr').textContent = 'Выберите хотя бы одну услугу'; return; }
    try {
      await api('/api/admin/bookings', { method: 'POST', body: {
        serviceIds: ids,
        date: m.el.querySelector('#nDate').value,
        time: m.el.querySelector('#nTime').value,
        name: m.el.querySelector('#nName').value.trim(),
        phone: m.el.querySelector('#nPhone').value.trim(),
        vehicle: m.el.querySelector('#nVehicle').value.trim(),
        comment: m.el.querySelector('#nComment').value.trim(),
        bindToClient: m.el.querySelector('#nBind').checked
      } });
      m.close();
      toast('Запись создана.');
      A.route();
    } catch (e) { m.el.querySelector('#nErr').textContent = e.message; }
  });
}

async function editBookingModal(id) {
  const b = await api(`/api/admin/bookings/${id}`);
  const pub = await loadPublic();
  const editSvcs = mergeServices(pub.services, b.items || []);
  const preIds = b.items && b.items.length ? b.items.map(i => i.service_id) : [b.service_id];
  const m = openModal(`
    <h3>Запись №${id}</h3>
    <p class="modal-sub">Редактирование затронет журнал действий; изменение даты/времени и состава услуг проверяет занятость поста.</p>
    <div class="form-grid one">
      <label class="field">Имя<input id="eName" value="${esc(b.client_name)}" maxlength="80"></label>
      <label class="field">Телефон<input id="ePhone" value="${esc(fmtPhone(b.client_phone))}" inputmode="tel" maxlength="20"></label>
      <label class="field">Авто<input id="eVehicle" value="${esc(b.vehicle)}" maxlength="60"></label>
      <div class="field">Услуги записи (отметьте нужный набор — цена и длительность пересчитаются)
        ${svcMultiList(editSvcs, preIds, 'eSvc')}
      </div>
      <div class="filters">
        <label class="field">Дата<input type="date" id="eDate" value="${b.date}" min="${todayStr()}"></label>
        <label class="field">Время<input type="time" id="eTime" value="${b.start_time}" step="300"></label>
      </div>
      <label class="field" style="grid-column:1/-1">Комментарий<textarea id="eComment" rows="2" maxlength="500">${esc(b.comment)}</textarea></label>
    </div>
    <p class="form-error" id="eErr"></p>
    <div class="btn-row mt"><button class="btn primary" id="eOk">Сохранить</button></div>`);
  initPhoneMask(m.el.querySelector('#ePhone'));
  const getSel = wireSvcMultiList(m.el, 'eSvc');
  m.el.querySelector('#eOk').addEventListener('click', async () => {
    const ids = getSel();
    if (!ids.length) { m.el.querySelector('#eErr').textContent = 'Выберите хотя бы одну услугу'; return; }
    try {
      await api(`/api/admin/bookings/${id}`, { method: 'PUT', body: {
        name: m.el.querySelector('#eName').value.trim(),
        phone: m.el.querySelector('#ePhone').value.trim(),
        vehicle: m.el.querySelector('#eVehicle').value.trim(),
        serviceIds: ids,
        date: m.el.querySelector('#eDate').value,
        time: m.el.querySelector('#eTime').value.slice(0, 5),
        comment: m.el.querySelector('#eComment').value.trim()
      } });
      m.close();
      toast('Запись обновлена.');
      A.route();
    } catch (e) { m.el.querySelector('#eErr').textContent = e.message; }
  });
}

async function bookingStatusModal(id) {
  const b = await api(`/api/admin/bookings/${id}`);
  const targets = ['confirmed', 'arrived', 'no_show'];
  const m = openModal(`
    <h3>Статус записи №${id}</h3>
    <p class="modal-sub">Сейчас: ${STATUS[b.status]?.ru || b.status}. Статус «В работе» устанавливает мастер из своей смены — это связывает заказ со сменой для расчётов.</p>
    <label class="field">Новый статус<select id="sVal">${targets.map(t => `<option value="${t}">${STATUS[t].ru}</option>`).join('')}</select></label>
    <label class="field mt">Причина (для неявки)<input id="sReason" maxlength="200"></label>
    <p class="form-error" id="sErr"></p>
    <div class="btn-row mt"><button class="btn primary" id="sOk">Изменить</button></div>`);
  m.el.querySelector('#sOk').addEventListener('click', async () => {
    try {
      await api(`/api/admin/bookings/${id}/status`, { method: 'POST', body: { status: m.el.querySelector('#sVal').value, reason: m.el.querySelector('#sReason').value } });
      m.close(); toast('Статус изменён.'); A.route();
    } catch (e) { m.el.querySelector('#sErr').textContent = e.message; }
  });
}

async function cancelAdminModal(id) {
  const ok = await confirmModal('Отменить запись?', 'Интервал освобождается. Клиент может быть уведомлён (если настроен канал).', { okLabel: 'Отменить запись', danger: true });
  if (!ok) return;
  try {
    await api(`/api/admin/bookings/${id}/status`, { method: 'POST', body: { status: 'cancelled_admin', reason: 'Отменена администратором' } });
    toast('Запись отменена.');
    A.route();
  } catch (e) { toast(e.message, 'err'); }
}

/* ================================ УСЛУГИ ================================ */
A.sections.services = async box => {
  const render = async () => {
    const rows = await api('/api/admin/services');
    box.innerHTML = `
      <div class="cab-head"><h1>Услуги и цены</h1><button class="btn primary" id="addSvc">+ Добавить услугу</button></div>
      <p class="muted small mb">Порядок услуг меняйте стрелками — он применяется на главной странице и в записи сразу после сохранения.</p>
      <div class="table-wrap"><table class="tbl">
        <thead><tr><th>№</th><th>Название</th><th>Описание</th><th>Цена</th><th>Длительность</th><th>На сайте</th><th>Действия</th></tr></thead>
        <tbody>${rows.map((s, i) => `
          <tr>
            <td>${i + 1}</td>
            <td><b>${esc(s.name)}</b></td>
            <td class="muted">${esc(s.description || '')}</td>
            <td class="num">${s.price_prefix === 'from' ? 'от ' : ''}${money(s.price)}</td>
            <td>${s.duration_min} мин</td>
            <td>${s.active ? '<span class="tag acc">показана</span>' : '<span class="tag red">архив</span>'}</td>
            <td><div class="btn-row">
              <button class="btn ghost small" data-up="${s.id}" ${i === 0 ? 'disabled' : ''}>↑</button>
              <button class="btn ghost small" data-down="${s.id}" ${i === rows.length - 1 ? 'disabled' : ''}>↓</button>
              <button class="btn ghost small" data-edit="${s.id}">✎</button>
              ${s.active ? `<button class="btn danger small" data-arch="${s.id}">В архив</button>` : `<button class="btn ghost small" data-rest="${s.id}">Вернуть</button>`}
            </div></td>
          </tr>`).join('')}</tbody></table></div>`;
    const svcById = Object.fromEntries(rows.map(s => [s.id, s]));
    box.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => serviceModal(svcById[Number(b.dataset.edit)], render)));
    box.querySelectorAll('[data-arch]').forEach(b => b.addEventListener('click', async () => {
      if (!(await confirmModal('Убрать услугу с сайта?', 'Услуга станет неактивной: исчезнет из записи и с главной. История заказов сохранится.', { okLabel: 'В архив', danger: true }))) return;
      const s = svcById[Number(b.dataset.arch)];
      await api(`/api/admin/services/${s.id}`, { method: 'PUT', body: { active: false } });
      toast('Услуга перенесена в архив.'); render();
    }));
    box.querySelectorAll('[data-rest]').forEach(b => b.addEventListener('click', async () => {
      const s = svcById[Number(b.dataset.rest)];
      await api(`/api/admin/services/${s.id}`, { method: 'PUT', body: { active: true } });
      toast('Услуга снова на сайте.'); render();
    }));
    const reorder = async dir => {
      const ids = rows.map(s => s.id);
      const i = Number(dir === 'up' ? ids.indexOf(Number(event.target.dataset.up)) : ids.indexOf(Number(event.target.dataset.down)));
      if (dir === 'up' && i > 0) { [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]]; }
      if (dir === 'down' && i < ids.length - 1) { [ids[i + 1], ids[i]] = [ids[i], ids[i + 1]]; }
      await api('/api/admin/services/reorder', { method: 'POST', body: { ids } });
      render();
    };
    box.querySelectorAll('[data-up]').forEach(b => b.addEventListener('click', () => reorder('up')));
    box.querySelectorAll('[data-down]').forEach(b => b.addEventListener('click', () => reorder('down')));
    el('addSvc').addEventListener('click', () => serviceModal(null, render));
  };
  await render();
};

function serviceModal(svc, after) {
  const m = openModal(`
    <h3>${svc ? 'Редактирование услуги' : 'Новая услуга'}</h3>
    <div class="form-grid one">
      <label class="field">Название<input id="vName" value="${esc(svc?.name || '')}" maxlength="80"></label>
      <label class="field">Описание<input id="vDesc" value="${esc(svc?.description || '')}" maxlength="300"></label>
      <label class="field">Цена, ₽<input id="vPrice" type="number" min="0" step="50" value="${svc?.price ?? 500}"></label>
      <label class="field">Длительность, мин<input id="vDur" type="number" min="5" max="600" step="5" value="${svc?.duration_min ?? 30}"></label>
      <label class="field">Пометка цены<select id="vPrefix"><option value="exact" ${svc?.price_prefix !== 'from' ? 'selected' : ''}>Точная цена</option><option value="from" ${svc?.price_prefix === 'from' ? 'selected' : ''}>«От …»</option></select></label>
    </div>
    <p class="form-error" id="vErr"></p>
    <div class="btn-row mt"><button class="btn primary" id="vOk">${svc ? 'Сохранить' : 'Добавить'}</button></div>`);
  m.el.querySelector('#vOk').addEventListener('click', async () => {
    const body = {
      name: m.el.querySelector('#vName').value.trim(),
      description: m.el.querySelector('#vDesc').value.trim(),
      price: Number(m.el.querySelector('#vPrice').value),
      duration_min: Number(m.el.querySelector('#vDur').value),
      price_prefix: m.el.querySelector('#vPrefix').value
    };
    try {
      if (svc) await api(`/api/admin/services/${svc.id}`, { method: 'PUT', body });
      else await api('/api/admin/services', { method: 'POST', body });
      m.close(); toast('Услуги обновлены — изменения уже на сайте.'); after();
    } catch (e) { m.el.querySelector('#vErr').textContent = e.message; }
  });
}

/* ================================ КЛИЕНТЫ ================================ */
A.sections.clients = async box => {
  const render = async (q = '') => {
    const rows = await api('/api/admin/clients' + (q ? `?q=${encodeURIComponent(q)}` : ''));
    box.innerHTML = `
      <div class="cab-head"><h1>Клиенты</h1><div class="filters"><label class="field">Поиск<input id="cQ" placeholder="Имя или телефон" value="${esc(q)}"></label><button class="btn ghost" id="cFind">Найти</button></div></div>
      ${rows.length ? `<div class="table-wrap"><table class="tbl">
        <thead><tr><th>Имя</th><th>Телефон</th><th>Регистрация</th><th>Визитов</th><th>Потрачено</th><th>Последний визит</th><th></th></tr></thead>
        <tbody>${rows.map(c => `
          <tr>
            <td><b>${esc(c.name)}</b>${c.is_active ? '' : ' <span class="tag red">заблокирован</span>'}</td>
            <td>${fmtPhone(c.phone)}</td>
            <td>${fmtDate(c.created_at.slice(0, 10))}</td>
            <td>${c.visits}</td>
            <td class="num">${money(c.spent)}</td>
            <td>${c.last_visit ? fmtDate(c.last_visit) : '—'}</td>
            <td><div class="btn-row"><button class="btn ghost small" data-open="${c.id}">Профиль</button><button class="btn ghost small" data-edit="${c.id}" data-name="${esc(c.name)}" data-phone="${esc(c.phone)}">✎</button></div></td>
          </tr>`).join('')}</tbody></table></div>` : `<div class="empty">Клиентов не найдено.</div>`}`;
    el('cFind').addEventListener('click', () => render(el('cQ').value.trim()));
    el('cQ').addEventListener('keydown', e => { if (e.key === 'Enter') render(el('cQ').value.trim()); });
    box.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => clientModal(Number(b.dataset.open))));
    box.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => {
      const id = Number(b.dataset.edit);
      const m = openModal(`
        <h3>Клиент</h3>
        <div class="form-grid one">
          <label class="field">Имя<input id="cuName" value="${esc(b.dataset.name)}" maxlength="80"></label>
          <label class="field">Телефон<input id="cuPhone" value="${esc(fmtPhone(b.dataset.phone))}" inputmode="tel" maxlength="20"></label>
        </div>
        <p class="form-error" id="cuErr"></p>
        <div class="btn-row mt"><button class="btn primary" id="cuOk">Сохранить</button></div>`);
      initPhoneMask(m.el.querySelector('#cuPhone'));
      m.el.querySelector('#cuOk').addEventListener('click', async () => {
        try {
          await api(`/api/admin/clients/${id}`, { method: 'PUT', body: { name: m.el.querySelector('#cuName').value.trim(), phone: m.el.querySelector('#cuPhone').value.trim() } });
          m.close(); toast('Данные клиента обновлены.'); render();
        } catch (e) { m.el.querySelector('#cuErr').textContent = e.message; }
      });
    }));
  };
  await render();
};

async function clientModal(id) {
  const c = await api(`/api/admin/clients/${id}`);
  openModal(`
    <h3>${esc(c.name)}</h3>
    <p class="modal-sub">${fmtPhone(c.phone)} · регистрация ${fmtDate(c.created_at.slice(0, 10))}</p>
    ${c.bookings.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Дата</th><th>Услуга</th><th>Цена</th><th>Источник</th><th>Статус</th></tr></thead>
      <tbody>${c.bookings.map(b => `<tr><td>${fmtDate(b.date)} ${b.start_time}</td><td>${esc(b.service_name)}</td><td class="num">${money(b.price)}</td><td><span class="tag ${b.source === 'admin' ? 'acc' : ''}">${b.source === 'admin' ? 'админ' : 'сайт'}</span></td><td>${statusBadge(b.status)}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="muted">Записей нет.</p>'}`, { wide: true });
}

/* ================================ РАСПИСАНИЕ ================================ */
A.sections.schedule = async box => {
  const render = async () => {
    const s = await api('/api/admin/schedule');
    box.innerHTML = `
      <div class="cab-head"><h1>Расписание</h1></div>
      <div class="panel mb">
        <div class="eyebrow">Рабочие часы (ежедневно)</div>
        <div class="filters">
          <label class="field">Начало<input type="time" id="wStart" value="${s.work_start}"></label>
          <label class="field">Окончание<input type="time" id="wEnd" value="${s.work_end}"></label>
          <button class="btn primary" id="wSave">Сохранить</button>
        </div>
        <p class="muted small">Изменение не удаляет существующие записи: при конфликте система покажет список затронутых записей.</p>
        <div id="wWarn"></div>
      </div>
      <div class="panel mb">
        <div class="eyebrow">Исключения: закрытые дни, перерывы, особые часы</div>
        <div class="filters">
          <label class="field">Дата<input type="date" id="xDate" min="${todayStr()}"></label>
          <label class="field">Тип<select id="xKind"><option value="closed">Закрыть день</option><option value="break">Перерыв</option><option value="custom">Особые часы</option></select></label>
          <label class="field">С<input type="time" id="xStart"></label>
          <label class="field">До<input type="time" id="xEnd"></label>
          <label class="field">Заметка<input id="xNote" maxlength="200" placeholder="Праздник, обед…"></label>
          <button class="btn primary" id="xAdd">Добавить</button>
        </div>
        <div id="xWarn"></div>
        ${s.exceptions.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Дата</th><th>Тип</th><th>Время</th><th>Заметка</th><th></th></tr></thead><tbody>
          ${s.exceptions.map(x => `<tr>
            <td>${fmtDate(x.date)}</td>
            <td>${x.kind === 'closed' ? '<span class="tag red">Закрыт день</span>' : x.kind === 'break' ? '<span class="tag">Перерыв</span>' : '<span class="tag acc">Особые часы</span>'}</td>
            <td>${x.start_time ? x.start_time + '–' + x.end_time : 'весь день'}</td>
            <td class="muted">${esc(x.note || '')}</td>
            <td><button class="btn danger small" data-del="${x.id}">Удалить</button></td>
          </tr>`).join('')}</tbody></table></div>` : '<p class="muted">Исключений нет — работает стандартный график.</p>'}
      </div>
      <div class="panel">
        <div class="eyebrow">Занятость поста на сегодня</div>
        <div id="dayView"><div class="loading-block"><div class="spinner"></div></div></div>
      </div>`;
    el('wSave').addEventListener('click', async () => {
      try {
        const r = await api('/api/admin/schedule', { method: 'PUT', body: { work_start: el('wStart').value.slice(0, 5), work_end: el('wEnd').value.slice(0, 5) } });
        el('wWarn').innerHTML = r.warnings.length
          ? `<div class="empty" style="border-color:var(--danger)"><b style="color:var(--danger)">${esc(r.message)}</b><br>${r.warnings.map(w => `№${w.id} · ${esc(w.client_name)} · ${fmtDate(w.date)} ${w.start_time}–${w.end_time} (${w.status_ru})`).join('<br>')}</div>`
          : `<p class="small" style="color:var(--accent)">${esc(r.message)}</p>`;
        toast(r.message);
      } catch (e) { toast(e.message, 'err'); }
    });
    el('xAdd').addEventListener('click', async () => {
      try {
        const r = await api('/api/admin/schedule/exceptions', { method: 'POST', body: {
          date: el('xDate').value, kind: el('xKind').value,
          start_time: el('xStart').value.slice(0, 5), end_time: el('xEnd').value.slice(0, 5), note: el('xNote').value.trim()
        } });
        el('xWarn').innerHTML = r.conflicts.length
          ? `<div class="empty" style="border-color:var(--danger)"><b style="color:var(--danger)">${esc(r.message)}</b><br>${r.conflicts.map(w => `№${w.id} · ${esc(w.client_name)} · ${w.start_time}`).join('<br>')}</div>`
          : `<p class="small" style="color:var(--accent)">${esc(r.message)}</p>`;
        toast(r.message);
        render();
      } catch (e) { el('xWarn').innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
    });
    box.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', async () => {
      if (!(await confirmModal('Удалить исключение?', 'День снова станет доступным для записи.', { okLabel: 'Удалить', danger: true }))) return;
      await api(`/api/admin/schedule/exceptions/${b.dataset.del}`, { method: 'DELETE' });
      toast('Исключение удалено.'); render();
    }));
    // визуальная сетка дня
    const w = await api(`/api/slots?date=${todayStr()}&serviceId=${(await loadPublic()).services[0]?.id || 1}`);
    el('dayView').innerHTML = w.closed
      ? `<div class="empty">Сегодня день закрыт: ${esc(w.reason || '')}</div>`
      : w.slots.length
        ? `<div class="slot-grid">${w.slots.map(t => `<span class="slot" style="cursor:default">${t}</span>`).join('')}</div>`
        : `<div class="empty">На сегодня свободных слотов нет.</div>`;
  };
  await render();
};
