// Başlangıç sürüsü: 30 hayvan (22 dişi, 8 erkek) ve sonradan katılan hayvanların adları.
// role: senaryolarda kullanılan özel hayvanlar; senaryoları bitene kadar satılmaz ve kendiliğinden ölmez.
// milk: hayvanın bu laktasyondaki en yüksek günlük sütü, dim: doğumdan bu yana geçen gün, parity: doğum sayısı.
// due: sistemdeki beklenen doğumun simülasyon günü. calveOn: gerçek doğum günü (verilmezse ırka göre rastgele).

const HOLSTEIN = 'Holstein (Siyah Alaca)';
const SIMENTAL = 'Simental (Fleckvieh / Sarı Alaca)';
const JERSEY = 'Jersey';
const SWISS = 'Brown Swiss (Montofon / İsviçre Esmeri)';
const ANGUS = 'Angus (Aberdeen Angus)';
const LIMOUSIN = 'Limousin (Limuzin)';

// Doğum aralığı yaklaşık 13 ay kabul edilerek yaş hesaplanır
const adultAge = (parity, dim) => 740 + (parity - 1) * 395 + dim;
const sagmal = (name, breed, weight, milk, dim, parity, extra = {}) =>
  ({ name, breed, weight, milk, dim, parity, ageDays: adultAge(parity, dim), gender: 'female', group: 'sagmal', ...extra });
const kuru = (name, breed, weight, milk, parity, extra) =>
  ({ name, breed, weight, milk, dim: 330, parity, ageDays: adultAge(parity, 330), gender: 'female', group: 'kuru', ...extra });
const duve = (name, breed, weight, ageDays, extra = {}) =>
  ({ name, breed, weight, ageDays, parity: 0, gender: 'female', group: 'duve', ...extra });
const erkek = (name, breed, weight, ageDays, group = 'besi', extra = {}) =>
  ({ name, breed, weight, ageDays, gender: 'male', group, ...extra });

// Başlangıçtaki aile bağları: [yavru, anne, baba]. Böylece bu hayvanların yavrularında büyükanne de görünür.
const FAMILIES = [
  ['Lale', 'Duru', null],
  ['Boncuk', 'Sakız', null],
  ['Yaman', null, 'Koçero'],
  ['Poyraz', null, 'Koçero'],
];

const HERD = [
  // 16 sağmal
  sagmal('Papatya', HOLSTEIN, 640, 36, 60, 2, { role: 'mastitis' }),
  sagmal('Menekşe', HOLSTEIN, 655, 37, 70, 3, { role: 'sinsi' }),
  sagmal('Benekli', SIMENTAL, 690, 29, 95, 3, { role: 'ciftTedavi' }),
  sagmal('Nazlı', SIMENTAL, 720, 27, 245, 4, { role: 'gebeSagmal', due: 75 }),
  sagmal('Ceylan', SWISS, 650, 27, 225, 5, { role: 'olecek', due: 95 }),
  sagmal('Kiraz', HOLSTEIN, 620, 33, 80, 2),
  sagmal('Rekor', HOLSTEIN, 720, 52, 45, 3, { role: 'rekor' }),
  sagmal('Cılız', JERSEY, 380, 13, 150, 4),
  sagmal('Gülüş', JERSEY, 440, 25, 100, 3),
  sagmal('Yıldız', HOLSTEIN, 660, 39, 50, 4),
  sagmal('Sümbül', SWISS, 640, 29, 160, 2, { due: 195 }),
  sagmal('Zeytin', HOLSTEIN, 650, 35, 190, 3, { due: 165 }),
  sagmal('Badem', SIMENTAL, 690, 28, 130, 2, { due: 225 }),
  sagmal('Fındık', JERSEY, 430, 23, 90, 2),
  sagmal('Lale', HOLSTEIN, 570, 28, 65, 1),
  sagmal('Boncuk', SWISS, 560, 23, 25, 1, { role: 'tartiHatasi' }),
  // 4 kurudaki gebe
  kuru('Kınalı', SIMENTAL, 760, 29, 3, { role: 'erkenDogum', due: 12, calveOn: 4 }),
  kuru('Duru', HOLSTEIN, 720, 37, 4, { role: 'normalDogum', due: 20, calveOn: 20 }),
  kuru('Sakız', SWISS, 715, 29, 2, { role: 'gecDogum', due: 28, calveOn: 34 }),
  kuru('İnci', HOLSTEIN, 700, 35, 3, { role: 'yavruAtan', due: 60, calveOn: Infinity }),
  // 2 düve
  duve('Damla', HOLSTEIN, 340, 380),
  duve('Pamuk', SIMENTAL, 365, 387),
  // 6 besi, 1 boğa, 1 buzağı
  erkek('Karabaş', ANGUS, 320, 300, 'besi', { role: 'hastaErkek' }),
  erkek('Yaman', SIMENTAL, 410, 350),
  erkek('Tosun', LIMOUSIN, 455, 390),
  erkek('Poyraz', SIMENTAL, 280, 260),
  erkek('Bora', ANGUS, 500, 480),
  erkek('Efe', LIMOUSIN, 235, 205),
  erkek('Koçero', SIMENTAL, 1250, 1800, 'boga', { role: 'boga' }),
  erkek('Minik', SIMENTAL, 95, 60, 'buzagi', { role: 'buzagi' }), // 120. günde 180 günlük olur
];

// Satın alınır; doğum tarihi sisteme girilmez
const REPLACEMENT = sagmal('Umut', HOLSTEIN, 640, 34, 75, 2, { role: 'yeni', hideBirthDate: true });
// Sürü küçülünce satın alınan gebe düve (doğumuna 90 gün var)
const pregnantHeifer = (name, day) => duve(name, HOLSTEIN, 560, 650, { due: day + 90, bought: true });

const NAMES = {
  female: ('Çiçek Yonca Nergis Karanfil Defne Sarı Gelincik Mercan İpek Elmas Ayça Sevda Pınar Zümrüt Nilüfer Şeker Bahar Yasemin '
    + 'Reyhan Cemre Esmer Fulya Begonya Kumru Maviş Suna Gonca Petek Safir Mimoza Ceviz Leylak Çilek Dilber Hanım Güneş Kardelen '
    + 'Ahu Pelin Sedef Narin Alaca Ebru Hilal Meltem Nur Selvi Sultan Tomurcuk Vişne').split(' '),
  male: ('Aslan Boran Çakır Demir Doru Fırtına Gökhan Kartal Kaya Kömür Köroğlu Paşa Pehlivan Rüzgar Sarp Şahin Şimşek Tayfun Toprak '
    + 'Volkan Yağız Yiğit Zorba Alp Ateş Barut Baron Cesur Duman Ejder Gazi Hızır Kılıç Korkut Mert Pars Tarçın Uğur').split(' '),
};

module.exports = { FAMILIES, HERD, REPLACEMENT, NAMES, pregnantHeifer };
