// Yem rasyonu hesaplama.
// Bir süt ineği günde canlı ağırlığının yaklaşık %2,5 – %3,5'i kadar KURU MADDE tüketmelidir.
// Rasyondaki her besinin karışımdaki payı kuru madde bazında tanımlanır; besinin kendi
// kuru madde oranı (ör. silaj ~%32, arpa ~%89) kullanılarak tartıda konulacak yaş miktar bulunur.

const db = require('../db');

const DM_MIN_PERCENT = 2.5;
const DM_MAX_PERCENT = 3.5;

/**
 * Kuru madde tüketim oranını süt verimine göre seçer:
 * verim arttıkça ihtiyaç %2,5'ten %3,5'e doğru çıkar (0 L → %2,5, 40 L ve üzeri → %3,5).
 * Süt verisi yoksa orta değer (%3,0) kullanılır.
 */
function dmPercentFor(milkLiters) {
  if (milkLiters == null) return 3.0;
  const ratio = Math.min(Math.max(milkLiters / 40, 0), 1);
  return round(DM_MIN_PERCENT + ratio * (DM_MAX_PERCENT - DM_MIN_PERCENT), 1);
}

function getIngredients() {
  return db.prepare('SELECT * FROM feed_ingredients ORDER BY sort_order, id').all();
}

/**
 * Bir inek için günlük yem planı.
 * @returns {object|null} kilo bilinmiyorsa null
 */
function computePlan(weightKg, milkLiters, ingredients = getIngredients()) {
  if (!weightKg || weightKg <= 0) return null;

  const dmPercent = dmPercentFor(milkLiters);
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

// İneğin son süt kaydını bulup planını üretir.
function planForCow(cow, ingredients = getIngredients()) {
  const last = db
    .prepare(
      `SELECT milk_liters FROM daily_records
       WHERE cow_id = ? AND milk_liters IS NOT NULL
       ORDER BY record_date DESC LIMIT 1`
    )
    .get(cow.id);
  return computePlan(cow.current_weight, last ? last.milk_liters : null, ingredients);
}

const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;

module.exports = {
  computePlan,
  planForCow,
  getIngredients,
  dmPercentFor,
  DM_MIN_PERCENT,
  DM_MAX_PERCENT,
};
