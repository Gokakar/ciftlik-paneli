// Zamanlanmış uç durumlar ve canlı ekrandaki butonlarla başlatılabilen olaylar.
// Her senaryo yalnızca gerçek API'yi kullanır; beklenen sonucu motorun defterine işler.

const { REPLACEMENT } = require('./suru');
const life = require('./yasam');

const DAY_MS = 86400000;
const shift = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * DAY_MS).toISOString().slice(0, 10);

// ---- Tekrar kullanılabilen olaylar ----
async function heatWave(sim, days = 6) {
  sim.weather = { name: 'Aşırı sıcak', temp: 31, until: sim.day + days - 1 }; // günlük ortalama sıcaklık
}

async function sensorFailure(sim, days = 4) {
  if (!sim.sensorOutage) sim.sensorOutage = { until: sim.day + days, missed: [] };
}

async function mastitis(sim, animal) {
  const healthy = sim.animals.filter((a) => a.group === 'sagmal' && !a.sick);
  const a = animal || healthy[Math.floor(sim.random() * healthy.length)];
  if (!a) return sim.event('bilgi', 'ℹ️', 'Mastitis başlatılamadı: sağlıklı sağmal inek yok');
  await sim.makeSick(a, { name: 'Mastitis (meme iltihabı)', days: 4, milk: 0.55, intake: 0.85, withdrawalDays: 6 });
}

// Sensörler yazarken sunucu aniden kapanır; "kaydedildi" denen hiçbir veri kaybolmamalı
async function powerCut(sim) {
  const date = sim.date;
  const acknowledged = [];
  let killing = null;
  const writes = sim.animals.map(async (a) => {
    const row = sim.activityFor(a);
    try {
      const res = await sim.call('POST', '/sensors/activity', {
        earTag: a.tag, lying_hours: row.lying, feeding_hours: row.feeding,
        drinking_minutes: row.drinking, drinking_visits: row.visits, record_date: date,
      });
      if (res.s === 200 || res.s === 201) {
        acknowledged.push([a, row]);
        if (acknowledged.length === 5) killing = sim.killServer(); // diğer yazmalar sürerken
      }
    } catch { /* bağlantı koptu: sistem bu veriyi onaylamadı */ }
  });
  await Promise.all(writes);
  await (killing || sim.killServer());
  sim.totals.restarts++;
  await sim.startServer();

  for (const [a, row] of acknowledged) {
    const { records } = (await sim.call('GET', '/cows/' + a.id)).b;
    const rec = records.find((r) => r.record_date === date);
    sim.check('Veri kaybı yok', !!rec && rec.lying_hours === row.lying && rec.feeding_hours === row.feeding
      && rec.drinking_minutes === row.drinking && rec.drinking_visits === row.visits,
      `Elektrik kesintisi: ${a.name} için onaylanan sensör verisi kayboldu`);
  }
  // Onayı ulaşmayanlar dahil hepsi yeniden gönderilir (gerçek cihaz gibi)
  await Promise.all(sim.animals.map((a) => sim.postActivity(a, date, sim.activityFor(a))));
  await sim.verifyHistory('Elektrik kesintisi sonrası');
  sim.event('bilgi', '🔌', `Sunucu yeniden açıldı; kesintiden önce onaylanan ${acknowledged.length} kayıt kontrol edildi`);
}

// Canlı ekrandaki butonlar
const MANUAL = {
  sicak: { icon: '🔥', title: 'Aşırı sıcak (6 gün)', run: (sim) => heatWave(sim) },
  mastitis: { icon: '🦠', title: 'Mastitis', run: (sim) => mastitis(sim) },
  sensor: { icon: '📡', title: 'Sensör arızası (4 gün)', run: (sim) => sensorFailure(sim) },
  elektrik: { icon: '⚡', title: 'Elektrik kesintisi', run: powerCut },
};

// Senaryodaki özel hayvan sürüden ayrıldıysa aynı durumdaki başka bir hayvan kullanılır
const anyMilking = (sim, role) => sim.byRole(role) || sim.animals.find((a) => a.group === 'sagmal' && a.plan);

