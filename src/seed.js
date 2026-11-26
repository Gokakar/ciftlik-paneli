// Örnek veri: bir inek + belirgin süt düşüşü içeren 8 günlük kayıt.
// Çalıştırma:  npm run seed
require('dotenv').config();
const db = require('./db');
const { evaluateMilkDrop } = require('./services/milkAnalysis');

const tag = 'TR-0421';
db.prepare('DELETE FROM cows WHERE tag_number = ?').run(tag);

const info = db
  .prepare(
    `INSERT INTO cows (tag_number, name, breed, gender, current_weight, health_status, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
  .run(tag, 'Sarıkız', 'Holstein (Siyah Alaca)', 'disi', 620, 'saglikli', 'Örnek kayıt');
const cowId = info.lastInsertRowid;

db.prepare(
  `INSERT INTO health_events (cow_id, event_date, diagnosis, treatment, is_resolved)
   VALUES (?, date('now','-2 day'), ?, ?, 0)`
).run(cowId, 'Hafif topallık gözlemlendi', 'İzleniyor');

// Son 8 gün: ilk 6 gün stabil (~28 L), son gün belirgin düşüş (18 L)
const milk = [28, 29, 27.5, 28.5, 29, 28, 27.5, 18];
for (let i = 0; i < milk.length; i++) {
  const d = new Date();
  d.setDate(d.getDate() - (milk.length - 1 - i));
  const date = d.toISOString().slice(0, 10);
  db.prepare(
    `INSERT INTO daily_records (cow_id, record_date, milk_liters, weight_kg)
     VALUES (?, ?, ?, 620)`
  ).run(cowId, date, milk[i]);
}

// Son güne göre düşüş değerlendirmesi (uyarı + AI tetikler)
const lastDate = new Date().toISOString().slice(0, 10);
const alert = evaluateMilkDrop(cowId, lastDate);

console.log('✅ Örnek inek eklendi:', tag, '(id ' + cowId + ')');
console.log(alert ? `⚠  Uyarı oluştu: %${alert.drop_percent} düşüş — AI raporu arka planda üretiliyor.` : 'Uyarı oluşmadı.');
console.log('Sunucuyu başlatıp paneli açın:  npm start  →  http://localhost:3000');
process.exit(0);
