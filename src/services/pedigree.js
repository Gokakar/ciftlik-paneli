// Soy ağacı (pedigri): anne-baba bilgisinin doğrulanması, atalar, yavrular ve akrabalı yetiştirme kontrolü.
// Anne/baba ya sistemdeki bir hayvandır (*_id) ya da yalnızca adı yazılır (*_name, ör. küpe veya sperma kodu).
// Kısa alan adları da kabul edilir: mother_ear_tag (anne küpesi), father_sire_code (baba boğa/sperma kodu) ve
// tohumlamada sire_code. Bunlar ayrı sütun değildir; aynı bilgi *_id / *_name alanlarına yazılır, iki kayıt çelişmez.
const db = require('../db');
const { isCalf, withStatus } = require('./animalStatus');
const { daysUntil, isValidDate } = require('../utils/dates');
const { fail, isEmpty, toNumber } = require('../utils/http');

const MIN_PARENT_AGE_DAYS = 365; // yavrusu doğduğunda anne/baba en az bu yaşta olmalı (yazım hatasına karşı)
const MAX_NAME_LENGTH = 100;
const LABELS = { mother: 'Anne', father: 'Baba', sire: 'Boğa' };
const CODE_FIELDS = { mother: 'mother_ear_tag', father: 'father_sire_code', sire: 'sire_code' };
const BREED_PURITIES = ['Saf Irk', 'Melez'];
const PEDIGREE_GENERATIONS = 3; // anne-baba, büyükanne-büyükbaba, onların anne-babası

const getAnimal = (id) => db.prepare('SELECT * FROM cows WHERE id = ?').get(id);
const tagOf = (a) => a.tag_number + (a.name ? ` (${a.name})` : '');

/**
 * Formdan gelen anne, baba veya boğa bilgisi (key: mother | father | sire).
 * Alanlar gönderilmezse kayıtlı değer korunur, boş gönderilirse temizlenir.
 */
