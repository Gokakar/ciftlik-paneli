// Antibiyotik arınma süresi (dişide süt, erkekte kesim) ve sağım kapısı kararı.
const db = require('../db');
const { today, isValidDate } = require('../utils/dates');
const { fail, toBool } = require('../utils/http');

/**
 * İneğin devam eden arınma süresi. Birden çok tedavi varsa en geç biten esas alınır.
 * Hastalığın "iyileşti" işaretlenmesi arınma süresini BİTİRMEZ.
 * Süt tarihi yoksa kesim tarihine bakılır: yanlış seçilen cinsiyet sonradan dişiye
 * çevrilirse sağım kapısı devam eden tedaviyi gözden kaçırmaz.
 */
function getActiveWithdrawal(cowId) {
  return (
    db
      .prepare(
        `SELECT id, event_date, diagnosis, treatment,
                COALESCE(milk_withdrawal_until, meat_withdrawal_until) AS until
         FROM health_events
         WHERE cow_id = ? AND COALESCE(milk_withdrawal_until, meat_withdrawal_until) >= ?
         ORDER BY until DESC LIMIT 1`
      )
      .get(cowId, today()) || null
  );
}

/** Sağım kapısı kararı. Küpe kayıtlı değilse null döner. */
function gateDecision(earTag) {
  const cow = db.prepare('SELECT id, gender FROM cows WHERE tag_number = ?').get(earTag);
  if (!cow) return null;
  if (cow.gender === 'male') {
    return {
      action: 'DIVERT_MILK',
      alert: true,
      reason: 'Bu küpe erkek hayvana ait. Küpe okumasını veya kaydı kontrol edin, sütü tanka aktarma!',
    };
  }
  if (getActiveWithdrawal(cow.id)) {
    return {
      action: 'DIVERT_MILK',
      alert: true,
      reason: 'Antibiyotik arınma süresi devam ediyor, sütü ortak tanka aktarma!',
    };
  }
  return { action: 'ALLOW_TANK', alert: false };
}

/**
 * Sağlık kaydındaki antibiyotik alanlarını doğrular.
 * Antibiyotik işaretliyse bitiş tarihi zorunludur; yoksa kapı sütü yanlışlıkla tanka alırdı.
 * Erkekte süt yerine kesim (et) arınma tarihi kullanılır.
 */
function parseWithdrawal(body, eventDate, gender) {
  const isMale = gender === 'male';
  const antibiotic = toBool(body.is_antibiotic);
  const until = (isMale ? body.meat_withdrawal_until : body.milk_withdrawal_until) || null;
  if (antibiotic && !until) {
    fail(400, `Antibiyotik için ${isMale ? 'kesim (et)' : 'süt'} arınma bitiş tarihi zorunludur`);
  }
  if (!antibiotic && until) fail(400, 'Arınma tarihi girildiyse antibiyotik işaretlenmelidir');
  if (until) {
    if (!isValidDate(until)) fail(400, 'Arınma bitiş tarihi geçersiz (YYYY-AA-GG)');
    if (until < eventDate) fail(400, 'Arınma bitiş tarihi kayıt tarihinden önce olamaz');
  }
  return {
    is_antibiotic: antibiotic ? 1 : 0,
    milk_withdrawal_until: isMale ? null : until,
    meat_withdrawal_until: isMale ? until : null,
  };
}

module.exports = { getActiveWithdrawal, gateDecision, parseWithdrawal };
