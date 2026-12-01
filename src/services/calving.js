// Son doğum tarihi ve ona bağlı kurallar: ağız sütü dönemi ve annenin durumu.
const db = require('../db');
const { currentStatus } = require('./animalStatus');
const { today, addDays, daysUntil } = require('../utils/dates');

const RECENT_CALVING_DAYS = 60; // daha eski doğum ineğin bugünkü durumunu göstermez

// Doğumdan sonra sütün tanktan ayrıldığı gün sayısı (son gün dahil). Süt alıcısına göre .env ile değiştirilebilir.
const envDays = Number(process.env.COLOSTRUM_DAYS);
const COLOSTRUM_DAYS = Number.isInteger(envDays) && envDays > 0 ? envDays : 5;

/** Verilen güne kadarki son doğum (doğum kaydından veya kayıtlı yavrudan); yoksa null */
function lastCalving(cowId, on = today()) {
  return db
    .prepare(
      `SELECT MAX(date) AS date FROM (
         SELECT actual_calving_date AS date FROM reproduction_records WHERE cow_id = @cowId
         UNION ALL SELECT birth_date FROM cows WHERE mother_id = @cowId
       ) WHERE date <= @on`
    )
    .get({ cowId, on }).date;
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

module.exports = { COLOSTRUM_DAYS, lastCalving, getColostrum, updateStatusAfterCalving };
