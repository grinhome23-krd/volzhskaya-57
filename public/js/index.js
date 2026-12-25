// Главная страница: телефон/адрес/часы из настроек, услуги из БД.
'use strict';

const SVC_IMAGES = ['/img/svc-remove.jpg', '/img/svc-montage.jpg', '/img/svc-balance.jpg', '/img/svc-repair.jpg', '/img/svc-season.jpg', '/img/svc-extra.jpg'];

(async () => {
  initHeader();
  let data;
  try { data = await loadPublic(); }
  catch (e) {
    el('servicesGrid').innerHTML = `<div class="empty w100">Не удалось загрузить услуги. Обновите страницу позже.</div>`;
    return;
  }
  const s = data.settings;
  const hours = `Ежедневно ${s.work_start}–${s.work_end}`;
  el('heroAddress').textContent = s.address;
  el('aboutAddress').textContent = s.address + ' — легко найти и удобно заехать';
  el('contactAddress').textContent = s.address;
  ['heroHours', 'aboutHours2', 'contactHours'].forEach(id => { const e = el(id); if (e) e.textContent = id === 'aboutHours' ? `С ${s.work_start} до ${s.work_end}, без выходных` : hours; });
  el('aboutHours').textContent = `С ${s.work_start} до ${s.work_end}, без выходных — запишись когда удобно`;
  el('footHours').textContent = hours;
  if (s.phone) {
    document.querySelectorAll('.phone-num').forEach(x => x.textContent = s.phone);
    document.querySelectorAll('.phone-tel').forEach(a => a.href = 'tel:' + s.phone.replace(/\D/g, ''));
  }

  const grid = el('servicesGrid');
  if (!data.services.length) {
    grid.innerHTML = `<div class="empty w100">Услуги скоро появятся. Загляните позже или позвоните нам.</div>`;
    return;
  }
  grid.innerHTML = data.services.map((svc, i) => `
    <article class="svc-card">
      <img src="${SVC_IMAGES[i % SVC_IMAGES.length]}" alt="${esc(svc.name)}" loading="lazy" width="640" height="300">
      <div class="svc-body">
        <h3>${esc(svc.name)}</h3>
        <p class="desc">${esc(svc.description || '')}</p>
        <div class="svc-meta">
          <span class="svc-price">${svc.price_prefix === 'from' ? 'от ' : ''}${money(svc.price)}</span>
          <span class="svc-dur">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
            ~${svc.duration_min} мин
          </span>
        </div>
        <a class="btn primary" href="/booking.html?service=${svc.id}">Записаться</a>
      </div>
    </article>`).join('');
})();
