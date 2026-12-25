// Резервная копия базы данных SQLite. Использование: npm run backup
// Файлы: backups/volzhskaya57-YYYYMMDD-HHMMSS.db (WAL-безопасное копирование).
'use strict';
const fs = require('fs');
const path = require('path');
const { db, DATA_DIR } = require('../db/database');

const BACKUP_DIR = path.join(DATA_DIR, 'backups');
fs.mkdirSync(BACKUP_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
const target = path.join(BACKUP_DIR, `volzhskaya57-${stamp}.db`);

(async () => {
  await db.backup(target);
  console.log('Резервная копия создана:', target);
  // храним последние 30 копий
  const files = fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith('.db')).sort();
  while (files.length > 30) {
    const oldest = files.shift();
    fs.unlinkSync(path.join(BACKUP_DIR, oldest));
    console.log('Удалена старая копия:', oldest);
  }
})().catch(e => { console.error('Ошибка бэкапа:', e.message); process.exit(1); });
