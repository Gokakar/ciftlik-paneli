// Örnek veri: ani ve 30 günlük süt düşüşü, davranış sapması, antibiyotik arınması, kuru dönem, buzağı,
// yaklaşan doğum, aşı, kilo kontrolü, erkek besi hayvanı, laktasyon evreleri, su içme süresi, 3 kuşaklık pedigri,
// akrabalı yetiştirme uyarısı ve geçmişe dönük günlük/aylık rapor senaryoları.
// Çalıştırma:  npm run seed
// Tekrar çalıştırılabilir: yalnızca notu "Örnek kayıt" olan örnek inekler silinip yeniden eklenir.
require('dotenv').config();
const db = require('./db');
const { evaluateMilkDrop, evaluateMilkTrend, evaluateActivity, evaluateDrinking } = require('./services/milkAnalysis');
const { createInsemination } = require('./services/reproduction');
const { createVaccination } = require('./services/vaccinations');
const { recordWeight, savePlan } = require('./services/weights');
const { recordExit } = require('./services/herdExit');
const { saveMeasurement } = require('./services/bodyComposition');
const reportService = require('./services/reportService');
const { gestationDays } = require('./breeds');
const { today, addDays } = require('./utils/dates');

const NOTE = 'Örnek kayıt';
const r1 = (v) => Math.round(v * 10) / 10;
const now = today();

