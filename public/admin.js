const $=s=>document.querySelector(s);const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function api(url,opts={}){const r=await fetch(url,{headers:{'Content-Type':'application/json'},...opts});const d=await r.json();if(!r.ok)throw Error(d.error||'Ошибка');return d;}
async function init(){const me=await api('/api/admin/me');if(me.authenticated)show();}
function show(){ $('#login').classList.add('hidden');$('#dashboard').classList.remove('hidden');refresh();}
async function refresh(){
 const [b,s,settings]=await Promise.all([api('/api/admin/bookings'),api('/api/admin/services'),api('/api/admin/settings')]);
 $('#settingsForm').querySelectorAll('[name]').forEach(x=>x.value=settings[x.name]||'');
 $('#bookings').innerHTML=`<table><thead><tr><th>Дата</th><th>Время</th><th>Клиент</th><th>Телефон</th><th>Услуга</th><th>Статус</th></tr></thead><tbody>${b.map(x=>`<tr><td>${esc(x.booking_date)}</td><td>${esc(x.booking_time)}</td><td>${esc(x.customer_name)}<br>${esc(x.vehicle)}</td><td>${esc(x.phone)}</td><td>${esc(x.service_name)}</td><td><select data-id="${x.id}" class="statusSelect">${[['new','Новая'],['confirmed','Подтверждена'],['in_progress','В работе'],['completed','Завершена'],['cancelled','Отменена']].map(([v,n])=>`<option value="${v}" ${x.status===v?'selected':''}>${n}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table>`;
 $('#servicesAdmin').innerHTML=`<table><thead><tr><th>Услуга</th><th>Цена</th><th>Мин.</th><th>Активна</th></tr></thead><tbody>${s.map(x=>`<tr><td>${esc(x.name)}</td><td>${x.price} ₽</td><td>${x.duration}</td><td>${x.active?'Да':'Нет'}</td></tr>`).join('')}</tbody></table>`;
 document.querySelectorAll('.statusSelect').forEach(x=>x.addEventListener('change',async()=>{await api('/api/admin/bookings/'+x.dataset.id,{method:'PATCH',body:JSON.stringify({status:x.value})});}));
}
$('#loginForm').addEventListener('submit',async e=>{e.preventDefault();try{await api('/api/admin/login',{method:'POST',body:JSON.stringify({password:new FormData(e.target).get('password')})});show();}catch(err){alert(err.message);}});
$('#settingsForm').addEventListener('submit',async e=>{e.preventDefault();try{await api('/api/admin/settings',{method:'PUT',body:JSON.stringify(Object.fromEntries(new FormData(e.target).entries()))});alert('Настройки сохранены');}catch(err){alert(err.message);}});
$('#serviceForm').addEventListener('submit',async e=>{e.preventDefault();try{await api('/api/admin/services',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(e.target).entries()))});e.target.reset();refresh();}catch(err){alert(err.message);}});
$('#logout').addEventListener('click',async()=>{await api('/api/admin/logout',{method:'POST'});location.reload();});
init().catch(()=>{});
