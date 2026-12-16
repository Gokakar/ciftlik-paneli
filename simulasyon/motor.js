// Simülasyon motoru.
// Uygulamayı ayrı bir süreçte, geçici bir veritabanıyla çalıştırır ve yalnızca HTTP API'sini kullanır.
// Beklenen sonuçları src/ kodunu KULLANMADAN kendi defterinden hesaplar ve sistemle karşılaştırır.
// Hayvanların yaşamı yasam.js'te, kaynaklı oranlar model.js'tedir. Model yazılımı sınar, gerçek verim tahmini yapmaz.

const { fork } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { HERD, FAMILIES } = require('./suru');
const { buildScenarios } = require('./senaryolar');
const life = require('./yasam');

const DAY_MS = 86400000;
const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY_MS);
const r1 = (n) => Math.round(n * 10) / 10;
const near = (a, b, tolerance) => typeof a === 'number' && Math.abs(a - b) <= tolerance + 1e-9;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Panel ve simülasyon kodunun sürümü: dosyaların son değişme zamanları
function codeVersion() {
  const root = path.join(__dirname, '..');
  return ['src', 'simulasyon'].flatMap((dir) => fs.readdirSync(path.join(root, dir), { recursive: true })
    .filter((name) => /\.(js|sql)$/.test(name))
    .map((name) => name + fs.statSync(path.join(root, dir, name)).mtimeMs)).sort().join('|');
}
const LOADED_VERSION = codeVersion();

// Aynı tohum (seed) hep aynı simülasyonu üretir; bulunan hata tekrar denenebilir
function createRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Panelde girilmemişse kullanılan deneme rasyonları. Yalnızca hesabı sınar, BESLEME ÖNERİSİ DEĞİLDİR.
const TEST_RATIONS = {
  dry: {
    dm_percent: 2,
    ingredients: [
      { name: 'Kuru ot', dry_matter_percent: 88, ration_percent: 70 },
      { name: 'Mısır silajı', dry_matter_percent: 32, ration_percent: 30 },
    ],
  },
  heifer: {
    dm_percent: 2.3,
    ingredients: [
      { name: 'Kuru ot', dry_matter_percent: 88, ration_percent: 60 },
      { name: 'Mısır silajı', dry_matter_percent: 32, ration_percent: 40 },
    ],
  },
  fattening: {
    dm_percent: null,
    ingredients: [
      { name: 'Besi yemi', dry_matter_percent: 88, ration_percent: 50 },
      { name: 'Arpa', dry_matter_percent: 89, ration_percent: 20 },
      { name: 'Saman', dry_matter_percent: 90, ration_percent: 30 },
    ],
  },
};
const { EXPECTED_GESTATION } = require('./model');
const COLOSTRUM_DAYS = 5;
const STATUS_OF_GROUP = { sagmal: 'lactating', kuru: 'dry', duve: 'heifer', besi: 'fattening', boga: 'fattening', buzagi: 'calf' };

class Simulation {
  constructor({ root, port, ration, otherRations = {}, startDate, seed = 1546, totalDays = 730 }) {
    Object.assign(this, { root, port, startDate, seed, totalDays });
    this.base = `http://127.0.0.1:${port}/api`;
    this.random = createRandom(seed);
    this.originalRation = ration;
    this.ration = ration; // sağmal rasyonu
    this.otherRations = { ...TEST_RATIONS, ...otherRations };

    this.day = 0;
    this.date = startDate;
    this.animals = [];
    this.departed = []; // satılan, kesilen ve ölenler: kayıtları sistemde kalmalı
    this.extraLeft = []; // senaryoda eklenip çıkarılan deneme hayvanları
    this.weather = null; // olağandışı hava: { name, temp, milk, intake, lying, until }
    this.climate = null; // günlük iklim (yasam.js hesaplar)
    this.stats = life.createStats();
    this.weighings = { total: 0, confirmed: 0, calves: 0 };
    this.scenarios = buildScenarios(startDate, totalDays);
    this.feedProblem = null; // { intake, until }
    this.waterProblem = null; // { factor, until }: suluk arızası
    this.sensorOutage = null; // { until, missed: [{ date, rows }] }
    this.readNotices = new Set();
    this.noticeStages = {}; // "tür|hayvan|tarih" → görülen aşamalar

    this.alertDays = {}; // "tarih|tür" → uyarı çıkan hayvanlar
    this.checks = {}; // kategori → { ok, fail }
    this.failures = [];
    this.observations = new Map();
    this.events = [];
    this.series = [];
    this.manual = [];
    this.feedTotals = new Map();
    this.totals = { milk: 0, tank: 0, diverted: 0, feedGiven: 0, feedEaten: 0, alerts: 0, behavior: 0, requests: 0, restarts: 0 };
  }

  // ---- Altyapı ----
  async start() {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ciftlik-simulasyon-'));
    this.dbPath = path.join(this.dir, 'sanal.db');
    await this.startServer();
    this.config = (await this.call('GET', '/config')).b;
    await this.setup();
  }

  async startServer() {
    // Sanal sunucu kodu diskten yeniden okur; bellekteki eski simülasyonla yeni panel kodu birlikte çalışmasın
    if (codeVersion() !== LOADED_VERSION) {
      throw new Error('Program güncellendi. Simülasyonun terminalinde Ctrl+C ile kapatıp "npm run simulasyon" ile yeniden açın.');
    }
    this.server = fork(path.join(this.root, 'src', 'server.js'), [], {
      cwd: this.root,
      execArgv: ['-r', path.join(__dirname, 'saat.js')],
      // Boş anahtar: simülasyon ücretli yapay zeka isteği göndermez.
      // Şifre ve cihaz anahtarı boş: sanal sunucu yalnızca bu bilgisayardan çağrılır, .env'deki değerler kullanılmaz.
      env: {
        ...process.env, DB_PATH: this.dbPath, PORT: String(this.port), SIM_DATE: this.date, ANTHROPIC_API_KEY: '',
        PANEL_PASSWORD: '', DEVICE_API_KEY: '', COLOSTRUM_DAYS: String(COLOSTRUM_DAYS), REPORT_SCHEDULE: 'off',
      },
      silent: true,
    });
    this.serverErrors = '';
    this.server.stdout.resume();
    this.server.stderr.on('data', (d) => { this.serverErrors = (this.serverErrors + d).slice(-4000); });
    for (let i = 0; i < 100; i++) {
      if (this.server.exitCode !== null) break;
      try {
        if ((await fetch(this.base + '/config')).ok) return;
      } catch { /* henüz açılmadı */ }
      await sleep(100);
    }
    throw new Error('Sanal sunucu açılamadı: ' + this.serverErrors);
  }

  // Elektrik kesintisi gibi: düzgün kapanma fırsatı vermeden sonlandırır
  async killServer() {
    const exited = new Promise((resolve) => this.server.once('exit', resolve));
    this.server.kill('SIGKILL');
    await exited;
  }

