// Sensör (ESP32 / pedometre) aktivite verisi.
// Günlük kaydı günceller veya oluşturur; aynı günün süt ve kilo bilgisine dokunmaz.
const db = require('../db');
const { requireInHerd } = require('./animalStatus');
const { evaluateActivity } = require('./milkAnalysis');
const { today, requirePastDate } = require('../utils/dates');
const { fail, toNumber } = require('../utils/http');

function parseHours(value, label) {
  if (value === undefined || value === null) return null;
  const n = toNumber(value);
  if (!Number.isFinite(n) || n < 0 || n > 24) fail(400, `${label} 0–24 arası bir sayı olmalı`);
  return n;
}

function saveActivity(body) {
  const earTag = String(body.earTag ?? '').trim();
  if (!earTag) fail(400, 'earTag zorunludur');
  const lying = parseHours(body.lying_hours, 'lying_hours');
  const feeding = parseHours(body.feeding_hours, 'feeding_hours');
  if (lying == null && feeding == null) fail(400, 'lying_hours veya feeding_hours gönderilmelidir');

  // Çevrimdışı kalan sensör geçmiş günü gönderebilsin diye tarih opsiyoneldir
  const date = requirePastDate(body.record_date || today(), 'record_date');

  const cow = db.prepare('SELECT * FROM cows WHERE tag_number = ?').get(earTag);
  if (!cow) fail(404, 'Bu küpe numarasına ait inek bulunamadı');
  requireInHerd(cow);

  const find = db.prepare('SELECT * FROM daily_records WHERE cow_id = ? AND record_date = ?');
  const existing = find.get(cow.id, date);
  // Tek değer gönderildiyse diğeri korunur; toplam bir günü aşamaz
  const total = (lying ?? existing?.lying_hours ?? 0) + (feeding ?? existing?.feeding_hours ?? 0);
  if (total > 24) fail(400, 'Yatma ve yemlik süresinin toplamı 24 saati aşamaz');

  db.prepare(
    `INSERT INTO daily_records (cow_id, record_date, lying_hours, feeding_hours)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(cow_id, record_date) DO UPDATE SET
       lying_hours = COALESCE(excluded.lying_hours, lying_hours),
       feeding_hours = COALESCE(excluded.feeding_hours, feeding_hours)`
  ).run(cow.id, date, lying, feeding);

  // Hayvanın kendi ortalamasından belirgin sapma varsa davranış uyarısı
  const alert = evaluateActivity(cow.id, date);
  return { created: !existing, record: find.get(cow.id, date), alert };
}

const MAX_BATCH = 500;

/** Birçok hayvanın verisi tek istekte. Hatalı satır diğerlerini engellemez, sonuçlar gönderilen sırayla döner. */
function saveActivityBatch(records) {
  if (!Array.isArray(records) || !records.length || records.length > MAX_BATCH) {
    fail(400, `records 1–${MAX_BATCH} satırlık bir liste olmalı`);
  }
  return records.map((row) => {
    const body = row ?? {};
    try {
      const { record, alert } = saveActivity(body);
      return { earTag: body.earTag, ok: true, record, alert };
    } catch (err) {
      if (!err.status) throw err;
      return { earTag: body.earTag ?? null, ok: false, error: err.message };
    }
  });
}

module.exports = { saveActivity, saveActivityBatch };
