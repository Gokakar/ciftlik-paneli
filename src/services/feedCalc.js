// Yem rasyonu hesaplama.
// Sağmal rasyonu: inek günde canlı ağırlığının yaklaşık %2,5 – %3,5'i kadar KURU MADDE tüketmelidir.
// Kuru dönem, düve ve besi rasyonları ayrıdır; karışımı kullanıcı (veteriner/zooteknist önerisiyle) girer.
// Her besinin karışımdaki payı kuru madde bazındadır; besinin kendi kuru madde oranı
// (ör. silaj ~%32, arpa ~%89) kullanılarak tartıda konulacak yaş miktar bulunur.

const db = require('../db');
const { isDefaultRation } = require('../defaultRation');
const { currentStatus, CALF_MESSAGE } = require('./animalStatus');

const DM_MIN_PERCENT = 2.5;
const DM_MAX_PERCENT = 3.5;
const DM_DEFAULT_PERCENT = 3.0;

const RATION_LABELS = {
  lactating: 'Sağmal Rasyonu',
  dry: 'Kuru Dönem Rasyonu',
  heifer: 'Düve Rasyonu',
  fattening: 'Besi Rasyonu',
};
// Bu rasyonlarda hazır oran kullanılmaz; kuru madde oranı da girilmelidir
const CUSTOM_ONLY = ['dry', 'heifer'];
const NOTES = {
  dry: 'Kuru dönem rasyonu veteriner hekim kontrolünde ayrıca belirlenmelidir',
  heifer: 'Düve rasyonunu yaşına ve kilosuna göre veteriner hekim veya zooteknist belirlemelidir',
};
const DEFAULT_RATION_NOTE =
  'Bu, uygulamanın ÖRNEK karışımıdır. Kuru ot veya saman içermez, asidoza yol açabilir. Vermeden önce rasyonunuzu veteriner veya zooteknistle belirleyin';
const NO_STATUS_MESSAGE =
  'Durumu seçilmediği için yem hesaplanmadı. Düzenle bölümünden Sağmal, Kuruda veya Düve seçin';

/**
 * Kuru madde tüketim oranını süt verimine göre seçer:
 * verim arttıkça ihtiyaç %2,5'ten %3,5'e doğru çıkar (0 L → %2,5, 40 L ve üzeri → %3,5).
 * Süt verisi yoksa orta değer (%3,0) kullanılır.
 */
function dmPercentFor(milkLiters) {
  if (milkLiters == null) return DM_DEFAULT_PERCENT;
  const ratio = Math.min(Math.max(milkLiters / 40, 0), 1);
  return round(DM_MIN_PERCENT + ratio * (DM_MAX_PERCENT - DM_MIN_PERCENT), 1);
}

/** Bir rasyonun besinleri ve (sağmal dışında) girilen kuru madde oranı */
function getRation(type) {
  const settings = db.prepare('SELECT dm_percent FROM feed_rations WHERE ration_type = ?').get(type);
  const ingredients = db
    .prepare('SELECT * FROM feed_ingredients WHERE ration_type = ? ORDER BY sort_order, id')
    .all(type);
  const isExample = type === 'lactating' && isDefaultRation(ingredients);
  return {
    type,
    label: RATION_LABELS[type],
    dm_percent: settings ? settings.dm_percent : null,
    note: isExample ? DEFAULT_RATION_NOTE : NOTES[type] || null,
    ingredients,
  };
}

const getRations = () => Object.fromEntries(Object.keys(RATION_LABELS).map((type) => [type, getRation(type)]));

function computePlan(weightKg, milkLiters, ingredients, dmPercent = dmPercentFor(milkLiters)) {
  const dmTarget = (weightKg * dmPercent) / 100;
  const totalShare = ingredients.reduce((s, i) => s + i.ration_percent, 0) || 1;

  const items = ingredients.map((i) => {
    // Paylar toplamı 100 değilse orantılı normalize et
    const share = i.ration_percent / totalShare;
    const dmKg = dmTarget * share;
    const freshKg = i.dry_matter_percent > 0 ? dmKg / (i.dry_matter_percent / 100) : 0;
    return {
      id: i.id,
      name: i.name,
      ration_percent: round(share * 100, 1),
      dry_matter_percent: i.dry_matter_percent,
      dm_kg: round(dmKg, 2),
      fresh_kg: round(freshKg, 2),
    };
  });

  return {
    weight_kg: weightKg,
    milk_liters: milkLiters,
    dm_percent: dmPercent,
    dm_min_kg: round((weightKg * DM_MIN_PERCENT) / 100, 1),
    dm_max_kg: round((weightKg * DM_MAX_PERCENT) / 100, 1),
    dm_target_kg: round(dmTarget, 1),
    total_fresh_kg: round(items.reduce((s, i) => s + i.fresh_kg, 0), 1),
    items,
  };
}

function lastMilk(cowId) {
  const row = db
    .prepare(
      `SELECT milk_liters FROM daily_records
       WHERE cow_id = ? AND milk_liters IS NOT NULL
       ORDER BY record_date DESC LIMIT 1`
    )
    .get(cowId);
  return row ? row.milk_liters : null;
}

/**
 * Hayvanın durumuna uygun rasyonla günlük yem planı.
 * reason: 'calf' | 'no_status' | 'no_weight' | 'no_ration' | null. message: kullanıcıya gösterilecek açıklama.
 * Karışımı girilmemiş besi rasyonunda plan yalnızca kuru madde hedefini içerir (items boştur).
 */
function feedForCow(cow, rations = getRations()) {
  const status = currentStatus(cow);
  if (status === 'calf') return { ration_type: null, plan: null, reason: 'calf', message: CALF_MESSAGE };

  // Yanlış rasyon zararlı olabileceği için durum tahmin edilmez
  if (!status) return { ration_type: null, plan: null, reason: 'no_status', message: NO_STATUS_MESSAGE };

  const type = status;
  const { ingredients, note, dm_percent: customPercent } = rations[type];
  const base = {
    ration_type: type,
    ration_label: RATION_LABELS[type],
    custom_dm: customPercent !== null,
    note,
    plan: null,
    reason: null,
    message: null,
  };
  if (!(cow.current_weight > 0)) {
    return { ...base, reason: 'no_weight', message: 'Yem hesabı için hayvanın kilosu gerekli' };
  }
  if (type === 'lactating') {
    return { ...base, plan: computePlan(cow.current_weight, lastMilk(cow.id), ingredients) };
  }

  const missing = ingredients.length ? {} : { reason: 'no_ration', message: `${RATION_LABELS[type]} henüz girilmedi` };
  if (CUSTOM_ONLY.includes(type) && missing.reason) return { ...base, ...missing };
  const plan = computePlan(cow.current_weight, null, ingredients, customPercent ?? DM_DEFAULT_PERCENT);
  return { ...base, plan, ...missing };
}

const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;

module.exports = { feedForCow, computePlan, getRation, getRations, RATION_LABELS, CUSTOM_ONLY, DM_MIN_PERCENT, DM_MAX_PERCENT };
