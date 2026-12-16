// Gerçekçilik ayarları: üreme, doğum, büyüme, süt, hastalık ve iklim.
// [K1] gibi işaretler yayımlanmış kaynağı, [V] basitleştirilmiş genel varsayımı gösterir. Oranlar işletmeye göre değişir.
// "kısmen" metnin yalnızca ilgili bölümlerinin, "özet" yalnızca özetin okunduğunu, "ikincil" başka bir yayın veya arama özetinden alındığını belirtir.
//  K1 Sehar ve Özbeyaz, Koçaş Tarım İşletmesi, 275 Holstein, 1994-2000 (kısmen): gebelik başına 1,68 tohumlama,
//     servis periyodu 109,7 gün, buzağılama aralığı 389 gün, ilk doğum 831. gün, laktasyon 6.400 kg
//     https://dergipark.org.tr/en/download/article-file/544268
//  K2 Tutma oranı ineklerde %25-40, düvelerde %60-75; Sakarya'da ilk iki tohumlamada %41,4 ve %36,1 (ikincil)
//  K3 Wiltbank ve ark. 2016: gebeliklerin 28-60. günde ~%12'si, üçüncü ayda ~%2'si kaybedilir (özet)
//     https://doi.org/10.1016/j.theriogenology.2016.04.037
//  K4 Roth 2020: İsrail'de tutma oranı yazın %27,7, kışın %42,6 (kısmen)
//     https://pmc.ncbi.nlm.nih.gov/articles/PMC7433908
//  K5 Norman ve ark. 2009: ırka göre gebelik süresi, standart sapma 5-6 gün; Simental değeri küçük bir örnekten (ikincil)
//     https://aipl.arsusda.gov/publish/jds/2009/92_2259.pdf
//  K6 Bahrami-Yekdangi ve ark. 2022: ölü doğum ortalama %4,3; ikizlik sürülere göre %2,5-5,5 (kısmen)
//     https://pmc.ncbi.nlm.nih.gov/articles/PMC8993806
//  K7 Urie ve ark. 2018: sütten kesime kadar buzağıların %33,9'u hastalandı, %5,0'i öldü (özet)
//     https://pmc.ncbi.nlm.nih.gov/articles/PMC7094390
//  K8 Gonçalves ve ark. 2022: 100 laktasyonda hastalık sayıları, ilk vakaların %30'dan fazlasına antibiyotik verilmedi (özet)
//     https://doi.org/10.3390/pathogens11111282
//  K9 BAMN / NRC 2001: gebelikte ergin kilonun %55'i; ilk, ikinci ve üçüncü doğumdan sonra %82, %92 ve %100'ü (kısmen)
//     https://www.aphis.usda.gov/sites/default/files/bamn07_heifergrowth.pdf

// K10 Ito ve ark. 2009: 2.033 inekte yatma süresi 11,0 ± 2,1 saat/gün (inekler arası fark dahil; özet)
//     https://doi.org/10.3168/jds.2009-2235
// K11 Kızgınlık gününde yemlik süresi ~%21 daha kısa, yatma süresi de azalır (ikincil)

const REPRO = {
  cycleDays: 21, // [V] ± 1,5
  firstHeatAfterCalving: [25, 50], // [V]
  firstHeatAge: [300, 360], // düvede [V]
  waitingDays: 60, // doğumdan sonra gönüllü bekleme [V]
  heiferBreedingAge: 425, // 14 ay; kilo şartıyla birlikte aranır [V]
  heiferBreedingWeight: 0.55, // ergin kilonun oranı [K9]
  heatDetection: { cow: 0.6, heifer: 0.7 }, // kızgınlığın fark edilme oranı [V]
  conception: { cow: 0.47, heifer: 0.62 }, // sıcak, hastalık vb. düzeltmelerinden ÖNCE; gerçekleşen daha düşüktür [K1 ile K2 arası]
  checkDay: 35, // gebelik muayenesi [V]
  recheckDay: 62, // ikinci muayene [V]
  earlyLoss: { cow: 0.11, heifer: 0.06 }, // 36-60. gün [K3; muayeneden önceki kayıplar hariç, düve değeri V]
  lateLoss: 0.035, // 61-240. gün, yavru atma [ilk ayı K3, sonrası V]
  twins: { cow: 0.04, heifer: 0.01 }, // [K6; doğum sayısına göre bölüşüm V]
  maleRatio: 0.52, // [V]
  stillbirth: { cow: 0.035, heifer: 0.075, twin: 0.16 }, // [ortalaması K6; bölüşüm V]
  freemartin: 0.92, // erkek ikizi olan dişinin kısır olma olasılığı [V]
};

