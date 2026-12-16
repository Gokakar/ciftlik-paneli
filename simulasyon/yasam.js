// Sürünün yaşam döngüsü: iklim, kızgınlık ve tohumlama, gebelik kaybı, doğum, buzağılar, hastalık,
// ölüm, satış ve satın alma. Çiftçinin bilmediği gerçekler (ör. tohumlama tuttu mu) yalnızca burada tutulur;
// sisteme, çiftçinin muayenede veya kızgınlıkta öğrendiği kadarı girilir.

const M = require('./model');
const { NAMES, pregnantHeifer } = require('./suru');

const { REPRO, BREEDS, DISEASES, HERD_RULES, NOISE, DRINKING, normal, clamp, between } = M;
const PROTECTED_DAYS = 115; // özel rolü olan hayvanlar, senaryoları bitene kadar sürüde kalır
const r1 = (n) => Math.round(n * 10) / 10;

const isFemale = (a) => a.gender === 'female';
const isProtected = (sim, a) => a.role === 'boga' || (!!a.role && sim.day < PROTECTED_DAYS);
const ageOf = (sim, a) => sim.daysBetween(a.birthDate, sim.date);
const lastService = (a) => a.inseminations[a.inseminations.length - 1];
const birthWeightOf = (a) => BREEDS[a.breed].birth || 40;
const gestationDay = (sim, a) => (a.embryo ? sim.daysBetween(a.embryo.since, sim.date) : 0);

function createStats() {
  return {
    services: { cow: 0, heifer: 0 }, // sonucu belli olan tohumlamalar
    conceptions: { cow: 0, heifer: 0 }, // muayenede gebe çıkanlar
    first: { services: 0, conceptions: 0 }, // ineklerde doğumdan sonraki ilk tohumlama
    summer: { services: 0, conceptions: 0 }, // haziran-eylül
    otherMonths: { services: 0, conceptions: 0 },
    rechecked: 0, earlyLosses: 0, abortions: 0,
    calvings: 0, twins: 0, born: 0, stillborn: 0, bornMale: 0, bornFemale: 0,
    weaned: 0, calfDeaths: 0, // 60. güne ulaşan ve ulaşamadan ölen buzağılar
    deaths: 0, sold: 0, culled: 0, bought: 0,
    openDays: [], calvingIntervals: [], firstCalvingAges: [], gestations: {},
    milkDays: 0, milkTotal: 0, sickCases: 0, sickNoticed: 0,
    behavior: { total: 0, hastalik: 0, kizginlik: 0, dogum: 0, cevre: 0, nedensiz: 0 },
    heats: 0, heatsWarned: 0, heatLabels: { total: 0, correct: 0 }, watchAlerts: 0, herdAlerts: 0, sickHigh: 0,
    drinkingAlerts: 0, drinkingSick: 0, drinkingWithFeeding: 0, sickDrinking: 0,
  };
}

// ---- Başlangıç ----
function initAnimal(sim, a) {
  const breed = BREEDS[a.breed];
  const random = sim.random;
  a.birthDate = sim.addDays(sim.date, -(a.ageDays || 0));
  a.parity = a.parity || 0;
  a.fertility = clamp(normal(random, 1, 0.12), 0.6, 1.3) * (random() < 0.04 ? 0.3 : 1); // %4'ü çok zor gebe kalır
  a.lyingBase = clamp(normal(random, 0, M.NOISE.lyingBetween), -4, 4);
  a.feedingBase = normal(random, 0, 0.3);
  a.drinkingBase = normal(random, 0, DRINKING.between);
  a.milkHealth = 1;
  a.appetite = 1;
  a.weightDebt = 0; // iştahsızlıkta kaybedilen, sonra yavaşça geri kazanılan kilo
  a.planned = []; // doğuma bağlı hastalıklar
  a.lactationFactor = 1;
  if (isFemale(a) && breed.peak && !a.peak) {
    a.peak = a.milk ? a.milk / M.lactationCurve(a.parity === 1 ? 80 : 55, a.parity) : breed.peak * normal(random, 1, 0.1);
  }

  // Başlangıçtaki gebelik (sisteme aynı gün girilir)
  if (a.due) {
    const since = sim.dayDate(a.due - M.EXPECTED_GESTATION[a.breed]);
    a.embryo = { since, lossDate: null, twins: false, calveDate: null };
    if (a.calveOn !== Infinity) {
      const natural = sim.addDays(since, gestationLength(sim, a, false));
      a.embryo.calveDate = a.calveOn ? sim.dayDate(a.calveOn) : natural;
    }
  } else if (isFemale(a)) {
    if (a.group === 'duve') a.nextHeat = sim.day + between(random, [1, 21]);
    if (a.group === 'sagmal') a.nextHeat = sim.day + between(random, a.dim < 30 ? [5, 25] : [1, 21]);
  }

  // Ergin kilo: başlangıçta verilen kiloyla bugünkü yaş ve dönem uyuşsun
  const birthWeight = a.born ? a.weight : birthWeightOf(a);
  a.birthWeight = birthWeight;
  if (a.born) a.mature = breed[a.gender] * clamp(normal(random, 1, 0.06), 0.85, 1.15);
  else {
    const share = M.growthFraction(a.gender, a.ageDays) * M.bodyCondition(a.group === 'sagmal' ? a.dim : null);
    a.mature = (a.weight - M.conceptus(gestationDay(sim, a), birthWeight)) / share;
  }
  a.trueWeight = a.weight;
}

