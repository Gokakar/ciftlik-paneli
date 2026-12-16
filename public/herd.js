// Sürü yönetimi arayüzü: görevler, üreme, sağım kapısı, aşı ve aktivite bölümleri.
// app.js'ten önce yüklenir; api, esc, field, showModal vb. yardımcılar app.js'te tanımlıdır.

let ANIMALS = []; // son yüklenen bütün hayvanlar, sürüden ayrılanlar dahil
let HERD = []; // yalnızca sürüdekiler (formlardaki seçim kutuları için)

const cowLabel = (c) => esc(c.tag_number) + (c.name ? ' · ' + esc(c.name) : '');

// ---- Dashboard ----
async function loadDashboard() {
  await Promise.all([
    loadPanel('tasksBox', '/api/tasks', (tasks) => {
      HOME.tasks = tasks;
      renderHome();
      return tasksHtml(tasks);
    }),
    loadPanel('reproStats', '/api/reproduction/stats', reproStatsHtml),
    checkNotifications(),
    loadAlertPanel(),
    loadReports(),
  ]);
}

// Bir bölüm yüklenemezse hatası kendi kutusunda görünür, sayfanın kalanı çalışır
async function loadPanel(boxId, url, render) {
  const box = document.getElementById(boxId);
  try {
    box.innerHTML = render(await api.get(url));
  } catch (e) {
    box.innerHTML = `<p class="text-red-600 text-sm">Yüklenemedi: ${esc(e.message)}</p>`;
  }
}

// Görev türü → simge ve kalan gün metninde kullanılan ad ("Aşı bugün", "Aşıya 3 gün")
const TASK_STYLES = {
  yaklasan_asi: ['syringe', 'Aşı', 'Aşıya'],
  kuruya_cekilme: ['moon', 'Doğum', 'Doğuma'],
  dogum_oncesi_asi: ['syringe', 'Doğum', 'Doğuma'],
  dogum: ['health', 'Doğum', 'Doğuma'],
  kilo_kontrolu: ['scale', 'Tartım', 'Tartıma'],
};

const TASK_ROWS = 8; // ilk açılışta gösterilen iş (geciken ve bugünküler her zaman görünür)
let showAllTasks = false;

function expandTasks() {
  showAllTasks = true;
  document.getElementById('tasksBox').innerHTML = tasksHtml(HOME.tasks);
}

// İşler aciliyetine göre gruplanır
function tasksHtml(tasks) {
  if (!tasks.length) return '<p class="empty">Yaklaşan iş yok.</p>';
  const late = tasks.filter((t) => t.days_left < 0);
  const now = tasks.filter((t) => t.days_left === 0);
  const next = tasks.filter((t) => t.days_left > 0);
  const room = showAllTasks ? next.length : Math.max(TASK_ROWS - late.length - now.length, 0);
  const group = (title, list, shown = list.length) =>
    (list.length ? `<h3 class="group-title">${title} (${list.length})</h3>${list.slice(0, shown).map(taskRow).join('')}` : '');
  return group('Geciken', late) + group('Bugün', now) + group('Yaklaşan', next, room) +
    (next.length > room ? `<button onclick="expandTasks()" class="btn w-full mt-3">Tümünü göster (${next.length - room} iş daha)</button>` : '');
}

function taskRow(t) {
  const tone = t.days_left < 0 ? 'tag-red' : t.days_left === 0 ? 'tag-amber' : '';
  return `
    <button onclick="selectCow(${t.cow_id})" class="task">
      <span class="task-icon">${icon(TASK_STYLES[t.type][0])}</span>
      <span class="task-main"><b>${esc(t.title)} — ${cowLabel(t)}</b><span>${esc(t.message)} · ${trDate(t.due_date)}</span></span>
      <span class="tag ${tone}">${daysText(t)}</span>
    </button>`;
}

function daysText(t) {
  const [, noun, toNoun] = TASK_STYLES[t.type];
  if (t.days_left === 0) return `${noun} bugün`;
  if (t.days_left === 1) return `${noun} yarın`;
  if (t.days_left < 0) return `${noun} ${-t.days_left} gün gecikti`;
  return `${toNoun} ${t.days_left} gün`;
}

function reproStatsHtml(s) {
  if (!s.total_inseminations) return '<p class="empty">Henüz tohumlama kaydı yok.</p>';
  return `
    <div class="text-3xl font-bold text-emerald-800">%${s.pregnancy_rate}</div>
    <p class="text-sm text-slate-600 mt-1">${s.total_inseminations} tohumlamanın ${s.pregnant} tanesi gebelikle sonuçlandı.</p>
    ${s.pending ? `<p class="text-xs text-amber-800 mt-1">${s.pending} tohumlamanın sonucu bekleniyor (toplama dahil).</p>` : ''}`;
}

