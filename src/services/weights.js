// Periyodik kilo kontrolü: inek başına tek plan (sıradaki tarih + isteğe bağlı periyot) ve tartım geçmişi.
const db = require('../db');
const { requireInHerd, isCalf } = require('./animalStatus');
const { lastCalving } = require('./calving');
const { today, isValidDate, requirePastDate, addDays, daysUntil } = require('../utils/dates');
const { fail, isEmpty, toBool, toNumber } = require('../utils/http');

// Önceki tartımdan bu sınırlardan BİRİNİ aşan fark onay ister.
// Geçen süredeki olağan büyüme ve doğumdaki kilo kaybı için sınır genişler (bkz. allowedChange).
const MAX_CHANGE_PERCENT = 15;
const MAX_CHANGE_KG = 50;
const DAILY_GAIN_KG = { calf: 1.2, growing: 1.8, adult: 1 }; // olağan en yüksek günlük artış
const GROWING_AGE_DAYS = 900;
const MAX_GAIN_DAYS = 60; // daha uzun aradan sonra da sınır bundan fazla genişlemez
const CALVING_LOSS_PERCENT = 20;

function getPlan(cowId) {
  return db.prepare('SELECT * FROM weight_plans WHERE cow_id = ?').get(cowId) || null;
}

// En yeni tartım en başta
function getHistory(cowId, limit = 500) {
  return db
    .prepare('SELECT * FROM weight_records WHERE cow_id = ? ORDER BY weighed_date DESC LIMIT ?')
    .all(cowId, limit);
}

function parseWeight(value) {
  const weight = toNumber(value);
  if (!(weight > 0 && weight <= 2000)) fail(400, 'Kilo 0–2000 kg arasında olmalı');
  return weight;
}

/** Önceki tartıma göre onaysız kabul edilen en fazla artış ve azalış (kg) */
function allowedChange(cow, previous, fromDate, date) {
  const base = Math.min(MAX_CHANGE_KG, (previous * MAX_CHANGE_PERCENT) / 100);
  if (!fromDate) return { up: base, down: base };

  const age = isValidDate(cow.birth_date) ? daysUntil(date, cow.birth_date) : null;
  let stage = cow.gender === 'male' || (age !== null && age < GROWING_AGE_DAYS) ? 'growing' : 'adult';
  if (isCalf(cow, date)) stage = 'calf';
  const days = Math.min(Math.max(daysUntil(date, fromDate), 0), MAX_GAIN_DAYS);

  const calving = cow.gender === 'male' ? null : lastCalving(cow.id, date);
  const calved = calving && calving >= fromDate;
  return {
    up: Math.max(base, days * DAILY_GAIN_KG[stage]),
    down: calved ? Math.max(base, (previous * CALVING_LOSS_PERCENT) / 100) : base,
  };
}

/** Yazım hatasına karşı: kilo öncekinden beklenmedik kadar farklıysa ve onay (forceSave) yoksa kaydı durdurur */
function confirmChange(cow, previous, weight, forceSave, { from = null, date = today() } = {}) {
  if (!previous || toBool(forceSave)) return;
  const { up, down } = allowedChange(cow, previous, from, date);
  const diff = Math.round((weight - previous) * 1000) / 1000;
  if (diff <= up && -diff <= down) return;
  fail(409, `Önceki tartımdan (${previous} kg) çok farklı bir değer (${weight} kg) girdiniz. Emin misiniz?`, {
    requiresConfirmation: true,
    previous_weight: previous,
    new_weight: weight,
  });
}

// Karşılaştırılacak tartım: tarihten önceki son kayıt; yoksa aynı günün düzeltilen kaydı
function previousWeight(cowId, date) {
  const row = db
    .prepare(
      `SELECT weight_kg, weighed_date FROM weight_records WHERE cow_id = ? AND weighed_date <= ?
       ORDER BY weighed_date = ?, weighed_date DESC LIMIT 1`
    )
    .get(cowId, date, date);
  return row || null;
}

/**
 * Canlı ağırlık artışı: son iki tartım arası ve tüm kayıtlar boyunca günlük ortalama.
 * En az iki tartım yoksa null.
 */