function gestationLength(sim, a, twins) {
  const [first, later] = BREEDS[a.breed].gestation;
  const length = normal(sim.random, a.parity === 0 ? first : later, M.GESTATION_SD) - (twins ? 5 : 0);
  return Math.round(clamp(length, 262, 300));
}

function newName(sim, gender) {
  const used = (sim.usedNames ||= { female: 0, male: 0 });
  const list = NAMES[gender];
  const n = used[gender]++;
  const round = Math.floor(n / list.length);
  return list[n % list.length] + (round ? ' ' + (round + 1) : '');
}

// ---- İklim ----
function updateClimate(sim) {
  const { temp, humidity } = M.seasonalClimate(sim.date);
  sim.tempNoise = 0.8 * (sim.tempNoise || 0) + normal(sim.random, 0, 1.6);
  const event = sim.weather; // aşırı sıcak veya kar fırtınası
  let today = temp + sim.tempNoise;
  if (event && event.temp != null) today = event.temp > 20 ? Math.max(today, event.temp) : Math.min(today, event.temp);
  const thi = M.heatIndex(today, humidity);
  sim.heatHistory = [...(sim.heatHistory || []), thi].slice(-21);
  sim.heatLoad = 0.7 * (sim.heatLoad || 0) + 0.3 * Math.max(0, thi - 68);
  const load = sim.heatLoad;
  sim.climate = {
    temp: r1(today),
    thi: r1(thi),
    name: event ? event.name : thi >= 74 ? 'Aşırı sıcak' : null,
    milk: (1 - 0.015 * load) * (event && event.milk ? event.milk : 1),
    intake: (1 - 0.012 * load) * (event && event.intake ? event.intake : 1),
    lying: -0.3 * load + (event && event.lying ? event.lying : 0),
  };
  if (sim.climate.lying <= -0.8 || event || sim.feedProblem) sim.lastStressDay = sim.day;
}

// ---- Süt, kilo ve davranış ----
function intakeFactor(sim, a) {
  let f = a.appetite * sim.climate.intake;
  if (sim.feedProblem) f *= sim.feedProblem.intake;
  if (a.today.calving) f *= 0.8;
  return f;
}

function produceMilk(sim, a) {
  const intake = intakeFactor(sim, a);
  let milk = a.peak * M.lactationCurve(a.dim, a.parity) * M.pregnancyMilk(gestationDay(sim, a));
  milk *= a.lactationFactor * a.milkHealth * a.sneaky * sim.climate.milk * (0.75 + 0.25 * intake);
  if (a.today.heat) milk *= 0.94;
  milk *= clamp(normal(sim.random, 1, NOISE.milk), 0.85, 1.15);
  return r1(clamp(milk, 0.5, 79));
}

function activityFor(sim, a) {
  const age = ageOf(sim, a);
  let [lying, feeding] = { sagmal: [11, 4.5], kuru: [13, 4.3], duve: [13.5, 4.3], besi: [14, 3], boga: [13, 3.5] }[a.group] || [0, 0];
  if (a.group === 'buzagi') {
    // Küçük buzağı daha çok yatar, katı yeme zamanla alışır
    const grown = clamp(age / 180, 0, 1);
    lying = 17.5 - 4 * grown;
    feeding = 0.8 + 3 * grown;
  }
  lying += a.lyingBase * (a.group === 'buzagi' ? 0.4 : 1) + sim.climate.lying + (a.sick ? a.sick.lying ?? 2 : 0);
  if (a.today.heat) { lying -= 2.5; feeding *= 0.79; } // [yemlik K11; yatmanın azalma yönü K11, miktarı V]
  if (a.today.calving) lying -= 1.5;
  feeding = (feeding + (a.group === 'buzagi' ? 0 : a.feedingBase)) * intakeFactor(sim, a);
  lying += normal(sim.random, 0, NOISE.lying);
  feeding += normal(sim.random, 0, a.group === 'buzagi' ? NOISE.feeding / 2 : NOISE.feeding);
  lying = r1(clamp(lying, 3, 19));
  feeding = r1(clamp(feeding, 0.1, 5));

  // Su başında geçen süre (boyun sensörü tahmini): iştahla birlikte azalır, sıcakta artar. Gün 24 saati aşmaz.
  const base = a.group === 'buzagi'
    ? DRINKING.minutes.buzagi[0] + (DRINKING.minutes.buzagi[1] - DRINKING.minutes.buzagi[0]) * clamp(age / 180, 0, 1)
    : DRINKING.minutes[a.group] || 0;
  let drinking = base * (1 + a.drinkingBase)
    * (1 - DRINKING.appetite + DRINKING.appetite * intakeFactor(sim, a)) * (1 + DRINKING.heat * (sim.heatLoad || 0));
  drinking *= 1 + normal(sim.random, 0, DRINKING.noise);
  if (sim.waterProblem) drinking *= sim.waterProblem.factor; // suluk arızası
  drinking = r1(clamp(drinking, 0, Math.min(300, (24 - lying - feeding) * 60)));
  const visits = Math.round(clamp(drinking / DRINKING.minutesPerVisit + normal(sim.random, 0, DRINKING.visitNoise), 0, 50));
  return { lying, feeding, drinking, visits };
}

// Gün başı: hastalık ve iyileşme etkileri bir anda değil, birkaç günde ortaya çıkar
function updateCondition(a) {
  const move = (value, target, down, up) => value + (target - value) * (target < value ? down : up);
  a.milkHealth = move(a.milkHealth, a.sick ? a.sick.milk : 1, 0.6, 0.18);
  a.appetite = move(a.appetite, a.sick ? a.sick.intake : 1, 0.6, 0.3);
}

