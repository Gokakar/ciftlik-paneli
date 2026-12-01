// Hayvanın yaşı ve durumu: sağmal, kuruda, düve, buzağı veya besi.
// Buzağı dönemi doğum tarihinden her seferinde yeniden hesaplanır; yaş sınırı geçilince kendiliğinden biter.
// Sürüden ayrılan hayvanın yaşı ve durumu ayrıldığı günde kalır.
const { today, isValidDate, daysUntil } = require('../utils/dates');
const { fail } = require('../utils/http');

const envDays = Number(process.env.CALF_AGE_DAYS);
const CALF_AGE_DAYS = Number.isInteger(envDays) && envDays > 0 ? envDays : 180;

const STATUSES = [
  { value: 'lactating', label: 'Sağmal', genders: ['female'] },
  { value: 'dry', label: 'Kuruda', genders: ['female'] },
  { value: 'heifer', label: 'Düve', genders: ['female'] },
  { value: 'fattening', label: 'Besi', genders: ['male'] },
  { value: 'calf', label: 'Buzağı', genders: ['female', 'male'] },
];

const EXIT_TYPES = [
  { value: 'sold', label: 'Satıldı' },
  { value: 'dead', label: 'Öldü' },
  { value: 'slaughtered', label: 'Kesildi' },
];

const CALF_MESSAGE =
  'Bu hayvan buzağı dönemindedir; yetişkin planı kapalıdır, ayrı buzağı programı uygulanmalıdır';

const asOf = (cow) => cow.exit_date || today();

// Doğum tarihi bilinmiyorsa (veya eski kayıtta bozuksa) null
function ageInDays(cow, on = asOf(cow)) {
  return isValidDate(cow.birth_date) ? daysUntil(on, cow.birth_date) : null;
}

/** Verilen günde buzağı mıydı? Doğum tarihi varsa yaş, yoksa seçilen durum esas alınır. */
function isCalf(cow, on = asOf(cow)) {
  const age = ageInDays(cow, on);
  return age === null ? cow.status === 'calf' : age < CALF_AGE_DAYS;
}

/**
 * Güncel durum. Dişide null = seçilmemiş. Buzağı dönemi biten dişi düve, erkek besi olur.
 * Cinsiyete uymayan kayıtlı değer dikkate alınmaz.
 */
function currentStatus(cow) {
  if (isCalf(cow)) return 'calf';
  if (cow.gender === 'male') return 'fattening';
  if (cow.status === 'calf') return 'heifer';
  return ['lactating', 'dry', 'heifer'].includes(cow.status) ? cow.status : null;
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

/** Hayvan yoksa veya sürüden ayrılmışsa hata verir; varsa hayvanı döner */
function requireInHerd(cow) {
  if (!cow) fail(404, 'İnek bulunamadı');
  if (cow.exit_type) {
    const { label } = EXIT_TYPES.find((t) => t.value === cow.exit_type);
    fail(409, `Bu hayvan sürüden ayrılmış (${label}, ${cow.exit_date}). Değişiklik için önce "Sürüye geri al" seçilmeli`);
  }
  return cow;
}

module.exports = {
  STATUSES, EXIT_TYPES, CALF_AGE_DAYS, CALF_MESSAGE, isCalf, currentStatus, resolveStatus, withStatus, requireInHerd,
};
