// Yatma ve yemlik süresi sapmaları: hayvan yalnızca KENDİ geçmişiyle karşılaştırılır.
const db = require('../db');
const { addDays } = require('../utils/dates');

const BASELINE_DAYS = 14;
const MIN_RECORDS = 3;
const MAX_CHANGE_PERCENT = 25;
const MAX_CHANGE_HOURS = 2;
const MIN_CHANGE_HOURS = 0.5; // çok kısa sürelerde birkaç dakikalık fark %25'i aşmasın

const METRICS = ['lying_hours', 'feeding_hours'];
const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;

/**
 * Verilen günün değerlerini önceki 14 günün ortalamasıyla karşılaştırır (en az 3 ölçüm gerekir).
 * Fark %25'i veya 2 saati aşarsa sapma sayılır.
 * @returns {{metric: string, average: number, current: number, diff_hours: number, diff_percent: number|null}[]}
 */
function findDeviations(cowId, date) {
  const current = db
    .prepare('SELECT lying_hours, feeding_hours FROM daily_records WHERE cow_id = ? AND record_date = ?')
    .get(cowId, date);
  if (!current) return [];
  const previous = db
    .prepare(
      `SELECT lying_hours, feeding_hours FROM daily_records
       WHERE cow_id = ? AND record_date >= ? AND record_date < ?`
    )
    .all(cowId, addDays(date, -BASELINE_DAYS), date);

  const found = [];
  for (const metric of METRICS) {
    const values = previous.map((r) => r[metric]).filter((v) => v != null);
    if (current[metric] == null || values.length < MIN_RECORDS) continue;
    const average = values.reduce((s, v) => s + v, 0) / values.length;
    const diff = round(current[metric] - average, 6); // 2 saatlik sınırda ondalık hatası olmasın
    const percent = average > 0 ? round((diff / average) * 100, 6) : null;
    const size = Math.abs(diff);
    const isLarge = size > MAX_CHANGE_HOURS || (percent !== null && Math.abs(percent) > MAX_CHANGE_PERCENT);
    if (size < MIN_CHANGE_HOURS || !isLarge) continue;
    found.push({
      metric,
      average: round(average, 1),
      current: current[metric],
      diff_hours: round(diff, 1),
      diff_percent: percent === null ? null : round(percent, 1),
    });
  }
  return found;
}

module.exports = { findDeviations };