// Gün sonu kilosu: yaşa göre büyüme + vücut kondisyonu + gebelik - iştahsızlık kaybı
function updateWeight(sim, a) {
  const age = ageOf(sim, a);
  const missing = clamp(1 - intakeFactor(sim, a), 0, 1);
  a.weightDebt = a.weightDebt * 0.97 + missing * a.mature * 0.004;
  const frame = a.mature * M.growthFraction(a.gender, age, a.birthWeight / a.mature);
  const dim = a.group === 'sagmal' ? a.dim : null;
  a.trueWeight = Math.max(20, frame * M.bodyCondition(dim) + M.conceptus(gestationDay(sim, a), a.birthWeight) - a.weightDebt);
  if (a.group === 'sagmal') a.dim++;
}

// Tartı farkı ve sindirim dolgunluğu
const scaleReading = (sim, a) => r1(a.trueWeight * clamp(normal(sim.random, 1, NOISE.scale), 0.98, 1.02));

// ---- Tohumlama ----
function conceptionChance(sim, a, attempt) {
  const heifer = a.parity === 0;
  let chance = heifer ? REPRO.conception.heifer : REPRO.conception.cow;
  chance *= a.fertility;
  const heat = sim.heatHistory.reduce((x, y) => x + y, 0) / sim.heatHistory.length;
  // Düve daha az ısı ürettiği için sıcaktan daha az etkilenir
  chance *= heifer ? (1 + M.heatFertility(heat)) / 2 : M.heatFertility(heat);
  if (!heifer && a.dim < 80) chance *= 0.92;
  if (a.parity >= 4) chance *= 0.92;
  if (attempt >= 4) chance *= 0.85;
  if (a.lastSickDay != null && sim.day - a.lastSickDay < 60) chance *= 0.85;
  return clamp(chance, 0.03, 0.8);
}

async function setResult(sim, a, service, result) {
  await sim.must('PUT', `/reproduction/${service.id}/result`, { is_pregnant: result });
  service.result = result;
}

async function recordOutcome(sim, a, service, result) {
  await setResult(sim, a, service, result);
  const s = sim.stats;
  const hit = result === 1 ? 1 : 0;
  s.services[service.kind]++;
  s.conceptions[service.kind] += hit;
  const month = Number(service.date.slice(5, 7));
  const season = month >= 6 && month <= 9 ? s.summer : s.otherMonths;
  season.services++;
  season.conceptions += hit;
  if (service.firstAfterCalving) { s.first.services++; s.first.conceptions += hit; }
}

// Sperma kodları uydurmadır. Aynı ırktan ineklerin bir kısmında (kendi kızı değilse) sürüdeki boğa kullanılır.
// Seçim rastgele üreticiyi kullanmaz, böylece gebelik sonuçlarını değiştirmez.
function chooseSire(sim, a) {
  const bull = sim.byRole('boga');
  if (bull && bull.breed === a.breed && (a.id + sim.day) % 2 && !(a.sire && a.sire.animal === bull)) return { animal: bull };
  return { name: `Sperma ${a.breed.slice(0, 3).toUpperCase()}-${1 + ((a.id + sim.day) % 3)}` };
}

// ---- Akrabalı yetiştirme: panelden bağımsız hesap ----
// Kodlar büyük-küçük harf, Türkçe karakter ve işaret farkı gözetmeden karşılaştırılır (panelin kuralı)
const TR_ASCII = { Ç: 'C', Ğ: 'G', İ: 'I', Ö: 'O', Ş: 'S', Ü: 'U' };
const foldCode = (s) => String(s).toLocaleUpperCase('tr-TR').replace(/[ÇĞİÖŞÜ]/g, (c) => TR_ASCII[c]).replace(/[^A-Z0-9]/g, '');
const sireKeys = (s) => (!s ? [] : s.animal ? [`id:${s.animal.id}`, `code:${foldCode(s.animal.tag)}`] : [`code:${foldCode(s.name)}`]);
const overlaps = (x, y) => x.some((k) => y.includes(k));
const descends = (animal, ancestor) =>
  !!animal && (animal.dam === ancestor || (animal.sire && animal.sire.animal === ancestor)
    || descends(animal.dam, ancestor) || descends(animal.sire && animal.sire.animal, ancestor));

/** Seçilen boğanın ineğe akrabalığı (panelin göstereceği ifadelerle) */
function expectedInbreeding(a, sire) {
  const keys = sireKeys(sire);
  const relations = [];
  if (overlaps(sireKeys(a.sire), keys)) relations.push('babası');
  if (a.dam && overlaps(sireKeys(a.dam.sire), keys)) relations.push('anne tarafından dedesi');
  if (a.sire && a.sire.animal && overlaps(sireKeys(a.sire.animal.sire), keys)) relations.push('baba tarafından dedesi');
  const bull = sire.animal;
  if (bull && descends(bull, a)) relations.push('kendi yavrusu veya torunu');
  else if (bull && ((a.dam && bull.dam === a.dam) || overlaps(sireKeys(bull.sire), sireKeys(a.sire)))) relations.push('kardeşi');
  return relations;
}

