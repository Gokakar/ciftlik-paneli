// Son doğum tarihi ve ona bağlı kurallar: ağız sütü dönemi, annenin durumu ve laktasyon sayısı.
const db = require('../db');
const { currentStatus } = require('./animalStatus');
const { today, addDays, daysUntil } = require('../utils/dates');

const RECENT_CALVING_DAYS = 60; // daha eski doğum ineğin bugünkü durumunu göstermez

// Bu kadar günden yakın iki doğum aynı doğum sayılır (ör. ikizler, aynı doğumun ayrı ayrı girilmesi).
// İki doğum arasında en az bir gebelik süresi geçmelidir.
const SAME_CALVING_DAYS = 150;

// Doğumdan sonra sütün tanktan ayrıldığı gün sayısı (son gün dahil). Süt alıcısına göre .env ile değiştirilebilir.
const envDays = Number(process.env.COLOSTRUM_DAYS);
const COLOSTRUM_DAYS = Number.isInteger(envDays) && envDays > 0 ? envDays : 5;

/** Doğum kayıtlarından ve kayıtlı yavrulardan bulunan son doğum (elle girilen tarih hariç); yoksa null */
function recordedCalving(cowId, on = today()) {
  return db
    .prepare(
      `SELECT MAX(date) AS date FROM (
         SELECT actual_calving_date AS date FROM reproduction_records WHERE cow_id = @cowId
         UNION ALL SELECT birth_date FROM cows WHERE mother_id = @cowId
       ) WHERE date <= @on`
    )
    .get({ cowId, on }).date;
}

/** Verilen güne kadarki son doğum: doğum kaydı, kayıtlı yavru veya elle girilen son doğum tarihi; yoksa null */
function lastCalving(cowId, on = today()) {
  const cow = db.prepare('SELECT last_calving_date FROM cows WHERE id = ?').get(cowId);
  const manual = cow && cow.last_calving_date && cow.last_calving_date <= on ? cow.last_calving_date : null;
  const recorded = recordedCalving(cowId, on);
  return [manual, recorded].filter(Boolean).sort().pop() || null;
}

/**
 * Yeni doğumu ineğin laktasyon bilgisine işler: son doğum tarihi güncellenir, laktasyon sayısı 1 artar.
 * Bilinen son doğuma SAME_CALVING_DAYS günden yakınsa aynı doğumdur, sayı artmaz.
 */
function registerCalving(cowId, date) {
  const cow = db.prepare('SELECT last_calving_date FROM cows WHERE id = ?').get(cowId);
  const previous = cow.last_calving_date;
  const same = previous && Math.abs(daysUntil(date, previous)) < SAME_CALVING_DAYS;
  db.prepare('UPDATE cows SET last_calving_date = ?, lactation_number = lactation_number + ? WHERE id = ?')
    .run(previous && previous > date ? previous : date, same ? 0 : 1, cowId);
}

/** Ağız sütü dönemi sürüyorsa { calving_date, until }, değilse null */
function getColostrum(cowId, on = today()) {
  const date = lastCalving(cowId, on);
  const until = date && addDays(date, COLOSTRUM_DAYS);
  return until && until >= on ? { calving_date: date, until } : null;
}

/** Doğum sonrası durum: yakın tarihli doğumda sağmal; eski doğumda düve veya buzağı bilgisi temizlenir */
function updateStatusAfterCalving(cowId, date) {
  const cow = db.prepare('SELECT * FROM cows WHERE id = ?').get(cowId);
  if (cow.exit_type) return;
  if (daysUntil(today(), date) <= RECENT_CALVING_DAYS) {
    db.prepare("UPDATE cows SET status = 'lactating' WHERE id = ?").run(cowId);
  } else if (['heifer', 'calf'].includes(currentStatus(cow))) {
    db.prepare('UPDATE cows SET status = NULL WHERE id = ?').run(cowId);
  }
}

module.exports = {
  COLOSTRUM_DAYS, SAME_CALVING_DAYS, lastCalving, recordedCalving, registerCalving, getColostrum, updateStatusAfterCalving,
};
