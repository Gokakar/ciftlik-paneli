// Hayvanın yaşı ve durumu: sağmal, kuruda, buzağı veya besi.
// Buzağı dönemi doğum tarihinden her seferinde yeniden hesaplanır; yaş sınırı geçilince kendiliğinden biter.
const { today, isValidDate, daysUntil } = require('../utils/dates');
const { fail } = require('../utils/http');

const envDays = Number(process.env.CALF_AGE_DAYS);
const CALF_AGE_DAYS = Number.isInteger(envDays) && envDays > 0 ? envDays : 180;

const STATUSES = [
  { value: 'lactating', label: 'Sağmal', genders: ['female'] },
  { value: 'dry', label: 'Kuruda', genders: ['female'] },
  { value: 'fattening', label: 'Besi', genders: ['male'] },
  { value: 'calf', label: 'Buzağı', genders: ['female', 'male'] },
];

const CALF_MESSAGE =
  'Bu hayvan buzağı dönemindedir; yetişkin planı kapalıdır, ayrı buzağı programı uygulanmalıdır';

// Doğum tarihi bilinmiyorsa (veya eski kayıtta bozuksa) null
function ageInDays(cow, on = today()) {
  return isValidDate(cow.birth_date) ? daysUntil(on, cow.birth_date) : null;
}

/** Verilen günde buzağı mıydı? Doğum tarihi varsa yaş, yoksa seçilen durum esas alınır. */
function isCalf(cow, on = today()) {
  const age = ageInDays(cow, on);
  return age === null ? cow.status === 'calf' : age < CALF_AGE_DAYS;
}

/**
 * Güncel durum. Dişide null = seçilmemiş (ör. henüz doğurmamış düve).
 * Cinsiyete uymayan veya süresi geçmiş kayıtlı değer dikkate alınmaz.
 */
function currentStatus(cow) {
  if (isCalf(cow)) return 'calf';
  if (cow.gender === 'male') return 'fattening';
  return cow.status === 'lactating' || cow.status === 'dry' ? cow.status : null;
}

/**
 * Formdan gelen durumu doğrular ve kaydedilecek değeri döner.
 * cow: yeni cinsiyet ve doğum tarihiyle. requested undefined ise kayıtlı durum korunur.
 */
function resolveStatus(cow, requested) {
  if (requested) {
    const option = STATUSES.find((s) => s.value === requested);
    if (!option) fail(400, 'Geçersiz durum seçimi');
    const age = ageInDays(cow);
    if (requested === 'calf' && age !== null && age >= CALF_AGE_DAYS) {
      fail(400, `Hayvan ${age} günlük. ${CALF_AGE_DAYS} günü doldurduğu için buzağı seçilemez`);
    }
    if (cow.gender && !option.genders.includes(cow.gender)) {
      fail(400, `${cow.gender === 'male' ? 'Erkek' : 'Dişi'} hayvan için "${option.label}" durumu seçilemez`);
    }
  }
  return currentStatus({ ...cow, status: requested === undefined ? cow.status : requested || null });
}

/** API yanıtlarına güncel durumu ve yaşı ekler */
const withStatus = (cow) => ({ ...cow, status: currentStatus(cow), age_days: ageInDays(cow), is_calf: isCalf(cow) });

module.exports = { STATUSES, CALF_AGE_DAYS, CALF_MESSAGE, isCalf, currentStatus, resolveStatus, withStatus };