async function inseminate(sim, a) {
  const previous = lastService(a);
  if (previous && previous.result === null) await recordOutcome(sim, a, previous, 0); // yeniden kızgınlık = tutmamış
  else if (previous && previous.result === 1 && !previous.calved) {
    // Gebe sanılan inek kızgınlık gösterdi: embriyo kaybı fark edildi
    await setResult(sim, a, previous, 0);
    noteEarlyLoss(sim, a, previous);
  }

  const attempt = !previous || previous.calved ? 1 : previous.attempt + 1;
  let sire = chooseSire(sim, a);
  let expected = expectedInbreeding(a, sire);
  let force = false;
  if (expected.length) {
    // Panel onay istemeli; çiftçi bazen başka sperma seçer, bazen uyarıyı görüp yine de kaydeder
    const warned = await sim.call('POST', '/reproduction', { cow_id: a.id, insemination_date: sim.date, ...sim.sireForm('sire', sire) });
    const got = warned.b && warned.b.relations ? [...warned.b.relations].sort() : null;
    sim.check('Akrabalı yetiştirme uyarısı', warned.s === 409 && warned.b.inbreedingWarning === true && JSON.stringify(got) === JSON.stringify([...expected].sort()),
      `${a.name} + ${sire.animal ? sire.animal.name : sire.name}: sistem ${warned.s} ${JSON.stringify(warned.b)}, olması gereken 409 ${expected}`);
    sim.stats.inbreedingWarnings = (sim.stats.inbreedingWarnings || 0) + 1;
    if ((a.id + sim.day) % 2) {
      force = true;
      sim.event('bilgi', '🧬', `${a.name}: akrabalık uyarısı (${expected.join(', ')}), çiftçi onaylayıp kaydetti`);
    } else {
      sire = { name: `Sperma ${a.breed.slice(0, 3).toUpperCase()}-Y${1 + (sim.day % 5)}` };
      expected = expectedInbreeding(a, sire);
      force = expected.length > 0; // seçilen yeni sperma da akrabaysa onaylanır
      sim.event('bilgi', '🧬', `${a.name}: akrabalık uyarısı görüldü, başka sperma seçildi`);
    }
  }
  const record = await sim.must('POST', '/reproduction', {
    cow_id: a.id, insemination_date: sim.date, ...sim.sireForm('sire', sire), ...(force ? { forceSave: true } : {}),
  });
  sim.check('Akrabalı yetiştirme uyarısı', JSON.stringify([...record.inbreeding_relations].sort()) === JSON.stringify(force ? [...expected].sort() : []),
    `${a.name}: kaydedilen akrabalık ${record.inbreeding_relations}, olması gereken ${force ? expected : 'yok'}`);
  const due = sim.addDays(sim.date, M.EXPECTED_GESTATION[a.breed]);
  sim.check('Üreme hesabı', record.attempt_number === attempt && record.expected_calving_date === due,
    `${a.name}: ${record.attempt_number}. deneme ve ${record.expected_calving_date}; olması gereken ${attempt}. deneme ve ${due}`);
  a.inseminations.push({
    id: record.id, date: sim.date, due, result: null, calved: null, attempt, sire,
    kind: a.parity === 0 ? 'heifer' : 'cow',
    firstAfterCalving: a.parity > 0 && attempt === 1,
  });
  sim.event('bilgi', '🧬', `${a.name} tohumlandı (${attempt}. deneme)`);

  if (sim.random() >= conceptionChance(sim, a, attempt)) return;
  const kind = a.parity === 0 ? 'heifer' : 'cow';
  const twins = sim.random() < REPRO.twins[kind];
  const embryo = { since: sim.date, twins, lossDate: null, late: false };
  embryo.calveDate = sim.addDays(sim.date, gestationLength(sim, a, twins));
  if (sim.random() < REPRO.earlyLoss[kind] * (twins ? 2 : 1)) {
    embryo.lossDate = sim.addDays(sim.date, between(sim.random, [REPRO.checkDay + 1, 60]));
  } else if (sim.random() < REPRO.lateLoss * (twins ? 2 : 1)) {
    embryo.late = true;
    embryo.lossDate = sim.addDays(sim.date, between(sim.random, [REPRO.recheckDay + 1, 240]));
  }
  a.embryo = embryo;
  a.nextHeat = null;
}

function noteEarlyLoss(sim, a, service) {
  service.rechecked = true;
  sim.stats.rechecked++;
  sim.stats.earlyLosses++;
  sim.event('olay', '💔', `${a.name}: gebeliğin erken döneminde kayıp olduğu anlaşıldı, kayıt düzeltildi`);
}

// Yavru atma: hemen fark edilir. Geç dönemde kurudaki inek, daha az sütle yeniden sağılmaya başlar.
async function abort(sim, a) {
  const days = gestationDay(sim, a);
  const service = sim.activePregnancy(a);
  a.embryo = null;
  a.nextHeat = sim.day + between(sim.random, [25, 45]);
  if (service) await setResult(sim, a, service, 0);
  sim.stats.abortions++;
  sim.event('olay', '💔', `${a.name} gebeliğin ${days}. gününde yavru attı, gebelik kaydı düzeltildi`);
  if (a.group === 'kuru') {
    await sim.must('PUT', '/cows/' + a.id, { status: 'lactating' });
    Object.assign(a, { group: 'sagmal', dim: 1, dryDay: null, lactationFactor: 0.65, parity: a.parity + 1 });
  }
}

function readyToBreed(sim, a) {
  if (a.sick || a.doNotBreed) return false;
  if (a.group === 'sagmal') return a.dim >= REPRO.waitingDays;
  return a.group === 'duve' && ageOf(sim, a) >= REPRO.heiferBreedingAge
    && a.trueWeight >= REPRO.heiferBreedingWeight * a.mature;
}