// ---- Takvim ----
const SCENARIOS = [
  {
    day: 3, icon: '🧪', title: 'Arızalı sensörden imkansız değerler geliyor',
    async run(sim) {
      const a = anyMilking(sim, 'rekor');
      const send = (body, label, status = 400) => sim.mustReject(status, 'POST', '/sensors/activity', { earTag: a.tag, ...body }, label);
      await send({ lying_hours: 30 }, '30 saat yatma');
      await send({ lying_hours: -2 }, 'Negatif yatma');
      await send({ lying_hours: 20, feeding_hours: 8 }, 'Toplam 28 saat');
      await send({ lying_hours: 'arıza' }, 'Yazı gönderen sensör');
      await send({}, 'Boş veri');
      await send({ lying_hours: 10, record_date: shift(sim.date, 2) }, 'Gelecek tarihli sensör verisi');
      await send({ earTag: 'YOK-99', lying_hours: 10 }, 'Kayıtsız küpe', 404);
    },
  },
  {
    day: 6, icon: '🦠', title: 'Papatya mastitis oldu, antibiyotik başlandı',
    run: (sim) => mastitis(sim, sim.byRole('mastitis')),
  },
  {
    day: 9, icon: '🚫', title: 'İnsan hataları: yanlış küpe, erkeğe süt, gebeye tohumlama',
    async run(sim) {
      const bull = sim.byRole('boga');
      const pregnant = sim.animals.find((a) => sim.activePregnancy(a));
      const cow = anyMilking(sim, 'rekor');
      const unknown = await sim.call('GET', '/milking-gate/YANLIS-KUPE');
      sim.check('Sağım kapısı', unknown.s === 404 && unknown.b.action === 'DIVERT_MILK', 'Kayıtsız küpede süt ayrılmadı');
      await sim.mustReject(400, 'POST', '/daily', { cow_id: bull.id, record_date: sim.date, milk_liters: 10 }, 'Boğaya süt kaydı');
      await sim.mustReject(400, 'POST', '/reproduction', { cow_id: bull.id, insemination_date: sim.date }, 'Boğaya tohumlama');
      await sim.mustReject(409, 'POST', '/reproduction', { cow_id: pregnant.id, insemination_date: sim.date }, 'Gebe ineğe tohumlama');
      await sim.mustReject(409, 'PUT', '/cows/' + pregnant.id, { gender: 'male' }, 'Gebe ineği erkek yapma');
      await sim.mustReject(409, 'POST', '/cows', { tag_number: cow.tag, gender: 'female' }, 'Aynı küpe numarası');
      await sim.mustReject(400, 'POST', `/cows/${cow.id}/health`, { diagnosis: 'Test', is_antibiotic: 1 }, 'Arınma tarihi olmayan antibiyotik');
      await sim.mustReject(400, 'POST', `/cows/${cow.id}/health`, {
        diagnosis: 'Test', is_antibiotic: 1, milk_withdrawal_until: shift(sim.date, 5),
      }, 'Dişide kesim arınması girilmemiş antibiyotik');
      await sim.mustReject(400, 'POST', `/cows/${cow.id}/health`, {
        diagnosis: 'Test', is_antibiotic: 1, meat_withdrawal_until: shift(sim.date, 5),
      }, 'Dişide süt arınması girilmemiş antibiyotik');
      await sim.mustReject(409, 'PUT', '/cows/' + cow.id, { status: 'heifer' }, 'Sağılan ineği düve yapma');
      const heifer = sim.animals.find((a) => a.group === 'duve');
      if (heifer) await sim.mustReject(400, 'POST', '/daily', { cow_id: heifer.id, record_date: sim.date, milk_liters: 10 }, 'Düveye süt kaydı');
      await sim.mustReject(409, 'POST', '/vaccinations', { cow_id: cow.id, vaccine_name: 'ŞAP', next_due_date: sim.date }, 'Aynı aşının ikinci kaydı');
      await sim.mustReject(400, 'POST', '/weights', { cow_id: cow.id, weight_kg: 5000 }, '5.000 kg tartım');
      await sim.mustReject(400, 'POST', '/weights', { cow_id: cow.id, weight_kg: 0 }, '0 kg tartım');
      await sim.mustReject(400, 'POST', '/weights', { cow_id: cow.id, weight_kg: 600, weighed_date: shift(sim.date, 1) }, 'Gelecek tarihli tartım');
    },
  },
  {
    day: 10, icon: '⌨️', title: 'Günlük süt girişine bozuk değerler, buzağıya süt ve tohumlama giriliyor',
    async run(sim) {
      const cow = anyMilking(sim, 'rekor');
      const tries = [
        ['eksi 5 litre', { record_date: sim.date, milk_liters: -5 }],
        ['500 litre', { record_date: sim.date, milk_liters: 500 }],
        ['"abc" yazısı', { record_date: sim.date, milk_liters: 'abc' }],
        ['30 gün sonrasının tarihi', { record_date: shift(sim.date, 30), milk_liters: 20 }],
        ['olmayan tarih (2026-13-45)', { record_date: '2026-13-45', milk_liters: 20 }],
      ];
      for (const [label, body] of tries) {
        await sim.mustReject(400, 'POST', '/daily', { cow_id: cow.id, ...body }, label);
      }

      // Geçici dişi buzağı: yetişkin işlemleri kapalı olmalı, hatalı aile bağı kurulamamalı
      const calf = await sim.must('POST', '/cows', {
        tag_number: `DENEME-${sim.day}`, gender: 'female', birth_date: shift(sim.date, -30), current_weight: 70,
      });
      sim.check('Buzağıda yetişkin planı kapalı', calf.status === 'calf', `30 günlük hayvanın durumu: ${calf.status}`);
      await sim.mustReject(400, 'POST', '/daily', { cow_id: calf.id, record_date: sim.date, milk_liters: 5 }, 'Buzağıya süt kaydı');
      await sim.mustReject(400, 'POST', '/reproduction', { cow_id: calf.id, insemination_date: sim.date }, 'Buzağıya tohumlama');

      const bull = sim.byRole('boga');
      const put = (id, body, label) => sim.mustReject(400, 'PUT', '/cows/' + id, body, label);
      await put(cow.id, { mother_id: calf.id }, 'Buzağıyı ineğin annesi yapma');
      await put(calf.id, { mother_id: bull.id }, 'Boğayı anne yapma');
      await put(calf.id, { father_id: cow.id }, 'İneği baba yapma');
      await put(cow.id, { mother_id: cow.id }, 'Hayvanı kendi annesi yapma');
      await sim.mustReject(404, 'PUT', '/cows/' + calf.id, { father_id: 999999 }, 'Olmayan hayvanı baba yapma');
      // Durumu bilinmeyen dişiye hiçbir rasyon hesaplanmamalı
      const unknown = await sim.must('POST', '/cows', { tag_number: `BILINMEYEN-${sim.day}`, gender: 'female', current_weight: 800 });
      const feed = (await sim.call('GET', '/feed/cow/' + unknown.id)).b;
      sim.check('Doğru rasyon', unknown.status === null && feed.plan === null && feed.reason === 'no_status',
        `Durumu seçilmemiş hayvan: ${unknown.status}, ${JSON.stringify(feed).slice(0, 120)}`);
      const unknownGate = (await sim.call('GET', `/milking-gate/BILINMEYEN-${sim.day}`)).b;
      sim.check('Sağım kapısı', unknownGate.action === 'DIVERT_MILK', 'Durumu seçilmemiş hayvanın sütü tanka yönlendirildi');
      await sim.must('PUT', `/cows/${unknown.id}/exit`, { exit_type: 'sold' });
      sim.extraLeft.push(unknown.id);

      // Erkek buzağı: cinsiyeti uygun, yaşı küçük
      await sim.must('PUT', '/cows/' + calf.id, { gender: 'male' });
      const open = sim.animals.find((a) => a.group === 'sagmal' && !sim.activePregnancy(a) && !a.inseminations.some((i) => i.date === sim.date));
      await sim.mustReject(400, 'POST', '/reproduction', { cow_id: open.id, insemination_date: sim.date, sire_id: calf.id }, 'Erkek buzağıyı boğa seçme');
      await sim.must('PUT', '/cows/' + calf.id, { gender: 'female' });
      await sim.must('PUT', '/cows/' + calf.id, { mother_id: cow.id, father_name: 'Deneme sperması' });
      await put(cow.id, { birth_date: shift(sim.date, -60) }, 'Anneyi yavrusundan birkaç hafta büyük yapma');
      await sim.mustReject(409, 'PUT', '/cows/' + cow.id, { gender: 'male' }, 'Yavrusu olan anneyi erkek yapma');
      await put(cow.id + '/exit', { exit_type: 'sold', exit_date: shift(sim.date, -40) }, 'Anneyi yavrusu doğmadan önce satılmış yapma');
      await sim.must('PUT', '/cows/' + calf.id, { mother_id: '', father_name: '' });

      // Yavru yanlışlıkla kurudaki ineğe bağlanıp geri alınırsa inek kuruda kalmalı, sütü tanka gitmemeli
      const dry = sim.animals.find((a) => a.group === 'kuru');
      if (dry) {
        for (const motherId of [dry.id, '']) {
          await sim.must('PUT', '/cows/' + calf.id, { mother_id: motherId });
          const status = (await sim.call('GET', '/cows/' + dry.id)).b.status;
          const gate = (await sim.call('GET', '/milking-gate/' + dry.tag)).b.action;
          sim.check('Yanlış anne seçimi', status === 'dry' && gate === 'DIVERT_MILK', `${dry.name}: ${status}, ${gate}`);
        }
      }

      // Yanlışlıkla satıldı işaretlenip geri alınıyor, sonra öldü olarak çıkarılıyor
      await put(calf.id + '/exit', { exit_type: 'kayip' }, 'Geçersiz ayrılma nedeni');
      await put(calf.id + '/exit', { exit_type: 'sold', exit_date: shift(sim.date, 1) }, 'Gelecek tarihli satış');
      await put(calf.id + '/exit', { exit_type: 'sold', exit_date: shift(sim.date, -31) }, 'Doğmadan önce satış');
      await sim.must('PUT', `/cows/${calf.id}/exit`, { exit_type: 'sold' });
      await sim.mustReject(409, 'PUT', `/cows/${calf.id}/exit`, { exit_type: 'dead' }, 'Ayrılmış hayvanı yeniden çıkarma');
      const back = await sim.must('DELETE', `/cows/${calf.id}/exit`);
      sim.check('Ayrılan hayvanın kayıtları', back.exit_type === null && back.current_weight === 70, 'Geri alınan hayvan sürüye dönmedi');
      await sim.must('PUT', `/cows/${calf.id}/exit`, { exit_type: 'dead' });
      sim.extraLeft.push(calf.id);
      await sim.verifyHistory('Deneme buzağısı ayrıldıktan sonra');
    },
  },
  {
    day: 17, icon: '⛔', title: 'Arınması süren Benekli satılmak isteniyor, sistem onay istemeli',
    async run(sim) {
      const a = sim.byRole('ciftTedavi');
      const res = await sim.call('PUT', `/cows/${a.id}/exit`, { exit_type: 'slaughtered' });
      sim.check('Arınmada satış onayı', res.s === 409 && res.b.requiresConfirmation === true, `${a.name}: onay istenmedi (${res.s})`);
    },
  },
  {
    day: 16, icon: '💊', title: 'Benekli antibiyotik tedavisi alıyor (ilk ilaç)',
    run: (sim) => sim.makeSick(sim.byRole('ciftTedavi'), { name: 'Ayak iltihabı', days: 3, milk: 0.9, intake: 0.9, withdrawalDays: 7 }),
  },
  {
    // Sonraki ilacın arınması daha kısa ve hastalık "iyileşti": kapı yine uzun olanı beklemeli
    day: 18, icon: '💊', title: 'Benekli: daha kısa arınmalı ikinci ilaç, "iyileşti" işaretli',
    run: (sim) => sim.makeSick(sim.byRole('ciftTedavi'), { name: 'Kontrol tedavisi', withdrawalDays: 2, resolved: 1 }),
  },
  { day: 19, icon: '⚡', title: 'Elektrik kesintisi: sunucu sensörler yazarken kapandı', run: powerCut },
  { day: 22, icon: '📡', title: 'Sensörler 4 gün veri göndermiyor', run: (sim) => sensorFailure(sim) },
  {
    day: 14, icon: '💔', title: 'İnci geç dönemde yavru attı, gebelik kaydı düzeltiliyor',
    async run(sim) {
      await life.abort(sim, sim.byRole('yavruAtan'));
      await sim.verifyTasks('yavru atma sonrası');
    },
  },
  {
    day: 44, icon: '⌨️', title: 'Tartımda yazım hatası: kilo on kat küçük girildi',
    async run(sim) {
      const a = anyMilking(sim, 'tartiHatasi');
      const wrong = Math.round(a.trueWeight / 10);
      const next = a.plan.next;
      const before = (await sim.call('GET', '/feed/cow/' + a.id)).b.plan.dm_target_kg;
      const res = await sim.call('POST', '/weights', { cow_id: a.id, weight_kg: wrong, next_date: next });
      const after = (await sim.call('GET', '/feed/cow/' + a.id)).b.plan.dm_target_kg;
      sim.check('Kilo onayı', res.s === 409 && res.b.requiresConfirmation === true && before === after,
        `${a.sysWeight} kg iken ${wrong} kg: ${res.s}, kuru madde hedefi ${before} → ${after} kg`);
      if (res.s === 409) sim.event('bilgi', '🛡️', `${a.name}: ${a.sysWeight} → ${wrong} kg onaysız kaydedilmedi, yem planı değişmedi`);
      await sim.weigh(a, { next_date: next }); // çiftçi doğru kiloyu girer
    },
  },
  {
    day: 46, icon: '🫁', title: 'Besi danası Karabaş zatürre oldu (kesim arınması 28 gün)',
    async run(sim) {
      const a = sim.byRole('hastaErkek');
      const normal = Object.values(a.days).slice(-7).map((d) => d.feeding).filter((x) => x != null);
      a.normalFeeding = normal.reduce((x, y) => x + y, 0) / normal.length;
      await sim.makeSick(a, { name: 'Zatürre', days: 7, intake: 0.5, lying: 2.5, withdrawalDays: 28 });
      await sim.mustReject(400, 'POST', `/cows/${a.id}/health`,
        { diagnosis: 'Test', is_antibiotic: 1, milk_withdrawal_until: sim.date }, 'Erkeğe yalnızca süt arınma tarihi');
    },
  },
  {
    day: 50, icon: '🩺', title: 'Kontrol: sistem hasta danayı sensörden fark etti mi?',
    async run(sim) {
      const a = sim.byRole('hastaErkek');
      const recent = [1, 2, 3].map((n) => a.days[shift(sim.date, -n)]).filter((d) => d && d.feeding != null);
      const now = recent.reduce((s, d) => s + d.feeding, 0) / recent.length;
      const alerts = (await sim.call('GET', '/cows/' + a.id)).b.alerts
        .filter((x) => x.alert_type === 'activity' && x.record_date >= shift(sim.date, -4));
      const noticed = alerts.some((x) => JSON.parse(x.details).some((d) => d.metric === 'feeding_hours' && d.diff_hours < 0));
      const drop = Math.round((1 - now / a.normalFeeding) * 100);
      sim.check('Davranış uyarısı', noticed, `Hasta ${a.name} için yemlik uyarısı yok (%${drop} düşüş)`);
      sim.check('Davranış uyarısı', alerts.some((x) => x.priority === 'high') && alerts.every((x) => (x.priority === 'high'
        ? (x.ai_report || '').includes('DAVRANIŞ SAPMALARI')
        : x.ai_status === 'yok')), 'Önemli uyarı yok, raporda sapma yok veya takip uyarısına rapor üretilmiş');
      if (noticed) sim.event('bilgi', '🩺', `${a.name}: yemlik süresindeki %${drop} düşüşü sistem fark etti`);
    },
  },
  {
    day: 33, icon: '🚱', title: 'Suluk arızası: sürü bir gün su başında yarı yarıya az kalıyor',
    async run(sim) { sim.waterProblem = { factor: 0.45, until: sim.day }; },
  },
  {
    day: 54, icon: '🍄', title: 'Bozuk yem: sürü 3 gün %30 az yiyor',
    async run(sim) { sim.feedProblem = { intake: 0.7, until: sim.day + 2 }; },
  },
  {
    day: 58, icon: '📉', title: 'Menekşe\'nin sütü 27 gün boyunca yavaş yavaş azalıyor',
    async run(sim) {
      const a = sim.byRole('sinsi');
      a.sneakyUntil = sim.day + 27;
      a.sneakyStart = { day: sim.day, date: sim.date, milk: sim.lastMilk(a) };
    },
  },
  {
    day: 62, icon: '🚚', title: 'Silaj bitti: aynı oranda kuru yoncaya geçiliyor',
    async run(sim) {
      const wet = sim.originalRation.reduce((m, i) => (i.dry_matter_percent < m.dry_matter_percent ? i : m));
      const incomplete = sim.originalRation.filter((i) => i !== wet);
      await sim.mustReject(400, 'PUT', '/feed/ingredients', { ingredients: incomplete }, 'Toplamı %100 olmayan rasyon');
      await sim.mustReject(400, 'PUT', '/feed/ingredients', { ingredients: [] }, 'Boş rasyon');
      // Kaba yem payı korunur; kuru madde oranı değiştiği için yaş miktar değişmelidir
      await sim.applyRation(sim.originalRation.map((i) => (i === wet ? { ...i, name: 'Kuru yonca', dry_matter_percent: 88 } : i)));
    },
  },
  {
    day: 68, icon: '🕊️', title: 'Gebe inek Ceylan aniden öldü, kayıtları saklanıyor',
    async run(sim) {
      const a = sim.byRole('olecek');
      await life.remove(sim, a, { icon: '🕊️', text: `${a.name} öldü, kayıtları saklandı` });
      await sim.verifyHistory('Ölüm kaydı sonrası');
    },
  },
  {
    day: 69, icon: '🐄', title: 'Umut adlı inek satın alındı, kilosu henüz bilinmiyor',
    run: (sim) => sim.addAnimal(REPLACEMENT, { withWeight: false }),
  },
  {
    day: 71, icon: '⚖️', title: 'Umut ilk kez tartıldı, yem planı oluşmalı',
    async run(sim) {
      const a = sim.byRole('yeni');
      await sim.weigh(a, { next_date: shift(sim.date, 30) });
      await sim.planWeighing(a, shift(sim.date, 30));
    },
  },
  {
    day: 72, icon: '🌾', title: 'Silaj geldi, kendi rasyonuna dönülüyor',
    run: (sim) => sim.applyRation(sim.originalRation),
  },
  {
    day: 78, icon: '📶', title: 'Aynı anda 300 sensör isteği',
    async run(sim) {
      const rows = new Map(sim.animals.map((a) => [a, sim.activityFor(a)]));
      let pending = [];
      while (pending.length < 300) pending.push(...rows);
      pending.length = 300;
      const total = pending.length;
      let refused = 0;
      // Bağlantısı kurulamayan istek, gerçek cihazda olması gerektiği gibi yeniden gönderilir
      for (let attempt = 1; attempt <= 5 && pending.length; attempt++) {
        const results = await Promise.allSettled(pending.map(([a, row]) => sim.postActivity(a, sim.date, row)));
        const failed = results.filter((r) => r.status === 'rejected');
        const other = failed.find((r) => !r.reason.cause);
        if (other) throw other.reason; // bağlantı hatası değil, sistem isteği reddetti
        if (attempt === 1) {
          refused = failed.length;
          if (refused) sim.burstReason = failed[0].reason.cause.code || failed[0].reason.cause.message;
        }
        pending = pending.filter((_, i) => results[i].status === 'rejected');
        if (pending.length) await new Promise((resolve) => setTimeout(resolve, 300));
      }
      const alive = sim.server.exitCode === null && sim.server.signalCode === null;
      sim.check('Yoğun yükte ayakta kalır', alive, 'Sunucu yoğun istekte kapandı: ' + sim.serverErrors);
      sim.check('Yoğun yükte ayakta kalır', pending.length === 0, `${pending.length} istek 5 denemede de ulaşmadı`);
      if (!alive) await sim.startServer();
      if (refused) {
        sim.observe('yogunluk', 'Ani yoğunlukta bazı bağlantılar kurulamıyor',
          `Aynı anda gönderilen ${total} istekten ${refused} tanesi ilk denemede bağlanamadı (${sim.burstReason}). ${alive ? 'Sunucu kapanmadı' : 'Sunucu kapandı'}; tekrar denemelerden sonra ${pending.length} istek ulaşamadı.`,
          'ESP32 cihazları farklı saniyelerde göndersin, yanıt alamazsa veriyi saklayıp yeniden denesin.');
      }
      // Aynı veriler tek istekle: bozuk satırlar diğerlerini engellememeli
      const batch = sim.animals.map((a) => [a, sim.activityFor(a)]);
      const records = batch.map(([a, row]) => ({
        earTag: a.tag, lying_hours: row.lying, feeding_hours: row.feeding,
        drinking_minutes: row.drinking, drinking_visits: row.visits, record_date: sim.date,
      }));
      const result = await sim.must('POST', '/sensors/activity/batch', {
        records: [{ earTag: 'YANLIS-KUPE', lying_hours: 10 }, null, ...records, { earTag: batch[0][0].tag, lying_hours: 30 }],
      });
      sim.check('Toplu sensör gönderimi', result.saved === batch.length && result.failed === 3 && result.results.length === batch.length + 3
        && result.results.slice(2, -1).every((r, i) => r.ok && r.earTag === batch[i][0].tag), `kaydedilen ${result.saved}, hatalı ${result.failed}`);
      batch.forEach(([a, row], i) => sim.checkActivity(a, sim.date, row, result.results[i + 2]));
      await sim.mustReject(400, 'POST', '/sensors/activity/batch', { records: [] }, 'Boş toplu gönderim');
      await sim.verifyHistory('Yoğun sensör trafiği sonrası');
    },
  },
  {
    day: 85, icon: '🔎', title: 'Kontrol: yavaş süt kaybı fark edildi mi?',
    async run(sim) {
      const a = sim.byRole('sinsi');
      const now = sim.lastMilk(a);
      const drop = Math.round((1 - now / a.sneakyStart.milk) * 100);
      const alerts = (await sim.call('GET', '/cows/' + a.id)).b.alerts
        .filter((x) => x.alert_type === 'milk_trend' && x.record_date > a.sneakyStart.date);
      sim.check('30 günlük düşüş uyarısı', alerts.length > 0, `${a.name} %${drop} süt kaybetti ama uyarı çıkmadı`);
      if (alerts.length) {
        const first = alerts.map((x) => x.record_date).sort()[0];
        const days = Math.round((Date.parse(first) - Date.parse(a.sneakyStart.date)) / DAY_MS);
        sim.event('bilgi', '🔎', `${a.name}: yavaş düşüş ${days}. gününde fark edildi (toplam kayıp %${drop}, ${alerts.length} uyarı)`);
      }
    },
  },
  { day: 94, icon: '⚡', title: 'İkinci elektrik kesintisi', run: powerCut },
];