  async stop() {
    if (this.server && this.server.exitCode === null && this.server.signalCode === null) await this.killServer();
    if (this.dir) fs.rmSync(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  setClock(date) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Sanal saat yanıt vermedi')), 5000);
      this.server.once('message', () => { clearTimeout(timer); resolve(); });
      this.server.send({ day: date });
    });
  }

  async call(method, url, body) {
    this.totals.requests++;
    const res = await fetch(this.base + url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    if (res.status >= 500) this.check('Sunucu hatası yok', false, `${method} ${url} → ${res.status}`);
    return { s: res.status, b: parsed };
  }

  // Başarılı olması gereken istek
  async must(method, url, body) {
    const res = await this.call(method, url, body);
    const ok = res.s >= 200 && res.s < 300;
    this.check('Geçerli işlemler kabul edilir', ok, `${method} ${url} → ${res.s} ${JSON.stringify(res.b).slice(0, 150)}`);
    if (!ok) throw new Error(`Beklenmeyen ret: ${method} ${url} → ${res.s}`);
    return res.b;
  }

  // Reddedilmesi gereken istek
  async mustReject(status, method, url, body, label) {
    const res = await this.call(method, url, body);
    return this.check('Hatalı işlemler reddedilir', res.s === status, `${label}: ${status} beklendi, ${res.s} geldi`);
  }

  check(category, ok, detail) {
    const c = (this.checks[category] ||= { ok: 0, fail: 0 });
    if (ok) c.ok++;
    else {
      c.fail++;
      if (this.failures.length < 200) this.failures.push({ day: this.day, date: this.date, category, detail: String(detail).slice(0, 400) });
      this.event('hata', '❌', `${category}: ${detail}`);
    }
    return ok;
  }

  // Kod kurallarına uysa da gerçek çiftlikte sorun olabilecek davranış
  observe(key, title, text, suggestion) {
    if (!this.observations.has(key)) this.event('uyari', '⚠️', `Zayıf nokta: ${title}`);
    this.observations.set(key, { key, title, text, suggestion, day: this.day });
  }

  // Orana bağlı zayıf nokta: örnek arttıkça koşul geçerliliğini yitirirse listeden çıkar
  observeWhile(condition, key, ...rest) {
    if (condition) this.observe(key, ...rest);
    else this.observations.delete(key);
  }

  event(level, icon, text) {
    this.events.push({ id: this.events.length + 1, day: this.day, date: this.date, level, icon, text: String(text).slice(0, 300) });
  }

  byRole(role) { return this.animals.find((a) => a.role === role); }
  isMale(a) { return a.gender === 'male'; }
  dayDate(n) { return addDays(this.startDate, n); }
  addDays(date, n) { return addDays(date, n); }
  daysBetween(from, to) { return daysBetween(from, to); }
  activityFor(a) { return life.activityFor(this, a); }

  // ---- Kurulum ----
  async setup() {
    const db = new Database(this.dbPath, { readonly: true });
    const n = db.prepare('SELECT COUNT(*) AS n FROM cows').get().n;
    db.close();
    this.check('Gerçek veriden yalıtım', n === 0 && this.dbPath.startsWith(os.tmpdir()), `Sanal veritabanı boş değil (${n})`);

    life.updateClimate(this);
    await this.applyRation(this.originalRation);
    for (const [type, r] of Object.entries(this.otherRations)) await this.must('PUT', '/feed/ingredients', { type, ...r });
    for (const def of HERD) await this.addAnimal(def);
    const named = (name) => this.animals.find((a) => a.name === name);
    for (const [child, mother, father] of FAMILIES) {
      const a = named(child);
      if (mother) a.dam = named(mother);
      if (father) a.sire = { animal: named(father) };
      await this.must('PUT', '/cows/' + a.id, {
        ...(a.dam ? { mother_id: a.dam.id } : {}), ...(a.sire ? this.sireForm('father', a.sire) : {}),
      });
    }
    for (const a of this.animals) await this.checkFamily(a);
    const males = this.animals.filter((a) => this.isMale(a)).length;
    this.check('Sürü kaydı', this.animals.length === 30 && males === 8, `${this.animals.length} hayvan, ${males} erkek`);

    // Tüm sürüye 30 günde bir kilo kontrolü (ilki 8. gün)
    const next = this.dayDate(8);
    const planned = await this.must('PUT', '/weights/plan', { cow_id: 'all', next_date: next, interval_days: 30 });
    this.check('Sürü kaydı', planned.planned === 30, `Plan yapılan: ${planned.planned}`);
    for (const a of this.animals) a.plan = { next, interval: 30 };

    await this.verifyState();
    this.event('bilgi', '🏡', 'Sanal çiftlik kuruldu: 22 dişi, 8 erkek. Sağmal yem oranları panelindeki rasyondan alındı; panelde yoksa besi ve kuru dönem için deneme rasyonu kullanılıyor.');
    this.snapshotSeries({ milk: 0, feed: 0 });
  }

  async addAnimal(def, options) {
    const a = this.createAnimal(def, options);
    return this.registerAnimal(a, await this.must('POST', '/cows', this.animalForm(a)));
  }

  // Yeni kayıt formundaki alanlar
  animalForm(a) {
    return {
      tag_number: a.tag, name: a.name, gender: a.gender, breed: a.breed, birth_date: a.hideBirthDate ? '' : a.birthDate,
      status: STATUS_OF_GROUP[a.group] || '',
      current_weight: a.sysWeight ?? '',
      ...(a.dam ? { mother_id: a.dam.id } : {}),
      ...(a.sire ? this.sireForm('father', a.sire) : {}),
      // Başlangıçtaki (veya satın alınan) doğurmuş inek: son doğum tarihi ve laktasyon sayısı elle girilir
      ...(a.firstCalving ? { last_calving_date: a.firstCalving, lactation_number: a.firstLactations } : {}),
    };
  }

  // Boğa sürüdense { animal }, değilse sperma kodu { name }
  sireForm(key, sire) {
    return sire.animal ? { [key + '_id']: sire.animal.id } : { [key + '_name']: sire.name };
  }

  createAnimal(def, { withWeight = true } = {}) {
    const index = (this.tagCounter = (this.tagCounter || 0) + 1);
    const a = {
      ...def,
      tag: `SIM-${String(index).padStart(2, '0')}`,
      sysWeight: withWeight ? def.weight : null,
      days: {}, // tarih → { milk, lying, feeding } (sisteme kabul edilen kayıtlar)
      milkLog: [], // süt kayıtları, tarih sırasıyla
      alertDates: [], // ani süt düşüşü
      trendDates: [], // 30 günlük düşüş
      behavior: {}, // tarih → davranış uyarısındaki sapmalar: { key, high }
      openAlerts: [], // okunmamış uyarılar: { id, type, date, priority, cause }
      milkStart: 0, // son doğumdan sonraki ilk kaydın milkLog'daki sırası
      weighLog: withWeight ? [{ date: this.date, weight: def.weight }] : [],
      withdrawals: [],
      inseminations: [],
      vaccines: [],
      plan: null,
      healthStatus: 'saglikli',
      sick: null,
      sneaky: 1,
      dryDay: def.group === 'kuru' ? 0 : null,
      calvedDay: null,
      drinkAlerts: {}, // tarih → { dir: 1 | -1, withFeeding } (su içme uyarısı)
      // Sisteme elle girilen son doğum (sağım günü bundan hesaplanır) ve o güne kadarki laktasyon sayısı
      firstCalving: def.parity >= 1 && def.dim != null ? addDays(this.date, -def.dim) : null,
      firstLactations: def.parity >= 1 && def.dim != null ? def.parity : 0,
      today: {},
    };
    a.index = index;
    life.initAnimal(this, a);
    return a;
  }

  // Sisteme eklenen hayvanın tartım, gebelik ve aşı planı
  async registerAnimal(a, created) {
    const { index } = a;
    a.id = created.id;
    this.animals.push(a);
    if (this.day > 0 && a.sysWeight !== null) await this.planWeighing(a, addDays(this.date, 30));

    if (a.due) {
      const due = this.dayDate(a.due);
      const rec = await this.must('POST', '/reproduction', { cow_id: a.id, insemination_date: addDays(due, -EXPECTED_GESTATION[a.breed]), is_pregnant: 1 });
      a.inseminations.push({ id: rec.id, date: addDays(due, -EXPECTED_GESTATION[a.breed]), due, result: 1, calved: null, attempt: 1, preexisting: true });
      this.check('Üreme hesabı', rec.expected_calving_date === due, `${a.name}: beklenen doğum ${rec.expected_calving_date}, olması gereken ${due}`);
    }
    // Başlangıçta şap aşıları farklı günlere dağıtılır. Buzağının ilk aşısı 120. gündedir (örnek takvim).
    let next = addDays(this.date, 4 + (index - 1) * 3);
    if (this.day > 0) next = addDays(this.date, a.born ? 120 : 60);
    const last = addDays(next, -180);
    const v = await this.must('POST', '/vaccinations', {
      cow_id: a.id, vaccine_name: 'Şap', next_due_date: next, ...(last >= a.birthDate ? { last_administered_date: last } : {}),
    });
    a.vaccines.push({ id: v.id, name: 'Şap', next, delay: index === 5 ? 4 : 0 });
    a.today.changed = true;
    return a;
  }

  async planWeighing(a, next, interval = 30) {
    await this.must('PUT', '/weights/plan', { cow_id: a.id, next_date: next, interval_days: interval });
    a.plan = { next, interval };
  }

  // Satılan, kesilen veya ölen hayvan: günlük işlerden çıkar, ama hiçbir kaydı kaybolmaz
  async leaveHerd(a, type) {
    await this.mustReject(405, 'DELETE', '/cows/' + a.id, undefined, 'Hayvan kaydını silme');
    const meat = this.meatWithdrawal(a);
    if (meat) this.check('Arınmada satış onayı', type === 'dead', `${a.name}: kesim arınması ${meat} gününe kadar sürerken satıldı`);
    const note = 'Simülasyon kaydı';
    const result = await this.must('PUT', `/cows/${a.id}/exit`, { exit_type: type, exit_date: this.date, exit_note: note });
    this.check('Ayrılan hayvanın kayıtları', result.exit_type === type && result.exit_date === this.date && result.exit_note === note,
      `${a.name}: ${result.exit_type} ${result.exit_date}`);
    a.left = { type, date: this.date };
    this.animals = this.animals.filter((x) => x !== a);
    this.departed.push(a);
    await this.mustReject(409, 'POST', '/sensors/activity', { earTag: a.tag, lying_hours: 10 }, 'Ayrılan hayvana sensör verisi');
    await this.mustReject(409, 'POST', '/weights', { cow_id: a.id, weight_kg: 500 }, 'Ayrılan hayvana tartım');
    await this.mustReject(409, 'POST', `/cows/${a.id}/health`, { diagnosis: 'Deneme' }, 'Ayrılan hayvana sağlık kaydı');
    await this.mustReject(409, 'POST', '/cows', { tag_number: a.tag, gender: 'female' }, 'Ayrılan hayvanın küpesini yeniden kullanma');
    if (!this.isMale(a)) {
      await this.mustReject(409, 'POST', '/daily', { cow_id: a.id, record_date: this.date, milk_liters: 10 }, 'Ayrılan hayvana süt kaydı');
      await this.mustReject(409, 'POST', '/reproduction', { cow_id: a.id, insemination_date: this.date }, 'Ayrılan hayvana tohumlama');
    }
    await this.checkDeparted(a, 'Ayrıldığı gün');
    const left = (await this.call('GET', '/tasks')).b.filter((t) => t.cow_id === a.id).length
      + (await this.call('GET', '/notifications')).b.filter((t) => t.cow_id === a.id).length
      + (await this.call('GET', '/daily/alerts')).b.filter((t) => t.cow_id === a.id).length;
    this.check('Ayrılan hayvan günlük işlerde görünmez', left === 0, `${a.name}: ${left} görev, bildirim veya uyarı kaldı`);
    const gate = await this.call('GET', '/milking-gate/' + a.tag);
    this.check('Sağım kapısı', gate.s === 200 && gate.b.action === 'DIVERT_MILK' && /ayrılmış/.test(gate.b.reason), `${a.name}: ayrılan hayvanın küpesinde süt ayrılmadı`);
  }

  // Ayrılan hayvanın günlük kayıtları, tohumlamaları ve ayrıldığı günkü yaşı, durumu ve kilosu korunmalı
  async checkDeparted(a, label) {
    const c = (await this.call('GET', '/cows/' + a.id)).b;
    const expected = {
      ayrilma: [a.left.type, a.left.date],
      yas: a.hideBirthDate ? null : daysBetween(a.birthDate, a.left.date),
      durum: STATUS_OF_GROUP[a.group],
      kilo: a.sysWeight,
      tohumlama: a.inseminations.map((i) => [i.id, i.result, i.calved]).sort((x, y) => x[0] - y[0]),
      uyari: a.alertDates.length + a.trendDates.length + Object.keys(a.behavior).length + Object.keys(a.drinkAlerts).length,
      arinma: [...a.withdrawals].sort(),
    };
    const actual = {
      ayrilma: [c.exit_type, c.exit_date],
      yas: c.age_days,
      durum: c.status,
      kilo: c.current_weight,
      tohumlama: c.reproduction.map((r) => [r.id, r.is_pregnant, r.actual_calving_date]).sort((x, y) => x[0] - y[0]),
      uyari: c.alerts.length,
      arinma: c.health.map((h) => h.milk_withdrawal_until || h.meat_withdrawal_until).filter(Boolean).sort(),
    };
    const diff = Object.keys(expected).filter((k) => !same(expected[k], actual[k]));
    this.check('Ayrılan hayvanın kayıtları', !diff.length,
      `${label}, ${a.name}: ${diff.map((k) => `${k}: sistem ${JSON.stringify(actual[k])}, defter ${JSON.stringify(expected[k])}`).join('; ')}`);
    this.checkDays(a, c, label);
  }

  // Anne, baba ve yavrular simülasyonun kendi defteriyle aynı olmalı
  async checkFamily(a) {
    const { animal, offspring, counts } = (await this.call('GET', '/pedigree/' + a.id)).b;
    const all = [...this.animals, ...this.departed];
    const children = all.filter((x) => x.dam === a || (x.sire && x.sire.animal === a));
    const count = (test) => children.filter(test).length;
    const ref = (node) => (node ? node.id ?? node.name : null);
    const sireRef = (x) => (x.sire ? (x.sire.animal ? x.sire.animal.id : x.sire.name) : null);
    const grandparents = a.dam ? [a.dam.dam ? a.dam.dam.id : null, sireRef(a.dam)] : null;
    const expected = [
      a.dam ? a.dam.id : null, sireRef(a), grandparents, children.map((x) => x.id).sort((x, y) => x - y),
      [children.length, count((x) => !this.isMale(x)), count((x) => this.isMale(x)), count((x) => !x.left), count((x) => x.left)],
    ];
    const actual = [
      ref(animal.mother), ref(animal.father), animal.mother ? [ref(animal.mother.mother), ref(animal.mother.father)] : null,
      offspring.map((x) => x.id).sort((x, y) => x - y),
      [counts.total, counts.female, counts.male, counts.in_herd, counts.left],
    ];
    this.check('Soy ağacı', same(actual, expected), `${a.name}: sistem ${JSON.stringify(actual)}, defter ${JSON.stringify(expected)}`);
  }

  async dryOff(a) {
    a.group = 'kuru';
    a.dryDay = this.day;
    a.today.changed = true;
    await this.must('PUT', '/cows/' + a.id, { status: 'dry' });
    await this.mustReject(400, 'POST', '/daily', { cow_id: a.id, record_date: this.date, milk_liters: 10 }, 'Kurudaki ineğe süt kaydı');
    this.event('bilgi', '🌙', `${a.name} kuruya ayrıldı: süt girişi kapandı, kuru dönem rasyonuna geçti`);
  }

  async applyRation(ration) {
    await this.must('PUT', '/feed/ingredients', { ingredients: ration });
    this.ration = ration;
    this.feedTotals = new Map(ration.map((i) => [i.name, { dm: 0, fresh: 0 }]));
  }

  // ---- Bağımsız defterden beklenen sonuçlar ----
  activePregnancy(a) { return a.inseminations.find((i) => i.result === 1 && !i.calved) || null; }
  activeWithdrawal(a) {
    const until = a.withdrawals.reduce((latest, d) => (d > latest ? d : latest), '');
    return until && until >= this.date ? until : null;
  }
  meatWithdrawal(a) { return a.meatUntil && a.meatUntil >= this.date ? a.meatUntil : null; }
  // Verilen güne kadarki son doğum
  lastCalving(a, date = this.date) {
    return [a.firstCalving, ...a.inseminations.map((i) => i.calved)].filter((d) => d && d <= date).sort().pop() || null;
  }
  // Sağım günü (son doğumdan bu yana geçen gün); doğum bilinmiyorsa null
  dimOf(a, date = this.date) {
    const calved = this.lastCalving(a, date);
    return calved ? daysBetween(calved, date) : null;
  }
  // Panelde beklenen laktasyon bilgisi: [laktasyon sayısı, sağım günü, evre]
  expectedLactation(a) {
    if (a.gender !== 'female' || !['sagmal', 'kuru'].includes(a.group)) return null;
    const count = a.firstLactations + a.inseminations.filter((i) => i.calved).length;
    if (a.group === 'kuru') return [count, null, 'dry'];
    const dim = this.dimOf(a);
    return [count, dim, dim == null ? null : dim <= 100 ? 'early' : dim <= 200 ? 'mid' : 'late'];
  }
  colostrumUntil(a) {
    const calved = this.lastCalving(a);
    return calved && daysBetween(calved, this.date) <= COLOSTRUM_DAYS ? addDays(calved, COLOSTRUM_DAYS) : null;
  }
  addOpenAlert(a, alert, priority, cause, text) {
    a.openAlerts.push({ id: alert.id, type: alert.alert_type, date: alert.record_date, priority, cause });
    this.check('Uyarı önemi ve nedeni', alert.priority === priority && alert.cause === cause
      && (alert.ai_status === 'yok') === (priority === 'watch' || cause === 'heat'),
    `${a.name} ${text}: sistem ${alert.priority}/${alert.cause}/${alert.ai_status}, olması gereken ${priority}/${cause}`);
    // Aynı gün ve türde uyarı çıkan hayvanlar (kızgınlık hariç)
    if (cause !== 'heat') (this.alertDays[`${alert.record_date}|${alert.alert_type}`] ||= new Set()).add(a.id);
  }
  lastMilk(a) { return a.milkLog.length ? a.milkLog[a.milkLog.length - 1] : null; }

  expectedTasks() {
    const out = [];
    for (const a of this.animals) {
      const preg = this.activePregnancy(a);
      if (preg) {
        const left = daysBetween(this.date, preg.due);
        if (left <= 60) out.push(['kuruya_cekilme', a.id, preg.due, left]);
        if (left <= 30) out.push(['dogum_oncesi_asi', a.id, preg.due, left]);
        if (left <= 5) out.push(['dogum', a.id, preg.due, left]);
      }
      for (const v of a.vaccines) {
        const left = v.next ? daysBetween(this.date, v.next) : Infinity;
        if (left <= 5) out.push(['yaklasan_asi', a.id, v.next, left]);
      }
      const weighLeft = a.plan ? daysBetween(this.date, a.plan.next) : Infinity;
      if (weighLeft <= 5) out.push(['kilo_kontrolu', a.id, a.plan.next, weighLeft]);
    }
    return out.map((t) => t.join('|')).sort();
  }

  expectedNotices() {
    return this.expectedTasks()
      .map((t) => t.split('|'))
      .filter(([type, , , left]) => (type === 'dogum' || type === 'kilo_kontrolu') && Number(left) >= 0)
      .map(([type, id, due, left]) => [type, id, due, Number(left) <= 1 ? Number(left) : 5].join('|'))
      .filter((key) => !this.readNotices.has(key))
      .sort();
  }

  // Kural: son doğumdan sonraki en fazla 7 kaydın (en az 3) ortalamasına göre %15+ düşüş
  expectedDrop(a, milk) {
    const previous = a.milkLog.slice(a.milkStart).slice(-this.config.lookbackDays);
    if (previous.length < 3) return null;
    const avg = previous.reduce((x, y) => x + y, 0) / previous.length;
    const drop = (avg - milk) / avg;
    return drop >= this.config.dropThresholdPercent / 100 ? drop * 100 : null;
  }

  // Kural: 30 günün ilk, orta ve son 10 gün ortalaması düzenli azalıyor, toplam düşüş %15+ (10 günde bir uyarı)
  expectedTrend(a, milk) {
    if (a.trendDates.some((d) => daysBetween(d, this.date) < 10)) return null;
    const periods = [[], [], []];
    const calved = this.lastCalving(a) || '';
    for (let ago = 29; ago >= 1; ago--) {
      const date = addDays(this.date, -ago);
      const row = a.days[date];
      if (date >= calved && row && row.milk != null) periods[2 - Math.floor(ago / 10)].push(row.milk);
    }
    periods[2].push(milk);
    if (periods.some((p) => p.length < 3)) return null;
    const [first, middle, last] = periods.map((p) => p.reduce((x, y) => x + y, 0) / p.length);
    const drop = first - last;
    const steady = first - middle >= drop * 0.2 && middle - last >= drop * 0.2;
    // Erken laktasyonda (0–100. gün) %10, diğer dönemlerde %15
    const dim = this.dimOf(a);
    const threshold = dim != null && dim <= 100 ? 0.1 : 0.15;
    return drop / first >= threshold && steady ? (drop / first) * 100 : null;
  }

  // Ölçümün önceki 14 günün (en az 3 ölçüm) ortalamasından farkı: saat ve oran
  change(a, date, key) {
    const row = a.days[date];
    const values = [];
    for (let ago = 14; ago >= 1; ago--) {
      const day = a.days[addDays(date, -ago)];
      if (day && day[key] != null) values.push(day[key]);
    }
    if (!row || row[key] == null || values.length < 3) return null;
    const avg = values.reduce((x, y) => x + y, 0) / values.length;
    return { avg, diff: row[key] - avg, ratio: (row[key] - avg) / avg };
  }

  // Kural: 2 saatten veya %25'ten fazla (ve en az yarım saat) sapma. Önemli sayılması için iki ölçüm birlikte sapmalı,
  // bir gün önce de aynı yönde sınırın yarısı aşılmış olmalı ya da fark 3 saati veya %40'ı geçmeli.
  // Kızgınlık olasılığı: uygun dişide az yatma + yemlikte en az %10 azalma.
  expectedBehavior(a, date) {
    const over = (c, hours, ratio) => Math.abs(c.diff) > hours + 1e-6 || Math.abs(c.ratio) > ratio + 1e-8;
    const found = [];
    for (const key of ['lying', 'feeding']) {
      const c = this.change(a, date, key);
      if (c && Math.abs(c.diff) >= 0.5 - 1e-6 && over(c, 2, 0.25)) found.push({ key, c });
    }
    const list = found.map(({ key, c }) => {
      const before = this.change(a, addDays(date, -1), key);
      const lasting = before && Math.sign(before.diff) === Math.sign(c.diff) && over(before, 1, 0.125);
      return { key: key + (c.diff > 0 ? '+' : '-'), high: !!(found.length === 2 || lasting || over(c, 3, 0.4)) };
    });
    // Son 6 günde aynı veya daha yüksek önemle uyarıldıysa tekrar edilmez
    const warned = [1, 2, 3, 4, 5, 6].flatMap((ago) => a.behavior[addDays(date, -ago)] || []);
    const fresh = list.filter((d) => !warned.some((w) => w.key === d.key && (w.high || !d.high)));
    if (!fresh.length) return null;

    const feeding = this.change(a, date, 'feeding');
    let cause = null;
    if (list.some((d) => d.key === 'lying-') && this.heatPossible(a, date)) {
      cause = feeding && feeding.ratio <= -0.1 + 1e-8 ? 'heat' : 'heat_or_health';
    }
    return { list, priority: cause === 'heat' || fresh.some((d) => d.high) ? 'high' : 'watch', cause };
  }

  heatPossible(a, date) {
    if (!['sagmal', 'duve'].includes(a.group) || a.healthStatus !== 'saglikli' || this.activePregnancy(a)) return false;
    const age = daysBetween(a.birthDate, date);
    if (!a.hideBirthDate && (age < 300 || age < this.config.calfAgeDays)) return false;
    const calved = this.lastCalving(a, date);
    if (calved && daysBetween(calved, date) < 20) return false;
    const service = a.inseminations.map((i) => i.date).filter((d) => d <= date).sort().pop();
    return !service || daysBetween(service, date) >= 17;
  }

  // ---- Bir gün ----
  async runDay() {
    this.day++;
    this.date = this.dayDate(this.day);
    await this.setClock(this.date);
    for (const a of this.animals) a.today = {};

    await this.morningNotices();
    await this.checkPeriodReports();
    for (const s of this.scenarios.filter((x) => x.day === this.day)) await this.runScenario(s);
    for (const s of this.manual.splice(0)) await this.runScenario({ ...s, title: 'Senin başlattığın: ' + s.title });
    life.updateClimate(this);
    await this.restoreSensors();
    await this.farmerWork();
    await life.purchases(this);
    this.animals.forEach(life.updateCondition);
    const milk = await this.milking();
    await this.sendSensors();
    const feed = await this.feeding();
    await this.verifyState();

    if (this.day % 7 === 0) await this.checkDailyReport();

    this.growAndRecover();
    this.observeAlerts();
    this.snapshotSeries({ milk: milk.milk, feed: r1(feed) });
    if (this.day === this.totalDays) await this.finish();
  }

  // ---- Raporlar: panelin hesapladığı rakamlar simülasyonun kendi defteriyle (a.days) karşılaştırılır ----
  milkLedger(start, end) {
    let total = 0;
    let cowDays = 0;
    const perCow = new Map();
    for (const a of [...this.animals, ...this.departed]) {
      for (const [date, row] of Object.entries(a.days)) {
        if (date < start || date > end || row.milk == null) continue;
        total += row.milk;
        cowDays++;
        const c = perCow.get(a) || { sum: 0, n: 0 };
        c.sum += row.milk;
        c.n++;
        perCow.set(a, c);
      }
    }
    return { total: cowDays ? r1(total) : null, cowDays, cows: perCow.size, avg: cowDays ? r1(total / cowDays) : null, perCow };
  }

  checkMilkBlock(category, m, mine, prev, label) {
    const pct = (cur, old) => (cur != null && old != null && old > 0 ? r1(((cur - old) / old) * 100) : null);
    const eq = (a, b, tol) => (b == null ? a == null : near(a, b, tol));
    const change = pct(mine.total, prev.total);
    this.check(category,
      eq(m.total_liters, mine.total, 0.101) && m.cow_days === mine.cowDays && m.milked_cows === mine.cows
        && eq(m.previous.total_liters, prev.total, 0.101) && m.previous.cow_days === prev.cowDays && eq(m.change_percent, change, 0.15),
      `${label}: sistem ${m.total_liters} L / ${m.cow_days} kayıt / önceki ${m.previous.total_liters} L / değişim ${m.change_percent}; ` +
      `defter ${mine.total} L / ${mine.cowDays} kayıt / önceki ${prev.total} L / değişim ${change}`);
  }

  // Bugünün günlük raporu: süt toplamı, önceki güne göre değişim ve sütü tanka aktarılmayacak inekler
  async checkDailyReport() {
    const r = await this.must('POST', '/reports/generate', { type: 'daily', period: this.date });
    const yesterday = addDays(this.date, -1);
    this.checkMilkBlock('Günlük rapor', r.payload.milk, this.milkLedger(this.date, this.date), this.milkLedger(yesterday, yesterday), this.date);
    const expected = this.animals.filter((a) => !this.isMale(a))
      .map((a) => (this.activeWithdrawal(a) ? `${a.id}:antibiyotik` : this.colostrumUntil(a) ? `${a.id}:ağız sütü` : null))
      .filter(Boolean).sort();
    const actual = r.payload.withdrawals.map((w) => `${w.cow_id}:${w.reason}`).sort();
    this.check('Günlük rapor', same(actual, expected), `tanka aktarılmayacak: sistem ${actual}, defter ${expected}`);
    this.check('Günlük rapor', r.ai_status === 'yok' && r.payload.partial === false, `yapay zeka durumu ${r.ai_status}`);
  }

  // Ayın ilk günü geçen ayın, yılın ilk günü geçen yılın raporu (dönem bitmiş, kayıtlar tam)
  async checkPeriodReports() {
    if (this.day <= 1) return;
    const yesterday = addDays(this.date, -1);
    if (this.date.slice(8) === '01') await this.checkMonthlyReport(yesterday.slice(0, 7));
    if (this.date.slice(5) === '01-01') await this.checkAnnualReport(yesterday.slice(0, 4));
  }

  async checkMonthlyReport(month) {
    const r = await this.must('POST', '/reports/generate', { type: 'monthly', period: month });
    const p = r.payload;
    const start = `${month}-01`;
    const end = addDays(this.date, -1);
    const prevEnd = addDays(start, -1);
    const prevStart = `${prevEnd.slice(0, 7)}-01`;
    const mine = this.milkLedger(start, end);
    this.checkMilkBlock('Aylık rapor', p.milk, mine, this.milkLedger(prevStart, prevEnd), month);
    this.check('Aylık rapor', p.partial === false && p.start === start && p.end === end && near(p.milk.avg_per_cow_day ?? -1, mine.avg ?? -1, 0.101)
      && near(p.milk.daily.reduce((s, d) => s + d.total_liters, 0), mine.total ?? 0, 0.05 * p.milk.daily.length + 0.1),
      `${month}: dönem ${p.start}–${p.end} (kısmi: ${p.partial}), ortalama ${p.milk.avg_per_cow_day} / defter ${mine.avg}`);

    // Tohumlama sonuçları
    const services = [...this.animals, ...this.departed].flatMap((a) => a.inseminations).filter((i) => i.date >= start && i.date <= end);
    const count = (v) => services.filter((i) => i.result === v).length;
    const known = count(1) + count(0);
    const rate = known ? r1((count(1) / known) * 100) : null;
    const rp = p.reproduction;
    this.check('Aylık rapor', rp.inseminations === services.length && rp.pregnant === count(1) && rp.not_pregnant === count(0)
      && rp.pending === count(null) && (rate === null ? rp.pregnancy_rate === null : near(rp.pregnancy_rate, rate, 0.051)),
      `${month} tohumlama: sistem ${JSON.stringify(rp)}, defter ${services.length}/${count(1)}/${count(0)}/${count(null)} %${rate}`);

    // En yüksek / en düşük verimli: dönemin en az yarısında kaydı olanlar
    const minDays = Math.ceil((daysBetween(start, end) + 1) * 0.5);
    const ranked = [...mine.perCow].filter(([, c]) => c.n >= minDays)
      .map(([a, c]) => ({ tag: a.tag, avg: Math.round((c.sum / c.n) * 1000) / 1000 }))
      .sort((x, y) => y.avg - x.avg || (x.tag < y.tag ? -1 : 1));
    const top = ranked.slice(0, 3).map((x) => x.tag);
    const bottom = ranked.slice(Math.max(3, ranked.length - 3)).reverse().map((x) => x.tag);
    const tags = (list) => list.map((c) => c.tag_number);
    this.check('Aylık rapor', p.ranking.min_days === minDays && same(tags(p.ranking.top), top) && same(tags(p.ranking.bottom), bottom),
      `${month} sıralama: sistem ${tags(p.ranking.top)} / ${tags(p.ranking.bottom)}, defter ${top} / ${bottom}`);
    this.check('Aylık rapor', p.feed.fresh_kg > 0 && p.feed.kg_per_liter > 0, `${month} yem tahmini: ${JSON.stringify(p.feed)}`);
    this.reportsChecked = (this.reportsChecked || 0) + 1;
  }

  async checkAnnualReport(year) {
    const r = await this.must('POST', '/reports/generate', { type: 'annual', period: year });
    const p = r.payload;
    const start = `${year}-01-01`;
    const end = `${year}-12-31`;
    const mine = this.milkLedger(start, end);
    this.checkMilkBlock('Yıllık rapor', p.milk, mine, this.milkLedger(`${year - 1}-01-01`, `${year - 1}-12-31`), year);
    const months = p.milk.months.map((m) => {
      const monthEnd = addDays(addDays(`${m.month}-01`, 32).slice(0, 7) + '-01', -1);
      const own = this.milkLedger(`${m.month}-01`, monthEnd);
      return near(m.total_liters ?? -1, own.total ?? -1, 0.101) && m.cow_days === own.cowDays;
    });
    this.check('Yıllık rapor', p.partial === false && months.length === 12 && months.every(Boolean), `${year} aylık toplamlar: ${months}`);

    // Laktasyon sırasına göre: defterdeki laktasyon = başlangıçtaki laktasyon + o güne kadarki doğumlar
    const groups = {};
    for (const [a] of mine.perCow) {
      for (const [date, row] of Object.entries(a.days)) {
        if (date < start || date > end || row.milk == null) continue;
        const n = (a.firstLactations || 0) + a.inseminations.filter((i) => i.calved && i.calved <= date).length;
        const key = n < 1 ? 'unknown' : n >= 3 ? '3+' : String(n);
        groups[key] = (groups[key] || 0) + row.milk;
      }
    }
    const actual = Object.fromEntries(p.lactation.by_parity.map((g) => [g.group, g.total_liters]));
    const keys = [...new Set([...Object.keys(groups), ...Object.keys(actual)])];
    this.check('Yıllık rapor', keys.every((k) => near(actual[k] ?? -1, groups[k] == null ? -1 : r1(groups[k]), 0.101)),
      `${year} laktasyon sırasına göre: sistem ${JSON.stringify(actual)}, defter ${JSON.stringify(Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, r1(v)])))}`);
    const phaseSum = p.lactation.by_phase.reduce((s, g) => s + g.total_liters, 0);
    this.check('Yıllık rapor', near(phaseSum, mine.total ?? 0, 0.5), `${year} evre toplamı ${phaseSum}, defter ${mine.total}`);

    // Sürü: doğanlar ve ayrılanlar
    // Senaryoların eklediği geçici deneme hayvanları (extraLeft) defterde yoktur; doğum ve ayrılma bilgileri panelden alınır
    const extras = [];
    for (const id of this.extraLeft) {
      const c = (await this.call('GET', '/cows/' + id)).b;
      extras.push({ birthDate: c.birth_date, gender: c.gender, left: { type: c.exit_type, date: c.exit_date } });
    }
    const everyone = [...this.animals, ...this.departed, ...extras];
    const born = everyone.filter((a) => !a.hideBirthDate && a.birthDate && a.birthDate >= start && a.birthDate <= end);
    const left = [...this.departed, ...extras].filter((a) => a.left.date >= start && a.left.date <= end);
    const exits = (type) => left.filter((a) => a.left.type === type).length;
    const g = p.herd;
    this.check('Yıllık rapor', g.births.total === born.length && g.births.female === born.filter((a) => !this.isMale(a)).length
      && g.exits.total === left.length && g.exits.sold === exits('sold') && g.exits.dead === exits('dead') && g.exits.slaughtered === exits('slaughtered'),
      `${year} sürü: sistem doğan ${g.births.total} (${g.births.female} dişi), ayrılan ${JSON.stringify(g.exits)}; defter doğan ${born.length}, ayrılan ${left.length} (satış ${exits('sold')}, ölüm ${exits('dead')}, kesim ${exits('slaughtered')})`);
    this.reportsChecked = (this.reportsChecked || 0) + 1;
  }

  async runScenario(s) {
    this.event('senaryo', s.icon, s.title);
    await s.run(this);
  }

  // Sabah: iş yapılmadan önce görev ve bildirimler (0. gün bildirimi de görülebilsin)
  async morningNotices() {
    await this.verifyTasks('sabah');
    const notices = (await this.call('GET', '/notifications')).b;
    const keyOf = (n) => [n.type, n.cow_id, n.due_date, n.stage].join('|');
    const actual = notices.map(keyOf).sort();
    const expected = this.expectedNotices();
    this.check('Bildirimler (5 / 1 / 0 gün)', same(actual, expected),
      `sistem: ${actual.filter((x) => !expected.includes(x))} | eksik: ${expected.filter((x) => !actual.includes(x))}`);

    for (const n of notices) {
      const key = [n.type, n.cow_id, n.due_date].join('|');
      (this.noticeStages[key] ||= new Set()).add(n.stage);
    }
    const urgent = notices.filter((n) => n.type === 'dogum' || n.stage === 0);
    for (const n of urgent.slice(0, 3)) {
      const what = n.type === 'dogum' ? 'Doğum' : 'Tartım';
      this.event('bildirim', '🔔', `${what} bildirimi (${n.days_left === 0 ? 'bugün' : n.days_left + ' gün kaldı'}): ${n.name}`);
    }
    if (urgent.length > 3) this.event('bildirim', '🔔', `${urgent.length - 3} bildirim daha geldi`);

    // Her 4 günde bir çiftçi bildirimleri okumaz; okunmayan ertesi gün durmalı
    if (this.day % 4 === 0 || !notices.length) return;
    const rest = await this.must('POST', '/notifications/read', { keys: notices.map((n) => n.key) });
    actual.forEach((k) => this.readNotices.add(k));
    this.check('Bildirimler (5 / 1 / 0 gün)', rest.length === 0, 'Okundu yapılan bildirim kaldı');
  }

  // Hayvanın günlük yaşamı (doğum, tohumlama, hastalık, satış), sonra zamanı gelen aşı ve tartım
  async farmerWork() {
    for (const a of [...this.animals]) {
      if (!(await life.liveOneDay(this, a))) continue;

      for (const v of a.vaccines) {
        if (!v.next || this.date < addDays(v.next, v.delay)) continue;
        if (v.delay) this.event('bilgi', '💉', `${a.name}: ${v.delay} gün geciken aşı yapıldı`);
        const next = addDays(this.date, 180);
        await this.must('PUT', `/vaccinations/${v.id}/administered`, { last_administered_date: this.date, next_due_date: next });
        Object.assign(v, { next, delay: 0 });
      }

      const late = a.role === 'boga' && !a.lateWeighingDone ? 3 : 0; // ilk tartımı 3 gün gecikir
      if (a.plan && this.date >= addDays(a.plan.next, late)) {
        if (late) {
          a.lateWeighingDone = true;
          this.event('bilgi', '⚖️', `${a.name}: 3 gün geciken tartım yapıldı`);
        }
        await this.weigh(a);
      }
    }
  }

  // Kural: 50 kg veya %15 (hangisi küçükse). Artışta sınır geçen güne göre (en çok 60 gün) genişler:
  // buzağı 1,2, büyüyen veya erkek 1,8, yetişkin 1 kg/gün. İki tartım arasında doğurduysa %20'ye kadar azalma olağandır.
  needsConfirmation(a, weight) {
    const before = a.weighLog.filter((w) => w.date < this.date).pop() || a.weighLog.find((w) => w.date === this.date);
    if (!before) return false;
    const base = Math.min(50, before.weight * 0.15);
    const age = a.hideBirthDate ? null : daysBetween(a.birthDate, this.date);
    let rate = this.isMale(a) || (age !== null && age < 900) ? 1.8 : 1;
    if (age !== null && age < this.config.calfAgeDays) rate = 1.2;
    const up = Math.max(base, rate * Math.min(60, daysBetween(before.date, this.date)));
    const calved = this.lastCalving(a);
    const down = calved && calved >= before.date ? Math.max(base, before.weight * 0.2) : base;
    const diff = weight - before.weight;
    return diff > up + 1e-6 || -diff > down + 1e-6;
  }

  async weigh(a, extra = {}) {
    const weight = life.scaleReading(this, a);
    a.today.changed = true;
    this.weighings.total++;
    const body = { cow_id: a.id, weight_kg: weight, ...extra };
    // Beklenenden fazla fark onaysız kaydedilmemeli
    if (this.needsConfirmation(a, weight)) {
      const previous = a.sysWeight;
      const first = await this.call('POST', '/weights', body);
      this.check('Kilo onayı', first.s === 409 && first.b.requiresConfirmation === true,
        `${a.name}: ${previous} → ${weight} kg onaysız kabul edildi (${first.s})`);
      body.forceSave = true;
      this.weighings.confirmed++;
      if (a.group === 'buzagi') this.weighings.calves++;
      const { total, confirmed, calves } = this.weighings;
      if (confirmed >= 10) {
        this.observeWhile(confirmed / total >= 0.05, 'kiloOnayi', 'Doğru kilolarda da sık sık onay isteniyor',
          `Doğru girilen ${total} tartımın ${confirmed} tanesinde (%${Math.round((confirmed / total) * 100)}) onay istendi; ${calves} tanesi buzağıydı. Buzağı ayda %15'ten fazla büyüyebilir, inek doğumda 50 kg'dan fazla kaybedebilir. Çok sık çıkan onay, gerçek yazım hatasının gözden kaçmasına yol açabilir.`,
          'Onay sınırı yaşa, geçen gün sayısına ve yakın zamanda doğum olup olmadığına göre ayarlansın.');
      }
    }
    const res = await this.must('POST', '/weights', body);
    a.weighLog = a.weighLog.filter((w) => w.date !== this.date);
    a.weighLog.push({ date: this.date, weight });
    a.sysWeight = weight;
    const interval = a.plan ? a.plan.interval : null;
    const next = extra.next_date || (interval ? addDays(this.date, interval) : null);
    a.plan = next ? { next, interval } : null;
    this.check('Kilo kaydı ve planı', (res.plan ? res.plan.next_date : null) === next,
      `${a.name}: sonraki tartım ${res.plan && res.plan.next_date}, olması gereken ${next}`);
  }

  // Sağım: önce kapı kararı, sonra süt kaydı ve uyarı kontrolü
  async milking() {
    const sum = { milk: 0, tank: 0, diverted: 0, alerts: 0 };
    for (const a of this.animals) {
      const gate = await this.call('GET', '/milking-gate/' + a.tag);
      const unsafe = this.activeWithdrawal(a);
      const colostrum = this.colostrumUntil(a);
      const expected = a.group !== 'sagmal' || unsafe || colostrum ? 'DIVERT_MILK' : 'ALLOW_TANK';
      this.check('Sağım kapısı', gate.s === 200 && gate.b.action === expected && gate.b.alert === (expected === 'DIVERT_MILK'),
        `${a.name}: ${gate.b.action}, olması gereken ${expected}`);
      a.today.gate = gate.b.action;
      if (a.group !== 'sagmal') continue;

      const milk = life.produceMilk(this, a);
      this.stats.milkDays++;
      this.stats.milkTotal += milk;
      const expectedDrop = this.expectedDrop(a, milk);
      const expectedTrend = this.expectedTrend(a, milk);
      const { alert, trend_alert: trend } = await this.must('POST', '/daily', { cow_id: a.id, record_date: this.date, milk_liters: milk });
      this.check('Süt düşüşü uyarısı',
        expectedDrop === null ? alert === null : !!alert && near(alert.drop_percent, expectedDrop, 0.051),
        `${a.name}: sistem ${alert ? '%' + alert.drop_percent : 'uyarı yok'}, olması gereken ${expectedDrop === null ? 'uyarı yok' : '%' + r1(expectedDrop)}`);
      this.check('30 günlük düşüş uyarısı',
        expectedTrend === null ? trend === null : !!trend && near(trend.drop_percent, expectedTrend, 0.051),
        `${a.name}: sistem ${trend ? '%' + trend.drop_percent : 'uyarı yok'}, olması gereken ${expectedTrend === null ? 'uyarı yok' : '%' + r1(expectedTrend)}`);
      if (trend) {
        a.trendDates.push(this.date);
        a.today.alert = trend.drop_percent;
        this.totals.alerts++;
        this.event('uyari', '📉', `30 günlük düşüş uyarısı: ${a.name} %${trend.drop_percent}`);
        const pregnancy = this.activePregnancy(a);
        const pregnantDays = pregnancy ? daysBetween(pregnancy.date, this.date) : 0;
        const late = pregnantDays >= 120;
        const dim = this.dimOf(a);
        const lateLactation = dim != null && dim > 200; // geç laktasyonda kademeli azalma beklenir
        this.addOpenAlert(a, trend, (late || lateLactation) && expectedTrend < 25 ? 'watch' : 'high',
          late ? 'late_pregnancy' : lateLactation ? 'late_lactation' : null, '30 günlük düşüş');
        if (trend.priority === 'high') this.trendAlerts = (this.trendAlerts || 0) + 1;
        if (trend.priority === 'high' && !a.sick && !a.sneakyUntil && a.sneaky === 1 && pregnantDays >= 120) {
          this.naturalTrends = (this.naturalTrends || 0) + 1;
          if (this.naturalTrends >= 5) this.observe('dogalDusus', 'Gebelikteki doğal süt azalması da önemli uyarı veriyor',
            `30 günlük ${this.trendAlerts} önemli uyarının ${this.naturalTrends} tanesi, gebeliği 120 günü geçmiş ve hasta olmayan ineklerde çıktı. Örneğin ${a.name} ${pregnantDays} günlük gebeydi. Bu dönemde sütün azalması beklenir.`,
            'İleri gebelikte uyarı, beklenen azalmaya göre yumuşatılsın veya nedeni "gebelik" olarak gösterilsin.');
        }
      }
      (a.days[this.date] ||= {}).milk = milk;
      a.milkLog.push(milk);
      if (a.sick && (alert || trend)) a.sick.noticed = true;
      if (alert && a.calvedDay !== null && this.day - a.calvedDay <= 7) {
        this.observe('yeniLaktasyon', 'Yeni doğuran inek, doğumdan önceki sütüyle karşılaştırılıyor',
          `${a.name} doğumun ${this.day - a.calvedDay}. gününde ani süt düşüşü uyarısı aldı. Karşılaştırılan kayıtların bir kısmı veya tamamı doğumdan önceki dönemden olabilir.`,
          'Süt karşılaştırması son doğumdan sonraki kayıtlarla sınırlansın.');
      }
      a.today.milk = milk;
      sum.milk += milk;

      const toTank = gate.b.action === 'ALLOW_TANK';
      this.check('Tanka antibiyotikli süt girmez', !(toTank && unsafe), `${a.name}: arınma ${unsafe} tarihine kadar sürüyor`);
      this.check('Tanka ağız sütü girmez', !(toTank && colostrum), `${a.name}: ağız sütü dönemi ${colostrum} tarihine kadar sürüyor`);
      if (toTank) sum.tank += milk;
      else sum.diverted += milk;

      if (alert) {
        a.alertDates.push(this.date);
        this.addOpenAlert(a, alert, 'high', null, 'ani düşüş');
        a.today.alert = alert.drop_percent;
        sum.alerts++;
      }
    }
    if (sum.alerts) {
      const names = this.animals.filter((a) => a.alertDates.includes(this.date)).map((a) => `${a.name} %${a.today.alert}`);
      this.event('uyari', '📉', `Süt düşüşü uyarısı (${sum.alerts}): ${names.slice(0, 4).join(', ')}${names.length > 4 ? '…' : ''}`);
    }
    for (const k of Object.keys(sum)) {
      this.totals[k] += sum[k];
      sum[k] = r1(sum[k]);
    }
    return sum;
  }

  async postActivity(a, date, row) {
    const res = await this.must('POST', '/sensors/activity', {
      earTag: a.tag, lying_hours: row.lying, feeding_hours: row.feeding,
      drinking_minutes: row.drinking, drinking_visits: row.visits, record_date: date,
    });
    return this.checkActivity(a, date, row, res);
  }

  // Sistemin yanıtını defterle karşılaştırır (tek veya toplu gönderim)
  checkActivity(a, date, row, res) {
    Object.assign((a.days[date] ||= {}), row);
    const expected = this.expectedBehavior(a, date);
    const isNew = expected && !a.behavior[date];
    if (expected) a.behavior[date] = expected.list;
    else if (a.behavior[date]) {
      // Aynı gün gelen yeni ölçüm normale döndüyse okunmamış uyarı kalkar
      delete a.behavior[date];
      a.openAlerts = a.openAlerts.filter((x) => x.type !== 'activity' || x.date !== date);
      this.alertDays[date + '|activity']?.delete(a.id);
    }
    const actual = res.alert && JSON.parse(res.alert.details)
      .map((d) => ({ key: d.metric.replace('_hours', '') + (d.diff_hours > 0 ? '+' : '-'), high: d.priority === 'high' }));
    this.check('Davranış uyarısı', same(actual, expected && expected.list),
      `${a.name} ${date}: sistem ${JSON.stringify(actual)}, olması gereken ${JSON.stringify(expected)}`);
    if (expected && res.alert) {
      if (!isNew) {
        a.openAlerts = a.openAlerts.filter((x) => x.id !== res.alert.id);
        this.alertDays[date + '|activity']?.delete(a.id);
      }
      this.addOpenAlert(a, res.alert, expected.priority, expected.cause, 'davranış');
    }
    if (expected && date === this.date) Object.assign(a.today, { behavior: true, behaviorPriority: expected.priority, behaviorCause: expected.cause });
    this.checkDrinking(a, date, res);
    return res;
  }

  // Kural: su başında geçen süre önceki 14 günün (en az 3 ölçüm) ortalamasından %35'ten ve 5 dakikadan fazla saptı.
  // Son 7 günde aynı yönde uyarı verildiyse yenisi açılmaz. Yemlik süresi aynı yönde en az %15 değiştiyse not eklenir.
  expectedDrinking(a, date) {
    const c = this.change(a, date, 'drinking');
    if (!c || !(c.avg > 0) || Math.abs(c.diff) < 5 - 1e-6 || Math.abs(c.ratio) < 0.35 - 1e-8) return null;
    const dir = Math.sign(c.diff);
    const feeding = this.change(a, date, 'feeding');
    const feedingPercent = feeding && feeding.ratio !== null ? Math.round(feeding.ratio * 1000) / 10 : null;
    const withFeeding = feedingPercent !== null && feedingPercent * c.diff > 0 && Math.abs(feedingPercent) >= 15;
    const repeat = [1, 2, 3, 4, 5, 6].some((ago) => a.drinkAlerts[addDays(date, -ago)]?.dir === dir);
    return { dir, withFeeding, repeat, percent: (c.diff / c.avg) * 100 };
  }

  checkDrinking(a, date, res) {
    const expected = this.expectedDrinking(a, date);
    const existing = a.drinkAlerts[date];
    const shouldExist = !!expected && (!expected.repeat || !!existing);
    const actual = res.drinking_alert;
    const details = actual && JSON.parse(actual.details);
    this.check('Su içme uyarısı', shouldExist
      ? !!actual && Math.sign(details.diff_minutes) === expected.dir && details.with_feeding === expected.withFeeding
        && near(details.diff_percent, expected.percent, 0.051) && actual.priority === 'high'
      : actual === null,
    `${a.name} ${date}: sistem ${actual ? JSON.stringify(details) : 'uyarı yok'}, olması gereken ${shouldExist ? JSON.stringify(expected) : 'uyarı yok'}`);
    if (!shouldExist) {
      if (existing) {
        // Aynı gün gelen yeni ölçüm normale döndüyse okunmamış uyarı kalkar
        delete a.drinkAlerts[date];
        a.openAlerts = a.openAlerts.filter((x) => x.type !== 'drinking' || x.date !== date);
        this.alertDays[date + '|drinking']?.delete(a.id);
      }
      return;
    }
    if (!actual) return;
    a.drinkAlerts[date] = { dir: expected.dir, withFeeding: expected.withFeeding };
    if (existing) {
      a.openAlerts = a.openAlerts.filter((x) => x.id !== actual.id);
      this.alertDays[date + '|drinking']?.delete(a.id);
    } else {
      this.stats.drinkingAlerts++;
      if (a.sick) { this.stats.drinkingSick++; a.sick.drinkingAlert = true; }
      if (expected.withFeeding) this.stats.drinkingWithFeeding++;
    }
    this.addOpenAlert(a, actual, 'high', null, 'su içme');
  }

  // Gerçek sensörler gibi hepsi aynı anda gönderir
  async sendSensors() {
    const rows = this.animals.map((a) => [a, this.activityFor(a)]);
    if (this.sensorOutage) {
      this.sensorOutage.missed.push({ date: this.date, rows });
      return;
    }
    await Promise.all(rows.map(([a, row]) => {
      Object.assign(a.today, row);
      a.today.behavior = false;
      return this.postActivity(a, this.date, row);
    }));
    const warned = this.animals.filter((a) => a.today.behavior);
    this.totals.behavior += warned.length;
    // Hava veya yem gibi ortak sorunlar ayrı grupta gösterildiği için hayvana özel önemli uyarılara sayılmaz
    const herdWide = this.isHerdWide(this.date, 'activity');
    for (const a of warned) {
      if (a.sick) a.sick.noticed = true;
      const { behaviorPriority: priority, behaviorCause: cause } = a.today;
      if (cause === 'heat') {
        this.stats.heatLabels.total++;
        if (a.today.heat) this.stats.heatLabels.correct++;
      } else if (priority === 'watch') this.stats.watchAlerts++;
      else if (herdWide) this.stats.herdAlerts++;
      else {
        this.stats.behavior.total++;
        this.stats.behavior[life.behaviorCause(this, a)]++;
      }
      if (a.sick && priority === 'high') a.sick.highAlert = true;
      if (a.today.heat && priority === 'high' && !cause) this.stats.heatsWarned++;
    }
    if (warned.length) {
      const names = warned.map((a) => a.name);
      this.event('uyari', '🩺', `Davranış uyarısı (${names.length}): ${names.slice(0, 4).join(', ')}${names.length > 4 ? '…' : ''}`);
    }
  }

  // Kural: aynı gün ve türde en az 5 hayvan ve o gün ölçülenlerin en az %20'si
  isHerdWide(date, type) {
    const affected = (this.alertDays[`${date}|${type}`] || new Set()).size;
    if (type === 'milk_trend' || affected < 5) return false;
    const measured = [...this.animals, ...this.departed].filter((a) => {
      const row = a.days[date];
      if (!row) return false;
      if (type === 'milk_drop') return row.milk != null;
      if (type === 'drinking') return row.drinking != null;
      return row.lying != null || row.feeding != null;
    }).length;
    return affected >= measured * 0.2;
  }

  // Uyarı bölümü: sürü geneli gruplar, hayvan başına sayılar ve listedeki rozet
  async verifyAlerts() {
    const overview = (await this.call('GET', '/daily/alerts/open')).b;
    const herd = new Map();
    const animals = [];
    for (const a of this.animals) {
      const own = a.openAlerts.filter((x) => {
        const inGroup = x.cause !== 'heat' && this.isHerdWide(x.date, x.type);
        if (inGroup) herd.set(`${x.date}|${x.type}`, [...(herd.get(`${x.date}|${x.type}`) || []), x.id]);
        return !inGroup;
      });
      const important = own.filter((x) => x.priority === 'high').length;
      if (own.length) animals.push([a.id, important, own.length - important]);
      a.important = important;
    }
    const byId = (x, y) => x[0] - y[0];
    const actualAnimals = overview.animals.map((a) => [a.cow_id, a.important, a.watch]).sort(byId);
    this.check('Uyarı kutuları', same(actualAnimals, animals.sort(byId)),
      `sistem ${JSON.stringify(actualAnimals).slice(0, 150)}, defter ${JSON.stringify(animals).slice(0, 150)}`);
    const sortIds = (ids) => [...ids].sort((x, y) => x - y);
    const actualHerd = overview.herd.map((e) => [`${e.record_date}|${e.alert_type}`, sortIds(e.ids)]).sort();
    const expectedHerd = [...herd].map(([k, ids]) => [k, sortIds(ids)]).sort();
    this.check('Sürü geneli uyarı', same(actualHerd, expectedHerd),
      `sistem ${JSON.stringify(actualHerd).slice(0, 150)}, defter ${JSON.stringify(expectedHerd).slice(0, 150)}`);

    // Çiftçi haftada bir uyarıları kontrol edip okundu yapar
    if (this.day % 7 || !this.day) return;
    const a = this.animals.find((x) => x.openAlerts.length);
    if (a) {
      const list = (await this.call('GET', '/daily/alerts/open/' + a.id)).b;
      this.check('Uyarı kutuları', same(sortIds(list.map((x) => x.id)), sortIds(a.openAlerts.map((x) => x.id))), `${a.name}: kutunun içeriği farklı`);
    }
    await this.must('POST', '/daily/alerts/read', { ids: this.animals.flatMap((x) => x.openAlerts.map((y) => y.id)) });
    for (const x of this.animals) Object.assign(x, { openAlerts: [], important: 0 });
  }

  // Önemli davranış uyarılarının (sürü geneli ve kızgınlık hariç) simülasyondaki gerçek nedenleri
  observeAlerts() {
    const b = this.stats.behavior;
    if (b.total >= 60) {
      const percent = (n) => `%${Math.round((n / b.total) * 100)}`;
      this.observeWhile(b.nedensiz / b.total >= 0.2, 'yersizUyari', 'Önemli davranış uyarılarının bir kısmı normal dalgalanma olabilir',
        `Hayvana özel ${b.total} önemli davranış uyarısının nedenleri: ${percent(b.hastalik)} hastalık, ${percent(b.cevre)} hava veya yem, ${percent(b.kizginlik)} kızgınlık, ${percent(b.dogum)} doğum sonrası; ${percent(b.nedensiz)} için simülasyonda özel bir neden yoktu. ${this.stats.watchAlerts} uyarı takipte, ${this.stats.herdAlerts} uyarı sürü geneli grubunda gösterildi. Sonuç, modeldeki günlük dalgalanma varsayımına bağlıdır.`,
        'Sınırlar birkaç haftalık gerçek sensör verisi toplanınca yeniden ayarlansın.');
    }
    if (this.stats.heatsWarned + this.stats.heatLabels.correct >= 30) {
      this.observeWhile(this.stats.heatsWarned > this.stats.heatLabels.correct, 'kizginlik', 'Kızgınlıkların çoğu sağlık sorunu gibi gösteriliyor',
        `${this.stats.heatsWarned} kızgınlık günü, kızgınlıktan hiç söz etmeyen önemli sağlık uyarısı verdi; ${this.stats.heatLabels.correct} tanesi "olası kızgınlık" olarak gösterildi.`,
        'Olası kızgınlık kuralı gerçek verilerle yeniden ayarlansın.');
    }
  }

  async restoreSensors() {
    if (!this.sensorOutage || this.day < this.sensorOutage.until) return;
    const { missed } = this.sensorOutage;
    this.sensorOutage = null;
    for (const { date, rows } of missed) {
      await Promise.all(rows.filter(([a]) => this.animals.includes(a)).map(([a, row]) => this.postActivity(a, date, row)));
    }
    this.event('bilgi', '📡', `Sensörler düzeldi, ${missed.length} günün birikmiş verisi gönderildi`);
    await this.verifyHistory('Sensör kesintisi sonrası');
  }

  // Yem: sistemin planı bağımsız hesapla karşılaştırılır, sonra plandaki kadar verilir
  async feeding() {
    const given = new Map(this.ration.map((i) => [i.name, 0]));
    let totalFresh = 0;
    for (const a of this.animals) {
      const feed = (await this.call('GET', '/feed/cow/' + a.id)).b;
      const { plan } = feed;
      this.checkFeed(a, feed);
      a.today.plan = plan;
      if (!plan) continue;
      const intake = life.intakeFactor(this, a);
      for (const item of plan.items) {
        const t = this.rationType(a) === 'lactating' && this.feedTotals.get(item.name);
        if (t) { t.dm += item.dm_kg; t.fresh += item.fresh_kg; }
        given.set(item.name, (given.get(item.name) || 0) + item.fresh_kg);
        this.totals.feedGiven += item.fresh_kg;
        this.totals.feedEaten += item.fresh_kg * intake;
        totalFresh += item.fresh_kg;
      }
      a.today.intake = intake;
    }

    const herd = (await this.call('GET', '/feed/plan')).b;
    const totalsOk = herd.totals.length === given.size && herd.totals.every((t) => near(t.fresh_kg, given.get(t.name), 0.051));
    this.check('Sürü yem toplamı', totalsOk, JSON.stringify(herd.totals));

    // Verilen kuru maddenin payları rasyondaki oranlara uymalı
    const dmTotal = [...this.feedTotals.values()].reduce((s, t) => s + t.dm, 0);
    const shareTotal = this.ration.reduce((s, i) => s + i.ration_percent, 0);
    for (const i of this.ration) {
      const actual = (this.feedTotals.get(i.name).dm / dmTotal) * 100;
      const target = (i.ration_percent / shareTotal) * 100;
      this.check('Yem oranları', near(actual, target, 0.1), `${i.name}: verilen %${actual.toFixed(2)}, hedef %${target.toFixed(2)}`);
    }
    return totalFresh;
  }

  // Buzağıda null
  rationType(a) {
    const status = STATUS_OF_GROUP[a.group];
    return status === 'calf' ? null : status;
  }

  checkFeed(a, feed) {
    const { plan } = feed;
    const type = this.rationType(a);
    this.check('Doğru rasyon', feed.ration_type === type, `${a.name}: ${feed.ration_type}, olması gereken ${type}`);
    if (type === null) {
      this.check('Buzağıda yetişkin planı kapalı', plan === null && feed.reason === 'calf' && /buzağı programı/.test(feed.message),
        `${a.name}: ${JSON.stringify(feed).slice(0, 150)}`);
      return;
    }
    if (type === 'dry') {
      this.check('Doğru rasyon', /veteriner hekim/.test(feed.note || ''), `${a.name}: kuru dönem notu yok`);
    }
    if (!a.sysWeight) {
      this.check('Yem hesabı', plan === null, `${a.name}: kilosu yok ama plan üretildi`);
      return;
    }
    if (!this.check('Yem hesabı', !!plan, `${a.name}: plan üretilmedi`)) return;
    const milk = type === 'lactating' ? this.lastMilk(a) : null;
    let percent = milk === null ? 3 : 2.5 + Math.min(Math.max(milk / 40, 0), 1);
    if (type !== 'lactating') percent = this.otherRations[type].dm_percent ?? 3;
    const ration = type === 'lactating' ? this.ration : this.otherRations[type].ingredients;
    this.check('Yem hesabı', near(plan.dm_percent, percent, type === 'lactating' ? 0.051 : 0),
      `${a.name}: kuru madde oranı %${plan.dm_percent}, olması gereken yaklaşık %${percent.toFixed(2)}`);

    const target = (a.sysWeight * plan.dm_percent) / 100;
    this.check('Yem hesabı', near(plan.dm_target_kg, target, 0.051), `${a.name}: hedef ${plan.dm_target_kg} kg, olması gereken ${target.toFixed(2)} kg`);
    const shareTotal = ration.reduce((s, i) => s + i.ration_percent, 0);
    const itemsOk = plan.items.length === ration.length && ration.every((i) => {
      const item = plan.items.find((x) => x.name === i.name);
      const dm = (target * i.ration_percent) / shareTotal;
      return item && near(item.dm_kg, dm, 0.0051) && near(item.fresh_kg, dm / (i.dry_matter_percent / 100), 0.0051);
    });
    this.check('Yem hesabı', itemsOk, `${a.name}: besin miktarları hatalı ${JSON.stringify(plan.items)}`);
  }

  // ---- Doğrulama ----
  async verifyTasks(label) {
    const actual = (await this.call('GET', '/tasks')).b.map((t) => [t.type, t.cow_id, t.due_date, t.days_left].join('|')).sort();
    const expected = this.expectedTasks();
    this.check('Görev listesi', same(actual, expected),
      `${label}: fazla ${actual.filter((x) => !expected.includes(x))} | eksik ${expected.filter((x) => !actual.includes(x))}`);
  }

  async verifyState() {
    await this.verifyTasks('akşam');
    const alertsOpen = Object.fromEntries((await this.call('GET', '/cows')).b.map((c) => [c.id, c.open_alerts]));
    const read = this.day % 7 === 0;
    await this.verifyAlerts();
    if (!read) {
      for (const a of this.animals) {
        this.check('Uyarı kutuları', alertsOpen[a.id] === a.important, `${a.name}: rozet ${alertsOpen[a.id]}, olması gereken ${a.important}`);
      }
    }

    // Ayrılan hayvanların tohumlamaları da orana dahildir
    const all = [...this.animals, ...this.departed].flatMap((a) => a.inseminations);
    const pregnant = all.filter((i) => i.result === 1).length;
    const stats = (await this.call('GET', '/reproduction/stats')).b;
    this.check('Gebelik oranı',
      stats.total_inseminations === all.length && stats.pregnant === pregnant &&
      (all.length ? near(stats.pregnancy_rate, (pregnant / all.length) * 100, 0.051) : stats.pregnancy_rate === null),
      `${JSON.stringify(stats)}, olması gereken ${pregnant}/${all.length}`);
    this.pregnancyRate = stats.pregnancy_rate;

    const list = (await this.call('GET', '/cows')).b;
    this.check('Hayvan kayıtları', same(list.map((c) => c.id).sort(), this.animals.map((a) => a.id).sort()),
      `Listede ${list.length} hayvan var, olması gereken ${this.animals.length}`);
    const gone = (await this.call('GET', '/cows?scope=left')).b.map((c) => c.id).sort();
    this.check('Ayrılan hayvanın kayıtları', same(gone, [...this.departed.map((a) => a.id), ...this.extraLeft].sort()),
      `Ayrılanlar listesinde ${gone.length} hayvan var, olması gereken ${this.departed.length + this.extraLeft.length}`);
    // Geçmiş uzadıkça ayrıntı yanıtları büyür: ilk aydan sonra o gün değişenler her gün, diğerleri 4 günde bir
    for (const a of this.animals) {
      if (this.day > 30 && !a.today.changed && (a.id + this.day) % 4) continue;
      this.checkAnimal(a, (await this.call('GET', '/cows/' + a.id)).b);
    }
  }

  checkAnimal(a, c) {
    const preg = this.activePregnancy(a);
    const lastIns = [...a.inseminations].sort((x, y) => x.date.localeCompare(y.date)).pop();
    let status = 'kayit_yok';
    if (preg) status = 'gebe';
    else if (lastIns) status = lastIns.result === null ? 'bekliyor' : 'bos';

    const rec = c.records.find((r) => r.record_date === this.date);
    const mine = a.days[this.date];
    const expected = {
      kilo: a.sysWeight,
      cinsiyet: a.gender,
      durum: STATUS_OF_GROUP[a.group],
      saglik: a.healthStatus,
      arinma: this.activeWithdrawal(a),
      kesim: this.meatWithdrawal(a),
      agizSutu: this.colostrumUntil(a),
      tartim: a.plan ? a.plan.next : null,
      gebelik: status,
      uyari: [a.alertDates, a.trendDates, Object.keys(a.behavior), Object.keys(a.drinkAlerts)].map((list) => list.length),
      kayit: mine ? [mine.milk ?? null, mine.lying ?? null, mine.feeding ?? null, mine.drinking ?? null, mine.visits ?? null] : null,
      laktasyon: this.expectedLactation(a),
    };
    const actual = {
      kilo: c.current_weight,
      cinsiyet: c.gender,
      durum: c.status,
      saglik: c.health_status,
      arinma: c.withdrawal ? c.withdrawal.until : null,
      kesim: c.meat_withdrawal ? c.meat_withdrawal.until : null,
      agizSutu: c.colostrum ? c.colostrum.until : null,
      tartim: c.weight_plan ? c.weight_plan.next_date : null,
      gebelik: c.pregnancy.status,
      uyari: ['milk_drop', 'milk_trend', 'activity', 'drinking'].map((type) => c.alerts.filter((x) => x.alert_type === type).length),
      kayit: rec ? [rec.milk_liters, rec.lying_hours, rec.feeding_hours, rec.drinking_minutes, rec.drinking_visits] : null,
      laktasyon: c.lactation ? [c.lactation.lactation_number, c.lactation.dim, c.lactation.phase] : null,
    };
    const diff = Object.keys(expected).filter((k) => !same(expected[k], actual[k]));
    this.check('Hayvan kayıtları', !diff.length,
      `${a.name}: ${diff.map((k) => `${k}: sistem ${JSON.stringify(actual[k])}, defter ${JSON.stringify(expected[k])}`).join('; ')}`);
  }

  checkDays(a, c, label) {
    const actual = c.records.map((r) => [r.record_date, r.milk_liters, r.lying_hours, r.feeding_hours, r.drinking_minutes, r.drinking_visits]);
    const expected = Object.keys(a.days).sort().map((d) => {
      const x = a.days[d];
      return [d, x.milk ?? null, x.lying ?? null, x.feeding ?? null, x.drinking ?? null, x.visits ?? null];
    });
    this.check('Veri kaybı yok', same(actual, expected), `${label}, ${a.name}: sistemde ${actual.length}, defterde ${expected.length} kayıt var veya değerler farklı`);
  }

  // Ayrılanlar dahil tüm günlerin kaydı, soy ağacı ve veritabanı bütünlüğü
  async verifyHistory(label) {
    for (const a of this.animals) {
      this.checkDays(a, (await this.call('GET', '/cows/' + a.id)).b, label);
    }
    for (const a of this.departed) await this.checkDeparted(a, label);
    for (const a of [...this.animals, ...this.departed]) await this.checkFamily(a);
    const db = new Database(this.dbPath, { readonly: true });
    const integrity = db.pragma('integrity_check', { simple: true });
    const orphans = db.pragma('foreign_key_check').length;
    db.close();
    this.check('Veritabanı bütünlüğü', integrity === 'ok' && orphans === 0, `${label}: ${integrity}, sahipsiz kayıt ${orphans}`);
  }

  // ---- Gün sonu ----
  growAndRecover() {
    for (const a of this.animals) {
      life.updateWeight(this, a);
      if (a.sneakyUntil && this.day >= a.sneakyUntil) a.sneakyUntil = null;
      if (a.sneakyUntil) a.sneaky *= 0.975;
      else if (a.sneaky < 1) a.sneaky = Math.min(1, a.sneaky * 1.03); // yavaş iyileşme
    }
    if (this.weather && this.day >= this.weather.until) {
      this.event('bilgi', '🌤️', `${this.weather.name} sona erdi`);
      this.weather = null;
    }
    if (this.feedProblem && this.day >= this.feedProblem.until) {
      this.event('bilgi', '🌾', 'Bozuk yem atıldı, iştah normale dönüyor');
      this.feedProblem = null;
    }
    if (this.waterProblem && this.day >= this.waterProblem.until) {
      this.event('bilgi', '🚰', 'Suluk onarıldı');
      this.waterProblem = null;
    }
  }

  // Dişide süt ve kesim, erkekte yalnızca kesim arınması girilir
  async makeSick(a, { name, days, milk = 1, intake = 1, lying, withdrawalDays, meatDays = withdrawalDays, resolved = 0 }) {
    a.today.changed = true;
    const until = withdrawalDays ? addDays(this.date, withdrawalDays) : null;
    const meat = until && (this.isMale(a) ? until : addDays(this.date, meatDays));
    await this.must('POST', `/cows/${a.id}/health`, {
      event_date: this.date, diagnosis: name, treatment: until ? 'Antibiyotik' : 'Destek tedavisi',
      is_resolved: resolved, is_antibiotic: until ? 1 : 0, ...(until ? { meat_withdrawal_until: meat } : {}),
      ...(until && !this.isMale(a) ? { milk_withdrawal_until: until } : {}),
    });
    if (until) {
      a.withdrawals.push(until);
      if (!a.meatUntil || meat > a.meatUntil) a.meatUntil = meat;
    }
    if (days) {
      if (a.sick) life.closeSickness(this, a);
      a.sick = { name, milk, intake, lying, until: this.day + days };
      await this.setHealth(a, 'tedavi');
    }
    this.event('olay', '🤒', `${a.name}: ${name}${until ? `, arınma ${until} dahil` : ''}`);
  }

  async setHealth(a, status) {
    await this.must('PUT', '/cows/' + a.id, { health_status: status });
    a.healthStatus = status;
  }

  async recoverDue() {
    for (const a of this.animals) {
      if (!a.sick || this.day < a.sick.until) continue;
      this.event('bilgi', '💚', `${a.name} iyileşti${this.activeWithdrawal(a) ? ', ama arınma süresi sürüyor' : ''}`);
      life.closeSickness(this, a);
      a.sick = null;
      await this.setHealth(a, 'saglikli');
    }
  }

  async finish() {
    await this.verifyHistory('Simülasyon sonu');
    // Zamanında yapılan her tartım ve doğumda üç aşama da görülmüş olmalı
    let complete = 0;
    for (const [key, stages] of Object.entries(this.noticeStages)) {
      if (!stages.has(0)) continue;
      complete++;
      this.check('Bildirimler (5 / 1 / 0 gün)', stages.has(1) && stages.has(5), `${key}: yalnızca ${[...stages]} görüldü`);
    }
    this.event('bilgi', '🏁', `Simülasyon bitti. ${complete} tartım/doğumda 5, 1 ve 0. gün bildirimleri kontrol edildi.`);
  }

  snapshotSeries(row) {
    this.series.push({ day: this.day, date: this.date, ...row, herd: this.animals.length, label: this.climate.name });
  }

  summary() {
    const values = Object.values(this.checks);
    return {
      ok: values.reduce((s, c) => s + c.ok, 0),
      fail: values.reduce((s, c) => s + c.fail, 0),
      observations: this.observations.size,
    };
  }

  // Canlı ekrana gönderilen görünüm
  snapshot() {
    const shareTotal = this.ration.reduce((s, i) => s + i.ration_percent, 0);
    const dmTotal = [...this.feedTotals.values()].reduce((s, t) => s + t.dm, 0);
    return {
      day: this.day, totalDays: this.totalDays, date: this.date, seed: this.seed,
      weather: this.climate.name,
      temp: this.climate.temp,
      report: life.report(this),
      born: this.stats.born - this.stats.stillborn,
      sensorsDown: !!this.sensorOutage,
      feedProblem: !!this.feedProblem,
      pregnancyRate: this.pregnancyRate,
      summary: this.summary(),
      totals: Object.fromEntries(Object.entries(this.totals).map(([k, v]) => [k, r1(v)])),
      checks: this.checks,
      failures: this.failures.slice(-50),
      observations: [...this.observations.values()],
      events: this.events.slice(-150),
      series: this.series,
      scenarios: this.scenarios.map(({ day, icon, title }) => ({ day, icon, title })),
      feed: this.ration.map((i) => ({
        name: i.name,
        target: r1((i.ration_percent / shareTotal) * 100),
        actual: dmTotal ? r1((this.feedTotals.get(i.name).dm / dmTotal) * 100) : null,
        fresh: r1(this.feedTotals.get(i.name).fresh),
      })),
      animals: this.animals.map((a) => {
        const preg = this.activePregnancy(a);
        return {
          id: a.id, tag: a.tag, name: a.name, gender: a.gender, breed: a.breed, group: a.group,
          age: life.ageOf(this, a), parity: a.parity, mother: a.dam ? a.dam.name : null,
          father: a.sire ? (a.sire.animal ? a.sire.animal.name : a.sire.name) : null, born: !!a.born, sneaky: a.sneaky < 1,
          weight: r1(a.trueWeight), sysWeight: a.sysWeight,
          milk: a.today.milk ?? null, lying: a.today.lying ?? null, feeding: a.today.feeding ?? null,
          gate: a.today.gate ?? null, alert: a.today.alert ?? null, behavior: !!a.today.behavior, intake: a.today.intake ?? 1,
          sick: a.sick ? a.sick.name : null, withdrawal: this.activeWithdrawal(a),
          daysToCalving: preg ? daysBetween(this.date, preg.due) : null,
          nextWeighing: a.plan ? a.plan.next : null,
          feed: a.today.plan ? { percent: a.today.plan.dm_percent, dm: a.today.plan.dm_target_kg, fresh: a.today.plan.total_fresh_kg, items: a.today.plan.items } : null,
        };
      }),
    };
  }
}

module.exports = { Simulation, addDays };
