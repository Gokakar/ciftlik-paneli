# 🐄 Büyükbaş Çiftlik Yönetim Paneli

Süt ineklerinin bireysel verilerini takip eden, süt veriminde **büyük çaplı düşüş** yaşandığında otomatik uyarı veren ve yapay zeka destekli neden-sonuç analizi sunan web uygulaması.

## Özellikler

- **İnek Profilleri** — küpe no, ırk, kilo, sağlık durumu ve hastalık geçmişi.
- **Pedigri ve Soy Ağacı** — anne, baba, büyükanne ve büyükbaba; hayvanın kaç yavrusu olduğu ve hangileri olduğu. Anne sistemde yoksa yalnızca küpesi, baba sürüde yoksa boğa/sperma kodu (ör. `BOĞA-TR01`) yazılır. Irk saflığı (Saf Irk / Melez) ve annenin ortalama günlük süt verimi gösterilir; sistemdeki anneye tıklanınca onun sayfası açılır. Doğum kaydında canlı buzağılar anne ve babasıyla birlikte eklenir.
- **Akrabalı Yetiştirme Uyarısı** — tohumlamada seçilen boğa ineğin babası, anne veya baba tarafından dedesi, kendi yavrusu/torunu ya da kardeşiyse kayıt hemen yapılmaz; onay penceresi çıkar. Kodlar büyük-küçük harf, Türkçe karakter, boşluk ve tire farkı gözetilmeden karşılaştırılır (`BOĞA-TR01` = `boga tr01`).
- **Raporlar ve Bildirim Merkezi** — ana sayfada günlük, aylık ve yıllık raporlar. Günlük rapor her akşam 20:00'de, aylık ve yıllık rapor dönem bitince kendiliğinden üretilir (sunucu o saatte kapalıysa açılınca tamamlanır); **Şimdi Rapor Üret** ile istenen an güncel rapor alınır. Önceki döneme göre yeşil ▲ / kırmızı ▼ değişim yüzdesi, aylık ve yıllık raporda Claude'un **Yönetici Özeti** (öne çıkan 3 durum, 2 aksiyon), **CSV İndir** (Excel için) ve **PDF / Yazdır**.
- **Ayrılanlar** — satılan, ölen veya kesilen hayvan silinmez; tarih ve notla işaretlenir. Süt, sağlık, kilo, üreme ve soy ağacı kayıtları saklanır. Yanlış işlem geri alınabilir. Antibiyotik arınması sürerken satış veya kesim onay ister.
- **Dönem Takibi** — sağmal, kuruda, düve, buzağı veya besi. Doğum tarihi girilen hayvan `CALF_AGE_DAYS` (varsayılan 180) güne kadar otomatik buzağı sayılır; sonra dişi düve, erkek besi olur. Kurudaki ineğe ve düveye süt girilemez; son 60 gündeki doğum kaydedilince inek sağmal olur. Durumu seçilmemiş dişiye yem hesaplanmaz.
- **Veri Doğrulama** — süt 0–80 litre; geçersiz veya ileri tarihli kayıt reddedilir. Önceki tartımdan %15'ten veya 50 kg'dan fazla farklı kilo onay ister; geçen süredeki olağan büyüme ve doğumdaki kilo kaybı için sınır genişler.
- **Günlük Veri Takibi** — süt verimi kaydı; yatma ve yemlik süresi sensörden gelir.
- **Laktasyon Takibi** — her inekte laktasyon sayısı ve son doğum tarihi. Sağım günü (DIM, doğumdan bu yana geçen gün) ve evre otomatik hesaplanır: 0–100 erken, 101–200 orta, 201+ geç; kurudaki inek "Kuru Dönem". Hayvanın sayfasında rozet olarak görünür (ör. "2. Laktasyon • 48. Gün (Erken Dönem)"). Gebe veya kurudaki ineğe **Doğum Gerçekleşti** düğmesi: laktasyon sayısı 1 artar, son doğum tarihi güncellenir, inek sağmal olur. Sağımdayken satın alınan inekte bu iki bilgi Düzenle bölümünden girilir.
- **Su İçme Süresi (sensör tahmini)** — boyun sensörü (MPU6050) su başında geçen süreyi (dakika) ve su başına gidiş sayısını tahmin eder. Bu bir **litre ölçümü değildir**. Hayvanın kendi ortalamasından belirgin sapmada uyarı verilir.
- **Kilo Kontrolü** — tek inek veya tüm sürü için tartım tarihi ve tekrar süresi; tartım girilince kilo, yem hesabı ve sıradaki tarih güncellenir.
- **Erkek hayvanlar** — süt yerine kilo grafiği, günlük ortalama kilo değişimi ve girilen ölçümlerden et/yağ oranı.
- **Bildirimler** — kilo kontrolü ve doğum için 5 gün kala, 1 gün kala ve o gün. Tarayıcı bildirimi için panelin açık olması gerekir.
- **Yem Rasyonları** — sağmal, kuru dönem, düve ve besi için ayrı karışım. Sağmalda miktar kilo ve süte göre hesaplanır. Kuru dönem ve düve rasyonunu uzman belirlemelidir; girilmeden yem hesaplanmaz. İlk kurulumdaki sağmal karışımı yalnızca örnektir ve değiştirilene kadar uyarı gösterir.
- **Üreme Takibi** — tohumlama, gebelik sonucu, doğum kaydı ve çiftlik geneli gebelik oranı. Beklenen doğum ırka göre hesaplanır (ör. Holstein 279, Simental ve Esmer 287 gün; verisi olmayan ırklarda 280).
- **Yaklaşan Görevler** — aşıya 5, kuruya çekilmeye (doğuma) 60, doğum öncesi aşıya 30, kilo kontrolüne ve doğuma 5 gün kala uyarı.
- **Sağım Kapısı** — süt arınması veya ağız sütü dönemindeki ineğin sütünü tanktan ayıran API ve test aracı. Antibiyotikte dişi için süt ve kesim, erkek için kesim arınması girilir.
- **Akıllı Uyarı Sistemi** — ani süt düşüşü (varsayılan **%15**), laktasyon evresine göre 30 günlük kademeli düşüş, yatma/yemlik süresinde ve su başında geçen sürede sapma. Her hayvanın sayfasında kapalı bir **Uyarılar** kutusu vardır (uyarı yoksa "Uyarı yok" yazar); basınca açılır, istenince kapatılır. Üstteki genel Uyarılar bölümü de kapatılabilir ve bu tercih hatırlanır. Uyarılar **önemli** ve **takip** olarak ayrılır; aynı gün birçok hayvanda çıkanlar **sürü geneli** olarak toplanır. Uygun dişilerde **olası kızgınlık** gösterilir.
- **Yapay Zeka Raporu** — önemli uyarıda (olası kızgınlık hariç) hayvanın son verileri (süt, kilo, yatma/yemlik süresi, su başında geçen süre, sağlık, arınma, doğum, laktasyon sayısı, sağım günü ve evresi, gebelik, rasyon) Claude'a gönderilir; olası nedenler ve önlemler kısa bir raporla sunulur. Takip uyarılarında istek gönderilmez.
- **Kullanışlı Arayüz** — ana sayfada tıklanabilir özet kutuları, uyarılar, aciliyete göre işler ve sürü dağılımı. Hayvanlar sayfasında Türkçe karakter gerektirmeyen arama, filtreler ve sekmeli hayvan sayfası. Bilgisayarda sol, telefonda alt menü; tarayıcının geri düğmesi çalışır.

