// Erkek hayvanlarda et/yağ ölçümleri.
// Oran kilodan veya ırktan TAHMİN EDİLMEZ; yalnızca girilen ölçüm/değerlendirme kullanılır.
const db = require('../db');
const { today, requirePastDate } = require('../utils/dates');
const { fail, toNumber } = require('../utils/http');

const METHODS = ['ultrason', 'karkas', 'uzman'];
const round1 = (n) => Math.round(n * 10) / 10;

// En yeni ölçüm en başta. meat_fat_ratio: 1 birim yağa düşen et
function listForCow(cowId) {
  return db
    .prepare('SELECT * FROM body_compositions WHERE cow_id = ? ORDER BY measured_date DESC LIMIT 20')
    .all(cowId)
    .map((r) => ({
      ...r,
      other_percent: round1(100 - r.meat_percent - r.fat_percent),
      meat_fat_ratio: round1(r.meat_percent / r.fat_percent),
    }));
}

function parsePercent(value, label) {
  const n = toNumber(value);
  if (!Number.isFinite(n) || n <= 0 || n >= 100) fail(400, `${label} oranı 0 ile 100 arasında olmalı`);
  return n;
}

// Aynı güne ikinci giriş ilkini düzeltir.
// Sürüden ayrılan hayvana da girilebilir: karkas ölçümü kesimden sonra yapılır.
function saveMeasurement(body) {
  const cow = db.prepare('SELECT id, gender FROM cows WHERE id = ?').get(Number(body.cow_id));
  if (!cow) fail(404, 'Hayvan bulunamadı');
  if (cow.gender !== 'male') fail(400, 'Et/yağ ölçümü yalnızca erkek hayvanlar için girilir');

  const meat = parsePercent(body.meat_percent, 'Et');
  const fat = parsePercent(body.fat_percent, 'Yağ');
  if (meat + fat > 100) fail(400, 'Et ve yağ oranının toplamı %100 değerini aşamaz');
  if (!METHODS.includes(body.method)) fail(400, 'Ölçüm yöntemi seçilmelidir');
  const date = requirePastDate(body.measured_date || today(), 'Ölçüm tarihi');

  db.prepare(
    `INSERT INTO body_compositions (cow_id, measured_date, meat_percent, fat_percent, method)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(cow_id, measured_date) DO UPDATE SET
       meat_percent = excluded.meat_percent,
       fat_percent = excluded.fat_percent,
       method = excluded.method`
  ).run(cow.id, date, meat, fat, body.method);
  return listForCow(cow.id);
}

module.exports = { listForCow, saveMeasurement };
