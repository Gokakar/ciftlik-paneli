-- Büyükbaş Çiftlik Yönetim Paneli — Veritabanı Şeması
-- SQLite. Tablolar ve ilişkiler.

-- İnek ana profil tablosu
CREATE TABLE IF NOT EXISTS cows (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  tag_number     TEXT    NOT NULL UNIQUE,          -- Küpe numarası
  name           TEXT,                             -- İsim (opsiyonel)
  breed          TEXT,                             -- Irk (listeden seçilir, bkz. src/breeds.js)
  gender         TEXT,                             -- female | male
  birth_date     TEXT,                             -- Doğum tarihi (YYYY-MM-DD)
  status         TEXT,                             -- lactating | dry | heifer | calf | fattening (NULL = seçilmedi)
                                                   -- Güncel değer yaşa göre hesaplanır: services/animalStatus.js
  current_weight REAL,                             -- Güncel kilo (kg)
  health_status  TEXT    NOT NULL DEFAULT 'saglikli', -- saglikli | hasta | tedavi
  notes          TEXT,
  -- Soy ağacı: anne/baba sistemdeyse id, değilse yalnızca adı (ör. sperma kodu)
  mother_id      INTEGER REFERENCES cows(id),
  mother_name    TEXT,
  father_id      INTEGER REFERENCES cows(id),
  father_name    TEXT,
  -- Sürüden ayrılan hayvan silinmez, işaretlenir (NULL = sürüde)
  exit_type      TEXT,                             -- sold | dead | slaughtered
  exit_date      DATE,
  exit_note      TEXT,
  created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Sağlık geçmişi: hastalık kayıtları, tedaviler
CREATE TABLE IF NOT EXISTS health_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  cow_id      INTEGER NOT NULL,
  event_date  TEXT    NOT NULL DEFAULT (date('now')),
  diagnosis   TEXT    NOT NULL,                    -- Teşhis / açıklama
  treatment   TEXT,                                -- Uygulanan tedavi
  is_resolved INTEGER NOT NULL DEFAULT 0,          -- 0 = devam ediyor, 1 = iyileşti
  is_antibiotic         INTEGER NOT NULL DEFAULT 0, -- 1 = antibiyotik tedavisi
  milk_withdrawal_until DATE,                      -- Dişide süt arınması bitişi (bu gün dahil süt ayrılır)
  meat_withdrawal_until DATE,                      -- Kesim (et) arınması bitişi
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (cow_id) REFERENCES cows(id) ON DELETE CASCADE
);

-- Günlük veri takibi: süt ve sensör kayıtları (inek başına günde bir kayıt)
-- feed_kg / feed_type / weight_kg eski kayıtlar için duruyor; yem "Yem Rasyonu",
-- kilo ise weight_plans / weight_records üzerinden yönetiliyor.
CREATE TABLE IF NOT EXISTS daily_records (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  cow_id      INTEGER NOT NULL,
  record_date TEXT    NOT NULL,                    -- YYYY-MM-DD
  feed_kg     REAL,                                -- Günlük yem miktarı (kg)
  feed_type   TEXT,                                -- Yem tipi
  milk_liters REAL,                                -- Günlük süt verimi (litre)
  weight_kg   REAL,                                -- (eski) O günkü kilo, artık yazılmıyor
  lying_hours   REAL,                              -- Sensör: günlük yatma süresi (saat)
  feeding_hours REAL,                              -- Sensör: yemlikte geçirilen süre (saat)
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (cow_id) REFERENCES cows(id) ON DELETE CASCADE,
  UNIQUE (cow_id, record_date)                     -- Aynı güne mükerrer kayıt engeli
);

-- Akıllı uyarı + yapay zeka raporu kayıtları
-- alert_type: milk_drop (ani düşüş) | milk_trend (30 günlük düşüş) | activity (yatma/yemlik sapması)
-- Süt uyarılarında sayısal alanlar, davranış uyarısında details (JSON) doludur.
CREATE TABLE IF NOT EXISTS alerts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  cow_id        INTEGER NOT NULL,
  alert_type    TEXT    NOT NULL DEFAULT 'milk_drop',
  record_date   TEXT    NOT NULL,                  -- Sorunun tespit edildiği gün
  avg_previous  REAL,                              -- Önceki ortalama (30 günlükte ilk 10 gün)
  current_milk  REAL,                              -- O günkü süt (30 günlükte son 10 gün ortalaması)
  drop_percent  REAL,                              -- Düşüş yüzdesi
  details       TEXT,                              -- Davranış sapmaları (JSON)
  priority      TEXT    NOT NULL DEFAULT 'high',   -- high (önemli) | watch (takip)
  cause         TEXT,                              -- heat | heat_or_health (kızgınlık da olabilir) | late_pregnancy
  ai_report     TEXT,                              -- Yapay zeka analizi (Markdown)
  ai_status     TEXT    NOT NULL DEFAULT 'bekliyor', -- bekliyor | hazir | hata | yok (rapor üretilmez)
  is_read       INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (cow_id) REFERENCES cows(id) ON DELETE CASCADE
);