// Aynı testler, kayıtlar biriktikten ve sürü değiştikten sonra da denenir: [ilk gün, tekrar günleri]
const REPEATS = [
  [3, [365]], [9, [366]], [10, [367]], [44, [500]], // hatalı girişler
  [19, [250, 400, 560, 715]], // elektrik kesintisi
  [22, [300, 620]], // sensör arızası
  [54, [330, 650]], // bozuk yem
  [62, [420]], [72, [432]], // silajın bitmesi ve gelmesi
  [78, [450, 700]], // 300 istek
];
for (const [first, days] of REPEATS) {
  const original = SCENARIOS.find((s) => s.day === first);
  for (const day of days) SCENARIOS.push({ ...original, day, title: original.title + ' (tekrar)' });
}

// Mevsime bağlı olaylar, simülasyon hangi gün başlarsa başlasın doğru aya denk gelir
const SEASONAL = [
  { date: '07-20', icon: '🔥', title: 'Temmuz: 6 gün aşırı sıcak', run: (sim) => heatWave(sim) },
  { date: '08-12', icon: '🔥', title: 'Ağustos: 4 gün aşırı sıcak', run: (sim) => heatWave(sim, 4) },
  {
    date: '02-10', icon: '❄️', title: 'Şubat: 3 gün kar fırtınası',
    async run(sim) { sim.weather = { name: 'Kar fırtınası', temp: -9, milk: 0.94, intake: 0.97, lying: 1, until: sim.day + 2 }; },
  },
];

function buildScenarios(startDate, totalDays) {
  const year = Number(startDate.slice(0, 4));
  const list = [...SCENARIOS];
  for (const { date, ...event } of SEASONAL) {
    for (let y = year; y <= year + Math.ceil(totalDays / 365) + 1; y++) {
      const day = Math.round((Date.parse(`${y}-${date}T00:00:00Z`) - Date.parse(startDate + 'T00:00:00Z')) / DAY_MS);
      list.push({ ...event, day });
    }
  }
  return list.filter((s) => s.day >= 1 && s.day <= totalDays).sort((a, b) => a.day - b.day);
}

module.exports = { buildScenarios, MANUAL };
