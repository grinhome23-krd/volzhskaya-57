const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const app = express();
const dataDir = path.join(__dirname, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const db = new Database(path.join(dataDir, 'volzhskaya57.db'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT DEFAULT '',
  price INTEGER NOT NULL, duration INTEGER NOT NULL DEFAULT 30, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT, customer_name TEXT NOT NULL, phone TEXT NOT NULL,
  vehicle TEXT DEFAULT '', service_id INTEGER NOT NULL, booking_date TEXT NOT NULL,
  booking_time TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new', comment TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(service_id) REFERENCES services(id)
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);
const count = db.prepare('SELECT COUNT(*) n FROM services').get().n;
if (!count) {
  const insert = db.prepare('INSERT INTO services(name,description,price,duration) VALUES(?,?,?,?)');
  [
    ['Снятие/установка колеса','Одно колесо',250,15],
    ['Балансировка колеса','Одно колесо, без расходников',350,20],
    ['Комплекс R13–R14','4 колеса: демонтаж, монтаж, балансировка',2200,60],
    ['Комплекс R15–R16','4 колеса: демонтаж, монтаж, балансировка',2600,70],
    ['Комплекс R17–R18','4 колеса: демонтаж, монтаж, балансировка',3200,80],
    ['Ремонт прокола','Жгут/ремонт по результату осмотра',500,30]
  ].forEach(x => insert.run(...x));
}
const defaults = { shop_name: 'ВОЛЖСКАЯ 57', address: 'Краснодар, ул. Волжская, 57', phone: '', opening: '09:00', closing: '21:00' };
const putSetting = db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)');
Object.entries(defaults).forEach(([k,v]) => putSetting.run(k,v));

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json());
app.use(express.urlencoded({extended:false}));
app.use(session({
  secret: process.env.SESSION_SECRET || (process.env.NODE_ENV === 'production' ? (() => { throw new Error('SESSION_SECRET обязателен в production'); })() : 'local-development-only-secret-change-me'),
  resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 8*60*60*1000 }
}));
app.use(express.static(path.join(__dirname,'public')));

const getSettings = () => Object.fromEntries(db.prepare('SELECT key,value FROM settings').all().map(x=>[x.key,x.value]));
const isAdmin = (req,res,next) => req.session && req.session.admin ? next() : res.status(401).json({error:'Требуется вход администратора'});
const validDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && s >= new Date().toISOString().slice(0,10);
const validTime = s => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s);

