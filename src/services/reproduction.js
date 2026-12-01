// Üreme takibi: tohumlama kayıtları, gebelik durumu ve çiftlik geneli gebelik oranı.
const db = require('../db');
const { isCalf } = require('./animalStatus');
const { today, isValidDate, requirePastDate, addDays, daysUntil } = require('../utils/dates');
const { fail } = require('../utils/http');

const GESTATION_DAYS = 280;
const RECENT_CALVING_DAYS = 60; // daha eski doğum kaydı ineğin bugünkü durumunu değiştirmez

const getRecord = (id) => db.prepare('SELECT * FROM reproduction_records WHERE id = ?').get(id);

function listForCow(cowId) {
  return db
    .prepare('SELECT * FROM reproduction_records WHERE cow_id = ? ORDER BY insemination_date DESC')
    .all(cowId);
}

// Devam eden gebelik: gebe işaretli ve doğumu henüz girilmemiş kayıt
function getActivePregnancy(cowId) {
  return db
    .prepare(
      `SELECT * FROM reproduction_records
       WHERE cow_id = ? AND is_pregnant = 1 AND actual_calving_date IS NULL
       ORDER BY insemination_date DESC LIMIT 1`
    )
    .get(cowId);
}

/** İneğin güncel durumu: gebe | bekliyor (sonuç belli değil) | bos | kayit_yok */
function getStatus(cowId) {
  const active = getActivePregnancy(cowId);
  if (active) {
    return {
      status: 'gebe',
      insemination_date: active.insemination_date,
      expected_calving_date: active.expected_calving_date,
      days_to_calving: daysUntil(active.expected_calving_date),
    };
  }
  const [last] = listForCow(cowId);
  if (!last) return { status: 'kayit_yok' };
  return {
    status: last.is_pregnant == null ? 'bekliyor' : 'bos',
    insemination_date: last.insemination_date,
  };
}

// null = sonuç bekleniyor, 0 = gebe değil, 1 = gebe
function parsePregnant(v) {
  if (v === undefined || v === null || v === '') return null;
  if (v === true || v === 1 || v === '1') return 1;
  if (v === false || v === 0 || v === '0') return 0;
  return fail(400, 'Gebelik durumu geçersiz');
}

// Önceki tohumlamadan devam eder; önceki tohumlama doğumla sonuçlandıysa 1'den başlar
function nextAttempt(cowId, date) {
  const prev = db
    .prepare(
      `SELECT attempt_number, actual_calving_date FROM reproduction_records
       WHERE cow_id = ? AND insemination_date < ?
       ORDER BY insemination_date DESC LIMIT 1`
    )
    .get(cowId, date);
  return !prev || prev.actual_calving_date ? 1 : prev.attempt_number + 1;
}

function createInsemination(body) {
  const cow = db.prepare('SELECT * FROM cows WHERE id = ?').get(Number(body.cow_id));
  if (!cow) fail(404, 'İnek bulunamadı');
  if (cow.gender === 'male') fail(400, 'Erkek hayvana tohumlama kaydı eklenemez');

  const date = requirePastDate(body.insemination_date, 'Tohumlama tarihi');
  if (isCalf(cow)) fail(400, 'Buzağı dönemindeki hayvana tohumlama kaydı eklenemez');
  if (isCalf(cow, date)) fail(400, 'Hayvan bu tohumlama tarihinde henüz buzağı dönemindeydi');

  const pregnant = parsePregnant(body.is_pregnant);
  const active = getActivePregnancy(cow.id);
  if (active && (pregnant === 1 || date >= active.insemination_date)) {
    fail(409, 'Bu inek zaten gebe görünüyor. Önce doğumu kaydedin veya gebelik sonucunu düzeltin');
  }
  if (listForCow(cow.id).some((r) => r.insemination_date === date)) {
    fail(409, 'Bu inek için aynı tarihte tohumlama kaydı zaten var');
  }

  const custom = body.attempt_number;
  const isAuto = custom === undefined || custom === null || custom === '';
  const attempt = isAuto ? nextAttempt(cow.id, date) : Number(custom);
  if (!Number.isInteger(attempt) || attempt < 1) {
    fail(400, 'Tohumlama sayısı 1 veya daha büyük tam sayı olmalı');
  }

  const info = db
    .prepare(
      `INSERT INTO reproduction_records
         (cow_id, insemination_date, attempt_number, is_pregnant, expected_calving_date)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(cow.id, date, attempt, pregnant, addDays(date, GESTATION_DAYS));
  return getRecord(info.lastInsertRowid);
}

// Gebelik muayenesi sonucunu işler
function setPregnancyResult(id, value) {
  const rec = getRecord(id);
  if (!rec) fail(404, 'Tohumlama kaydı bulunamadı');
  if (rec.actual_calving_date) fail(409, 'Doğumu girilmiş kaydın gebelik sonucu değiştirilemez');
  const pregnant = parsePregnant(value);
  const active = getActivePregnancy(rec.cow_id);
  if (pregnant === 1 && active && active.id !== rec.id) {
    fail(409, 'Bu ineğin devam eden başka bir gebelik kaydı var');
  }
  db.prepare('UPDATE reproduction_records SET is_pregnant = ? WHERE id = ?').run(pregnant, rec.id);
  return getRecord(rec.id);
}

// Doğumu işler; bu gebeliğe ait uyarılar kapanır ve yeni doğuran inek sağmal olur
function recordCalving(id, date) {
  const rec = getRecord(id);
  if (!rec) fail(404, 'Tohumlama kaydı bulunamadı');
  if (rec.is_pregnant !== 1) fail(409, 'Doğum yalnızca gebe kaydına girilebilir');
  if (rec.actual_calving_date) fail(409, 'Bu kaydın doğumu zaten girilmiş');
  if (!isValidDate(date) || date > today() || date <= rec.insemination_date) {
    fail(400, 'Doğum tarihi tohumlamadan sonra ve en geç bugün olmalı');
  }
  db.transaction(() => {
    db.prepare('UPDATE reproduction_records SET actual_calving_date = ? WHERE id = ?').run(date, rec.id);
    if (daysUntil(today(), date) <= RECENT_CALVING_DAYS) {
      db.prepare("UPDATE cows SET status = 'lactating' WHERE id = ?").run(rec.cow_id);
    }
  })();
  return getRecord(rec.id);
}

/** Gebelik oranı = gebe kalınan / toplam tohumlama denemesi (sonucu beklenenler paydaya dahildir) */
function getStats() {
  const s = db
    .prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(is_pregnant = 1), 0) AS pregnant,
              COALESCE(SUM(is_pregnant = 0), 0) AS not_pregnant,
              COALESCE(SUM(is_pregnant IS NULL), 0) AS pending
       FROM reproduction_records`
    )
    .get();
  return {
    total_inseminations: s.total,
    pregnant: s.pregnant,
    not_pregnant: s.not_pregnant,
    pending: s.pending,
    pregnancy_rate: s.total ? Math.round((s.pregnant / s.total) * 1000) / 10 : null,
  };
}

module.exports = {
  listForCow,
  getStatus,
  createInsemination,
  setPregnancyResult,
  recordCalving,
  getStats,
};