function addCow(tag, name, breed, weight, options = {}) {
  const { health = 'saglikli', gender = 'female', status = 'lactating', ageDays = null } = options;
  const birthDate = ageDays === null ? null : addDays(now, -ageDays);
  const { motherId = null, motherName = null, fatherId = null, fatherName = null, dim = null, lactation = 0, purity = null } = options;
  const calving = dim === null ? null : addDays(now, -dim); // dim: doğumdan bu yana geçen gün (sağım günü)
  return db
    .prepare(
      `INSERT INTO cows (tag_number, name, breed, gender, birth_date, status, current_weight, health_status, notes,
                         mother_id, mother_name, father_id, father_name, last_calving_date, lactation_number, breed_purity)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(tag, name, breed, gender, birthDate, status, weight, health, NOTE, motherId, motherName, fatherId, fatherName, calving, lactation, purity)
    .lastInsertRowid;
}

// Son N günün su başında geçen süresi ve gidiş sayısı (boyun sensörü tahmini; dizilerin son elemanı bugündür)
function addDrinking(cowId, minutes, visits) {
  const update = db.prepare('UPDATE daily_records SET drinking_minutes = ?, drinking_visits = ? WHERE cow_id = ? AND record_date = ?');
  minutes.forEach((m, i) => update.run(m, visits[i], cowId, addDays(now, i - (minutes.length - 1))));
}

// Son N günün kayıtları (dizilerin son elemanı bugündür)
function addDailyRecords(cowId, milk, lying, feeding) {
  const insert = db.prepare(
    `INSERT INTO daily_records (cow_id, record_date, milk_liters, lying_hours, feeding_hours)
     VALUES (?, ?, ?, ?, ?)`
  );
  milk.forEach((liters, i) => {
    insert.run(cowId, addDays(now, i - (milk.length - 1)), liters, lying[i], feeding[i]);
  });
}

// Beklenen doğuma verilen gün kalacak biçimde tohumlama tarihi
const inseminatedFor = (breed, daysToCalving) => addDays(now, daysToCalving - gestationDays(breed));

function addHealthEvent(cowId, daysAgo, diagnosis, treatment, milkUntil = null, meatUntil = null) {
  db.prepare(
    `INSERT INTO health_events
       (cow_id, event_date, diagnosis, treatment, is_resolved, is_antibiotic, milk_withdrawal_until, meat_withdrawal_until)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?)`
  ).run(cowId, addDays(now, -daysAgo), diagnosis, treatment, milkUntil ? 1 : 0, milkUntil, meatUntil);
}

// Hepsi birlikte eklenir; bir adım hata verirse hiçbir değişiklik kalmaz
const { sarikiz, menekse, zeytin, gonca, defne, pamuk, inbreeding } = db.transaction(() => {
  // Örnek hayvanlar birbirinin anne-babası olabildiği için tek komutla silinir.
  try {
    db.prepare('DELETE FROM cows WHERE notes = ?').run(NOTE);
  } catch (err) {
    if (err.code !== 'SQLITE_CONSTRAINT_FOREIGNKEY') throw err;
    throw new Error('Bir örnek hayvan, kendi hayvanınızın annesi, babası veya boğası olarak seçilmiş. Önce bu seçimi kaldırın; hiçbir kayıt değişmedi.');
  }

  // 1) Süt düşüşü: son gün süt ve yemlik süresi azalıyor, yatma süresi artıyor
  const sarikiz = addCow('TR-0421', 'Sarıkız', 'Holstein (Siyah Alaca)', 620);
  addHealthEvent(sarikiz, 2, 'Hafif topallık gözlemlendi', 'İzleniyor');
  addDailyRecords(
    sarikiz,
    [28, 29, 27.5, 28.5, 29, 28, 27.5, 18],
    [11.5, 11.8, 11.6, 11.4, 11.7, 12.4, 13.6, 15.2],
    [4.6, 4.5, 4.7, 4.6, 4.5, 4.1, 3.4, 2.3]
  );
  createInsemination({ cow_id: sarikiz, insemination_date: addDays(now, -25) }); // sonucu bekleniyor

  // 2) Antibiyotik arınması 3 gün sonra bitiyor: sağım kapısı sütü ayırmalı
  const benekli = addCow('TR-0422', 'Benekli', 'Jersey', 450, { health: 'tedavi' });
  addHealthEvent(benekli, 2, 'Mastitis', 'Meme içi antibiyotik', addDays(now, 3), addDays(now, 10));
  addDailyRecords(benekli, [20, 19.5, 19, 18.5], [12.2, 12.6, 12.9, 12.7], [4.2, 3.9, 3.8, 4]);

  // 3) Doğuma 58 gün; ilk deneme tutmadı, ikincisi gebelikle sonuçlandı
  const papatya = addCow('TR-0423', 'Papatya', 'Simental (Fleckvieh / Sarı Alaca)', 680);
  const papatyaDate = inseminatedFor('Simental (Fleckvieh / Sarı Alaca)', 58);
  createInsemination({ cow_id: papatya, insemination_date: addDays(papatyaDate, -21), is_pregnant: 0 });
  createInsemination({ cow_id: papatya, insemination_date: papatyaDate, is_pregnant: 1 });
  addDailyRecords(papatya, [13, 12.8, 12.5, 12.4], [12.8, 13, 13.1, 13.2], [4.4, 4.3, 4.4, 4.2]);

  // 4) Şap aşısına 3 gün
  const boncuk = addCow('TR-0424', 'Boncuk', 'Brown Swiss (Montofon / İsviçre Esmeri)', 600);
  createVaccination({
    cow_id: boncuk,
    vaccine_name: 'Şap',
    last_administered_date: addDays(now, -177),
    next_due_date: addDays(now, 3),
  });
  addDailyRecords(boncuk, [24, 24.5, 24.2, 24.4], [11.9, 12.1, 11.8, 12], [4.7, 4.8, 4.6, 4.7]);

  // 5) Doğum yarın, kuruda
  const kinali = addCow('TR-0425', 'Kınalı', 'Montbéliarde', 700, { status: 'dry' });
  createInsemination({ cow_id: kinali, insemination_date: inseminatedFor('Montbéliarde', 1), is_pregnant: 1 });

  // 6) Kilo kontrolleri (30 günde bir): Sarıkız bugün, Boncuk 5 gün sonra
  recordWeight({ cow_id: sarikiz, weight_kg: 628, weighed_date: addDays(now, -60) });
  recordWeight({ cow_id: sarikiz, weight_kg: 620, weighed_date: addDays(now, -30) });
  savePlan({ cow_id: sarikiz, next_date: now, interval_days: 30 });
  recordWeight({ cow_id: boncuk, weight_kg: 600, weighed_date: addDays(now, -25) });
  savePlan({ cow_id: boncuk, next_date: addDays(now, 5), interval_days: 30 });

  // 7) Erkek besi hayvanı (15 aylık): besi rasyonu, kilo artışı ve et/yağ oranı (değerler yalnızca gösterim içindir)
  const karabas = addCow('TR-0426', 'Karabaş', 'Angus (Aberdeen Angus)', 480, {
    gender: 'male',
    status: 'fattening',
    ageDays: 460,
  });
  [[150, 310], [112, 352], [80, 394], [40, 441], [5, 480]].forEach(([daysAgo, kg]) =>
    recordWeight({ cow_id: karabas, weight_kg: kg, weighed_date: addDays(now, -daysAgo) })
  );
  saveMeasurement({ cow_id: karabas, measured_date: addDays(now, -80), meat_percent: 66, fat_percent: 15, method: 'uzman' });
  saveMeasurement({ cow_id: karabas, measured_date: addDays(now, -5), meat_percent: 64, fat_percent: 18, method: 'uzman' });

  // Soy ağacı: Çiçek 20 gün önce satıldı, kayıtları ve yavruları (Papatya, Minik) görünmeye devam eder
  const cicek = addCow('TR-0431', 'Çiçek', 'Simental (Fleckvieh / Sarı Alaca)', 690, { ageDays: 2600, lactation: 4 });
  addHealthEvent(cicek, 200, 'Tırnak bakımı', 'Tırnak kesimi');
  recordWeight({ cow_id: cicek, weight_kg: 690, weighed_date: addDays(now, -30) });
  db.prepare('UPDATE cows SET mother_id = ?, birth_date = ? WHERE id = ?').run(cicek, addDays(now, -1500), papatya);
  recordExit(cicek, { exit_type: 'sold', exit_date: addDays(now, -20), exit_note: 'Örnek satış' });

  // 8) Buzağı (60 günlük): yetişkin yem, süt ve tohumlama planı kapalı
  const minik = addCow('TR-0427', 'Minik', 'Simental (Fleckvieh / Sarı Alaca)', 85, {
    status: 'calf',
    ageDays: 60,
    motherId: cicek,
    fatherName: 'Sperma SIM-2201',
  });
  recordWeight({ cow_id: minik, weight_kg: 72, weighed_date: addDays(now, -15) });
  recordWeight({ cow_id: minik, weight_kg: 82, weighed_date: addDays(now, -1) });

  // 9) Kuruda inek (doğuma 40 gün): günlük süt girişi kapalı, kuru dönem rasyonu
  const duru = addCow('TR-0428', 'Duru', 'Holstein (Siyah Alaca)', 660, { status: 'dry' });
  createInsemination({ cow_id: duru, insemination_date: inseminatedFor('Holstein (Siyah Alaca)', 40), is_pregnant: 1 });

  // 10) 30 günde 27 litreden 20 litreye kademeli düşüş: günlük fark %15'e ulaşmaz, 30 günlük uyarı çıkar
  const menekse = addCow('TR-0429', 'Menekşe', 'Holstein (Siyah Alaca)', 640);
  const month = Array.from({ length: 30 }, (_, i) => i);
  addDailyRecords(
    menekse,
    month.map((i) => Math.round((27 - i * 0.24 + (i % 3) * 0.2) * 10) / 10),
    month.map((i) => 11.6 + (i % 2) * 0.3),
    month.map((i) => 4.5 - (i % 2) * 0.2)
  );

  // 11) Süt normal, ama yatma süresi kendi ortalamasından (11,6 saat) 4 saat fazla
  const zeytin = addCow('TR-0430', 'Zeytin', 'Brown Swiss (Montofon / İsviçre Esmeri)', 610);
  addDailyRecords(
    zeytin,
    [23.5, 23.8, 23.4, 23.7, 23.6, 23.9, 23.5, 23.2],
    [11.5, 11.8, 11.4, 11.7, 11.6, 11.5, 11.7, 15.6],
    [4.6, 4.5, 4.6, 4.4, 4.5, 4.6, 4.5, 4.3]
  );

  // 12) Erken laktasyon (2. laktasyon, 35. gün): süt 30 günde %12 azaldı. Bu dönemde süt artmalıdır;
  //     %15'in altındaki düşüş de önemli uyarı verir (ketozis gibi riskler)
  const gonca = addCow('TR-0432', 'Gonca', 'Holstein (Siyah Alaca)', 610, { dim: 35, lactation: 2 });
  addDailyRecords(
    gonca,
    month.map((i) => Math.round((30 - i * 0.18 + (i % 2) * 0.2) * 10) / 10),
    month.map((i) => r1(11.4 + (i % 2) * 0.3)),
    month.map((i) => r1(4.6 - (i % 2) * 0.2))
  );

  // 13) Geç laktasyon (3. laktasyon, 240. gün): süt 30 günde yaklaşık %17 azaldı. Bu dönemde beklenen azalmadır;
  //     uyarı yalnızca "Takip" grubunda görünür
  const defne = addCow('TR-0433', 'Defne', 'Simental (Fleckvieh / Sarı Alaca)', 700, { dim: 240, lactation: 3 });
  addDailyRecords(
    defne,
    month.map((i) => Math.round((22 - i * 0.18 + (i % 2) * 0.2) * 10) / 10),
    month.map((i) => r1(12 + (i % 2) * 0.3)),
    month.map((i) => r1(4.4 - (i % 2) * 0.2))
  );

  // 14) Su başında geçen süre son 2 günde yaklaşık %45 azaldı (boyun sensörü tahmini); süt ve yemlik normal
  const pamuk = addCow('TR-0434', 'Pamuk', 'Jersey', 440, { dim: 120, lactation: 1 });
  addDailyRecords(
    pamuk,
    [21, 21.4, 20.8, 21.2, 21, 20.9, 21.3, 21.1, 20.8, 21],
    [12, 12.3, 11.9, 12.1, 12.2, 12, 11.8, 12.1, 12, 12.2],
    [4.5, 4.6, 4.4, 4.5, 4.6, 4.5, 4.4, 4.6, 4.5, 4.4]
  );
  addDrinking(
    pamuk,
    [30, 31, 29, 30.5, 29.5, 30, 31, 30, 16.5, 16.4],
    [8, 9, 8, 8, 9, 8, 9, 8, 4, 5]
  );

  // 15) Pedigri: üç kuşak (Nazlı → Gül → İnci) ve ortak boğa kodları. Nazlı'nın annesi sistemde kayıtlı değil
  //     (yalnızca küpesi bilinir). Zeytin de BOĞA-TR01 kızıdır (Nazlı'nın baba bir kardeşi).
  //     Nazlı ve Gül'ün 2,5 aylık süt geçmişi, aylık raporda önceki ayla kıyaslama yapılabilsin diye eklenir.
  const HOLSTEIN = 'Holstein (Siyah Alaca)';
  const nazli = addCow('TR-0435', 'Nazlı', HOLSTEIN, 660, {
    ageDays: 2900, dim: 150, lactation: 5, motherName: 'TR-0101', fatherName: 'BOĞA-TR01', purity: 'Saf Irk',
  });
  const gul = addCow('TR-0436', 'Gül', HOLSTEIN, 620, {
    ageDays: 1800, dim: 70, lactation: 2, motherId: nazli, fatherName: 'BOĞA-TR02', purity: 'Saf Irk',
  });
  const inci = addCow('TR-0437', 'İnci', HOLSTEIN, 410, {
    ageDays: 480, status: 'heifer', motherId: gul, fatherName: 'BOĞA-TR03', purity: 'Saf Irk',
  });
  db.prepare('UPDATE cows SET father_name = ? WHERE id = ?').run('BOĞA-TR01', zeytin);
  const history = (days) => Array.from({ length: days }, (_, i) => i);
  const nazliDays = history(75);
  addDailyRecords(
    nazli,
    nazliDays.map((i) => r1(27.5 - i * 0.04 + (i % 3) * 0.3)),
    nazliDays.map((i) => r1(11.8 + (i % 2) * 0.3)),
    nazliDays.map((i) => r1(4.5 - (i % 2) * 0.2))
  );
  const gulDays = history(65);
  addDailyRecords(
    gul,
    gulDays.map((i) => r1(29 + Math.min(i, 40) * 0.08 + (i % 3) * 0.3)),
    gulDays.map((i) => r1(11.5 + (i % 2) * 0.3)),
    gulDays.map((i) => r1(4.7 - (i % 2) * 0.2))
  );

  // 16) Akrabalı yetiştirme: İnci'ye annesinin babası (dedesi) BOĞA-TR02 seçilince kayıt onaysız yapılmaz.
  //     Uyarı görüldükten sonra başka boğa (BOĞA-TR04) kullanılır.
  const inbreeding = (() => {
    try {
      createInsemination({ cow_id: inci, insemination_date: addDays(now, -6), sire_code: 'boğa-tr02' });
      return null;
    } catch (err) {
      return err.data && err.data.inbreedingWarning ? err.message : null;
    }
  })();
  createInsemination({ cow_id: inci, insemination_date: addDays(now, -6), sire_code: 'BOĞA-TR04' });

  return { sarikiz, menekse, zeytin, gonca, defne, pamuk, inbreeding };
})();

// Uyarı değerlendirmeleri (uyarı + AI raporu). process.exit çağrılmaz:
// aksi halde arka plandaki rapor kaydedilmeden program kapanır.
const drop = evaluateMilkDrop(sarikiz, now);
const trend = evaluateMilkTrend(menekse, now);
const activity = evaluateActivity(zeytin, now);
const earlyTrend = evaluateMilkTrend(gonca, now);
const lateTrend = evaluateMilkTrend(defne, now);
// Düşüş dün başladı: uyarı dün açılır, bugün aynı yönde tekrar açılmaz
const drinking = evaluateDrinking(pamuk, addDays(now, -1)) || evaluateDrinking(pamuk, now);

console.log('✅ Örnek inekler eklendi:');
console.log('   TR-0421 Sarıkız  — süt düşüşü + değişen yatma/yemlik süresi, kilo kontrolü bugün');
console.log('   TR-0422 Benekli  — antibiyotik arınması (3 gün daha)');
console.log('   TR-0423 Papatya  — doğuma 58 gün');
console.log('   TR-0424 Boncuk   — şap aşısına 3 gün, kilo kontrolüne 5 gün');
console.log('   TR-0425 Kınalı   — doğum yarın');
console.log('   TR-0426 Karabaş  — erkek besi hayvanı, kilo grafiği + örnek et/yağ oranı');
console.log('   TR-0427 Minik    — buzağı (60 günlük), yetişkin planı kapalı');
console.log('   TR-0428 Duru     — kuruda, süt girişi kapalı');
console.log('   TR-0429 Menekşe  — 30 günlük kademeli süt düşüşü');
console.log('   TR-0430 Zeytin   — yatma süresi ortalamasından saptı');
console.log('   TR-0431 Çiçek    — 20 gün önce satıldı, yavruları: Papatya ve Minik');
console.log('   TR-0432 Gonca    — erken laktasyon (2. laktasyon, 35. gün), 30 günde %12 süt düşüşü');
console.log('   TR-0433 Defne    — geç laktasyon (3. laktasyon, 240. gün), beklenen süt azalması');
console.log('   TR-0434 Pamuk    — su başında geçen süre son 2 günde ~%45 azaldı (sensör tahmini)');
console.log('   TR-0435 Nazlı    — 3 kuşaklık pedigri: Nazlı → Gül (TR-0436) → İnci (TR-0437), boğalar BOĞA-TR01/02/03');
console.log(inbreeding
  ? '🧬 Akrabalık uyarısı: İnci için dedesi BOĞA-TR02 seçilince onay istendi; BOĞA-TR04 ile kaydedildi'
  : '❌ Akrabalık uyarısı beklendiği gibi oluşmadı');
console.log(drop ? `⚠  Ani düşüş uyarısı: %${drop.drop_percent}` : '❌ Ani düşüş uyarısı oluşmadı');
console.log(trend ? `⚠  30 günlük düşüş uyarısı: %${trend.drop_percent}` : '❌ 30 günlük düşüş uyarısı oluşmadı');
console.log(activity ? '⚠  Davranış uyarısı oluştu (yatma süresi)' : '❌ Davranış uyarısı oluşmadı');
console.log(earlyTrend && earlyTrend.priority === 'high'
  ? `⚠  Erken laktasyon 30 günlük düşüş uyarısı (önemli): %${earlyTrend.drop_percent}`
  : '❌ Erken laktasyon uyarısı beklendiği gibi oluşmadı');
console.log(lateTrend && lateTrend.priority === 'watch'
  ? `👀 Geç laktasyon 30 günlük düşüş (takip): %${lateTrend.drop_percent}`
  : '❌ Geç laktasyon uyarısı beklendiği gibi oluşmadı');
console.log(drinking
  ? `⚠  Su içme süresi uyarısı: %${Math.abs(JSON.parse(drinking.details).diff_percent)} azalma`
  : '❌ Su içme süresi uyarısı oluşmadı');
// Geçmişe dönük örnek raporlar: son 7 günün günlük raporları ve geçen ayın aylık raporu.
// Veritabanında kendi hayvanlarınız varsa üretilmez; raporlar onların verisini de içerirdi.
const ownAnimals = db.prepare('SELECT COUNT(*) AS n FROM cows WHERE notes IS NOT ?').get(NOTE).n;
if (ownAnimals) {
  console.log('ℹ  Kendi hayvanlarınız da kayıtlı olduğu için örnek raporlar üretilmedi');
} else {
  for (let i = 6; i >= 0; i--) reportService.generate('daily', addDays(now, -i));
  const lastMonth = addDays(`${now.slice(0, 7)}-01`, -1).slice(0, 7);
  const monthly = reportService.generate('monthly', lastMonth);
  const change = monthly.payload.milk.change_percent;
  console.log(`📊 Örnek raporlar: son 7 günün günlük raporu ve ${lastMonth} aylık raporu (önceki aya göre süt ${change == null ? 'kıyas yok' : (change > 0 ? '+' : '') + change + '%'})`);
}
console.log('Sunucuyu başlatıp paneli açın:  npm start  →  http://localhost:3000');
