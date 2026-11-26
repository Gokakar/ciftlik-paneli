-- Büyükbaş Çiftlik Yönetim Paneli — Veritabanı Şeması
-- SQLite. Tablolar ve ilişkiler.

-- İnek ana profil tablosu
CREATE TABLE IF NOT EXISTS cows (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  tag_number     TEXT    NOT NULL UNIQUE,          -- Küpe numarası
  name           TEXT,                             -- İsim (opsiyonel)
  breed          TEXT,                             -- Irk (listeden seçilir, bkz. src/breeds.js)
  gender         TEXT,                             -- disi | erkek
  birth_date     TEXT,                             -- Doğum tarihi (YYYY-MM-DD)
  current_weight REAL,                             -- Güncel kilo (kg)
  health_status  TEXT    NOT NULL DEFAULT 'saglikli', -- saglikli | hasta | tedavi
  notes          TEXT,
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
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (cow_id) REFERENCES cows(id) ON DELETE CASCADE
);

-- Günlük veri takibi: süt ve kilo kayıtları (inek başına günde bir kayıt)
-- feed_kg / feed_type eski kayıtlar için duruyor; yem artık "Yem Rasyonu" bölümünden yönetiliyor.
CREATE TABLE IF NOT EXISTS daily_records (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  cow_id      INTEGER NOT NULL,
  record_date TEXT    NOT NULL,                    -- YYYY-MM-DD
  feed_kg     REAL,                                -- Günlük yem miktarı (kg)
  feed_type   TEXT,                                -- Yem tipi
  milk_liters REAL,                                -- Günlük süt verimi (litre)
  weight_kg   REAL,                                -- O günkü ölçülen kilo (opsiyonel)
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (cow_id) REFERENCES cows(id) ON DELETE CASCADE,
  UNIQUE (cow_id, record_date)                     -- Aynı güne mükerrer kayıt engeli
);

-- Akıllı uyarı + yapay zeka raporu kayıtları
CREATE TABLE IF NOT EXISTS alerts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  cow_id        INTEGER NOT NULL,
  record_date   TEXT    NOT NULL,                  -- Düşüşün tespit edildiği gün
  avg_previous  REAL    NOT NULL,                  -- Önceki günlerin ortalaması
  current_milk  REAL    NOT NULL,                  -- O günkü süt
  drop_percent  REAL    NOT NULL,                  -- Düşüş yüzdesi
  ai_report     TEXT,                              -- Yapay zeka analizi (Markdown)
  ai_status     TEXT    NOT NULL DEFAULT 'bekliyor', -- bekliyor | hazir | hata
  is_read       INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (cow_id) REFERENCES cows(id) ON DELETE CASCADE
);

-- Yem rasyonu: karışımdaki besinler (sürü geneli tek rasyon)
-- ration_percent: besinin karışımdaki payı, KURU MADDE bazında (toplam %100)
-- dry_matter_percent: besinin kendi kuru madde oranı (ör. silaj ~%32, arpa ~%89)
CREATE TABLE IF NOT EXISTS feed_ingredients (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  name               TEXT    NOT NULL,
  dry_matter_percent REAL    NOT NULL,
  ration_percent     REAL    NOT NULL,
  sort_order         INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_daily_cow_date ON daily_records(cow_id, record_date);
CREATE INDEX IF NOT EXISTS idx_alerts_cow     ON alerts(cow_id);
CREATE INDEX IF NOT EXISTS idx_health_cow     ON health_events(cow_id);