async function reproduction(sim, a) {
  if (!isFemale(a) || a.group === 'buzagi') return;
  if (a.embryo && a.embryo.lossDate && sim.date >= a.embryo.lossDate) {
    if (a.embryo.late) await abort(sim, a);
    else {
      a.embryo = null; // çiftçi henüz bilmiyor
      a.nextHeat = sim.day + between(sim.random, [15, 30]);
    }
  }

  const service = lastService(a);
  if (service && !service.preexisting) {
    const days = sim.daysBetween(service.date, sim.date);
    if (service.result === null && days >= REPRO.checkDay) {
      await recordOutcome(sim, a, service, a.embryo ? 1 : 0);
      sim.event('bilgi', '🔬', `${a.name} gebelik muayenesi: ${service.result ? 'gebe' : 'gebe değil'}`);
    } else if (service.result === 1 && !service.calved && !service.rechecked && days >= REPRO.recheckDay) {
      if (a.embryo) {
        service.rechecked = true;
        sim.stats.rechecked++;
        // Yalnızca simülasyonda doğuran ve gebeliği kesinleşen inekler
        if (a.lastCalving) sim.stats.openDays.push(sim.daysBetween(a.lastCalving, service.date));
      } else {
        await setResult(sim, a, service, 0);
        noteEarlyLoss(sim, a, service);
      }
    }
  }

  if (a.embryo || a.group === 'kuru' || a.nextHeat == null || sim.day < a.nextHeat) return;
  a.today.heat = true;
  sim.stats.heats++;
  a.nextHeat = sim.day + Math.round(clamp(normal(sim.random, REPRO.cycleDays, 1.5), 18, 24));
  const detected = sim.random() < REPRO.heatDetection[a.parity === 0 ? 'heifer' : 'cow'];
  if (detected && readyToBreed(sim, a)) await inseminate(sim, a);
}

// ---- Doğum ----
async function calve(sim, a, service) {
  const { stats } = sim;
  const { embryo } = a;
  const first = a.parity === 0;
  const diff = sim.daysBetween(service.due, sim.date);
  service.calved = sim.date;
  a.milkStart = a.milkLog.length;
  // Simülasyondan önceki tohumlamanın boğası doğum kaydında girilir
  const sireUpdate = service.sire ? null : { name: 'Sperma ESKİ-1' };
  if (sireUpdate) service.sire = sireUpdate;
  const calves = [];

  // Karne: yalnızca hem tohumlaması hem doğumu simülasyonda olanlar (satın alınan ve başlangıçtaki gebelikler hariç)
  if (!service.preexisting && !embryo.twins) {
    const g = (stats.gestations[a.breed] ||= []);
    g.push(sim.daysBetween(embryo.since, sim.date));
  }
  if (a.lastCalving) stats.calvingIntervals.push(sim.daysBetween(a.lastCalving, sim.date));
  if (first) stats.firstCalvingAges.push(ageOf(sim, a));
  stats.calvings++;

  Object.assign(a, {
    embryo: null, group: 'sagmal', dim: 1, dryDay: null, calvedDay: sim.day, lastCalving: sim.date,
    parity: a.parity + 1, lactationFactor: 1, nextHeat: sim.day + between(sim.random, REPRO.firstHeatAfterCalving),
  });
  a.today.calving = true;
  planPostpartumDiseases(sim, a, embryo.twins);

  const when = diff === 0 ? 'beklenen günde' : `beklenenden ${Math.abs(diff)} gün ${diff < 0 ? 'erken' : 'geç'}`;
  sim.event('olay', '🍼', `${a.name} ${embryo.twins ? 'ikiz ' : ''}doğurdu (${when})`);
  if (embryo.twins) stats.twins++;

  const genders = Array.from({ length: embryo.twins ? 2 : 1 }, () => (sim.random() < REPRO.maleRatio ? 'male' : 'female'));
  const mixed = new Set(genders).size === 2;
  const risk = embryo.twins ? REPRO.stillbirth.twin : REPRO.stillbirth[first ? 'heifer' : 'cow'];
  for (const gender of genders) {
    stats.born++;
    if (gender === 'male') stats.bornMale++; else stats.bornFemale++;
    if (sim.random() < risk) {
      stats.stillborn++;
      sim.event('olay', '🕯️', `${a.name}: buzağı ölü doğdu`);
      continue;
    }
    const sterile = mixed && gender === 'female' && sim.random() < REPRO.freemartin;
    calves.push(newCalf(sim, a, gender, { twin: embryo.twins, sterile, sire: service.sire }));
  }

  // Buzağılar çoğunlukla doğum kaydıyla, bazen de sonradan "Yavru Ekle" ile eklenir
  // Doğum bazen tohumlama kaydından, bazen hayvanın sayfasındaki "Doğum Gerçekleşti" düğmesinden girilir
  const separately = sim.day % 5 === 0;
  const body = {
    ...(sireUpdate ? sim.sireForm('sire', sireUpdate) : {}),
    calves: separately ? [] : calves.map((calf) => sim.animalForm(calf)),
  };
  const result = sim.day % 3 === 1
    ? await sim.must('POST', `/cows/${a.id}/calving`, { calving_date: sim.date, ...body })
    : await sim.must('PUT', `/reproduction/${service.id}/calving`, { actual_calving_date: sim.date, ...body });
  for (const [i, calf] of calves.entries()) {
    await sim.registerAnimal(calf, separately ? await sim.must('POST', '/cows', sim.animalForm(calf)) : result.calves[i]);
    await checkNewCalf(sim, a, calf);
  }
  await sim.checkFamily(a);
  observeBreedGestation(sim);
}