// peak: 3.+ laktasyonda en yüksek günlük süt (L), weight: ergin kilo, birth: doğum kilosu,
// gestation: [ilk doğum, sonraki doğumlar] gün [K5], slaughter: besi satış kilosu. Süt ve kilolar [V].
const BREEDS = {
  'Holstein (Siyah Alaca)': { peak: 33, female: 680, male: 1050, birth: 40, gestation: [277.9, 279.5], slaughter: 600 },
  Jersey: { peak: 25, female: 450, male: 680, birth: 27, gestation: [278.5, 280], slaughter: 420 },
  'Simental (Fleckvieh / Sarı Alaca)': { peak: 28, female: 720, male: 1150, birth: 43, gestation: [286.9, 286.9], slaughter: 650 },
  'Brown Swiss (Montofon / İsviçre Esmeri)': { peak: 29, female: 670, male: 1050, birth: 43, gestation: [287.3, 287.5], slaughter: 620 },
  'Angus (Aberdeen Angus)': { male: 1000, slaughter: 600 },
  'Limousin (Limuzin)': { male: 1100, slaughter: 630 },
};
const GESTATION_SD = 5; // [K5]

// Hastalıklar. risk: 100 laktasyonda (buzağı ve beside 100 hayvanda) vaka [ineklerde K8, buzağıda toplamı K7'ye
// yakın, beside V]. antibiotic: antibiyotik verilme oranı [V; mastitis ve ayakta K8 ile uyumlu].
// milkDays / meatDays: süt ve kesim arınması; gerçekte ilacın prospektüsüne göre değişir. Şiddet, süre ve ölüm oranları [V].
const DISEASES = {
  mastitis: { name: 'Mastitis (meme iltihabı)', risk: 24.4, days: [4, 7], milk: 0.7, intake: 0.9, lying: -0.8, antibiotic: 0.68, milkDays: [5, 8], meatDays: [10, 20], fatal: 0.01 },
  foot: { name: 'Topallık (ayak hastalığı)', risk: 14.5, days: [8, 14], milk: 0.92, intake: 0.88, lying: 2, antibiotic: 0.3, milkDays: [3, 5], meatDays: [10, 16], fatal: 0 },
  retained: { name: 'Eş (plasenta) atamama', risk: 7.4, window: [1, 1], days: [3, 5], milk: 0.92, intake: 0.9, lying: 0.8, antibiotic: 0.35, milkDays: [3, 5], meatDays: [8, 14], fatal: 0.005 },
  milkFever: { name: 'Süt humması (kalsiyum eksikliği)', risk: 1.9, window: [0, 2], days: [2, 3], milk: 0.8, intake: 0.6, lying: 4, antibiotic: 0, fatal: 0.05 },
  metritis: { name: 'Metritis (rahim iltihabı)', risk: 11.2, window: [4, 14], days: [4, 7], milk: 0.85, intake: 0.82, lying: 1.2, antibiotic: 0.75, milkDays: [3, 6], meatDays: [8, 16], fatal: 0.01 },
  ketosis: { name: 'Ketozis', risk: 8.6, window: [7, 35], days: [4, 7], milk: 0.83, intake: 0.78, lying: 1, antibiotic: 0, fatal: 0.005 },
  diarrhea: { name: 'Buzağı ishali', risk: 22, ages: [3, 28], days: [3, 6], intake: 0.6, lying: 1.5, antibiotic: 0.4, milkDays: [5, 8], meatDays: [10, 20], fatal: 0.12 },
  calfPneumonia: { name: 'Buzağı zatürresi', risk: 14, ages: [20, 65], days: [5, 8], intake: 0.65, lying: 1.5, antibiotic: 0.9, milkDays: [5, 8], meatDays: [14, 28], fatal: 0.1 },
  pneumonia: { name: 'Zatürre', risk: 10, ages: [180, 365], days: [5, 8], intake: 0.6, lying: 2, antibiotic: 0.95, milkDays: [5, 8], meatDays: [14, 28], fatal: 0.03 },
};

// Hastalık dışı ölüm (yıllık), sürüden çıkarma ve satın alma kuralları [V]
const HERD_RULES = {
  adultDeathPerYear: 0.015,
  calfDeathPerYear: 0.06,
  maxFailedServices: 6,
  maxOpenDays: 350,
  lowMilk: 8,
  maxParity: 7,
  maxFatteningAge: 600,
  freemartinSaleAge: 75,
  minCows: 20, // sağmal + kuru bu sayının altına inerse gebe düve alınır
  purchaseGapDays: 30,
};

// Standart sapmalar. lyingBetween: inekler arası fark [K10'a göre]. Diğerleri günden güne dalgalanmadır [V].
// lying ve feeding, nedensiz davranış uyarılarının sayısını doğrudan etkiler.
const NOISE = { lyingBetween: 1.8, milk: 0.04, lying: 0.9, feeding: 0.3, scale: 0.006 };

// Boyun sensörünün su başında geçen süre TAHMİNİ (dakika/gün) ve bir gidişteki ortalama süre. [V] varsayım:
// gerçek sensör verisi toplanınca güncellenmeli. Hayvanlar arası fark (between) ve günlük dalgalanma (noise)
// ortalamanın oranıdır: az içen hayvanda dalgalanma da dakika olarak küçüktür. Sıcakta artış da varsayımdır.
const DRINKING = {
  minutes: { sagmal: 32, kuru: 24, duve: 22, besi: 22, boga: 24, buzagi: [6, 18] }, // buzağı: doğumda → 180. gün
  between: 0.12, noise: 0.1, minutesPerVisit: 3.6, visitNoise: 1, heat: 0.02, appetite: 0.65,
};

