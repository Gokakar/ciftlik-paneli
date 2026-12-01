// Yatma ve yemlik süresi sapmaları: hayvan yalnızca KENDİ geçmişiyle karşılaştırılır.
const db = require('../db');
const { addDays } = require('../utils/dates');

const BASELINE_DAYS = 14;
const MIN_RECORDS = 3;
const MAX_CHANGE_PERCENT = 25;
const MAX_CHANGE_HOURS = 2;
const MIN_CHANGE_HOURS = 0.5; // çok kısa sürelerde birkaç dakikalık fark %25'i aşmasın

// Tek başına da önemli sayılan çok büyük sapma
const STRONG_CHANGE_PERCENT = 40;
const STRONG_CHANGE_HOURS = 3;

const METRICS = ['lying_hours', 'feeding_hours'];
const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;

/** Her ölçümün önceki 14 günün ortalamasından farkı (en az 3 ölçüm gerekir): { lying_hours: { average, current, diff, percent } } */
function measureChanges(cowId, date) {
  const current = db
    .prepare('SELECT lying_hours, feeding_hours FROM daily_records WHERE cow_id = ? AND record_date = ?')
    .get(cowId, date);
  if (!current) return {};
  const previous = db
    .prepare(
      `SELECT lying_hours, feeding_hours FROM daily_records
       WHERE cow_id = ? AND record_date >= ? AND record_date < ?`
    )
    .all(cowId, addDays(date, -BASELINE_DAYS), date);

  const changes = {};
  for (const metric of METRICS) {
    const values = previous.map((r) => r[metric]).filter((v) => v != null);
    if (current[metric] == null || values.length < MIN_RECORDS) continue;
    const average = values.reduce((s, v) => s + v, 0) / values.length;
    changes[metric] = {
      average,
      current: current[metric],
      diff: round(current[metric] - average, 6), // sınırlarda ondalık hatası olmasın
      percent: average > 0 ? round(((current[metric] - average) / average) * 100, 6) : null,
    };
  }
  return changes;
}

// Fark saat veya yüzde sınırlarından birini aşıyor mu? factor 0,5 ise sınırların yarısı
const exceeds = (c, hours, percent, factor = 1) =>
  Math.abs(c.diff) > hours * factor || (c.percent !== null && Math.abs(c.percent) > percent * factor);

/**
 * Fark %25'i veya 2 saati aşarsa sapma sayılır.
 * priority "high": iki ölçüm birlikte saptı, önceki gün de aynı yönde sapma başlamıştı (sınırın yarısı) veya
 * fark %40'ı ya da 3 saati aştı. Diğerleri çoğunlukla günlük dalgalanmadır: "watch" (takip).
 * @returns {{metric: string, average: number, current: number, diff_hours: number, diff_percent: number|null, priority: string}[]}
 */
function findDeviations(cowId, date) {
  const changes = measureChanges(cowId, date);
  const large = METRICS.filter((m) => {
    const c = changes[m];
    return c && Math.abs(c.diff) >= MIN_CHANGE_HOURS && exceeds(c, MAX_CHANGE_HOURS, MAX_CHANGE_PERCENT);
  });
  if (!large.length) return [];

  const yesterday = measureChanges(cowId, addDays(date, -1));
  return large.map((metric) => {
    const c = changes[metric];
    const y = yesterday[metric];
    const persisted = y && y.diff * c.diff > 0 && exceeds(y, MAX_CHANGE_HOURS, MAX_CHANGE_PERCENT, 0.5);
    const strong = exceeds(c, STRONG_CHANGE_HOURS, STRONG_CHANGE_PERCENT);
    return {
      metric,
      average: round(c.average, 1),
      current: c.current,
      diff_hours: round(c.diff, 1),
      diff_percent: c.percent === null ? null : round(c.percent, 1),
      priority: large.length > 1 || persisted || strong ? 'high' : 'watch',
    };
  });
}

module.exports = { measureChanges, findDeviations };
