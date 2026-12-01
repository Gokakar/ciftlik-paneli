// Uygulama ilk açıldığında sağmal rasyonuna yazılan ÖRNEK karışım: [besin, kuru madde %, karışım payı %].
// Beslenme önerisi değildir; değiştirilmediği sürece panelde uyarı gösterilir.
const DEFAULT_RATION = [
  ['Mısır silajı', 32, 50],
  ['Süt yemi', 88, 35],
  ['Arpa', 89, 10],
  ['Buğday', 89, 5],
];

const isDefaultRation = (ingredients) =>
  ingredients.length === DEFAULT_RATION.length &&
  DEFAULT_RATION.every(([name, dm, share]) =>
    ingredients.some((i) => i.name === name && i.dry_matter_percent === dm && i.ration_percent === share)
  );

module.exports = { DEFAULT_RATION, isDefaultRation };