// ---- Rastgele sayılar ----
const normal = (random, mean = 0, sd = 1) =>
  mean + sd * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
const clamp = (v, min, max) => Math.min(Math.max(v, min), max);
const between = (random, [min, max]) => min + Math.floor(random() * (max - min + 1));

// ---- Büyüme ----
// Yaşa (gün) göre ergin kilonun oranı; ara değerler doğrusal hesaplanır
const GROWTH = {
  female: [[60, 0.122], [180, 0.275], [365, 0.48], [425, 0.555], [730, 0.83], [1095, 0.92], [1460, 1]], // [K9 hedefleri; ara noktalar V]
  male: [[60, 0.085], [180, 0.19], [365, 0.39], [540, 0.575], [730, 0.74], [1095, 0.9], [1460, 1]],
};

function growthFraction(gender, age, birthFraction = gender === 'male' ? 0.038 : 0.06) {
  const points = [[0, birthFraction], ...GROWTH[gender]];
  const next = points.findIndex(([day]) => day > age);
  if (next === -1) return 1;
  const [d0, f0] = points[next - 1];
  const [d1, f1] = points[next];
  return f0 + ((age - d0) / (d1 - d0)) * (f1 - f0);
}

// Doğumdan sonra ilk 60 günde yaklaşık %7 kayıp, 250. güne kadar geri kazanım [V]
function bodyCondition(dim) {
  if (dim == null || dim >= 250) return 1;
  return dim <= 60 ? 1 - 0.07 * (dim / 60) : 0.93 + 0.07 * ((dim - 60) / 190);
}

// Yavru, sıvılar ve zarların toplam ağırlığı, kg (NRC 2001 denkleminin kg hali; 190. günden öncesi V)
const conceptus = (gestationDay, birthWeight) => {
  if (gestationDay <= 0) return 0;
  const base = gestationDay > 190 ? 18 + 0.665 * (gestationDay - 190) : 18 * Math.pow(gestationDay / 190, 3);
  return (base * birthWeight) / 45;
};

// ---- Süt ----
const PARITY_MILK = [0, 0.77, 0.92, 1]; // ilk, ikinci ve sonraki laktasyonun zirvesi [V]

/** Wood eğrisi. İlk laktasyonda zirve daha geç ve düşük, sonraki azalma daha yavaştır. */
function lactationCurve(dim, parity) {
  const peakDay = parity === 1 ? 80 : 55;
  const t = Math.max(dim, 1) / peakDay;
  return PARITY_MILK[Math.min(parity, 3)] * Math.pow(t, 0.2) * Math.exp(0.2 * (1 - t));
}

// Gebelik ilerledikçe süt azalır: 120. günden 220. güne kadar %18'e varan etki [V]
const pregnancyMilk = (gestationDay) => 1 - 0.18 * clamp((gestationDay - 120) / 100, 0, 1);

// ---- İklim (İç Anadolu'ya benzer günlük ortalama sıcaklık) [V] ----
function seasonalClimate(date) {
  const dayOfYear = (Date.parse(date + 'T00:00:00Z') - Date.parse(date.slice(0, 4) + '-01-01T00:00:00Z')) / 86400000;
  const season = Math.cos((2 * Math.PI * (dayOfYear - 203)) / 365.25); // 22 Temmuz'da 1, kış ortasında -1
  return { temp: 12 + 12.5 * season, humidity: 58 - 16 * season };
}

// Sıcaklık-nem indeksi (THI); simülasyonda 68'in üzerinde sıcak stresi başlar [V]
const heatIndex = (temp, humidity) => {
  const f = 1.8 * temp + 32;
  return f - (0.55 - 0.0055 * humidity) * (f - 58);
};

// Tohumlamadan önceki 21 günün ortalama THI değerine göre tutma çarpanı [yönü K4; İç Anadolu için etkisi daha düşük, V]
const heatFertility = (averageIndex) => clamp(1 - 0.05 * (averageIndex - 66), 0.4, 1);

// Sistemin beklenen doğum hesabında kullanması gereken süre (defter için ayrıca yazıldı)
const EXPECTED_GESTATION = {
  'Holstein (Siyah Alaca)': 279, Jersey: 280,
  'Simental (Fleckvieh / Sarı Alaca)': 287, 'Brown Swiss (Montofon / İsviçre Esmeri)': 287,
};

module.exports = {
  EXPECTED_GESTATION,
  REPRO, BREEDS, GESTATION_SD, DISEASES, HERD_RULES, NOISE, DRINKING,
  normal, clamp, between, growthFraction, bodyCondition, conceptus, lactationCurve, pregnancyMilk,
  seasonalClimate, heatIndex, heatFertility,
};