function newCalf(sim, mother, gender, { twin, sterile, sire }) {
  const breed = BREEDS[mother.breed];
  const weight = normal(sim.random, breed.birth + (gender === 'male' ? 1.5 : -1.5) - (twin ? 6 : 0), breed.birth * 0.1);
  return sim.createAnimal({
    name: newName(sim, gender), breed: mother.breed, gender, group: 'buzagi', ageDays: 0, born: true,
    weight: r1(clamp(weight, breed.birth * 0.6, breed.birth * 1.35)), dam: mother, sire, sterile,
    // Süt kapasitesinin yarısı anneden, yarısı ırk ortalamasından + doğal değişkenlik
    peak: gender === 'female' ? ((mother.peak + breed.peak) / 2) * clamp(normal(sim.random, 1, 0.08), 0.8, 1.2) : undefined,
  });
}

async function checkNewCalf(sim, mother, calf) {
  const { gender } = calf;
  const shown = (await sim.call('GET', '/cows/' + calf.id)).b;
  const [firstWeight] = shown.weight_history;
  sim.check('Yeni doğan buzağı', shown.status === 'calf' && shown.is_calf === true && shown.age_days === 0 && shown.breed === mother.breed
    && firstWeight.weight_kg === calf.weight && firstWeight.weighed_date === sim.date,
  `${calf.name}: durum ${shown.status}, yaş ${shown.age_days}, ırk ${shown.breed}, ilk tartım ${JSON.stringify(firstWeight)}`);
  await sim.checkFamily(calf);
  sim.event('olay', gender === 'male' ? '🐂' : '🐄',
    `${mother.name} ineğinin ${gender === 'male' ? 'erkek' : 'dişi'} buzağısı ${calf.name} (${calf.weight} kg, ${calf.tag}) sürüye eklendi`);
}

function observeBreedGestation(sim) {
  for (const [breed, list] of Object.entries(sim.stats.gestations)) {
    const average = list.reduce((x, y) => x + y, 0) / list.length;
    const used = M.EXPECTED_GESTATION[breed];
    if (list.length < 5) continue; // birkaç doğumda fark şanstan da olabilir
    sim.observeWhile(Math.abs(average - used) >= 5, 'irkGebelik-' + breed, 'Beklenen doğum tarihi gerçekleşenden uzak',
      `${breed} ineklerde simülasyondaki ${list.length} gebelik ortalama ${r1(average)} gün sürdü (modelde bu ırk için yaklaşık ${BREEDS[breed].gestation[1]} gün kullanılıyor). Sistem ${used} gün kullandı, ortalama fark ${r1(average - used)} gün.`,
      'Daha çok doğum kaydı birikince bu ırkın gebelik süresi yeniden değerlendirilsin.');
  }
}

// ---- Hastalık ----
const perDay = (percent, days) => 1 - Math.pow(1 - percent / 100, 1 / days);

function planPostpartumDiseases(sim, a, twins) {
  a.planned = [];
  for (const [key, d] of Object.entries(DISEASES)) {
    if (!d.window) continue;
    let risk = d.risk / 100;
    if (key === 'milkFever') risk *= a.parity >= 3 ? 1.6 : a.parity === 1 ? 0.1 : 0.8; // yaşlı ineklerde daha sık
    if (key === 'retained' && twins) risk *= 3;
    if (sim.random() < risk) a.planned.push({ key, day: sim.day + between(sim.random, d.window) });
  }
}

function newDisease(sim, a) {
  const due = a.planned.find((p) => p.day <= sim.day);
  if (due) {
    a.planned = a.planned.filter((p) => p !== due);
    return due.key;
  }
  const age = ageOf(sim, a);
  if (a.group === 'sagmal' || a.group === 'kuru') {
    // Mastitis riski laktasyonun ilk 60 gününde iki kat
    const weight = a.group === 'kuru' ? 0 : (a.dim <= 60 ? 2 : 1) * (305 / 365);
    if (sim.random() < perDay(DISEASES.mastitis.risk, 305) * weight) return 'mastitis';
    if (sim.random() < perDay(DISEASES.foot.risk, 365)) return 'foot';
  }
  for (const [key, d] of Object.entries(DISEASES)) {
    if (!d.ages || age < d.ages[0] || age > d.ages[1]) continue;
    if (sim.random() < perDay(d.risk, d.ages[1] - d.ages[0] + 1)) return key;
  }
  return null;
}

async function health(sim, a) {
  if (a.sick || isProtected(sim, a)) return;
  const key = newDisease(sim, a);
  if (!key) return;
  const d = DISEASES[key];
  const days = between(sim.random, d.days);
  const treated = sim.random() < d.antibiotic;
  await sim.makeSick(a, {
    name: d.name, days, milk: d.milk, intake: d.intake, lying: d.lying,
    withdrawalDays: treated ? between(sim.random, isFemale(a) ? d.milkDays : d.meatDays) : 0,
    meatDays: treated ? between(sim.random, d.meatDays) : 0,
  });
  if (sim.random() < d.fatal) a.fatalDay = sim.day + between(sim.random, [1, days]);
}

// ---- Sürüden ayrılma ----
// type: sold | dead | slaughtered
async function remove(sim, a, { icon, text, type = 'dead' }) {
  closeSickness(sim, a);
  if (type !== 'dead') sim.stats.sold++;
  else {
    sim.stats.deaths++;
    if (a.born && ageOf(sim, a) < 60) sim.stats.calfDeaths++;
  }
  sim.event('olay', icon, text);
  await sim.leaveHerd(a, type);
}

const readyForSale = (sim, a) => !a.sick && !sim.activeWithdrawal(a) && !sim.meatWithdrawal(a);

