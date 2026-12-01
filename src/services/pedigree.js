// Soy ağacı: anne-baba bilgisinin doğrulanması, atalar ve yavrular.
// Anne/baba ya sistemdeki bir hayvandır (*_id) ya da yalnızca adı yazılır (*_name, ör. sperma kodu).
const db = require('../db');
const { isCalf, withStatus } = require('./animalStatus');
const { daysUntil, isValidDate } = require('../utils/dates');
const { fail, isEmpty, toNumber } = require('../utils/http');

const MIN_PARENT_AGE_DAYS = 365; // yavrusu doğduğunda anne/baba en az bu yaşta olmalı (yazım hatasına karşı)
const MAX_NAME_LENGTH = 100;
const LABELS = { mother: 'Anne', father: 'Baba', sire: 'Boğa' };

const getAnimal = (id) => db.prepare('SELECT * FROM cows WHERE id = ?').get(id);
const tagOf = (a) => a.tag_number + (a.name ? ` (${a.name})` : '');

/**
 * Formdan gelen anne, baba veya boğa bilgisi (key: mother | father | sire).
 * Alanlar gönderilmezse kayıtlı değer korunur, boş gönderilirse temizlenir.
 */
function parseParent(body, key, current = {}) {
  const [idKey, nameKey] = [`${key}_id`, `${key}_name`];
  if (body[idKey] === undefined && body[nameKey] === undefined) {
    return { [idKey]: current[idKey] ?? null, [nameKey]: current[nameKey] ?? null };
  }
  if (!isEmpty(body[idKey])) {
    const animal = getAnimal(toNumber(body[idKey]));
    if (!animal) fail(404, `${LABELS[key]} olarak seçilen hayvan bulunamadı`);
    return { [idKey]: animal.id, [nameKey]: null };
  }
  const name = isEmpty(body[nameKey]) ? '' : String(body[nameKey]).trim();
  if (name.length > MAX_NAME_LENGTH) fail(400, `${LABELS[key]} adı en fazla ${MAX_NAME_LENGTH} karakter olabilir`);
  return { [idKey]: null, [nameKey]: name || null };
}

function checkAges(parent, child) {
  if (!isValidDate(parent.birth_date) || !isValidDate(child.birth_date)) return;
  if (daysUntil(child.birth_date, parent.birth_date) < MIN_PARENT_AGE_DAYS) {
    fail(400, `${tagOf(parent)}, yavrusu ${tagOf(child)} doğduğunda en az 1 yaşında olmalı. Doğum tarihlerini kontrol edin`);
  }
}

// Verilen hayvanın ataları arasında ancestorId var mı?
const hasAncestor = (animalId, ancestorId) =>
  !!db
    .prepare(
      `WITH RECURSIVE up(id) AS (
         SELECT ?
         UNION
         SELECT p.id FROM up JOIN cows c ON c.id = up.id JOIN cows p ON p.id IN (c.mother_id, c.father_id)
       )
       SELECT 1 FROM up WHERE id = ?`
    )
    .get(animalId, ancestorId);

const getOffspring = (id) =>
  db
    .prepare(
      `SELECT * FROM cows WHERE mother_id = ? OR father_id = ?
       ORDER BY birth_date IS NULL, birth_date DESC, id DESC`
    )
    .all(id, id);

