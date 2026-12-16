// Sensör (ESP32 / pedometre / boyun sensörü) aktivite verisi.
// drinking_minutes / drinking_visits boyun sensörünün TAHMİNİDİR (su başında geçen süre ve gidiş sayısı, litre değil).
// Günlük kaydı günceller veya oluşturur; aynı günün süt ve kilo bilgisine dokunmaz.
const db = require('../db');
const { requireInHerd } = require('./animalStatus');
const { evaluateActivity, evaluateDrinking } = require('./milkAnalysis');
const { parseDrinkingMinutes, parseDrinkingVisits } = require('./drinkingAnalysis');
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
  const drinking = parseDrinkingMinutes(body.drinking_minutes);
  const visits = parseDrinkingVisits(body.drinking_visits);
  if (lying == null && feeding == null && drinking == null && visits == null) {
    fail(400, 'lying_hours, feeding_hours, drinking_minutes veya drinking_visits gönderilmelidir');
  }

  // Çevrimdışı kalan sensör geçmiş günü gönderebilsin diye tarih opsiyoneldir
  const date = requirePastDate(body.record_date || today(), 'record_date');

  const cow = db.prepare('SELECT * FROM cows WHERE tag_number = ?').get(earTag);
  if (!cow) fail(404, 'Bu küpe numarasına ait inek bulunamadı');
  requireInHerd(cow);

  const find = db.prepare('SELECT * FROM daily_records WHERE cow_id = ? AND record_date = ?');
  const existing = find.get(cow.id, date);
  // Tek değer gönderildiyse diğerleri korunur; toplam bir günü aşamaz
  const total = (lying ?? existing?.lying_hours ?? 0) + (feeding ?? existing?.feeding_hours ?? 0)
    + (drinking ?? existing?.drinking_minutes ?? 0) / 60;
  if (total > 24 + 1e-9) fail(400, 'Yatma, yemlik ve su başında geçen sürenin toplamı 24 saati aşamaz');

  db.prepare(
    `INSERT INTO daily_records (cow_id, record_date, lying_hours, feeding_hours, drinking_minutes, drinking_visits)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(cow_id, record_date) DO UPDATE SET
       lying_hours = COALESCE(excluded.lying_hours, lying_hours),
       feeding_hours = COALESCE(excluded.feeding_hours, feeding_hours),
       drinking_minutes = COALESCE(excluded.drinking_minutes, drinking_minutes),
       drinking_visits = COALESCE(excluded.drinking_visits, drinking_visits)`
  ).run(cow.id, date, lying, feeding, drinking, visits);

  // Hayvanın kendi ortalamasından belirgin sapma varsa davranış ve su içme uyarısı.
  // Yemlik süresi değiştiyse su uyarısının notu da değişebilir; bu yüzden her ölçümde ikisi de denetlenir.
  const alert = evaluateActivity(cow.id, date);
  const drinkingAlert = evaluateDrinking(cow.id, date);
  return { created: !existing, record: find.get(cow.id, date), alert, drinking_alert: drinkingAlert };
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
      const { record, alert, drinking_alert: drinkingAlert } = saveActivity(body);
      return { earTag: body.earTag, ok: true, record, alert, drinking_alert: drinkingAlert };
    } catch (err) {
      if (!err.status) throw err;
      return { earTag: body.earTag ?? null, ok: false, error: err.message };
    }
  });
}

module.exports = { saveActivity, saveActivityBatch };