function parseParent(body, key, current = {}) {
  body = fromCode(body, key);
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

// Küpe/kod alanı: küpe sistemdeki bir hayvana aitse o hayvan seçilir, değilse ad olarak saklanır.
// Aynı istekte *_id veya *_name de gönderildiyse onlar geçerlidir.
function fromCode(body, key) {
  const code = body[CODE_FIELDS[key]];
  if (code === undefined || body[`${key}_id`] !== undefined || body[`${key}_name`] !== undefined) return body;
  const text = isEmpty(code) ? '' : String(code).trim();
  const animal = text && db.prepare('SELECT id FROM cows WHERE tag_number = ?').get(text);
  return { ...body, [`${key}_id`]: animal ? animal.id : '', [`${key}_name`]: animal ? '' : text };
}

/** Anne küpesi veya baba/boğa kodu: sistemdeki hayvanın küpesi ya da yazılan ad; bilinmiyorsa null */
function codeOf(row, key) {
  const id = row[`${key}_id`];
  if (id) {
    const animal = getAnimal(id);
    return animal ? animal.tag_number : null;
  }
  return row[`${key}_name`] || null;
}

/** Yanıtlara anne küpesi ve baba kodunu ekler */
const withCodes = (a) => ({ ...a, mother_ear_tag: codeOf(a, 'mother'), father_sire_code: codeOf(a, 'father') });

/** Irk saflığı: Saf Irk | Melez. Gönderilmezse kayıtlı değer korunur, boş gönderilirse temizlenir. */
function parseBreedPurity(value, current = null) {
  if (value === undefined) return current;
  if (isEmpty(value)) return null;
  if (!BREED_PURITIES.includes(value)) fail(400, `Irk saflığı "${BREED_PURITIES.join('" veya "')}" olmalı`);
  return value;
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

// ---- Akrabalı yetiştirme ----
// Kodlar büyük-küçük harf, Türkçe karakter, boşluk ve tire farkı gözetilmeden karşılaştırılır (BOĞA-TR01 = boga tr01)
const TR_ASCII = { Ç: 'C', Ğ: 'G', İ: 'I', Ö: 'O', Ş: 'S', Ü: 'U' };
const foldCode = (s) => String(s).toLocaleUpperCase('tr-TR').replace(/[ÇĞİÖŞÜ]/g, (c) => TR_ASCII[c]).replace(/[^A-Z0-9]/g, '');

// Bir anne/baba/boğa bilgisinin kimlikleri: sistemdeki hayvanın id'si ve küpesi, ya da yazılan kod
function parentKeys(row, key) {
  if (!row) return [];
  const id = row[`${key}_id`];
  const code = codeOf(row, key);
  const folded = code ? foldCode(code) : '';
  return [id ? `id:${id}` : null, folded ? `code:${folded}` : null].filter(Boolean);
}
const overlaps = (a, b) => a.some((k) => b.includes(k));

/**
 * Seçilen boğanın ineğe yakın akrabalığı: babası, anne veya baba tarafından dedesi, kendi yavrusu/torunu ya da kardeşi.
 * sire: { sire_id, sire_name }. Eşleşme yoksa boş dizi.
 */
function findInbreeding(cow, sire) {
  const sireKeys = parentKeys(sire, 'sire');
  if (!sireKeys.length) return [];
  const mother = cow.mother_id && getAnimal(cow.mother_id);
  const father = cow.father_id && getAnimal(cow.father_id);
  const relations = [];
  if (overlaps(parentKeys(cow, 'father'), sireKeys)) relations.push('babası');
  if (overlaps(parentKeys(mother, 'father'), sireKeys)) relations.push('anne tarafından dedesi');
  if (overlaps(parentKeys(father, 'father'), sireKeys)) relations.push('baba tarafından dedesi');
  const bull = sire.sire_id && getAnimal(sire.sire_id);
  if (bull && hasAncestor(bull.id, cow.id)) relations.push('kendi yavrusu veya torunu');
  else if (bull && ((cow.mother_id && bull.mother_id === cow.mother_id) || overlaps(parentKeys(bull, 'father'), parentKeys(cow, 'father')))) {
    relations.push('kardeşi');
  }
  return relations;
}

const joinTr = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ve ${items[items.length - 1]}`);

/** Akrabalık varsa ve kullanıcı onaylamadıysa (forceSave) 409 ile onay ister */
function confirmInbreeding(cow, sire, forceSave) {
  const relations = findInbreeding(cow, sire);
  if (relations.length && !forceSave) {
    fail(409, `Dikkat: Seçilen boğa kodu ineğin ${joinTr(relations)} ile eşleşiyor (Akrabalı yetiştirme riski)! Yine de kaydedilsin mi?`, {
      inbreedingWarning: true,
      requiresConfirmation: true,
      relations,
    });
  }
  return relations;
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
  const { id, tag_number, name, gender, breed, breed_purity, birth_date, status, exit_type, exit_date } = withStatus(a);
  return { id, tag_number, name, gender, breed, breed_purity, birth_date, status, exit_type, exit_date };
};

// Sistemdeki hayvan, yalnızca küpesi/kodu bilinen hayvan ({ external: true, name }) veya null
function parentNode(row, key, depth = 0) {
  const id = row[`${key}_id`];
  if (!id) return row[`${key}_name`] ? { external: true, name: row[`${key}_name`] } : null;
  return treeNode(getAnimal(id), depth);
}

/** Annenin ortalama günlük süt verimi (anne sistemde kayıtlı değilse null; kaydı yoksa average_liters null) */
function motherMilk(cow) {
  const mother = cow.mother_id && getAnimal(cow.mother_id);
  if (!mother) return null;
  const r = db
    .prepare(
      `SELECT AVG(milk_liters) AS avg, COUNT(*) AS n, MIN(record_date) AS first, MAX(record_date) AS last
       FROM daily_records WHERE cow_id = ? AND milk_liters IS NOT NULL`
    )
    .get(mother.id);
  return {
    cow_id: mother.id,
    tag_number: mother.tag_number,
    name: mother.name,
    average_liters: r.n ? Math.round(r.avg * 10) / 10 : null,
    records: r.n,
    first_date: r.first,
    last_date: r.last,
  };
}

/**
 * Pedigri: hayvandan geriye en fazla 3 kuşak (anne, baba, anneanne, anne tarafından dede ...).
 * Anne/baba sistemde kayıtlı değilse yalnızca küpesi/kodu döner ({ external: true, name }), hata verilmez.
 */
function getPedigree(id) {
  const animal = getAnimal(id);
  if (!animal) fail(404, 'Hayvan bulunamadı');
  const node = (a, depth) => ({
    ...summary(a),
    mother_ear_tag: codeOf(a, 'mother'),
    father_sire_code: codeOf(a, 'father'),
    ...(depth > 0 ? { mother: pedigreeParent(a, 'mother', depth - 1), father: pedigreeParent(a, 'father', depth - 1) } : {}),
  });
  const pedigreeParent = (row, key, depth) => {
    const parentId = row[`${key}_id`];
    if (parentId) return node(getAnimal(parentId), depth);
    const code = row[`${key}_name`];
    return code ? { external: true, name: code, [key === 'mother' ? 'ear_tag' : 'sire_code']: code } : null;
  };
  return { generations: PEDIGREE_GENERATIONS, animal: node(animal, PEDIGREE_GENERATIONS), mother_milk: motherMilk(animal) };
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
    mother_milk: motherMilk(animal),
  };
}

module.exports = {
  BREED_PURITIES, getAnimal, parseParent, parseBreedPurity, codeOf, withCodes, checkFamily, checkSire, findInbreeding,
  confirmInbreeding, foldCode, getOffspring, getFamily, getPedigree, motherMilk,
};