/** Kaydedilecek hayvanın anne-babası ve (varsa) yavrularıyla tutarlılığını denetler */
function checkFamily(animal) {
  for (const [key, gender, text] of [['mother', 'female', 'dişi'], ['father', 'male', 'erkek']]) {
    const parent = animal[`${key}_id`] && getAnimal(animal[`${key}_id`]);
    if (!parent) continue;
    if (parent.id === animal.id) fail(400, 'Hayvan kendi annesi veya babası olamaz');
    if (parent.gender !== gender) fail(400, `${LABELS[key]} olarak seçilen ${tagOf(parent)} ${text} olmalı`);
    if (animal.id && hasAncestor(parent.id, animal.id)) {
      fail(400, `${tagOf(parent)} bu hayvanın soyundan geldiği için ${LABELS[key].toLocaleLowerCase('tr')} olarak seçilemez`);
    }
    checkAges(parent, animal);
    // Baba denetlenmez: ayrılan boğanın yavrusu veya dondurulmuş sperması olabilir
    if (key === 'mother' && parent.exit_date && animal.birth_date > parent.exit_date) {
      fail(400, `${tagOf(parent)} ${parent.exit_date} tarihinde sürüden ayrılmış, bu tarihten sonra doğan hayvanın annesi olarak seçilemez`);
    }
  }
  if (!animal.id) return;

  for (const child of getOffspring(animal.id)) {
    const isMother = child.mother_id === animal.id;
    if (animal.gender !== (isMother ? 'female' : 'male')) {
      fail(409, `Bu hayvan ${tagOf(child)} için ${isMother ? 'anne' : 'baba'} olarak kayıtlı, cinsiyeti değiştirilemez`);
    }
    checkAges(animal, child);
  }
  if (animal.gender !== 'male' && db.prepare('SELECT 1 FROM reproduction_records WHERE sire_id = ?').get(animal.id)) {
    fail(409, 'Bu hayvan tohumlama kaydında boğa olarak seçilmiş, cinsiyeti değiştirilemez');
  }
}

/** Tohumlamada seçilen boğa erkek ve o tarihte yetişkin olmalı */
function checkSire(sireId, date) {
  if (!sireId) return;
  const sire = getAnimal(sireId);
  if (sire.gender !== 'male') fail(400, `Boğa olarak seçilen ${tagOf(sire)} erkek olmalı`);
  if (isCalf(sire, date)) fail(400, `${tagOf(sire)} tohumlama tarihinde buzağı dönemindeydi, boğa olarak seçilemez`);
}

// ---- Görünüm ----
const summary = (a) => {
  const { id, tag_number, name, gender, breed, birth_date, status, exit_type, exit_date } = withStatus(a);
  return { id, tag_number, name, gender, breed, birth_date, status, exit_type, exit_date };
};

// Sistemdeki hayvan, yalnızca adı bilinen hayvan ({ external: true }) veya null
function parentNode(row, key, depth = 0) {
  const id = row[`${key}_id`];
  if (!id) return row[`${key}_name`] ? { external: true, name: row[`${key}_name`] } : null;
  return treeNode(getAnimal(id), depth);
}

const treeNode = (a, depth) => ({
  ...summary(a),
  ...(depth > 0 ? { mother: parentNode(a, 'mother', depth - 1), father: parentNode(a, 'father', depth - 1) } : {}),
});

// Doğum kayıtları ve o gün doğan kayıtlı yavru sayısı (eksik yavru kaydı görülebilsin)
function getCalvings(id, offspring) {
  return db
    .prepare(
      `SELECT * FROM reproduction_records WHERE cow_id = ? AND actual_calving_date IS NOT NULL
       ORDER BY actual_calving_date DESC`
    )
    .all(id)
    .map((r) => ({
      id: r.id,
      date: r.actual_calving_date,
      sire: parentNode(r, 'sire'),
      calves: offspring.filter((c) => c.mother_id === id && c.birth_date === r.actual_calving_date).length,
    }));
}

/** Büyükanne ve büyükbabaya kadar atalar, bütün yavrular ve yavru sayıları */
function getFamily(id) {
  const animal = getAnimal(id);
  if (!animal) fail(404, 'Hayvan bulunamadı');
  const offspring = getOffspring(animal.id);
  const count = (test) => offspring.filter(test).length;
  return {
    animal: treeNode(animal, 2),
    offspring: offspring.map((c) => ({
      ...summary(c),
      other_parent: parentNode(c, c.mother_id === animal.id ? 'father' : 'mother'),
      offspring_count: getOffspring(c.id).length,
    })),
    counts: {
      total: offspring.length,
      female: count((c) => c.gender === 'female'),
      male: count((c) => c.gender === 'male'),
      in_herd: count((c) => !c.exit_type),
      left: count((c) => c.exit_type),
    },
    calvings: getCalvings(animal.id, offspring),
  };
}

module.exports = { getAnimal, parseParent, checkFamily, checkSire, getOffspring, getFamily };
