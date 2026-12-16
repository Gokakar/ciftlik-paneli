// Su içme süresi sapması. Veri litre ölçümü DEĞİLDİR: boyun sensörü (MPU6050) baş açısından
// su başında geçen süreyi ve su başına gidiş sayısını TAHMİN eder. Hayvan yalnızca kendi geçmişiyle karşılaştırılır.
const db = require('../db');
const { measureChanges } = require('./activityAnalysis');
const { addDays } = require('../utils/dates');
const { fail, isEmpty, toNumber } = require('../utils/http');

const BASELINE_DAYS = 14;
const MIN_RECORDS = 3;
const MAX_MINUTES = 300;
const MAX_VISITS = 50;

// Sapma eşiği: hayvanın kendi ortalamasına göre oran (0.35 = %35). .env ile ayarlanabilir.
const envThreshold = Number(process.env.DRINKING_DEVIATION_THRESHOLD);
const DRINKING_DEVIATION_THRESHOLD = envThreshold > 0 && envThreshold < 1 ? envThreshold : 0.35;
// Çok kısa sürelerde birkaç dakikalık fark yüzde olarak büyük görünmesin
const MIN_CHANGE_MINUTES = 5;
// Yemlik süresi aynı yönde en az bu kadar değiştiyse not eklenir (yem ve su başında baş açısı benzerdir)
const FEEDING_SAME_DIRECTION_PERCENT = 15;

const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;
const average = (values) => values.reduce((s, v) => s + v, 0) / values.length;

/** Boş değer null; dolu değer 0–300 dakika olmalı */
function parseDrinkingMinutes(value) {
  if (isEmpty(value)) return null;
  const n = toNumber(value);
  if (!Number.isFinite(n) || n < 0 || n > MAX_MINUTES) fail(400, `drinking_minutes 0–${MAX_MINUTES} dakika arası bir sayı olmalı`);
  return n;
}

/** Boş değer null; dolu değer 0–50 arası tam sayı olmalı */
function parseDrinkingVisits(value) {
  if (isEmpty(value)) return null;
  const n = toNumber(value);
  if (!Number.isInteger(n) || n < 0 || n > MAX_VISITS) fail(400, `drinking_visits 0–${MAX_VISITS} arası bir tam sayı olmalı`);
  return n;
}

/**
 * Su başında geçen sürenin önceki 14 günün ortalamasından (en az 3 ölçüm) sapması.
 * Eşik aşılmadıysa null.
 * @returns {{average: number, current: number, diff_minutes: number, diff_percent: number,
 *            visits_average: number|null, visits_current: number|null, feeding_percent: number|null, with_feeding: boolean}|null}
 */
function findDrinkingDeviation(cowId, date) {
  const row = db
    .prepare('SELECT drinking_minutes, drinking_visits FROM daily_records WHERE cow_id = ? AND record_date = ?')
    .get(cowId, date);
  if (!row || row.drinking_minutes == null) return null;
  const previous = db
    .prepare(
      `SELECT drinking_minutes, drinking_visits FROM daily_records
       WHERE cow_id = ? AND record_date >= ? AND record_date < ? AND drinking_minutes IS NOT NULL`
    )
    .all(cowId, addDays(date, -BASELINE_DAYS), date);
  if (previous.length < MIN_RECORDS) return null;

  const avg = average(previous.map((r) => r.drinking_minutes));
  if (avg <= 0) return null;
  const diff = round(row.drinking_minutes - avg, 6);
  const ratio = round(diff / avg, 8); // sınırlarda ondalık hatası olmasın
  if (Math.abs(diff) < MIN_CHANGE_MINUTES || Math.abs(ratio) < DRINKING_DEVIATION_THRESHOLD) return null;

  const visits = previous.map((r) => r.drinking_visits).filter((v) => v != null);
  const feeding = measureChanges(cowId, date).feeding_hours;
  const feedingPercent = feeding && feeding.percent !== null ? round(feeding.percent, 1) : null;
  return {
    average: round(avg, 1),
    current: row.drinking_minutes,
    diff_minutes: round(diff, 1),
    diff_percent: round(ratio * 100, 1),
    visits_average: visits.length ? round(average(visits), 1) : null,
    visits_current: row.drinking_visits,
    feeding_percent: feedingPercent,
    with_feeding: feedingPercent !== null && feedingPercent * diff > 0 && Math.abs(feedingPercent) >= FEEDING_SAME_DIRECTION_PERCENT,
  };
}

module.exports = {
  DRINKING_DEVIATION_THRESHOLD,
  MAX_MINUTES,
  MAX_VISITS,
  parseDrinkingMinutes,
  parseDrinkingVisits,
  findDrinkingDeviation,
};
