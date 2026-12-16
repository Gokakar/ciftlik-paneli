// Yeni hayvan kaydı. "Yeni İnek" formu ve doğum kaydındaki buzağılar aynı kurallarla eklenir.
const db = require('../db');
const { GENDERS, breedType } = require('../breeds');
const { currentStatus, resolveStatus } = require('./animalStatus');
const { getAnimal, parseParent, parseBreedPurity, checkFamily } = require('./pedigree');
const { parseLactationInput } = require('./lactation');
const weights = require('./weights');
const { today, requirePastDate } = require('../utils/dates');
const { fail, isEmpty } = require('../utils/http');

function validateChoices(breed, gender) {
  if (breed && !breedType(breed)) fail(400, 'Geçersiz ırk seçimi');
  if (gender && !GENDERS.some((g) => g.value === gender)) fail(400, 'Geçersiz cinsiyet seçimi');
}

/** weighedDate: girilen kilonun tartım tarihi (yeni doğan buzağıda doğum günü) */
function createAnimal(body, weighedDate = today()) {
  const tag = String(body.tag_number ?? '').trim();
  const { name, breed, gender, birth_date, health_status, notes } = body;
  if (!tag) fail(400, 'Küpe numarası zorunludur');
  if (!gender) fail(400, 'Cinsiyet seçilmelidir');
  validateChoices(breed, gender);
  const weight = isEmpty(body.current_weight) ? null : weights.parseWeight(body.current_weight);
  if (birth_date) requirePastDate(birth_date, 'Doğum tarihi');

  const existing = db.prepare('SELECT exit_type FROM cows WHERE tag_number = ?').get(tag);
  if (existing) {
    fail(409, existing.exit_type ? 'Bu küpe numarası sürüden ayrılan bir hayvanda kayıtlı' : 'Bu küpe numarası zaten kayıtlı');
  }

  const animal = {
    tag_number: tag,
    name: name || null,
    breed: breed || null,
    gender,
    birth_date: birth_date || null,
    status: resolveStatus({ gender, birth_date }, body.status),
    current_weight: weight,
    health_status: health_status || 'saglikli',
    notes: notes || null,
    ...parseParent(body, 'mother'),
    ...parseParent(body, 'father'),
    breed_purity: parseBreedPurity(body.breed_purity),
  };
  checkFamily(animal);
  Object.assign(animal, parseLactationInput(body, animal));

  return db.transaction(() => {
    const columns = Object.keys(animal);
    const info = db
      .prepare(`INSERT INTO cows (${columns.join(', ')}) VALUES (${columns.map((c) => '@' + c).join(', ')})`)
      .run(animal);
    if (weight !== null) weights.addInitialWeight(info.lastInsertRowid, weight, weighedDate);
    updateMother(animal);
    return getAnimal(info.lastInsertRowid);
  })();
}

// Yavrusu olan hayvan düve olamaz: durumu boşaltılır ve seçilmesi istenir. Sağmal yapılmaz ve kurudaki ineğe
// dokunulmaz; anne yanlış seçildiyse kapı sütü tanka yönlendirmesin. Sağmala geçiş yalnızca doğum kaydıyla olur.
function updateMother({ mother_id: motherId }) {
  if (motherId && currentStatus(getAnimal(motherId)) === 'heifer') {
    db.prepare('UPDATE cows SET status = NULL WHERE id = ?').run(motherId);
  }
}

module.exports = { createAnimal, updateMother, validateChoices };