app.get('/api/public', (req,res) => {
  res.json({settings:getSettings(), services:db.prepare('SELECT id,name,description,price,duration FROM services WHERE active=1 ORDER BY price').all()});
});
app.get('/api/slots', (req,res) => {
  const {date,serviceId} = req.query;
  if (!validDate(date)) return res.status(400).json({error:'Некорректная дата'});
  const service = db.prepare('SELECT duration FROM services WHERE id=? AND active=1').get(Number(serviceId));
  if (!service) return res.status(400).json({error:'Услуга не найдена'});
  const settings = getSettings(), start = settings.opening || '09:00', end = settings.closing || '21:00';
  const booked = db.prepare("SELECT booking_time FROM bookings WHERE booking_date=? AND status!='cancelled'").all(date).map(x=>x.booking_time);
  const toMin = t => Number(t.slice(0,2))*60+Number(t.slice(3));
  const slots=[];
  for(let m=toMin(start); m+service.duration<=toMin(end); m+=30){
    const t=String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
    if(!booked.includes(t)) slots.push(t);
  }
  res.json({slots});
});
app.post('/api/bookings', (req,res) => {
  const {customerName,phone,vehicle='',serviceId,date,time,comment=''}=req.body;
  if(!customerName || !phone || !validDate(date) || !validTime(time)) return res.status(400).json({error:'Проверьте имя, телефон, дату и время'});
  const service=db.prepare('SELECT id,duration FROM services WHERE id=? AND active=1').get(Number(serviceId));
  if(!service) return res.status(400).json({error:'Услуга недоступна'});
  const settings=getSettings();
  const mins=t=>Number(t.slice(0,2))*60+Number(t.slice(3));
  if(mins(time)<mins(settings.opening)||mins(time)+service.duration>mins(settings.closing)) return res.status(400).json({error:'Время вне графика работы'});
  const insert=db.transaction(()=>{
    const requestedStart = mins(time), requestedEnd = requestedStart + service.duration;
    const existing = db.prepare("SELECT booking_time, service_id FROM bookings WHERE booking_date=? AND status!='cancelled'").all(date);
    const conflict = existing.some(row => {
      const otherService = db.prepare('SELECT duration FROM services WHERE id=?').get(row.service_id);
      const otherStart = mins(row.booking_time), otherEnd = otherStart + (otherService?.duration || 30);
      return requestedStart < otherEnd && otherStart < requestedEnd;
    });
    if(conflict) throw new Error('Это время пересекается с другой записью. Выберите другое.');
    return db.prepare(`INSERT INTO bookings(customer_name,phone,vehicle,service_id,booking_date,booking_time,comment)
      VALUES(?,?,?,?,?,?,?)`).run(customerName.trim(),phone.trim(),vehicle.trim(),service.id,date,time,comment.trim()).lastInsertRowid;
  });
  try { const id=insert(); res.status(201).json({ok:true,id,message:'Заявка принята. Мы свяжемся с вами для подтверждения.'}); }
  catch(e){res.status(409).json({error:e.message || 'Не удалось создать запись'});}
});
app.post('/api/admin/login',(req,res)=>{
  const password=String(req.body.password||'');
  if(password && process.env.ADMIN_PASSWORD && password===process.env.ADMIN_PASSWORD) {req.session.admin=true; return res.json({ok:true});}
  res.status(401).json({error:'Неверный пароль'});
});
app.post('/api/admin/logout',(req,res)=>{req.session.destroy(()=>res.json({ok:true}));});
app.get('/api/admin/me',(req,res)=>res.json({authenticated:!!(req.session&&req.session.admin)}));
app.get('/api/admin/bookings',isAdmin,(req,res)=>{
  const rows=db.prepare(`SELECT b.*,s.name service_name FROM bookings b JOIN services s ON s.id=b.service_id ORDER BY booking_date DESC,booking_time`).all();
  res.json(rows);
});
app.patch('/api/admin/bookings/:id',isAdmin,(req,res)=>{
  const allowed=['new','confirmed','in_progress','completed','cancelled'];
  if(!allowed.includes(req.body.status)) return res.status(400).json({error:'Некорректный статус'});
  const result=db.prepare('UPDATE bookings SET status=? WHERE id=?').run(req.body.status,Number(req.params.id));
  res.json({ok:result.changes>0});
});
app.get('/api/admin/services',isAdmin,(req,res)=>res.json(db.prepare('SELECT * FROM services ORDER BY id').all()));
app.post('/api/admin/services',isAdmin,(req,res)=>{
  const {name,description='',price,duration=30}=req.body;
  if(!name || !Number.isFinite(Number(price)) || Number(price)<0 || !Number.isInteger(Number(duration)) || Number(duration)<5 || Number(duration)>600) return res.status(400).json({error:'Проверьте название и цену'});
  const r=db.prepare('INSERT INTO services(name,description,price,duration) VALUES(?,?,?,?)').run(name,description,Number(price),Number(duration));
  res.json({id:r.lastInsertRowid});
});
app.patch('/api/admin/services/:id',isAdmin,(req,res)=>{
  const {name,description='',price,duration=30,active=1}=req.body;
  db.prepare('UPDATE services SET name=?,description=?,price=?,duration=?,active=? WHERE id=?')
    .run(name,description,Number(price),Number(duration),active?1:0,Number(req.params.id));
  res.json({ok:true});
});
app.get('/api/admin/settings',isAdmin,(req,res)=>res.json(getSettings()));
app.put('/api/admin/settings',isAdmin,(req,res)=>{
  const allowed=['shop_name','address','phone','opening','closing'];
  const stmt=db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  for(const k of allowed) if(req.body[k]!==undefined) stmt.run(k,String(req.body[k]));
  res.json({ok:true,settings:getSettings()});
});
app.get('/api/health',(req,res)=>res.json({ok:true,service:'volzhskaya-57'}));

const port=Number(process.env.PORT)||3000;
app.listen(port,'0.0.0.0',()=>console.log(`ВОЛЖСКАЯ 57 запущен на порту ${port}`));
