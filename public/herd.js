// Sürü yönetimi arayüzü: görevler, üreme, sağım kapısı, aşı ve aktivite bölümleri.
// app.js'ten önce yüklenir; api, esc, field, showModal vb. yardımcılar app.js'te tanımlıdır.

let HERD = []; // son yüklenen inek listesi (formlardaki seçim kutuları için)

const cowLabel = (c) => esc(c.tag_number) + (c.name ? ' · ' + esc(c.name) : '');

// ---- Dashboard ----
async function loadDashboard() {
  await Promise.all([
    loadPanel('tasksBox', '/api/tasks', tasksHtml),
    loadPanel('reproStats', '/api/reproduction/stats', reproStatsHtml),
    checkNotifications(),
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

// Görev türü → simge, kenar rengi ve kalan gün metninde kullanılan ad ("Aşı bugün", "Aşıya 3 gün")
const TASK_STYLES = {
  yaklasan_asi: ['💉', 'border-sky-400', 'Aşı', 'Aşıya'],
  kuruya_cekilme: ['🌙', 'border-amber-400', 'Doğum', 'Doğuma'],
  dogum_oncesi_asi: ['🍼', 'border-violet-400', 'Doğum', 'Doğuma'],
  dogum: ['🐄', 'border-rose-400', 'Doğum', 'Doğuma'],
  kilo_kontrolu: ['⚖️', 'border-emerald-400', 'Tartım', 'Tartıma'],
};

function tasksHtml(tasks) {
  if (!tasks.length) return '<p class="text-slate-400 text-sm">Yaklaşan görev yok.</p>';
  return tasks.map((t) => {
    const [icon, border] = TASK_STYLES[t.type];
    const late = t.days_left < 0;
    return `
      <button onclick="selectCow(${t.cow_id})" class="block w-full text-left border-l-4 ${border} bg-slate-50 hover:bg-slate-100 rounded-r-lg px-3 py-2 mb-2">
        <span class="flex items-center justify-between gap-2 text-sm">
          <b>${icon} ${esc(t.title)} — ${cowLabel(t)}</b>
          <span class="text-xs font-semibold whitespace-nowrap ${late ? 'text-red-600' : 'text-slate-600'}">${daysText(t)}</span>
        </span>
        <span class="block text-sm text-slate-600">${esc(t.message)} <span class="text-slate-400">(${t.due_date})</span></span>
      </button>`;
  }).join('');
}

function daysText(t) {
  const [, , noun, toNoun] = TASK_STYLES[t.type];
  if (t.days_left === 0) return `${noun} bugün`;
  if (t.days_left === 1) return `${noun} yarın`;
  if (t.days_left < 0) return `${noun} ${-t.days_left} gün gecikti`;
  return `${toNoun} ${t.days_left} gün`;
}

function reproStatsHtml(s) {
  if (!s.total_inseminations) return '<p class="text-slate-400 text-sm">Henüz tohumlama kaydı yok.</p>';
  return `
    <div class="text-4xl font-bold text-emerald-700">%${s.pregnancy_rate}</div>
    <p class="text-sm text-slate-600 mt-1">${s.total_inseminations} tohumlamanın ${s.pregnant} tanesi gebelikle sonuçlandı.</p>
    ${s.pending ? `<p class="text-xs text-amber-700 mt-1">${s.pending} tohumlamanın sonucu bekleniyor (toplama dahil).</p>` : ''}`;
}

// ---- Sağım kapısı testi ----
// loadCows() her çalıştığında çağrılır; seçili küpe korunur
function updateHerd(cows) {
  HERD = cows;
  const milking = cows.filter(showsMilk); // erkekler ve buzağılar sağıma girmez
  const select = document.getElementById('gateTag');
  const current = select.value;
  select.innerHTML = milking.length
    ? milking.map((c) => `<option value="${esc(c.tag_number)}">${cowLabel(c)}</option>`).join('')
    : '<option value="">İnek yok</option>';
  if (milking.some((c) => c.tag_number === current)) select.value = current;
  document.getElementById('gateTest').disabled = !milking.length;
}

function clearGateResult() { document.getElementById('gateResult').innerHTML = ''; }

async function testGate() {
  const tag = document.getElementById('gateTag').value;
  const box = document.getElementById('gateResult');
  if (!tag) return;
  box.innerHTML = '<p class="text-slate-400 text-sm">Kontrol ediliyor…</p>';
  try {
    const r = await api.get('/api/milking-gate/' + encodeURIComponent(tag));
    const allowed = r.action === 'ALLOW_TANK';
    box.innerHTML = `
      <div class="rounded-lg p-3 border ${allowed ? 'bg-emerald-50 border-emerald-300 text-emerald-800' : 'bg-red-50 border-red-300 text-red-800'}">
        <div class="font-bold">${allowed ? '✅ Süt tanka gidebilir' : '⛔ Sütü ayır'}</div>
        <p class="text-sm mt-1">${esc(allowed ? 'Kayıtlı aktif arınma süresi yok.' : r.reason)}</p>
        <code class="text-xs opacity-70">${esc(tag)} → ${esc(r.action)}</code>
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
        : 'Doğum tarihi girilmediği için seçilen duruma göre gösteriliyor. Yaşı otomatik izlemek için ✏️ Düzenle bölümünden doğum tarihini girin.');
  }
  if (cow.status === 'dry') {
    return banner('bg-indigo-50 border-indigo-300 text-indigo-900', '🌙 Bu inek kuruda, günlük süt girişi kapalı',
      'Doğum kaydedilince inek otomatik Sağmal olur. Yanlışsa ✏️ Düzenle bölümünden durumunu değiştirin.');
  }
  return '';
}

function withdrawalBanner(w, isMale) {
  if (!w) return '';
  return `
    <div class="bg-red-50 border border-red-300 rounded-xl p-4 text-red-800">
      <b>⛔ Antibiyotik karantinası: ${isMale ? 'hayvan kesime gönderilmemeli' : 'süt ortak tanka verilmemeli'}</b>
      <p class="text-sm mt-1">${esc(w.diagnosis)}${w.treatment ? ' · ' + esc(w.treatment) : ''}. Arınma <b>${w.until}</b> günü dahil sürüyor.</p>
    </div>`;
}

function activitySection(records) {
  const measured = records.filter((r) => r.lying_hours != null || r.feeding_hours != null);
  const last = measured[measured.length - 1];
  const tile = (label, value, cls) => `
    <div class="${cls} rounded-lg p-3 text-center">
      <div class="text-xs">${label}</div><div class="text-lg font-bold">${value != null ? value + ' saat' : '—'}</div>
    </div>`;
  return `
    <div class="bg-white rounded-xl p-5">
      <h3 class="font-semibold mb-3">📡 Yatma ve Yemlik Süresi</h3>
      ${last ? `
        <div class="grid grid-cols-2 gap-3">
          ${tile('Yatma', last.lying_hours, 'bg-indigo-50 text-indigo-700')}
          ${tile('Yemlikte', last.feeding_hours, 'bg-amber-50 text-amber-700')}
        </div>
        <p class="text-xs text-slate-500 mt-2">Son ölçüm: ${last.record_date}. Önceki günler aşağıdaki Günlük Kayıtlar tablosunda.</p>`
      : '<p class="text-slate-400 text-sm">Henüz sensör verisi yok.</p>'}
    </div>`;
}

function reproductionSection(cow) {
  if (!showsMilk(cow)) return '';
  const p = cow.pregnancy;
  const summary = {
    gebe: () => `<b class="text-emerald-700">Gebe</b> · beklenen doğum ${p.expected_calving_date} (${p.days_to_calving >= 0 ? p.days_to_calving + ' gün kaldı' : -p.days_to_calving + ' gün geçti'})`,
    bekliyor: () => `<b class="text-amber-700">Sonuç bekleniyor</b> · tohumlama ${p.insemination_date}`,
    bos: () => '<b>Gebe değil</b>',
    kayit_yok: () => '<span class="text-slate-400">Tohumlama kaydı yok.</span>',
  }[p.status]();
  return `
    <div class="bg-white rounded-xl p-5">
      <div class="flex items-center justify-between mb-3">
        <h3 class="font-semibold">🐮 Üreme ve Gebelik</h3>
        ${p.status === 'gebe' ? '' : `<button onclick="openInsemination(${cow.id})" class="text-emerald-700 text-sm hover:underline">+ Tohumlama Ekle</button>`}
      </div>
      <p class="text-sm mb-3">${summary}</p>
      ${cow.reproduction.map((r) => reproductionRow(r)).join('')}
    </div>`;
}

function reproductionRow(r) {
  const action = (label, onclick) =>
    `<button onclick="${onclick}" class="text-emerald-700 hover:underline">${label}</button>`;
  let state;
  let actions = '';
  if (r.actual_calving_date) {
    state = `Doğum yaptı (${r.actual_calving_date})`;
  } else if (r.is_pregnant === 1) {
    state = 'Gebe';
    actions = action('Doğum yaptı', `openCalving(${r.id})`) + action('Gebe değil', `setPregnancy(${r.id}, 0)`);
  } else if (r.is_pregnant === 0) {
    state = 'Gebe değil';
    actions = action('Gebe olarak düzelt', `setPregnancy(${r.id}, 1)`);
  } else {
    state = 'Bekleniyor';
    actions = action('Gebe', `setPregnancy(${r.id}, 1)`) + action('Gebe değil', `setPregnancy(${r.id}, 0)`);
  }
  return `
    <div class="border-t py-2 text-sm flex flex-wrap items-center justify-between gap-2">
      <span>${r.insemination_date} · ${r.attempt_number}. tohumlama · <b>${state}</b></span>
      <span class="flex gap-3">${actions}</span>
    </div>`;
}

function vaccinationSection(cow) {
  const rows = cow.vaccinations.map((v) => `
    <div class="border-t py-2 text-sm flex flex-wrap items-center justify-between gap-2">
      <span><b>${esc(v.vaccine_name)}</b> · son: ${v.last_administered_date || '—'} · sıradaki: ${v.next_due_date || '—'}</span>
      <button onclick="openVaccineDone(${v.id})" class="text-emerald-700 hover:underline">Yapıldı</button>
    </div>`).join('');
  return `
    <div class="bg-white rounded-xl p-5">
      <div class="flex items-center justify-between mb-3">
        <h3 class="font-semibold">💉 Aşılar</h3>
        <button onclick="openVaccination(${cow.id})" class="text-emerald-700 text-sm hover:underline">+ Aşı Ekle</button>
      </div>
      ${rows || '<p class="text-slate-400 text-sm">Aşı kaydı yok.</p>'}
    </div>`;
}

// ---- Formlar ----
// Kaydeder, pencereyi kapatır, dashboard'u ve açık inek detayını yeniler
async function saveAndRefresh(method, url, body) {
  if (!validateForm()) return;
  try {
    await sendWithConfirm(method, url, body);
    closeModal();
    await refreshAll();
  } catch (e) { showFormError(e.message); }
}

async function refreshAll() {
  await Promise.all([loadDashboard(), selectedCowId ? selectCow(selectedCowId) : loadCows()]);
}

function openInsemination(cowId) {
  const females = HERD.filter(showsMilk);
  if (!females.length) return alert('Tohumlama eklenebilecek yetişkin dişi hayvan kaydı yok.');
  showModal('Tohumlama Ekle', `
    ${selectField('İnek *', 'cow_id', females.map((c) => [c.id, cowLabel(c)]))}
    ${pastDateField('Tohumlama Tarihi *', 'insemination_date', true, today())}
    ${field('Kaçıncı tohumlama (boşsa otomatik)', 'attempt_number', 'number', false, '', 'min="1"')}
    ${selectField('Gebelik Durumu', 'is_pregnant', [['', 'Sonuç bekleniyor'], ['1', 'Gebe'], ['0', 'Gebe değil']])}
    <p class="text-xs text-slate-500 mb-2">Beklenen doğum tarihi tohumlamadan 280 gün sonrası olarak hesaplanır.</p>
    ${btn('Kaydet', 'saveInsemination')}
  `);
  if (cowId) document.getElementById('f_cow_id').value = cowId;
  document.getElementById('saveInsemination').onclick = () =>
    saveAndRefresh('POST', '/api/reproduction', formData(['cow_id', 'insemination_date', 'attempt_number', 'is_pregnant']));
}

function setPregnancy(id, value) {
  return saveAndRefresh('PUT', `/api/reproduction/${id}/result`, { is_pregnant: value });
}

function openCalving(id) {
  showModal('Doğum Kaydı', `
    ${pastDateField('Doğum Tarihi *', 'actual_calving_date', true, today())}
    <p class="text-xs text-slate-500 mb-2">Son 60 gündeki doğumlarda inek otomatik Sağmal durumuna geçer.</p>
    ${btn('Kaydet', 'saveCalving')}
  `);
  document.getElementById('saveCalving').onclick = () =>
    saveAndRefresh('PUT', `/api/reproduction/${id}/calving`, formData(['actual_calving_date']));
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
