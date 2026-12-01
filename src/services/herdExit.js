// Sürüden ayrılma: satılan, ölen veya kesilen hayvan silinmez, işaretlenir.
// Süt, sağlık, kilo, üreme ve soy ağacı kayıtları olduğu gibi kalır.
const db = require('../db');
const { EXIT_TYPES, requireInHerd } = require('./animalStatus');
const { getMeatWithdrawal, isMeatWithdrawalMissing } = require('./milkWithdrawal');
const { getAnimal, getOffspring } = require('./pedigree');
const { today, requirePastDate } = require('../utils/dates');
const { fail, isEmpty, toBool } = require('../utils/http');

const hasRecordsAfter = (cowId, date) =>
  !!db
    .prepare(
      `SELECT 1 FROM daily_records WHERE cow_id = @cowId AND record_date > @date
       UNION ALL SELECT 1 FROM weight_records WHERE cow_id = @cowId AND weighed_date > @date
       UNION ALL SELECT 1 FROM health_events WHERE cow_id = @cowId AND event_date > @date
       UNION ALL SELECT 1 FROM reproduction_records WHERE cow_id = @cowId AND insemination_date > @date
       LIMIT 1`
    )
    .get({ cowId, date });

/** Hayvanı sürüden çıkarır. Arınma sürüyorsa veya sonraki tarihli kayıt varsa onay (forceSave) ister. */
function recordExit(id, body) {
  const cow = requireInHerd(getAnimal(id));
  const type = EXIT_TYPES.find((t) => t.value === body.exit_type);
  if (!type) fail(400, 'Ayrılma nedeni seçilmelidir');
  const date = requirePastDate(body.exit_date || today(), 'Ayrılma tarihi');
  const note = isEmpty(body.exit_note) ? null : String(body.exit_note).trim() || null;

  if (cow.birth_date && date < cow.birth_date) fail(400, 'Ayrılma tarihi doğum tarihinden önce olamaz');
  const calvedLater = db
    .prepare('SELECT 1 FROM reproduction_records WHERE cow_id = ? AND actual_calving_date > ?')
    .get(cow.id, date);
  if (calvedLater || getOffspring(cow.id).some((c) => c.mother_id === cow.id && c.birth_date > date)) {
    fail(400, 'Bu tarihten sonra hayvanın doğum kaydı var. Ayrılma tarihini kontrol edin');
  }

  const warnings = [];
  if (type.value !== 'dead') {
    const withdrawal = getMeatWithdrawal(cow.id, date);
    if (withdrawal) warnings.push(`Kesim (et) arınması ${withdrawal.until} günü dahil sürüyor.`);
    if (isMeatWithdrawalMissing(cow.id, date)) {
      warnings.push('Son 90 günde kesim arınması girilmemiş antibiyotik kaydı var; süreyi veterinerinize sorun.');
    }
  }
  if (hasRecordsAfter(cow.id, date)) warnings.push('Hayvanın bu tarihten sonra girilmiş kayıtları var.');
  if (warnings.length && !toBool(body.forceSave)) {
    fail(409, `${warnings.join(' ')} Yine de "${type.label}" olarak kaydedilsin mi?`, { requiresConfirmation: true });
  }

  db.prepare('UPDATE cows SET exit_type = ?, exit_date = ?, exit_note = ? WHERE id = ?').run(type.value, date, note, cow.id);
  return getAnimal(cow.id);
}

/** Yanlışlıkla çıkarılan hayvanı sürüye geri alır */
function undoExit(id) {
  const cow = getAnimal(id);
  if (!cow) fail(404, 'Hayvan bulunamadı');
  if (!cow.exit_type) fail(409, 'Bu hayvan zaten sürüde');
  db.prepare('UPDATE cows SET exit_type = NULL, exit_date = NULL, exit_note = NULL WHERE id = ?').run(cow.id);
  return getAnimal(cow.id);
}

module.exports = { recordExit, undoExit };
