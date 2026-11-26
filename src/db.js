// SQLite bağlantısı ve şema kurulumu.
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'ciftlik.db');
const db = new Database(DB_PATH);

// Performans ve veri bütünlüğü ayarları
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Şemayı uygula (idempotent — tekrar tekrar çalıştırılabilir)
const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
db.exec(schema);

// Eski veritabanlarına sonradan eklenen sütunlar (geçiş)
const cowCols = db.prepare('PRAGMA table_info(cows)').all().map((c) => c.name);
if (!cowCols.includes('gender')) db.exec('ALTER TABLE cows ADD COLUMN gender TEXT');

// Rasyon boşsa varsayılan karışımla başlat (paylar kuru madde bazında, toplam %100)
if (db.prepare('SELECT COUNT(*) AS n FROM feed_ingredients').get().n === 0) {
  const ins = db.prepare(
    'INSERT INTO feed_ingredients (name, dry_matter_percent, ration_percent, sort_order) VALUES (?, ?, ?, ?)'
  );
  [
    ['Mısır silajı', 32, 50],
    ['Süt yemi', 88, 35],
    ['Arpa', 89, 10],
    ['Buğday', 89, 5],
  ].forEach(([name, dm, share], i) => ins.run(name, dm, share, i));
}

module.exports = db;