## Teknoloji

| Katman | Seçim |
|---|---|
| Backend | Node.js + Express |
| Veritabanı | SQLite (`better-sqlite3`) — kurulum gerektirmez |
| Yapay Zeka | Anthropic Claude API (`claude-opus-4-8`) |
| Arayüz | HTML + Tailwind CSS + Chart.js (Clean UI) |

## Kurulum

```bash
npm install
cp .env.example .env        # ardından .env içine ANTHROPIC_API_KEY ekleyin
npm run seed                # (opsiyonel) 17 örnek hayvan, örnek pedigri ve raporlar ekler
npm start                   # http://localhost:3000
```

> API anahtarı olmadan da panel çalışır; yalnızca AI raporu yerine ham veri gösterilir.

## Erişim ve Güvenlik

- **Panel:** `.env` içinde `PANEL_PASSWORD` yoksa panel yalnızca sunucunun çalıştığı bilgisayardan açılır.
  Şifre yazılırsa her cihazdan şifreyle girilir. Oturum 30 gün sürer, şifre değişince kapanır. Art arda 5 hatalı denemede giriş 1 dakika bekletilir.
- **Cihazlar:** sensör ve sağım kapısı uçları `DEVICE_API_KEY` ile çağrılır (`X-Api-Key` başlığı). Anahtar yoksa bu uçlar
  yalnızca sunucunun bilgisayarından çağrılabilir. Panele giriş yapmış kullanıcı da bu uçları kullanabilir (Sağım Kapısı Testi).