function getGain(cowId) {
  const list = getHistory(cowId);
  if (list.length < 2) return null;
  const between = (to, from) => {
    const days = daysUntil(to.weighed_date, from.weighed_date);
    const kg = Math.round((to.weight_kg - from.weight_kg) * 10) / 10;
    return { from: from.weighed_date, to: to.weighed_date, days, kg, daily_kg: Math.round((kg / days) * 100) / 100 };
  };
  return { last: between(list[0], list[1]), total: between(list[0], list[list.length - 1]) };
}

const requireCow = (cowId) => requireInHerd(db.prepare('SELECT * FROM cows WHERE id = ?').get(Number(cowId)));

function writePlan(cowId, nextDate, intervalDays) {
  db.prepare(
    `INSERT INTO weight_plans (cow_id, next_date, interval_days) VALUES (?, ?, ?)
     ON CONFLICT(cow_id) DO UPDATE SET
       next_date = excluded.next_date,
       interval_days = excluded.interval_days`
  ).run(cowId, nextDate, intervalDays);
}

/** Plan oluşturur veya değiştirir. cow_id "all" ise tüm sürüye uygulanır. */
function savePlan(body) {
  const nextDate = body.next_date;
  if (!isValidDate(nextDate) || nextDate < today()) fail(400, 'Kontrol tarihi bugün veya ileri bir tarih olmalı');
  const interval = isEmpty(body.interval_days) ? null : Number(body.interval_days);
  if (interval !== null && (!Number.isInteger(interval) || interval < 1 || interval > 730)) {
    fail(400, 'Tekrar süresi 1–730 arası tam gün olmalı');
  }

  const cows = body.cow_id === 'all' ? db.prepare('SELECT id FROM cows WHERE exit_type IS NULL').all() : [requireCow(body.cow_id)];
  if (!cows.length) fail(400, 'Plan yapılacak inek yok');
  db.transaction(() => cows.forEach((c) => writePlan(c.id, nextDate, interval)))();
  return { planned: cows.length };
}

function deletePlan(cowId) {
  const cow = requireCow(cowId);
  db.prepare('DELETE FROM weight_plans WHERE cow_id = ?').run(cow.id);
}

// Hayvan eklenirken girilen kilo ilk tartım olarak saklanır (plana dokunmaz)
function addInitialWeight(cowId, weight, date) {
  db.prepare('INSERT INTO weight_records (cow_id, weighed_date, weight_kg) VALUES (?, ?, ?)').run(cowId, date, weight);
}

/**
 * Tartımı kaydeder ve planı ilerletir.
 * next_date gönderilmezse periyottan hesaplanır; boş gönderilirse plan kapanır.
 * Aynı güne ikinci giriş ilkini düzeltir. Öncekinden çok farklı kilo için forceSave gerekir.
 */
function recordWeight(body) {
  const cow = requireCow(body.cow_id);
  const weight = parseWeight(body.weight_kg);
  const date = requirePastDate(body.weighed_date || today(), 'Tartım tarihi');

  const plan = getPlan(cow.id);
  const interval = plan ? plan.interval_days : null;
  let next = body.next_date;
  if (next === undefined) next = interval ? addDays(date, interval) : null;
  if (isEmpty(next)) next = null;
  else if (!isValidDate(next) || next <= date) fail(400, 'Sonraki kontrol tarihi tartım tarihinden sonra olmalı');

  const previous = previousWeight(cow.id, date);
  if (previous) confirmChange(cow, previous.weight_kg, weight, body.forceSave, { from: previous.weighed_date, date });

  db.transaction(() => {
    db.prepare(
      `INSERT INTO weight_records (cow_id, weighed_date, weight_kg) VALUES (?, ?, ?)
       ON CONFLICT(cow_id, weighed_date) DO UPDATE SET weight_kg = excluded.weight_kg`
    ).run(cow.id, date, weight);

    // Sonradan girilen eski bir tartım, güncel kiloyu (ve yem hesabını) değiştirmesin
    const [latest] = getHistory(cow.id, 1);
    db.prepare('UPDATE cows SET current_weight = ? WHERE id = ?').run(latest.weight_kg, cow.id);

    if (next) writePlan(cow.id, next, interval);
    else deletePlan(cow.id);
  })();

  return { plan: getPlan(cow.id), history: getHistory(cow.id) };
}

module.exports = {
  getPlan,
  getHistory,
  getGain,
  savePlan,
  deletePlan,
  parseWeight,
  confirmChange,
  addInitialWeight,
  recordWeight,
};
