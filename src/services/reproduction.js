// Üreme takibi: tohumlama kayıtları, gebelik durumu ve çiftlik geneli gebelik oranı.
const db = require('../db');
const { gestationDays } = require('../breeds');
const { createAnimal } = require('./animals');
const { isCalf, currentStatus, requireInHerd } = require('./animalStatus');
const { SAME_CALVING_DAYS, lastCalving, registerCalving, updateStatusAfterCalving } = require('./calving');
const { getAnimal, parseParent, checkSire, confirmInbreeding } = require('./pedigree');
const { today, isValidDate, requirePastDate, addDays, daysUntil } = require('../utils/dates');
const { fail, toBool } = require('../utils/http');

const MAX_CALVES = 4;

// Olası kızgınlık için en az: düvenin yaşı, doğumdan ve son tohumlamadan sonra geçen gün
const HEAT_MIN_AGE_DAYS = 300;
const HEAT_AFTER_CALVING_DAYS = 20;
const HEAT_AFTER_INSEMINATION_DAYS = 17;

const getRecord = (id) => db.prepare('SELECT * FROM reproduction_records WHERE id = ?').get(id);

function listForCow(cowId) {
  return db
    .prepare(
      `SELECT r.*, s.tag_number AS sire_tag, s.name AS sire_animal_name, COALESCE(s.tag_number, r.sire_name) AS sire_code
       FROM reproduction_records r LEFT JOIN cows s ON s.id = r.sire_id
       WHERE r.cow_id = ? ORDER BY r.insemination_date DESC`
    )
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
  const cow = requireInHerd(getAnimal(Number(body.cow_id)));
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
  const sire = parseParent(body, 'sire');
  checkSire(sire.sire_id, date);
  // Boğa ineğin babası, dedesi, yavrusu veya kardeşiyse kullanıcı onaylamadan kaydedilmez (forceSave: true)
  const inbreeding = confirmInbreeding(cow, sire, toBool(body.forceSave));

  const info = db
    .prepare(
      `INSERT INTO reproduction_records
         (cow_id, insemination_date, attempt_number, is_pregnant, expected_calving_date, sire_id, sire_name)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(cow.id, date, attempt, pregnant, addDays(date, gestationDays(cow.breed)), sire.sire_id, sire.sire_name);
  return { ...getRecord(info.lastInsertRowid), inbreeding_relations: inbreeding };
}

// Gebelik muayenesi sonucunu işler
function setPregnancyResult(id, value) {
  const rec = getRecord(id);
  if (!rec) fail(404, 'Tohumlama kaydı bulunamadı');
  requireInHerd(getAnimal(rec.cow_id));
  if (rec.actual_calving_date) fail(409, 'Doğumu girilmiş kaydın gebelik sonucu değiştirilemez');
  const pregnant = parsePregnant(value);
  const active = getActivePregnancy(rec.cow_id);
  if (pregnant === 1 && active && active.id !== rec.id) {
    fail(409, 'Bu ineğin devam eden başka bir gebelik kaydı var');
  }
  db.prepare('UPDATE reproduction_records SET is_pregnant = ? WHERE id = ?').run(pregnant, rec.id);
  return getRecord(rec.id);
}

/**
 * Doğumu işler; bu gebeliğe ait uyarılar kapanır ve yeni doğuran inek sağmal olur.
 * body.calves (isteğe bağlı): canlı buzağılar. Annesi bu inek, babası tohumlamadaki boğa olarak eklenir.
 * body.sire_id / sire_name gönderilirse tohumlamadaki boğa da düzeltilir.
 * Bir buzağı eklenemezse doğum da kaydedilmez.
 */
function recordCalving(id, body) {
  const date = body.actual_calving_date;
  const rec = getRecord(id);
  if (!rec) fail(404, 'Tohumlama kaydı bulunamadı');
  requireInHerd(getAnimal(rec.cow_id));
  if (rec.is_pregnant !== 1) fail(409, 'Doğum yalnızca gebe kaydına girilebilir');
  if (rec.actual_calving_date) fail(409, 'Bu kaydın doğumu zaten girilmiş');
  if (!isValidDate(date) || date > today() || date <= rec.insemination_date) {
    fail(400, 'Doğum tarihi tohumlamadan sonra ve en geç bugün olmalı');
  }
  const calves = parseCalves(body);
  const sire = parseParent(body, 'sire', rec);
  checkSire(sire.sire_id, rec.insemination_date);

  const added = db.transaction(() => {
    db.prepare('UPDATE reproduction_records SET actual_calving_date = ?, sire_id = ?, sire_name = ? WHERE id = ?')
      .run(date, sire.sire_id, sire.sire_name, rec.id);
    registerCalving(rec.cow_id, date);
    updateStatusAfterCalving(rec.cow_id, date);
    return calves.map((calf, i) => addCalf(calf ?? {}, i, { ...rec, ...sire }, date));
  })();
  return { ...getRecord(rec.id), calves: added };
}

function parseCalves(body) {
  const calves = body.calves ?? [];
  if (!Array.isArray(calves) || calves.length > MAX_CALVES) fail(400, `Bir doğumda en fazla ${MAX_CALVES} buzağı eklenebilir`);
  return calves;
}

/**
 * "Doğum Gerçekleşti": devam eden gebelik kaydı varsa doğum o kayda girilir (recordCalving).
 * Yoksa (ör. tohumlaması sisteme girilmemiş kurudaki inek) doğum yalnızca ineğe işlenir.
 * Her iki yolda laktasyon sayısı 1 artar, son doğum tarihi güncellenir ve son 60 gündeki doğumda inek sağmal olur.
 * body: { calving_date, calves?, sire_id?, sire_name? }
 */
function recordCalvingForCow(cowId, body) {
  const cow = requireInHerd(getAnimal(Number(cowId)));
  if (cow.gender === 'male') fail(400, 'Erkek hayvana doğum kaydı girilemez');
  const date = body.calving_date ?? body.actual_calving_date;
  const active = getActivePregnancy(cow.id);
  if (active) {
    const record = recordCalving(active.id, { ...body, actual_calving_date: date });
    return { record, calves: record.calves };
  }

  requirePastDate(date, 'Doğum tarihi');
  if (isCalf(cow, date)) fail(400, 'Hayvan bu doğum tarihinde henüz buzağı dönemindeydi');
  const previous = lastCalving(cow.id);
  if (previous && Math.abs(daysUntil(date, previous)) < SAME_CALVING_DAYS) {
    fail(409, `Bu ineğin ${previous} tarihinde doğumu kayıtlı. İkiz buzağıyı Soy Ağacı bölümünden ekleyin`);
  }
  const calves = parseCalves(body);
  const sire = parseParent(body, 'sire');
  checkSire(sire.sire_id, addDays(date, -gestationDays(cow.breed)));

  const added = db.transaction(() => {
    registerCalving(cow.id, date);
    updateStatusAfterCalving(cow.id, date);
    return calves.map((calf, i) => addCalf(calf ?? {}, i, { cow_id: cow.id, ...sire }, date));
  })();
  return { record: null, calves: added };
}

function addCalf({ tag_number, name, gender, breed, current_weight }, index, rec, date) {
  const family = { mother_id: rec.cow_id, father_id: rec.sire_id, father_name: rec.sire_name };
  try {
    return createAnimal({ tag_number, name, gender, breed, current_weight, birth_date: date, ...family }, date);
  } catch (err) {
    if (!err.status) throw err;
    return fail(err.status, `${index + 1}. buzağı: ${err.message}`);
  }
}

/**
 * Doğumu girilmemiş kayıtların beklenen doğum tarihini ırka göre yeniler.
 * Irk değişince o inek için, sunucu açılırken de bütün inekler için çalışır.
 */
function refreshDueDates(cowId = null) {
  const records = db
    .prepare(
      `SELECT r.id, r.insemination_date, r.expected_calving_date AS due, c.breed
       FROM reproduction_records r JOIN cows c ON c.id = r.cow_id
       WHERE r.actual_calving_date IS NULL AND (@cowId IS NULL OR r.cow_id = @cowId)`
    )
    .all({ cowId });
  const update = db.prepare('UPDATE reproduction_records SET expected_calving_date = ? WHERE id = ?');
  db.transaction(() => {
    for (const r of records) {
      const due = addDays(r.insemination_date, gestationDays(r.breed));
      if (due !== r.due) update.run(due, r.id);
    }
  })();
}

/** Devam eden gebelik verilen günde kaçıncı günde? Gebe değilse null */
function pregnancyDays(cowId, on) {
  const active = getActivePregnancy(cowId);
  return active && active.insemination_date <= on ? daysUntil(on, active.insemination_date) : null;
}

/** Hayvan verilen günde kızgınlık gösterebilir mi? (sağlıklı, boş olabilir, yaşı ve doğumdan geçen süre uygun) */
function canBeInHeat(cow, date) {
  if (cow.gender !== 'female' || cow.health_status !== 'saglikli' || isCalf(cow, date)) return false;
  if (currentStatus(cow) === 'dry' || getActivePregnancy(cow.id)) return false;
  if (isValidDate(cow.birth_date) && daysUntil(date, cow.birth_date) < HEAT_MIN_AGE_DAYS) return false;
  const calving = lastCalving(cow.id, date);
  if (calving && daysUntil(date, calving) < HEAT_AFTER_CALVING_DAYS) return false;
  const service = listForCow(cow.id).find((r) => r.insemination_date <= date);
  return !service || daysUntil(date, service.insemination_date) >= HEAT_AFTER_INSEMINATION_DAYS;
}

/**
 * Gebelik oranı = gebe kalınan / toplam tohumlama denemesi.
 * Sonucu beklenenler ve sürüden ayrılan hayvanların tohumlamaları da dahildir.
 */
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
  recordCalvingForCow,
  refreshDueDates,
  pregnancyDays,
  canBeInHeat,
  getStats,
};
