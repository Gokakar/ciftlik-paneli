// SQLite bağlantısı ve şema kurulumu.
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const { DEFAULT_RATION } = require('./defaultRation');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'ciftlik.db');
const db = new Database(DB_PATH);

// Performans ve veri bütünlüğü ayarları
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Şemayı uygula (idempotent — tekrar tekrar çalıştırılabilir)
const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
db.exec(schema);

// Eski veritabanlarına sonradan eklenen sütunlar (geçiş)
const hasColumn = (table, column) =>
  db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
function addColumn(table, column, definition) {
  if (!hasColumn(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
addColumn('cows', 'gender', 'TEXT');
addColumn('cows', 'status', 'TEXT');
addColumn('feed_ingredients', 'ration_type', "TEXT NOT NULL DEFAULT 'lactating'");
addColumn('daily_records', 'lying_hours', 'REAL');
addColumn('daily_records', 'feeding_hours', 'REAL');
addColumn('health_events', 'is_antibiotic', 'INTEGER NOT NULL DEFAULT 0');
addColumn('health_events', 'milk_withdrawal_until', 'DATE');
addColumn('health_events', 'meat_withdrawal_until', 'DATE');
for (const parent of ['mother', 'father']) {
  addColumn('cows', `${parent}_id`, 'INTEGER REFERENCES cows(id)');
  addColumn('cows', `${parent}_name`, 'TEXT');
}
addColumn('cows', 'exit_type', 'TEXT');
addColumn('cows', 'exit_date', 'DATE');
addColumn('cows', 'exit_note', 'TEXT');
addColumn('reproduction_records', 'sire_id', 'INTEGER REFERENCES cows(id)');
addColumn('reproduction_records', 'sire_name', 'TEXT');
// Bu dizinler şema dosyasında değil: eski veritabanında sütunlar ancak yukarıda eklenir
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_cows_mother ON cows(mother_id);
  CREATE INDEX IF NOT EXISTS idx_cows_father ON cows(father_id);
`);

// Cinsiyet değerleri disi/erkek yerine female/male oldu
db.exec("UPDATE cows SET gender = CASE gender WHEN 'disi' THEN 'female' ELSE 'male' END WHERE gender IN ('disi', 'erkek')");

// Davranış uyarısında süt değerleri boş kalabilir; SQLite'ta zorunlu alan ancak tablo yenilenerek gevşetilir
db.transaction(() => {
  if (hasColumn('alerts', 'alert_type')) return;
  db.exec('DROP INDEX IF EXISTS idx_alerts_cow; ALTER TABLE alerts RENAME TO alerts_old');
  db.exec(schema); // yeni alerts tablosunu ve dizinini oluşturur
  const columns = 'id, cow_id, record_date, avg_previous, current_milk, drop_percent, ai_report, ai_status, is_read, created_at';
  db.exec(`INSERT INTO alerts (${columns}) SELECT ${columns} FROM alerts_old; DROP TABLE alerts_old`);
}).immediate();

addColumn('alerts', 'priority', "TEXT NOT NULL DEFAULT 'high'");
addColumn('alerts', 'cause', 'TEXT');
db.exec('CREATE INDEX IF NOT EXISTS idx_alerts_date ON alerts(record_date, alert_type)');

// Hiç tartımı olmayan eski hayvanlarda, kayıt sırasında girilen kilo ilk tartım sayılır
db.exec(`
  INSERT INTO weight_records (cow_id, weighed_date, weight_kg)
  SELECT c.id, date(c.created_at, 'localtime'), c.current_weight FROM cows c
  WHERE c.current_weight > 0
    AND NOT EXISTS (SELECT 1 FROM weight_records w WHERE w.cow_id = c.id)
    AND NOT EXISTS (SELECT 1 FROM daily_records d WHERE d.cow_id = c.id AND d.weight_kg IS NOT NULL)
`);

// Sağmal rasyonu boşsa örnek karışımla başlat
if (db.prepare("SELECT COUNT(*) AS n FROM feed_ingredients WHERE ration_type = 'lactating'").get().n === 0) {
  const ins = db.prepare(
    'INSERT INTO feed_ingredients (name, dry_matter_percent, ration_percent, sort_order) VALUES (?, ?, ?, ?)'
  );
  DEFAULT_RATION.forEach(([name, dm, share], i) => ins.run(name, dm, share, i));
}

module.exports = db;
