// Sığır ırkları — verim tipine göre gruplu liste.
// Yeni inek ekleme formundaki açılır liste ve sunucu doğrulaması buradan beslenir.

const BREED_GROUPS = [
  {
    type: 'sut',
    label: 'Sütçü Irklar',
    breeds: [
      { name: 'Holstein (Siyah Alaca)', info: 'En yaygın süt ırkı, yıllık 8.000–12.000 L süt' },
      { name: 'Jersey', info: 'Süt yağı ve protein oranı en yüksek ırk' },
      { name: 'Ayrshire (Dunlop)', info: 'Dayanıklı yapı, yüksek süt kalitesi' },
      { name: 'Guernsey', info: 'Sarı renkli, yağ ve beta-karoten oranı yüksek süt' },
    ],
  },
  {
    type: 'et',
    label: 'Etçi Irklar',
    breeds: [
      { name: 'Angus (Aberdeen Angus)', info: 'Yüksek et kalitesi (mermerleşme), kolay doğum' },
      { name: 'Hereford', info: 'Meraya uyumlu, dayanıklı' },
      { name: 'Charolais (Şarole)', info: 'İri yapılı, hızlı canlı ağırlık artışı' },
      { name: 'Limousin (Limuzin)', info: 'Yüksek karkas randımanı, yağsız et' },
      { name: 'Belgian Blue (Belçika Mavisi)', info: 'Çift kaslı, çok yüksek et verimi' },
      { name: 'Piemontese', info: 'Yağsız ve yumuşak etli' },
      { name: 'Wagyu', info: 'Yoğun mermerleşmeli lüks et' },
      { name: 'Brahman / Zebu', info: 'Sıcağa ve hastalıklara çok dayanıklı' },
    ],
  },
  {
    type: 'kombine',
    label: 'Kombine Irklar (Süt + Et)',
    breeds: [
      { name: 'Simental (Fleckvieh / Sarı Alaca)', info: '6.000–9.000 L süt, erkek buzağılarda yüksek besi performansı' },
      { name: 'Brown Swiss (Montofon / İsviçre Esmeri)', info: 'Sert iklime dayanıklı, peynirlik süt' },
      { name: 'Montbéliarde', info: 'Yüksek süt kalitesi, uzun ömürlü' },
      { name: 'Normande', info: 'Yüksek süt yağı/proteini, kaliteli et' },
      { name: 'Shorthorn', info: 'Sütçü ve etçi tipleri bulunan İngiliz ırkı' },
    ],
  },
];

// Ortalama gebelik süresi (gün). Güvenilir veya birbiriyle uyumlu veri bulunamayan ırklarda 280 kullanılır.
const DEFAULT_GESTATION_DAYS = 280;
const GESTATION_DAYS = {
  'Holstein (Siyah Alaca)': 279,
  Jersey: 280,
  'Ayrshire (Dunlop)': 282,
  Hereford: 286,
  'Charolais (Şarole)': 287,
  'Brahman / Zebu': 292,
  'Simental (Fleckvieh / Sarı Alaca)': 287,
  'Brown Swiss (Montofon / İsviçre Esmeri)': 287,
  Shorthorn: 284,
};
const gestationDays = (breed) => GESTATION_DAYS[breed] || DEFAULT_GESTATION_DAYS;

const GENDERS = [
  { value: 'female', label: 'Dişi' },
  { value: 'male', label: 'Erkek' },
];

// Irk adı → verim tipi ('sut' | 'et' | 'kombine'); listede yoksa null
function breedType(name) {
  for (const g of BREED_GROUPS) {
    if (g.breeds.some((b) => b.name === name)) return g.type;
  }
  return null;
}

module.exports = { BREED_GROUPS, GENDERS, breedType, gestationDays };