// ---- Sağım kapısı testi ----
// loadCows() her çalıştığında çağrılır; seçili küpe korunur
function updateHerd(animals) {
  ANIMALS = animals;
  HERD = animals.filter((c) => !c.exit_type);
  const milking = HERD.filter(showsMilk); // erkekler, buzağılar ve düveler sağıma girmez
  const select = document.getElementById('gateTag');
  const current = select.value;
  select.innerHTML = milking.length
    ? milking.map((c) => `<option value="${esc(c.tag_number)}">${cowLabel(c)}</option>`).join('')
    : '<option value="">İnek yok</option>';
  if (milking.some((c) => c.tag_number === current)) select.value = current;
  document.getElementById('gateTest').disabled = !milking.length;
  renderHome();
}

function clearGateResult() { document.getElementById('gateResult').innerHTML = ''; }

async function testGate() {
  const tag = document.getElementById('gateTag').value;
  const box = document.getElementById('gateResult');
  if (!tag) return;
  box.innerHTML = '<p class="empty">Kontrol ediliyor…</p>';
  try {
    const r = await api.get('/api/milking-gate/' + encodeURIComponent(tag));
    const allowed = r.action === 'ALLOW_TANK';
    box.innerHTML = `
      <div class="rounded-lg p-3 border ${allowed ? 'bg-emerald-50 border-emerald-300 text-emerald-800' : 'bg-red-50 border-red-300 text-red-800'}">
        <div class="font-bold">${allowed ? '✅ Süt tanka gidebilir' : '⛔ Sütü ayır'}</div>
        <p class="text-sm mt-1">${esc(allowed ? 'Kayıtlı arınma veya ağız sütü dönemi yok.' : trText(r.reason))}</p>
        <code class="text-xs">${esc(tag)} → ${esc(r.action)}</code>
      </div>`;
  } catch (e) {
    box.innerHTML = `<div class="rounded-lg p-3 border bg-red-50 border-red-300 text-red-800 text-sm">
      <b>⛔ Sonuç alınamadı, sütü ayır.</b><br>${esc(e.message)}</div>`;
  }
}

// ---- İnek detayı bölümleri ----
function statusBanner(cow) {
  const banner = (cls, title, text) => `<div class="border rounded-xl p-4 ${cls}"><b>${title}</b><p class="text-sm mt-1">${text}</p></div>`;
  if (cow.is_calf) {
    return banner('bg-amber-50 border-amber-400 text-amber-900',
      '🍼 Bu hayvan buzağı dönemindedir; yetişkin planı kapalıdır, ayrı buzağı programı uygulanmalıdır',
      cow.age_days != null
        ? `Hayvan ${cow.age_days} günlük. Yetişkin yem, süt ve tohumlama bölümleri ${CONFIG.calfAgeDays}. günde açılır.`
        : 'Doğum tarihi girilmediği için seçilen duruma göre gösteriliyor. Yaşı otomatik izlemek için Düzenle bölümünden doğum tarihini girin.');
  }
  if (cow.gender !== 'male' && !cow.status) {
    return banner('bg-amber-50 border-amber-400 text-amber-900', '❓ Bu hayvanın durumu seçilmedi',
      'Yanlış rasyon verilmesin diye yem hesaplanmadı. Düzenle bölümünden Sağmal, Kuruda veya Düve seçin.');
  }
  if (cow.status === 'dry') {
    return banner('bg-indigo-50 border-indigo-300 text-indigo-900', '🌙 Bu inek kuruda, günlük süt girişi kapalı',
      'Doğum kaydedilince inek otomatik Sağmal olur. Yanlışsa Düzenle bölümünden durumunu değiştirin.');
  }
  return '';
}

// Süt arınması, kesim arınması ve ağız sütü dönemi ayrı satırlarda gösterilir
function withdrawalBanner(cow) {
  const milk = cow.gender === 'male' ? null : cow.withdrawal;
  const meat = cow.meat_withdrawal;
  const drug = (w) => `${esc(w.diagnosis)}${w.treatment ? ' · ' + esc(w.treatment) : ''}`;
  const lines = [
    milk && `<b>Süt ortak tanka verilmemeli:</b> ${trDate(milk.until)} günü dahil (${drug(milk)})`,
    meat && `<b>Hayvan kesime gönderilmemeli:</b> ${trDate(meat.until)} günü dahil (${drug(meat)})`,
    cow.colostrum && `<b>Ağız sütü dönemi, süt ortak tanka verilmemeli:</b> ${trDate(cow.colostrum.until)} günü dahil (doğum ${trDate(cow.colostrum.calving_date)})`,
  ].filter(Boolean);
  if (!lines.length) return '';
  return `
    <div class="bg-red-50 border border-red-300 rounded-xl p-4 text-red-800">
      <b>⛔ Arınma ve ağız sütü</b>
      ${lines.map((l) => `<p class="text-sm mt-1">${l}</p>`).join('')}
    </div>`;
}