- Bağlantı şifrelenmez (HTTP). Paneli yalnızca çiftliğin kendi ağında kullanın, internete açmayın.
- Yapay zeka raporu gösterilmeden önce temizlenir (DOMPurify). Hata veren rapor panelden yeniden istenebilir;
  sunucu kapanırken yarım kalan raporlar açılışta yeniden hazırlanır (okunmuş uyarılar hariç).

## Mimari

```
1546/
├── src/
│   ├── server.js              # Express giriş noktası
│   ├── auth.js                # Panel şifresi ve cihaz anahtarı
│   ├── db.js                  # SQLite bağlantısı + şema kurulumu
│   ├── schema.sql             # Tablolar ve ilişkiler
│   ├── seed.js                # Örnek veri
│   ├── breeds.js              # Irklar, gebelik süreleri ve cinsiyet seçenekleri
│   ├── defaultRation.js       # İlk kurulumdaki örnek sağmal karışımı
│   ├── utils/                 # Tarih ve HTTP yardımcıları
│   ├── routes/
│   │   ├── cows.js            # Hayvan profilleri, sağlık kayıtları, sürüden çıkarma
│   │   ├── pedigree.js        # Soy ağacı
│   │   ├── dailyRecords.js    # Günlük veri + uyarılar
│   │   ├── feed.js            # Yem rasyonu
│   │   ├── reproduction.js    # Tohumlama, gebelik, doğum
│   │   ├── vaccinations.js    # Aşılar
│   │   ├── tasks.js           # Yaklaşan görevler
│   │   ├── weights.js         # Kilo planı ve tartım
│   │   ├── bodyComposition.js # Et/yağ ölçümü
│   │   ├── notifications.js   # Bildirimler
│   │   ├── milkingGate.js     # Sağım kapısı
│   │   ├── sensors.js         # Sensör verisi
│   │   └── reports.js         # Raporlar, elle üretme, CSV
│   └── services/
│       ├── animalStatus.js    # Yaş, buzağı dönemi ve güncel durum
│       ├── animals.js         # Yeni hayvan ve buzağı kaydı
│       ├── pedigree.js        # Pedigri, aile bağı kontrolleri, akrabalı yetiştirme
│       ├── herdExit.js        # Satıldı / öldü / kesildi ve geri alma
│       ├── calving.js         # Son doğum, ağız sütü dönemi, doğum sonrası durum, laktasyon sayısı
│       ├── lactation.js       # Sağım günü (DIM) ve laktasyon evresi
│       ├── openAlerts.js      # Uyarı kutuları ve sürü geneli gruplar
│       ├── milkAnalysis.js    # Ani/30 günlük düşüş ve davranış uyarıları
│       ├── activityAnalysis.js # Yatma/yemlik süresi sapması
│       ├── drinkingAnalysis.js # Su başında geçen süre sapması (sensör tahmini)
│       ├── aiReport.js        # Claude API ile analiz raporu
│       ├── feedCalc.js        # Yem hesabı
│       ├── reproduction.js    # Gebelik durumu ve oranı
│       ├── vaccinations.js    # Aşı takibi
│       ├── upcomingTasks.js   # 60/30/5 gün uyarıları
│       ├── weights.js         # Kilo planı ve tartım geçmişi
│       ├── bodyComposition.js # Et/yağ ölçümleri ve oranı
│       ├── notifications.js   # 5 gün / 1 gün / o gün bildirimleri
│       ├── milkWithdrawal.js  # Antibiyotik arınması + kapı kararı
│       ├── sensorActivity.js  # Yatma/yemlik/su verisini kaydetme
│       └── reportService.js   # Günlük/aylık/yıllık raporlar, CSV, zamanlayıcı (node-cron)
└── public/                    # Dashboard (index.html, style.css, ui.js, home.js, app.js, herd.js, weights.js, male.js, family.js, alerts.js, notifications.js, reports.js)
```

