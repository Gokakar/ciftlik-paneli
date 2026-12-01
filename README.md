# 🐄 Büyükbaş Çiftlik Yönetim Paneli

Süt ineklerinin bireysel verilerini takip eden, süt veriminde **büyük çaplı düşüş** yaşandığında otomatik uyarı veren ve yapay zeka destekli neden-sonuç analizi sunan web uygulaması.

## Özellikler

- **İnek Profilleri** — küpe no, ırk, kilo, sağlık durumu ve hastalık geçmişi.
- **Dönem Takibi** — sağmal, kuruda, buzağı veya besi. Doğum tarihi girilen hayvan `CALF_AGE_DAYS` (varsayılan 180) güne kadar otomatik buzağı sayılır; yetişkin yem, süt ve tohumlama planı kapanır. Kurudaki ineğe süt girilemez; son 60 gündeki doğum kaydedilince inek sağmal olur.
- **Veri Doğrulama** — süt 0–80 litre; geçersiz veya ileri tarihli kayıt reddedilir. Önceki tartımdan %15'ten veya 50 kg'dan fazla farklı kilo onay ister.
- **Günlük Veri Takibi** — süt verimi kaydı; yatma ve yemlik süresi sensörden gelir.
- **Kilo Kontrolü** — tek inek veya tüm sürü için tartım tarihi ve tekrar süresi; tartım girilince kilo, yem hesabı ve sıradaki tarih güncellenir.
- **Erkek hayvanlar** — süt yerine kilo grafiği, günlük ortalama kilo değişimi, girilen ölçümlerden et/yağ oranı ve antibiyotikte kesim (et) arınma tarihi.
- **Bildirimler** — kilo kontrolü ve doğum için 5 gün kala, 1 gün kala ve o gün. Tarayıcı bildirimi için panelin açık olması gerekir.
- **Yem Rasyonları** — sağmal, kuru dönem ve besi için ayrı karışım. Sağmalda miktar kilo ve süte göre hesaplanır. Besi bölümünde canlı ağırlık artışı da gösterilir. Kuru dönem rasyonunu veteriner hekim belirlemelidir.
- **Üreme Takibi** — tohumlama, gebelik sonucu, doğum kaydı ve çiftlik geneli gebelik oranı.
- **Yaklaşan Görevler** — aşıya 5, kuruya çekilmeye (doğuma) 60, doğum öncesi aşıya 30, kilo kontrolüne ve doğuma 5 gün kala uyarı.
- **Sağım Kapısı** — antibiyotik arınma süresindeki ineğin sütünü tanktan ayıran API ve test aracı.
- **Akıllı Uyarı Sistemi** — süt verimi önceki günlerin ortalamasına göre eşik değeri (varsayılan **%15**) aşarak düşerse otomatik uyarı. Ufak dalgalanmalar göz ardı edilir. Ayrıca 30 günlük kademeli düşüş ve yatma/yemlik süresindeki belirgin sapma için uyarı verir.
- **Yapay Zeka Raporu** — uyarı tetiklendiğinde ineğin son verileri (süt, kilo, yatma/yemlik süresi, sağlık, antibiyotik, gebelik, önerilen rasyon) Claude'a gönderilir; olası nedenler ve alınacak önlemler kısa bir raporla sunulur.
- **Temiz Dashboard** — süt eğilim grafiği, görevler, gebelik oranı, uyarı paneli, sağlık geçmişi.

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
npm run seed                # (opsiyonel) 10 örnek hayvan ekler
npm start                   # http://localhost:3000
```

> API anahtarı olmadan da panel çalışır; yalnızca AI raporu yerine ham veri gösterilir.

## Mimari

```
1546/
├── src/
│   ├── server.js              # Express giriş noktası
│   ├── db.js                  # SQLite bağlantısı + şema kurulumu
│   ├── schema.sql             # Tablolar ve ilişkiler
│   ├── seed.js                # Örnek veri
│   ├── breeds.js              # Irk ve cinsiyet seçenekleri
│   ├── utils/                 # Tarih ve HTTP yardımcıları
│   ├── routes/
│   │   ├── cows.js            # İnek profilleri + sağlık kayıtları
│   │   ├── dailyRecords.js    # Günlük veri + uyarılar
│   │   ├── feed.js            # Yem rasyonu
│   │   ├── reproduction.js    # Tohumlama, gebelik, doğum
│   │   ├── vaccinations.js    # Aşılar
│   │   ├── tasks.js           # Yaklaşan görevler
│   │   ├── weights.js         # Kilo planı ve tartım
│   │   ├── bodyComposition.js # Et/yağ ölçümü
│   │   ├── notifications.js   # Bildirimler
│   │   ├── milkingGate.js     # Sağım kapısı
│   │   └── sensors.js         # Sensör verisi
│   └── services/
│       ├── animalStatus.js    # Yaş, buzağı dönemi ve güncel durum
│       ├── milkAnalysis.js    # Ani/30 günlük düşüş ve davranış uyarıları
│       ├── activityAnalysis.js # Yatma/yemlik süresi sapması
│       ├── aiReport.js        # Claude API ile analiz raporu
│       ├── feedCalc.js        # Yem hesabı
│       ├── reproduction.js    # Gebelik durumu ve oranı
│       ├── vaccinations.js    # Aşı takibi
│       ├── upcomingTasks.js   # 60/30/5 gün uyarıları
│       ├── weights.js         # Kilo planı ve tartım geçmişi
│       ├── bodyComposition.js # Et/yağ ölçümleri ve oranı
│       ├── notifications.js   # 5 gün / 1 gün / o gün bildirimleri
│       ├── milkWithdrawal.js  # Antibiyotik arınması + kapı kararı
│       └── sensorActivity.js  # Yatma/yemlik verisini kaydetme
└── public/                    # Dashboard (index.html, app.js, herd.js, weights.js, male.js, notifications.js)
```

## Veritabanı Şeması

- **cows** — hayvan profili. `gender`: `female` / `male`; `status`: `lactating` / `dry` / `calf` / `fattening` (dişide boş olabilir, ör. düve).
- **health_events** — hastalık/tedavi geçmişi, antibiyotik ve süt arınma bitişi.
- **daily_records** — günlük süt + yatma/yemlik süresi (inek başına günde bir kayıt).
- **reproduction_records** — tohumlamalar; `is_pregnant`: boş = bekleniyor, 0 = gebe değil, 1 = gebe.
- **vaccinations** — inek ve aşı başına son yapılan ve sıradaki tarih.
- **weight_plans** — inek başına sıradaki kilo kontrolü ve tekrar süresi.
- **weight_records** — tartım geçmişi.
- **body_compositions** — erkeklerde et/yağ yüzdeleri ve ölçüm yöntemi.
- **notification_reads** — okundu yapılan bildirimler.
- **feed_ingredients** — rasyonlardaki besinler (`ration_type`: `lactating` / `dry` / `fattening`).
- **feed_rations** — besi ve kuru dönem için girilen günlük kuru madde oranı.
- **alerts** — uyarılar + AI raporu (`alert_type`: `milk_drop` / `milk_trend` / `activity`).

İlişkiler: bir inek → çok günlük kayıt, çok sağlık kaydı, çok uyarı (hepsi `ON DELETE CASCADE`).

## Canlı Simülasyon

```bash
npm run simulasyon         # canlı ekran: http://localhost:4000
npm run simulasyon:hizli   # ekransız, sonuç terminalde (yaklaşık 2–3 dakika)
```

30 hayvanla (22 dişi, 8 erkek) başlayan sanal çiftliği **2 yıl (730 gün)** boyunca, gerçek uygulama koduyla ve paneldeki
yem oranlarıyla çalıştırır. Doğan buzağılar sürüye eklenir ve büyür: erkekler besiye, dişiler düveye geçer; yaşı ve kilosu
uygun düveler tohumlanır. Besisi tamamlanan veya gebe kalmayan hayvanlar satılabilir, ölüm olabilir; sağmal sayısı azalınca
gebe düve alınır. Kızgınlık, tohumlamanın tutması, gebelik kaybı, ikizlik, ölü doğum, hastalıklar, mevsimler ve ırka göre
gebelik süresi de hesaba katılır. Panelde besi veya kuru dönem rasyonu yoksa yalnızca hesabı sınayan deneme rasyonları kullanılır. Hastalık, aşırı sıcak, bozuk yem, silajın bitmesi, sensör arızası, hatalı girişler ve elektrik kesintisi gibi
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
{ "earTag": "TR-0421", "lying_hours": 11.5, "feeding_hours": 4.6 }
```