function activitySection(records) {
  const measured = records.filter((r) => r.lying_hours != null || r.feeding_hours != null);
  const last = measured[measured.length - 1];
  const drank = records.filter((r) => r.drinking_minutes != null || r.drinking_visits != null);
  const water = drank[drank.length - 1];
  const tile = (label, value, unit, cls) => `
    <div class="${cls} rounded-lg p-3 text-center">
      <div class="text-xs">${label}</div><div class="text-lg font-bold">${value != null ? value + ' ' + unit : '—'}</div>
    </div>`;
  const behaviour = last ? `
    <div class="grid grid-cols-2 gap-3">
      ${tile('Yatma', last.lying_hours, 'saat', 'bg-indigo-50 text-indigo-700')}
      ${tile('Yemlikte', last.feeding_hours, 'saat', 'bg-amber-50 text-amber-800')}
    </div>
    <p class="text-xs text-slate-500 mt-2">Son ölçüm: ${trDate(last.record_date)}. Önceki günler Kayıtlar sekmesinde.</p>` : '';
  const drinking = water ? `
    <div class="flex items-center gap-2 mt-4 mb-2">
      <b class="text-sm">Su içme</b>
      <span class="tag tag-blue" title="Boyun sensörü (MPU6050) baş açısından su başında geçen süreyi tahmin eder. Litre ölçümü değildir.">Sensör Tahmini</span>
    </div>
    <div class="grid grid-cols-2 gap-3">
      ${tile('Su başında', water.drinking_minutes, 'dk', 'bg-sky-50 text-sky-800')}
      ${tile('Su başına gidiş', water.drinking_visits, 'kez', 'bg-sky-50 text-sky-800')}
    </div>
    <p class="text-xs text-slate-500 mt-2">Son ölçüm: ${trDate(water.record_date)}. Litre ölçümü değildir; hayvanın kendi önceki günleriyle karşılaştırılır.</p>` : '';
  return `
    <div class="card">
      <div class="card-head">${sectionTitle('sensor', 'Sensör: Yatma, Yemlik ve Su')}</div>
      ${behaviour || drinking ? behaviour + drinking : '<p class="empty">Henüz sensör verisi yok.</p>'}
    </div>`;
}

function reproductionSection(cow) {
  if (!isAdultFemale(cow)) return '';
  const p = cow.pregnancy;
  const summary = {
    gebe: () => `<b class="text-emerald-700">Gebe</b> · beklenen doğum ${trDate(p.expected_calving_date)} (${p.days_to_calving >= 0 ? p.days_to_calving + ' gün kaldı' : -p.days_to_calving + ' gün geçti'})`,
    bekliyor: () => `<b class="text-amber-800">Sonuç bekleniyor</b> · tohumlama ${trDate(p.insemination_date)}`,
    bos: () => '<b>Gebe değil</b>',
    kayit_yok: () => '<span class="text-slate-500">Tohumlama kaydı yok.</span>',
  }[p.status]();
  return `
    <div class="card">
      <div class="card-head">
        ${sectionTitle('health', 'Üreme ve Gebelik')}
        ${p.status === 'gebe' ? '' : `<button data-edit onclick="openInsemination(${cow.id})" class="link-btn">+ Tohumlama Ekle</button>`}
      </div>
      <p class="text-sm mb-3">${summary}</p>
      ${cow.reproduction.map((r) => reproductionRow(r)).join('')}
    </div>`;
}

function reproductionRow(r) {
  const action = (label, onclick) =>
    `<button data-edit onclick="${onclick}" class="link-btn">${label}</button>`;
  let state;
  let actions = '';
  if (r.actual_calving_date) {
    state = `Doğum yaptı (${trDate(r.actual_calving_date)})`;
  } else if (r.is_pregnant === 1) {
    state = 'Gebe';
    actions = action('Doğum yaptı', `openCalving(${r.id}, ${r.cow_id})`) + action('Gebe değil', `setPregnancy(${r.id}, 0)`);
  } else if (r.is_pregnant === 0) {
    state = 'Gebe değil';
    actions = action('Gebe olarak düzelt', `setPregnancy(${r.id}, 1)`);
  } else {
    state = 'Bekleniyor';
    actions = action('Gebe', `setPregnancy(${r.id}, 1)`) + action('Gebe değil', `setPregnancy(${r.id}, 0)`);
  }
  const sire = r.sire_id ? cowLabel({ tag_number: r.sire_tag, name: r.sire_animal_name }) : r.sire_name && esc(r.sire_name);
  return `
    <div class="border-t py-2 text-sm flex flex-wrap items-center justify-between gap-2">
      <span>${trDate(r.insemination_date)} · ${r.attempt_number}. tohumlama${sire ? ' · Boğa: ' + sire : ''} · <b>${state}</b></span>
      <span class="flex gap-3">${actions}</span>
    </div>`;
}