## Veritabanı Şeması

- **cows** — hayvan profili. `gender`: `female` / `male`; `status`: `lactating` / `dry` / `heifer` / `calf` / `fattening` (boş = seçilmedi).
  `mother_id` / `father_id` sistemdeki anne ve baba, `mother_name` / `father_name` sistemde olmayanların küpesi veya sperma kodu.
  API'de `mother_ear_tag` (anne küpesi) ve `father_sire_code` (boğa/sperma kodu) olarak da okunur ve yazılır; ayrı sütun değildir,
  küpe sistemdeki bir hayvana aitse o hayvan seçilir. `breed_purity`: `Saf Irk` / `Melez` (boş = bilinmiyor).
  `exit_type`: `sold` / `dead` / `slaughtered` (boş = sürüde); `exit_date` ve `exit_note` ayrılma tarihi ve notu.
  `last_calving_date` son doğum, `lactation_number` kaçıncı laktasyon (doğum kaydıyla kendiliğinden güncellenir).
- **health_events** — hastalık/tedavi geçmişi, antibiyotik, süt ve kesim arınma bitişi.
- **daily_records** — günlük süt, yatma/yemlik süresi ve su başında geçen süre (`drinking_minutes`) ile su başına gidiş (`drinking_visits`), ikisi de sensör tahmini (inek başına günde bir kayıt).
- **reproduction_records** — tohumlamalar; `is_pregnant`: boş = bekleniyor, 0 = gebe değil, 1 = gebe. `sire_id` / `sire_name`: boğa veya sperma (API'de `sire_code` olarak da gönderilebilir).
- **vaccinations** — inek ve aşı başına son yapılan ve sıradaki tarih.
- **weight_plans** — inek başına sıradaki kilo kontrolü ve tekrar süresi.
- **weight_records** — tartım geçmişi.
- **body_compositions** — erkeklerde et/yağ yüzdeleri ve ölçüm yöntemi.
- **notification_reads** — okundu yapılan bildirimler.
- **reports_history** — üretilen raporlar (`report_type`: `daily` / `monthly` / `annual`; `period_label`: `2026-12-15` / `2026-12` / `2026`; `payload_json`; `ai_summary`). Aynı dönem yeniden üretilirse eskisinin yerine geçer.
- **feed_ingredients** — rasyonlardaki besinler (`ration_type`: `lactating` / `dry` / `heifer` / `fattening`).
- **feed_rations** — kuru dönem, düve ve besi için girilen günlük kuru madde oranı.
- **alerts** — uyarılar + AI raporu (`alert_type`: `milk_drop` / `milk_trend` / `activity` / `drinking`; `priority`: `high` / `watch`; `cause`: `heat` / `heat_or_health` / `late_pregnancy` / `late_lactation`).

İlişkiler: bir inek → çok günlük kayıt, çok sağlık kaydı, çok uyarı.
Uygulama hayvan kaydını silmez: `DELETE /api/cows/:id` 405 döner, ayrılma `PUT /api/cows/:id/exit` ile kaydedilir ve
`DELETE /api/cows/:id/exit` ile geri alınır. `GET /api/cows` yalnızca sürüdekileri döner (`?scope=left` ayrılanlar, `?scope=all` hepsi).
Tek istisna `npm run seed` komutudur: notu "Örnek kayıt" olan örnek hayvanları silip yeniden ekler.

> Hayvanlar yanlışlıkla silinmez, ama veritabanı dosyası (`ciftlik.db`) bozulabilir veya kaybolabilir. Düzenli olarak yedekleyin.

## Canlı Simülasyon

```bash
npm run simulasyon         # canlı ekran: http://localhost:4000
npm run simulasyon:hizli   # ekransız, sonuç terminalde (yaklaşık 2–3 dakika)
```

30 hayvanla (22 dişi, 8 erkek) başlayan sanal çiftliği **2 yıl (730 gün)** boyunca, gerçek uygulama koduyla ve paneldeki
yem oranlarıyla çalıştırır. Doğan buzağılar anne ve babalarıyla sürüye eklenir ve büyür: erkekler besiye, dişiler düveye geçer; yaşı ve kilosu
uygun düveler tohumlanır. Besisi tamamlanan veya gebe kalmayan hayvanlar satılabilir veya kesilebilir, ölüm olabilir (kayıtları sistemde kalır); sağmal sayısı azalınca
gebe düve alınır. Kızgınlık, tohumlamanın tutması, gebelik kaybı, ikizlik, ölü doğum, hastalıklar, mevsimler ve ırka göre
gebelik süresi de hesaba katılır. Panelde kuru dönem, düve veya besi rasyonu yoksa yalnızca hesabı sınayan deneme rasyonları kullanılır. Hastalık, aşırı sıcak, bozuk yem, silajın bitmesi, sensör arızası, hatalı girişler ve elektrik kesintisi gibi
durumları dener. Beklenen sonuçları `src/` kodunu kullanmadan hesaplayıp sistemle karşılaştırır.

- Gerçek veritabanından yalnızca yem rasyonu **okunur**. Kayıtlar geçici bir veritabanına yapılır ve kapanışta silinir.
- Claude API'ye istek gönderilmez.
- Farklı rastgele değerlerle denemek için: `node simulasyon/index.js --hizli --tohum=42`
- Daha kısa çalıştırmak için (en fazla 730 gün): `node simulasyon/index.js --hizli --gun=120`
- Oranlar ve kaynakları `simulasyon/model.js` dosyasındadır; `[V]` işaretli değerler varsayımdır. Yaşam döngüsü `simulasyon/yasam.js` dosyasındadır.
- Sonuçtaki **gerçekçilik karnesi** simülasyonu kaynaklarla karşılaştırır. Tek sürüde örnek az olduğu için oranlar tohuma göre değişir.
- Model yazılımı sınar; kendi çiftliğinin sonuçlarını tahmin etmez, besleme veya tedavi önerisi vermez.

## Cihaz API'leri

**Sensör verisi:** `POST /api/sensors/activity` (`Content-Type: application/json`)

```json
{ "earTag": "TR-0421", "lying_hours": 11.5, "feeding_hours": 4.6, "drinking_minutes": 32, "drinking_visits": 9 }
```

Bugünün kaydını günceller (200) veya oluşturur (201); süt verisine dokunmaz. Dört değerden biri yeterlidir; gönderilmeyen değer korunur.
`drinking_minutes` (0–300 dakika) ve `drinking_visits` (0–50 tam sayı) boyun sensörünün **tahminidir**, litre değildir; geçersiz değer 400 döner.
Yatma, yemlik ve su başında geçen sürenin toplamı 24 saati aşamaz.
Değerler **günlük toplamdır**, yeni gelen değer eskisinin yerine geçer. Davranış uyarısı her gönderimde hesaplandığı için
cihaz günün toplamını **gün sonunda** göndermelidir; yarım gün verisi yersiz uyarı ve yapay zeka raporu oluşturabilir. Geçmiş gün için isteğe bağlı
`"record_date": "YYYY-AA-GG"` eklenebilir.

**Toplu gönderim:** `POST /api/sensors/activity/batch` — en fazla 500 satır. Hatalı satır diğerlerini engellemez; sonuçlar sırayla döner.

```json
{ "records": [{ "earTag": "TR-0421", "lying_hours": 11.5, "feeding_hours": 4.6, "drinking_minutes": 32, "drinking_visits": 9 }] }
```

Birçok cihaz aynı saniyede bağlanmamalıdır: mümkünse ortak bir ağ geçidi veriyi toplu göndersin. Ayrı gönderen cihazlar
0–60 saniye rastgele beklesin; yanıt alamazsa veriyi saklayıp yeniden denesin.

**Sağım kapısı:** `GET /api/milking-gate/:earTag`

- Süt arınması sürüyorsa veya ağız sütü dönemindeyse (doğum günü ve sonraki `COLOSTRUM_DAYS` gün, varsayılan 5; son gün dahil): `{ "action": "DIVERT_MILK", "alert": true, "reason": "..." }`
- Sürmüyorsa: `{ "action": "ALLOW_TANK", "alert": false }`
- Durumu seçilmemişse veya hayvan kuruda, düve ya da buzağı görünüyorsa `DIVERT_MILK` (yanlış okuma veya kaydedilmemiş doğum olabilir).
- Küpe erkek hayvana aitse `DIVERT_MILK` (yanlış okuma veya kayıt hatası olabilir).
- Küpe sürüden ayrılmış bir hayvana aitse `DIVERT_MILK`.
- Küpe kayıtlı değilse 404 ve `DIVERT_MILK`. Cihaz yanıt alamazsa da sütü ayırmalıdır.
- Anahtar eksik veya yanlışsa 401 ve `DIVERT_MILK`.

> Cihazlar her istekte `X-Api-Key: <DEVICE_API_KEY>` başlığını gönderir (bkz. Erişim ve Güvenlik). Panel internete açılmamalıdır.

**Doğum Gerçekleşti:** `POST /api/cows/:id/calving` — `{ "calving_date": "YYYY-AA-GG", "calves": [...], "sire_id" veya "sire_name" }`.
Devam eden gebelik kaydı varsa doğum ona da işlenir. Laktasyon sayısı 1 artar, son doğum tarihi güncellenir; son 60 gündeki doğumda inek sağmal olur.
Bilinen son doğuma 150 günden yakın ikinci doğum reddedilir (ikiz buzağı Soy Ağacı'ndan eklenir).

**Pedigri:** `GET /api/cows/:id/pedigree` — 3 kuşak geriye anne-baba ağacı ve annenin ortalama süt verimi.

**Akrabalık:** `POST /api/reproduction` boğa akrabaysa `409 { inbreedingWarning: true, relations: [...] }` döner; `forceSave: true` ile yeniden gönderilirse kaydedilir.

**Raporlar:** `GET /api/reports?type=daily|monthly|annual`, `GET /api/reports/:id`, `POST /api/reports/generate` (`{ "type": "daily" | "monthly" | "annual", "period"? }`),
`POST /api/reports/:id/summary` (yönetici özetini yeniden iste), `GET /api/reports/:id/export?format=csv` (UTF-8 BOM, `;` ayırıcı, ondalık virgül).
Devam eden dönem önceki dönemin aynı sayıda günüyle, bitmiş dönem önceki dönemin tamamıyla kıyaslanır; önceki dönemde kayıt yoksa `change_percent` `null` olur.
Yem tüketimi tartılmış miktar değildir: sağmal rasyonu, o günkü süt ve son tartıma göre hesaplanan tahmindir.

## Uyarı Mantığı Nasıl Çalışır?

1. Günlük kayıt girildiğinde `evaluateMilkDrop()` çalışır.
2. O ineğin son doğumundan sonraki kayıtları içinde **önceki N günün** (varsayılan 7) süt ortalaması hesaplanır (en az 3 kayıt gerekir).
3. `(ortalama - bugün) / ortalama ≥ eşik (0.15)` ise uyarı açılır.
4. **30 günlük düşüş:** son 30 günün ilk ve son 10 günlük ortalaması karşılaştırılır. Düşüş %15 veya fazlaysa ve
   ortadaki 10 gün de kademeli azalmayı gösteriyorsa (iki adımın her biri toplam düşüşün en az %20'si) uyarı açılır.
   Her 10 günlük bölümde en az 3 kayıt gerekir. Düşüş sürerse uyarı en erken 10 gün sonra tekrarlanır. Son doğumdan önceki kayıtlar kullanılmaz. En az 120 günlük
   gebede %25'in altındaki düşüş takip uyarısıdır; nedeni ileri gebelik olabilir.
   **Laktasyon evresine göre:** erken laktasyonda (0–100. gün) süt artmalı veya zirvede kalmalıdır; eşik **%10**'dur.
   Geç laktasyonda (201. günden sonra) %25'in altındaki 30 günlük düşüş takip uyarısıdır (`late_lactation`).
   Son doğum tarihi bilinmeyen inekte %15 eşiği kullanılır. Ani (7 günlük) düşüş bütün evrelerde aynı eşikle önemlidir.
5. **Davranış:** yatma ve yemlik süresi, hayvanın önceki 14 günlük ortalamasıyla (en az 3 ölçüm) karşılaştırılır.
   Fark en az 0,5 saat olup %25'i veya 2 saati aşarsa uyarı açılır. İki ölçüm birlikte saparsa, bir gün önce de aynı yönde
   sınırın yarısı aşıldıysa veya fark %40'ı ya da 3 saati geçerse **önemli**, diğer durumlarda **takip** uyarısıdır.
   Aynı ölçümün aynı yöndeki sapması 7 gün içinde yeniden bildirilmez; takip uyarısı önemli hale gelirse bildirilir. O günün değeri düzelirse okunmamış uyarı kaldırılır.
6. **Olası kızgınlık:** kızgınlık gösterebilecek sağlıklı dişide az yatma ile yemlikte en az %10 azalma birlikteyse.
   Yemlik azalmadıysa uyarı sağlık uyarısı olarak kalır ve "kızgınlık da olabilir" notu eklenir.
7. **Su başında geçen süre (sensör tahmini):** hayvanın önceki 14 günlük ortalamasıyla (en az 3 ölçüm) karşılaştırılır.
   Fark en az 5 dakika ve `DRINKING_DEVIATION_THRESHOLD` (varsayılan %35) veya üzerindeyse "Su İçme Süresinde Anormallik
   (Sensör Tahmini)" uyarısı açılır. Yemlik süresi aynı gün aynı yönde en az %15 değiştiyse "Yemlik süresiyle birlikte değişti,
   sensör açısı veya genel iştahsızlık kontrol edilmeli" notu eklenir. Aynı yöndeki sapma 7 gün içinde yeniden bildirilmez.
   Bu sınırlar varsayımdır; gerçek sensör verisiyle ayarlanmalıdır.
8. **Sürü geneli:** aynı gün ve türde en az 5 hayvanda ve o gün ölçülen hayvanların en az %20'sinde uyarı varsa.
9. Önemli uyarı açılınca AI raporu **arka planda** üretilir; arayüz hazır olana kadar yoklayarak gösterir.

Eşik ve gün sayısı `.env` üzerinden ayarlanabilir (`DROP_THRESHOLD`, `LOOKBACK_DAYS`). Bunlar yalnızca ani düşüş uyarısını etkiler.
