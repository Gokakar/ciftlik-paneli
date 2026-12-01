// Antibiyotik arınma süreleri (dişide süt ve kesim, erkekte kesim) ve sağım kapısı kararı.
const db = require('../db');
const { EXIT_TYPES, currentStatus } = require('./animalStatus');
const { getColostrum } = require('./calving');
const { today, isValidDate, addDays } = require('../utils/dates');
const { fail, toBool } = require('../utils/http');

const MISSING_MEAT_DAYS = 90; // kesim arınması girilmemiş eski antibiyotik kaydı bu süre boyunca uyarı verir

/**
 * Verilen günde (varsayılan bugün) devam eden süt arınması. Birden çok tedavi varsa en geç biten esas alınır.
 * Hastalığın "iyileşti" işaretlenmesi arınma süresini BİTİRMEZ.
 * Süt tarihi yoksa kesim tarihine bakılır: yanlış seçilen cinsiyet sonradan dişiye
 * çevrilirse sağım kapısı devam eden tedaviyi gözden kaçırmaz.
 */
const getMilkWithdrawal = (cowId, on) => latestWithdrawal('milk_withdrawal_until, meat_withdrawal_until', cowId, on);

/** Devam eden kesim (et) arınması. Kesim tarihi girilmemiş eski kayıtta süt tarihine bakılır. */
const getMeatWithdrawal = (cowId, on) => latestWithdrawal('meat_withdrawal_until, milk_withdrawal_until', cowId, on);

function latestWithdrawal(columns, cowId, on = today()) {
  return (
    db
      .prepare(
        `SELECT id, event_date, diagnosis, treatment, COALESCE(${columns}) AS until
         FROM health_events
         WHERE cow_id = ? AND COALESCE(${columns}) >= ?
         ORDER BY until DESC LIMIT 1`
      )
      .get(cowId, on) || null
  );
}

/** Yakın zamanda kesim arınması girilmeden kaydedilmiş antibiyotik var mı? (eski kayıtlar) */
const isMeatWithdrawalMissing = (cowId, on = today()) =>
  !!db
    .prepare(
      `SELECT 1 FROM health_events
       WHERE cow_id = ? AND is_antibiotic = 1 AND meat_withdrawal_until IS NULL AND event_date BETWEEN ? AND ?`
    )
    .get(cowId, addDays(on, -MISSING_MEAT_DAYS), on);

const divert = (reason) => ({ action: 'DIVERT_MILK', alert: true, reason });

// Bu durumlarda sağım beklenmez: küpe yanlış okunmuş veya doğum kaydedilmemiş (ağız sütü) olabilir
const NOT_MILKED = { dry: 'kuruda', heifer: 'düve', calf: 'buzağı' };

/** Sağım kapısı kararı. Küpe kayıtlı değilse null döner. */
function gateDecision(earTag) {
  const cow = db.prepare('SELECT * FROM cows WHERE tag_number = ?').get(earTag);
  if (!cow) return null;
  if (cow.exit_type) {
    const { label } = EXIT_TYPES.find((t) => t.value === cow.exit_type);
    return divert(`Bu küpe sürüden ayrılmış bir hayvana ait (${label}, ${cow.exit_date}). Küpe okumasını veya kaydı kontrol edin, sütü tanka aktarma!`);
  }
  if (cow.gender === 'male') {
    return divert('Bu küpe erkek hayvana ait. Küpe okumasını veya kaydı kontrol edin, sütü tanka aktarma!');
  }
  if (getMilkWithdrawal(cow.id)) {
    return divert('Antibiyotik arınma süresi devam ediyor, sütü ortak tanka aktarma!');
  }
  const colostrum = getColostrum(cow.id);
  if (colostrum) {
    return divert(`Ağız sütü dönemi (doğum ${colostrum.calving_date}): ${colostrum.until} günü dahil sütü ortak tanka aktarma!`);
  }
  const status = currentStatus(cow);
  if (!status) {
    return divert('Bu hayvanın durumu seçilmemiş. Sütü tanka aktarmadan önce Düzenle bölümünden durumunu seçin!');
  }
  const notMilked = NOT_MILKED[status];
  if (notMilked) {
    return divert(`Bu hayvanın durumu "${notMilked}". Küpeyi ve durumunu kontrol edin; yeni doğurduysa doğumu kaydedin. Sütü tanka aktarma!`);
  }
  return { action: 'ALLOW_TANK', alert: false };
}

/**
 * Sağlık kaydındaki antibiyotik alanlarını doğrular.
 * Antibiyotikte kesim (et) arınma bitişi zorunludur, dişide süt arınma bitişi de istenir.
 */
function parseWithdrawal(body, eventDate, gender) {
  const isMale = gender === 'male';
  const antibiotic = toBool(body.is_antibiotic);
  const parse = (value, label) => {
    const until = value || null;
    if (antibiotic && !until) fail(400, `Antibiyotik için ${label} arınma bitiş tarihi zorunludur`);
    if (!antibiotic && until) fail(400, 'Arınma tarihi girildiyse antibiyotik işaretlenmelidir');
    if (until && !isValidDate(until)) fail(400, `${label} arınma bitiş tarihi geçersiz (YYYY-AA-GG)`);
    if (until && until < eventDate) fail(400, `${label} arınma bitiş tarihi kayıt tarihinden önce olamaz`);
    return until;
  };
  return {
    is_antibiotic: antibiotic ? 1 : 0,
    milk_withdrawal_until: isMale ? null : parse(body.milk_withdrawal_until, 'Süt'),
    meat_withdrawal_until: parse(body.meat_withdrawal_until, 'Kesim (et)'),
  };
}

module.exports = { getMilkWithdrawal, getMeatWithdrawal, isMeatWithdrawalMissing, gateDecision, parseWithdrawal };