function vaccinationSection(cow) {
  const rows = cow.vaccinations.map((v) => `
    <div class="border-t py-2 text-sm flex flex-wrap items-center justify-between gap-2">
      <span><b>${esc(v.vaccine_name)}</b> · son: ${trDate(v.last_administered_date)} · sıradaki: ${trDate(v.next_due_date)}</span>
      <button data-edit onclick="openVaccineDone(${v.id})" class="link-btn">Yapıldı</button>
    </div>`).join('');
  return `
    <div class="card">
      <div class="card-head">
        ${sectionTitle('syringe', 'Aşılar')}
        <button data-edit onclick="openVaccination(${cow.id})" class="link-btn">+ Aşı Ekle</button>
      </div>
      ${rows || '<p class="empty">Aşı kaydı yok.</p>'}
    </div>`;
}

// ---- Formlar ----
// Kaydeder, pencereyi kapatır, dashboard'u ve açık inek detayını yeniler
async function saveAndRefresh(method, url, body) {
  if (!validateForm()) return;
  try {
    await sendWithConfirm(method, url, body);
    closeModal();
    toast('Kaydedildi');
    await refreshAll();
  } catch (e) { showFormError(e.message); }
}

async function refreshAll() {
  await Promise.all([loadDashboard(), selectedCowId ? loadCow(selectedCowId) : loadCows()]);
}

function openInsemination(cowId) {
  const females = HERD.filter(isAdultFemale);
  if (!females.length) return alert('Tohumlama eklenebilecek yetişkin dişi hayvan kaydı yok.');
  showModal('Tohumlama Ekle', `
    ${selectField('İnek *', 'cow_id', females.map((c) => [c.id, cowLabel(c)]))}
    ${pastDateField('Tohumlama Tarihi *', 'insemination_date', true, today())}
    ${parentField('sire', 'Boğa veya sperma kodu')}
    <p class="text-xs text-slate-500 -mt-2 mb-3">Boğa ineğin babası, dedesi, yavrusu veya kardeşiyse akrabalı yetiştirme uyarısı çıkar.</p>
    ${field('Kaçıncı tohumlama (boşsa otomatik)', 'attempt_number', 'number', false, '', 'min="1"')}
    ${selectField('Gebelik Durumu', 'is_pregnant', [['', 'Sonuç bekleniyor'], ['1', 'Gebe'], ['0', 'Gebe değil']])}
    <p class="text-xs text-slate-500 mb-2">Beklenen doğum tarihi ırkın ortalama gebelik süresine göre hesaplanır (ör. Holstein 279, Simental ve Esmer 287 gün).</p>
    ${btn('Kaydet', 'saveInsemination')}
  `);
  if (cowId) document.getElementById('f_cow_id').value = cowId;
  document.getElementById('saveInsemination').onclick = () =>
    saveAndRefresh('POST', '/api/reproduction', {
      ...formData(['cow_id', 'insemination_date', 'attempt_number', 'is_pregnant']),
      ...parentData('sire'),
    });
}

function setPregnancy(id, value) {
  return saveAndRefresh('PUT', `/api/reproduction/${id}/result`, { is_pregnant: value });
}

function openVaccination(cowId) {
  showModal('Aşı Ekle', `
    ${field('Aşı Adı *', 'vaccine_name', 'text', true)}
    ${pastDateField('Son Yapıldığı Tarih', 'last_administered_date', false)}
    ${field('Sonraki Aşı Tarihi', 'next_due_date', 'date')}
    <p class="text-xs text-slate-500 mb-2">Sonraki tarihe 5 gün kala uyarı çıkar. Bu tarih boşsa uyarı verilmez.</p>
    ${btn('Kaydet', 'saveVaccine')}
  `);
  document.getElementById('saveVaccine').onclick = () =>
    saveAndRefresh('POST', '/api/vaccinations', {
      cow_id: cowId,
      ...formData(['vaccine_name', 'last_administered_date', 'next_due_date']),
    });
}

function openVaccineDone(id) {
  showModal('Aşı Yapıldı', `
    ${pastDateField('Yapıldığı Tarih *', 'last_administered_date', true, today())}
    ${field('Sonraki Aşı Tarihi', 'next_due_date', 'date')}
    <p class="text-xs text-slate-500 mb-2">Sonraki tarihi boş bırakırsanız bu aşı için yeni uyarı çıkmaz.</p>
    ${btn('Kaydet', 'saveVaccineDone')}
  `);
  document.getElementById('saveVaccineDone').onclick = () =>
    saveAndRefresh('PUT', `/api/vaccinations/${id}/administered`, formData(['last_administered_date', 'next_due_date']));
}