function saleReason(sim, a) {
  const age = ageOf(sim, a);
  if (a.group === 'besi') {
    if (a.trueWeight >= BREEDS[a.breed].slaughter || age >= HERD_RULES.maxFatteningAge) return 'besisi tamamlandı';
    return null;
  }
  if (!isFemale(a)) return null;
  if (a.sterile) return age >= HERD_RULES.freemartinSaleAge ? 'erkek ikizi olduğu için kısır çıktı' : null;
  const service = lastService(a);
  const waiting = service && (service.result === null || (service.result === 1 && !service.calved));
  if (waiting) return null;
  let failed = 0;
  for (let i = a.inseminations.length - 1; i >= 0 && !a.inseminations[i].calved; i--) failed++;
  if (a.group === 'duve') return failed >= HERD_RULES.maxFailedServices ? `${failed} tohumlamada gebe kalmadı` : null;
  if (a.group !== 'sagmal') return null;
  if (failed >= HERD_RULES.maxFailedServices || a.dim >= HERD_RULES.maxOpenDays || a.parity > HERD_RULES.maxParity) {
    a.doNotBreed = true; // artık tohumlanmaz, sütü düşünce satılır
    if (sim.lastMilk(a) > HERD_RULES.lowMilk + 4) return null;
    return a.parity > HERD_RULES.maxParity ? 'yaşlandı ve sütü azaldı' : `uzun süre gebe kalmadı (${failed} başarısız tohumlama)`;
  }
  if (a.dim > 150 && sim.lastMilk(a) < HERD_RULES.lowMilk) return 'sütü çok azaldı';
  return null;
}

async function departures(sim, a) {
  const age = ageOf(sim, a);
  if (a.fatalDay != null && sim.day >= a.fatalDay) {
    await remove(sim, a, { icon: '🕊️', text: `${a.name} öldü${a.sick ? ` (${a.sick.name})` : ''}, kayıtları saklandı` });
    return;
  }
  if (isProtected(sim, a)) return;
  const yearly = age < 180 ? HERD_RULES.calfDeathPerYear : HERD_RULES.adultDeathPerYear;
  if (sim.random() < yearly / 365) {
    await remove(sim, a, { icon: '🕊️', text: `${a.name} öldü (kaza veya ani ölüm), kayıtları saklandı` });
    return;
  }
  const reason = saleReason(sim, a);
  if (!reason) return;
  if (!readyForSale(sim, a)) {
    if (sim.meatWithdrawal(a)) {
      // Süt arınması bitmiş olsa da kesim arınması sürerken onaysız satış kabul edilmemeli
      const res = await sim.call('PUT', `/cows/${a.id}/exit`, { exit_type: 'slaughtered' });
      sim.check('Arınmada satış onayı', res.s === 409 && res.b.requiresConfirmation === true, `${a.name}: onay istenmedi (${res.s})`);
    }
    return;
  }
  if (a.group !== 'besi') sim.stats.culled++;
  const slaughter = a.group === 'besi' && a.id % 2 === 0;
  await remove(sim, a, {
    icon: slaughter ? '🥩' : '🚚', type: slaughter ? 'slaughtered' : 'sold',
    text: `${a.name} ${slaughter ? 'kesildi' : 'satıldı'} (${Math.round(a.trueWeight)} kg): ${reason}`,
  });
}

async function purchases(sim) {
  const cows = sim.animals.filter((a) => a.group === 'sagmal' || a.group === 'kuru').length;
  const coming = sim.animals.filter((a) => a.group === 'duve' && sim.activePregnancy(a)
    && sim.daysBetween(sim.date, sim.activePregnancy(a).due) <= 120).length;
  if (cows + coming >= HERD_RULES.minCows || sim.day < (sim.nextPurchase || PROTECTED_DAYS)) return;
  sim.nextPurchase = sim.day + HERD_RULES.purchaseGapDays;
  const a = await sim.addAnimal(pregnantHeifer(newName(sim, 'female'), sim.day));
  sim.stats.bought++;
  sim.event('olay', '🛒', `Sağmal sayısı azaldığı için gebe düve alındı: ${a.name} (doğumuna 90 gün var)`);
}

// ---- Büyüme dönemleri ----
function graduate(sim, a) {
  if (a.group !== 'buzagi') return;
  const age = ageOf(sim, a);
  if (a.born && age === 60) sim.stats.weaned++;
  if (age < sim.config.calfAgeDays) return;
  if (isFemale(a)) {
    a.group = 'duve';
    if (!a.sterile) a.nextHeat = sim.day + between(sim.random, REPRO.firstHeatAge) - age;
    sim.event('bilgi', '🐄', `${a.name} ${age} günlük oldu: buzağı dönemi bitti, düve oldu`);
  } else {
    a.group = 'besi';
    sim.event('bilgi', '🐂', `${a.name} ${age} günlük oldu: buzağı dönemi bitti, besi planına geçti`);
  }
}

// Bir hayvanın günlük yaşamı (tartım ve aşıdan önce). Hayvan sürüden ayrılırsa false döner.
async function liveOneDay(sim, a) {
  graduate(sim, a);
  await departures(sim, a);
  if (!sim.animals.includes(a)) return false;

  const pregnancy = sim.activePregnancy(a);
  if (pregnancy && a.embryo && a.embryo.calveDate && sim.date >= a.embryo.calveDate) await calve(sim, a, pregnancy);
  else if (pregnancy && a.group === 'sagmal' && sim.daysBetween(sim.date, pregnancy.due) <= 60) await sim.dryOff(a);

  await reproduction(sim, a);
  await health(sim, a);
  return true;
}