Bugünün kaydını günceller (200) veya oluşturur (201); süt verisine dokunmaz. İki süreden biri yeterlidir.
Değerler **günlük toplamdır**, yeni gelen değer eskisinin yerine geçer. Davranış uyarısı her gönderimde hesaplandığı için
cihaz günün toplamını **gün sonunda** göndermelidir; yarım gün verisi yersiz uyarı ve yapay zeka raporu oluşturabilir. Geçmiş gün için isteğe bağlı
`"record_date": "YYYY-AA-GG"` eklenebilir.

**Sağım kapısı:** `GET /api/milking-gate/:earTag`

- Arınma sürüyorsa (bitiş günü dahil): `{ "action": "DIVERT_MILK", "alert": true, "reason": "..." }`
- Sürmüyorsa: `{ "action": "ALLOW_TANK", "alert": false }`
- Küpe erkek hayvana aitse `DIVERT_MILK` (yanlış okuma veya kayıt hatası olabilir).
- Küpe kayıtlı değilse 404 ve `DIVERT_MILK`. Cihaz yanıt alamazsa da sütü ayırmalıdır.

> Bu uçlarda kimlik doğrulama yoktur. Gerçek cihaz bağlamadan önce API anahtarı eklenmeli ve panel internete açılmamalıdır.