-- Yem rasyonları: karışımdaki besinler
-- ration_type: lactating (sağmal) | dry (kuru dönem) | heifer (düve) | fattening (besi)
-- ration_percent: besinin karışımdaki payı, KURU MADDE bazında (toplam %100)
-- dry_matter_percent: besinin kendi kuru madde oranı (ör. silaj ~%32, arpa ~%89)
CREATE TABLE IF NOT EXISTS feed_ingredients (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  ration_type        TEXT    NOT NULL DEFAULT 'lactating',
  name               TEXT    NOT NULL,
  dry_matter_percent REAL    NOT NULL,
  ration_percent     REAL    NOT NULL,
  sort_order         INTEGER NOT NULL DEFAULT 0
);

-- Sağmal dışındaki rasyonlarda günlük kuru madde (canlı ağırlığın yüzdesi)
CREATE TABLE IF NOT EXISTS feed_rations (
  ration_type TEXT PRIMARY KEY,                    -- dry | heifer | fattening
  dm_percent  REAL NOT NULL
);

-- Üreme takibi: her tohumlama denemesi bir satır
CREATE TABLE IF NOT EXISTS reproduction_records (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  cow_id                INTEGER NOT NULL,
  insemination_date     DATE    NOT NULL,          -- Tohumlama tarihi
  attempt_number        INTEGER NOT NULL DEFAULT 1, -- Kaçıncı tohumlama
  is_pregnant           INTEGER,                   -- NULL = sonuç bekleniyor, 0 = gebe değil, 1 = gebe
  expected_calving_date DATE    NOT NULL,          -- Tohumlama + ırka göre gebelik süresi
  actual_calving_date   DATE,                      -- Gerçekleşen doğum (girilince uyarılar kapanır)
  sire_id               INTEGER REFERENCES cows(id), -- Boğa sistemdeyse
  sire_name             TEXT,                      -- Değilse boğanın adı veya sperma kodu
  created_at            TEXT    NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (cow_id) REFERENCES cows(id) ON DELETE CASCADE,
  UNIQUE (cow_id, insemination_date)
);

-- Periyodik aşı takibi: inek + aşı başına tek satır
CREATE TABLE IF NOT EXISTS vaccinations (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  cow_id                 INTEGER NOT NULL,
  vaccine_name           TEXT    NOT NULL,
  last_administered_date DATE,                     -- Son yapıldığı tarih
  next_due_date          DATE,                     -- Bir sonraki aşı tarihi
  created_at             TEXT    NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (cow_id) REFERENCES cows(id) ON DELETE CASCADE,
  UNIQUE (cow_id, vaccine_name)
);

-- Kilo kontrol planı: inek başına tek satır
CREATE TABLE IF NOT EXISTS weight_plans (
  cow_id        INTEGER PRIMARY KEY,
  next_date     DATE    NOT NULL,                  -- Sıradaki kilo kontrolü
  interval_days INTEGER,                           -- Kaç günde bir (NULL = tek seferlik)
  FOREIGN KEY (cow_id) REFERENCES cows(id) ON DELETE CASCADE
);

-- Tartım geçmişi (inek başına günde bir tartım)
CREATE TABLE IF NOT EXISTS weight_records (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  cow_id       INTEGER NOT NULL,
  weighed_date DATE    NOT NULL,
  weight_kg    REAL    NOT NULL,
  created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (cow_id) REFERENCES cows(id) ON DELETE CASCADE,
  UNIQUE (cow_id, weighed_date)
);

-- Erkeklerde et/yağ ölçümleri (yüzde; kalan pay kemik ve diğer)
CREATE TABLE IF NOT EXISTS body_compositions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  cow_id        INTEGER NOT NULL,
  measured_date DATE    NOT NULL,
  meat_percent  REAL    NOT NULL,
  fat_percent   REAL    NOT NULL,
  method        TEXT    NOT NULL,                  -- ultrason | karkas | uzman
  created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (cow_id) REFERENCES cows(id) ON DELETE CASCADE,
  UNIQUE (cow_id, measured_date)
);

-- Okunan bildirimler (bildirimin kendisi güncel görevlerden hesaplanır)
CREATE TABLE IF NOT EXISTS notification_reads (
  key     TEXT PRIMARY KEY,                        -- tür:inek:tarih:aşama
  read_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_daily_cow_date ON daily_records(cow_id, record_date);
CREATE INDEX IF NOT EXISTS idx_daily_date     ON daily_records(record_date);
CREATE INDEX IF NOT EXISTS idx_alerts_cow     ON alerts(cow_id);
CREATE INDEX IF NOT EXISTS idx_health_cow     ON health_events(cow_id);