// Bir hastalık sürerken sistemin uyarı verip vermediği
function closeSickness(sim, a) {
  if (!a.sick) return;
  sim.stats.sickCases++;
  if (a.sick.noticed) sim.stats.sickNoticed++;
  if (a.sick.highAlert) sim.stats.sickHigh++;
  if (a.sick.drinkingAlert) sim.stats.sickDrinking++;
  a.lastSickDay = sim.day;
}

// Davranış uyarısının simülasyondaki gerçek nedeni (sistem bunu bilmez)
function behaviorCause(sim, a) {
  if (a.sick || (a.lastSickDay != null && sim.day - a.lastSickDay <= 7)) return 'hastalik';
  if (a.today.heat) return 'kizginlik';
  if (a.calvedDay != null && sim.day - a.calvedDay <= 14) return 'dogum';
  // Sıcak, fırtına veya bozuk yem; etkisi geçince ortalamaya dönüş de sapma sayılabilir
  if (sim.lastStressDay != null && sim.day - sim.lastStressDay <= 10) return 'cevre';
  return 'nedensiz';
}

// ---- Karne ----
function report(sim) {
  const s = sim.stats;
  const rate = (part, whole) => (whole ? r1((part / whole) * 100) : null);
  const mean = (list) => (list.length ? r1(list.reduce((x, y) => x + y, 0) / list.length) : null);
  const services = s.services.cow + s.services.heifer;
  const conceptions = s.conceptions.cow + s.conceptions.heifer;
  const alive = s.born - s.stillborn;
  return [
    ['İneklerde tohumlamanın tutma oranı', rate(s.conceptions.cow, s.services.cow), '%', s.services.cow, '%25–40 (güncel derleme)'],
    ['İneklerde doğumdan sonraki ilk tohumlama', rate(s.first.conceptions, s.first.services), '%', s.first.services, '%41 (Sakarya, 1994)'],
    ['Düvelerde tutma oranı', rate(s.conceptions.heifer, s.services.heifer), '%', s.services.heifer, '%60–75'],
    ['Yazın tutma oranı (haziran–eylül)', rate(s.summer.conceptions, s.summer.services), '%', s.summer.services, 'Diğer aylardan düşük olması beklenir'],
    ['Diğer aylarda tutma oranı', rate(s.otherMonths.conceptions, s.otherMonths.services), '%', s.otherMonths.services, '—'],
    ['Gebelik başına tohumlama', conceptions ? r1(services / conceptions) : null, '', services, '1,7 (Koçaş, 1994–2000)'],
    ['Erken gebelik kaybı (36–62. gün)', rate(s.earlyLosses, s.rechecked), '%', s.rechecked, 'Yaklaşık %12 (28–60. gün)'],
    ['Geç dönem yavru atma', s.abortions, 'olay', null, '—'],
    ['Doğumdan yeniden gebeliğe', mean(s.openDays), 'gün', s.openDays.length, '110 gün (Koçaş)'],
    ['İki doğum arası', mean(s.calvingIntervals), 'gün', s.calvingIntervals.length, '389 gün (Koçaş)'],
    ['Doğum / canlı buzağı', `${s.calvings} / ${alive}`, '', null, '—'],
    ['Dişi / erkek doğan', `${s.bornFemale} / ${s.bornMale}`, '', null, 'Erkekler biraz fazla'],
    ['Ölü doğum', rate(s.stillborn, s.born), '%', s.born, 'Yaklaşık %4'],
    ['60 günden önce buzağı ölümü', rate(s.calfDeaths, s.calfDeaths + s.weaned), '%', s.calfDeaths + s.weaned, '%5 (ABD, dişi buzağılar)'],
    ['Sağılan inek başına günlük süt', s.milkDays ? r1(s.milkTotal / s.milkDays) : null, 'L', null, 'Yaklaşık 21,5 (Koçaş, Holstein)'],
    ['Satılan veya kesilen / ölen / satın alınan', `${s.sold} / ${s.deaths} / ${s.bought}`, '', null, '—'],
    ['Uyarı verilen hastalık', rate(s.sickNoticed, s.sickCases), '%', s.sickCases, '—'],
    ['Önemli davranış uyarısı verilen hastalık', rate(s.sickHigh, s.sickCases), '%', s.sickCases, '—'],
    ['Hayvana özel önemli davranış uyarısında nedensizlik', rate(s.behavior.nedensiz, s.behavior.total), '%', s.behavior.total, 'Düşük olmalı'],
    ['"Olası kızgınlık" etiketinin doğruluğu', rate(s.heatLabels.correct, s.heatLabels.total), '%', s.heatLabels.total, 'Yüksek olmalı'],
    ['Takipte / sürü geneli grubunda gösterilen', `${s.watchAlerts} / ${s.herdAlerts}`, 'uyarı', null, '—'],
    ['Su içme süresi uyarısı verilen hastalık', rate(s.sickDrinking, s.sickCases), '%', s.sickCases, '—'],
    ['Su içme uyarısı: hasta hayvanda / yemlikle birlikte', `${s.drinkingAlerts} uyarı: ${s.drinkingSick} / ${s.drinkingWithFeeding}`, '', null, 'Model varsayım [V]'],
  ].map(([name, value, unit, n, reference]) => ({ name, value, unit, n, reference }));
}

module.exports = {
  createStats, initAnimal, updateClimate, updateCondition, updateWeight, liveOneDay, purchases,
  intakeFactor, produceMilk, activityFor, scaleReading, abort, remove, closeSickness, behaviorCause, report, ageOf,
};
