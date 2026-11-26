# 🐄 Büyükbaş Çiftlik Yönetim Paneli

Süt ineklerinin bireysel verilerini takip eden, süt veriminde **büyük çaplı düşüş** yaşandığında otomatik uyarı veren ve yapay zeka destekli neden-sonuç analizi sunan web uygulaması.

## Özellikler

- **İnek Profilleri** — küpe no, ırk, kilo, sağlık durumu ve hastalık geçmişi.
- **Günlük Veri Takibi** — günlük yem (miktar/tip), süt verimi ve kilo kaydı.
- **Akıllı Uyarı Sistemi** — süt verimi önceki günlerin ortalamasına göre eşik değeri (varsayılan **%15**) aşarak düşerse otomatik uyarı. Ufak dalgalanmalar göz ardı edilir.
- **Yapay Zeka Raporu** — uyarı tetiklendiğinde ineğin son verileri (yem, kilo, sağlık) Claude'a gönderilir; olası nedenler ve alınacak önlemler kısa bir raporla sunulur.
- **Temiz Dashboard** — süt/yem eğilim grafiği, uyarı paneli, sağlık geçmişi.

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
npm run seed                # (opsiyonel) örnek inek + düşüş senaryosu ekler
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
│   ├── routes/
│   │   ├── cows.js            # İnek profilleri + sağlık kayıtları
│   │   └── dailyRecords.js    # Günlük veri + uyarılar
│   └── services/
│       ├── milkAnalysis.js    # Düşüş hesabı + uyarı üretimi
│       └── aiReport.js        # Claude API ile analiz raporu
└── public/                    # Dashboard (index.html + app.js)
```

## Veritabanı Şeması

- **cows** — inek ana profili (küpe no, ırk, kilo, sağlık durumu).
- **health_events** — hastalık/tedavi geçmişi (`cows`'a bağlı).
- **daily_records** — günlük yem + süt + kilo (inek başına günde bir kayıt).
- **alerts** — tetiklenen düşüş uyarıları + AI raporu.

İlişkiler: bir inek → çok günlük kayıt, çok sağlık kaydı, çok uyarı (hepsi `ON DELETE CASCADE`).

## Uyarı Mantığı Nasıl Çalışır?

1. Günlük kayıt girildiğinde `evaluateMilkDrop()` çalışır.
2. O ineğin **önceki N günün** (varsayılan 7) süt ortalaması hesaplanır (en az 3 kayıt gerekir).
3. `(ortalama - bugün) / ortalama ≥ eşik (0.15)` ise uyarı açılır.
4. Uyarı açılınca AI raporu **arka planda** üretilir; arayüz hazır olana kadar yoklayarak gösterir.

Eşik ve gün sayısı `.env` üzerinden ayarlanabilir (`DROP_THRESHOLD`, `LOOKBACK_DAYS`).