## Uyarı Mantığı Nasıl Çalışır?

1. Günlük kayıt girildiğinde `evaluateMilkDrop()` çalışır.
2. O ineğin **önceki N günün** (varsayılan 7) süt ortalaması hesaplanır (en az 3 kayıt gerekir).
3. `(ortalama - bugün) / ortalama ≥ eşik (0.15)` ise uyarı açılır.
4. **30 günlük düşüş:** son 30 günün ilk ve son 10 günlük ortalaması karşılaştırılır. Düşüş %15 veya fazlaysa ve
   ortadaki 10 gün de kademeli azalmayı gösteriyorsa (iki adımın her biri toplam düşüşün en az %20'si) uyarı açılır.
   Her 10 günlük bölümde en az 3 kayıt gerekir. Düşüş sürerse uyarı en erken 10 gün sonra tekrarlanır.
5. **Davranış:** yatma ve yemlik süresi, hayvanın önceki 14 günlük ortalamasıyla (en az 3 ölçüm) karşılaştırılır.
   Fark en az 0,5 saat olup %25'i veya 2 saati aşarsa uyarı açılır. Aynı ölçümün aynı yöndeki sapması 7 gün içinde
   yeniden bildirilmez. O günün değeri düzelirse okunmamış uyarı kaldırılır.
6. Uyarı açılınca AI raporu **arka planda** üretilir; arayüz hazır olana kadar yoklayarak gösterir.

Eşik ve gün sayısı `.env` üzerinden ayarlanabilir (`DROP_THRESHOLD`, `LOOKBACK_DAYS`). Bunlar yalnızca ani düşüş uyarısını etkiler.
