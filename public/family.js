// Soy ağacı (anne, baba, büyükanne/büyükbaba, yavrular) ve sürüden ayrılma arayüzü.
// Yardımcılar (api, esc, field, showModal, saveAndRefresh vb.) app.js ve herd.js'te tanımlıdır.

const EXIT_STYLES = {
  sold: ['tag-blue', 'Satıldı'],
  dead: ['', 'Öldü'],
  slaughtered: ['tag-red', 'Kesildi'],
};

// Ayrılan hayvanda ayrılma nedeni, sürüdekinde dönemi gösterilir
function herdTag(a) {
  if (!a.exit_type) return statusTag(a);
  const [cls, label] = EXIT_STYLES[a.exit_type];
  return `<span class="tag ${cls}">${label}</span>`;
}

// ---- Anne / baba / boğa seçimi ----
// Sistemdeki hayvanlardan seçilir; listede yoksa adı yazılır
const OTHER_PARENT = 'other';
const PARENT_MIN_AGE_DAYS = 365;

/** key: mother | father | sire. current: kayıtlı seçim ({ mother_id, mother_name } gibi) */
function parentField(key, label, current = {}, selfId = null) {
  const gender = key === 'mother' ? 'female' : 'male';
  const selectedId = current[key + '_id'];
  const candidates = ANIMALS.filter((a) => a.id === selectedId || (a.id !== selfId && a.gender === gender
    && (key === 'sire' ? !a.is_calf : a.age_days == null ? !a.is_calf : a.age_days >= PARENT_MIN_AGE_DAYS)));
  const option = (a) => `<option value="${a.id}" ${a.id === selectedId ? 'selected' : ''}>${cowLabel(a)}${a.exit_type ? ' (' + EXIT_STYLES[a.exit_type][1] + ')' : ''}</option>`;
  const name = current[key + '_name'];
  return `
    <label class="block mb-3"><span class="text-sm text-slate-600">${label}</span>
      <select id="f_${key}_id" onchange="toggleParentName('${key}')" class="input mt-1">
        <option value="">— Bilinmiyor —</option>
        ${candidates.map(option).join('')}
        <option value="${OTHER_PARENT}" ${name ? 'selected' : ''}>Listede yok, adını yazacağım</option>
      </select></label>
    <div id="${key}NameBox" ${name ? '' : 'hidden'}>
      ${field(key === 'mother' ? 'Annenin küpe numarası *' : 'Boğanın küpesi veya sperma kodu (ör. BOĞA-TR01) *', key + '_name', 'text', true, name ? esc(name) : '', 'maxlength="100"')}
    </div>`;
}

function toggleParentName(key) {
  document.getElementById(key + 'NameBox').hidden = document.getElementById(`f_${key}_id`).value !== OTHER_PARENT;
}

function parentData(...keys) {
  const body = {};
  for (const key of keys) {
    const id = document.getElementById(`f_${key}_id`).value;
    body[key + '_id'] = id === OTHER_PARENT ? '' : id;
    body[key + '_name'] = id === OTHER_PARENT ? document.getElementById(`f_${key}_name`).value : '';
  }
  return body;
}

// ---- Soy ağacı görünümü ----
const parentText = (p) => (!p ? 'bilinmiyor' : p.external ? esc(p.name) : cowLabel(p));

// open: hayvana tıklanınca çağrılacak fonksiyonun adı
function familyCard(role, a, open) {
  const title = `<span class="block text-xs text-slate-600">${role}</span>`;
  if (!a) return `<div class="border border-dashed border-slate-300 rounded-lg p-2 text-sm">${title}<span class="text-slate-500">Bilinmiyor</span></div>`;
  if (a.external) {
    return `<div class="border border-slate-200 rounded-lg p-2 text-sm break-words">${title}<b>${esc(a.name)}</b><span class="block text-xs text-slate-500">${['Anne', 'Anneanne', 'Babaanne'].includes(role) ? 'Küpe' : 'Kod'} · sistemde kayıtlı değil</span></div>`;
  }
  return `
    <button onclick="${open}(${a.id})" class="block w-full text-left border rounded-lg p-2 text-sm break-words hover:shadow ${a.gender === 'male' ? 'border-sky-300 bg-sky-50' : 'border-pink-300 bg-pink-50'}">
      ${title}<b>${cowLabel(a)}</b>
      <span class="block text-xs text-slate-600">${trDate(a.birth_date, 'Doğum tarihi yok')}${a.breed_purity ? ' · ' + esc(a.breed_purity) : ''}</span>
      ${a.exit_type ? herdTag(a) : ''}
    </button>`;
}

function familyBranch(role, parent, grandmother, grandfather, open) {
  const known = parent && !parent.external;
  return `
    <div class="border-l-4 ${role === 'Anne' ? 'border-pink-300' : 'border-sky-300'} pl-3">
      ${familyCard(role, parent, open)}
      ${known ? `<div class="grid grid-cols-2 gap-2 mt-2 pl-3 border-l-2 border-slate-200">
        ${familyCard(grandmother, parent.mother, open)}${familyCard(grandfather, parent.father, open)}
      </div>` : ''}
    </div>`;
}

// Pedigri özeti: ırk saflığı ve annenin ortalama süt verimi
function pedigreeFacts(animal, milk) {
  const facts = [];
  if (animal.breed_purity) facts.push(`Irk saflığı: <b>${esc(animal.breed_purity)}</b>`);
  if (milk) {
    facts.push(milk.average_liters == null
      ? 'Annenin süt kaydı yok'
      : `Annesinin ortalama sütü: <b>${String(milk.average_liters).replace('.', ',')} L/gün</b> (${milk.records} günlük kayıt)`);
  }
  return facts.length ? `<p class="text-sm text-slate-700 mb-3">${facts.join(' · ')}</p>` : '';
}

function familyHtml(family, open) {
  const { animal, offspring, counts, calvings } = family;
  const isFemale = animal.gender === 'female';
  const missing = calvings.filter((c) => !c.calves);
  const rows = offspring.map((c) => `
    <button onclick="${open}(${c.id})" class="block w-full text-left border-t py-2 text-sm hover:bg-slate-50">
      <span class="flex flex-wrap items-center gap-2"><b>${cowLabel(c)}</b> ${genderTag(c.gender)} ${herdTag(c)}</span>
      <span class="block text-xs text-slate-600 mt-0.5">Doğum: ${trDate(c.birth_date, 'bilinmiyor')} · ${isFemale ? 'Baba' : 'Anne'}: ${parentText(c.other_parent)}${c.offspring_count ? ` · ${c.offspring_count} yavrusu var` : ''}</span>
    </button>`).join('');
  return `
    <h4 class="text-sm font-semibold mb-2">Pedigri: anne, baba ve bir üst kuşak</h4>
    ${pedigreeFacts(animal, family.mother_milk)}
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-5">
      ${familyBranch('Anne', animal.mother, 'Anneanne', 'Dede', open)}
      ${familyBranch('Baba', animal.father, 'Babaanne', 'Dede', open)}
    </div>
    <div class="flex items-center justify-between gap-2 mb-1">
      <h4 class="text-sm font-semibold">Yavruları: ${counts.total}</h4>
      ${animal.gender ? `<button onclick="openAddOffspring(${animal.id})" class="link-btn">+ Yavru Ekle</button>` : ''}
    </div>
    ${counts.total
      ? `<p class="text-sm text-slate-600 mb-2">${counts.female} dişi, ${counts.male} erkek · ${counts.in_herd} sürüde, ${counts.left} ayrıldı</p>
         <div class="max-h-96 overflow-y-auto">${rows}</div>`
      : '<p class="empty">Kayıtlı yavrusu yok.</p>'}
    ${missing.map((c) => `
      <div class="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2 text-sm mt-2 flex flex-wrap items-center justify-between gap-2">
        <span><b>${trDate(c.date)}</b> doğumuna bağlı yavru yok (Baba: ${parentText(c.sire)}).</span>
        <button onclick="openAddOffspring(${animal.id}, ${c.id})" class="font-semibold hover:underline">+ Yavru Ekle</button>
      </div>`).join('')}`;
}

async function renderFamily(boxId, id, open) {
  const box = document.getElementById(boxId);
  box.dataset.animal = id;
  try {
    const family = await api.get('/api/pedigree/' + id);
    // Bu arada başka hayvan seçildiyse eski yanıt gösterilmez
    if (box.dataset.animal === String(id)) box.innerHTML = familyHtml(family, open);
  } catch (e) {
    box.innerHTML = `<p class="text-red-600 text-sm">Yüklenemedi: ${esc(e.message)}</p>`;
  }
}

const familySection = () => `
  <div class="card">
    <div class="card-head">${sectionTitle('tree', 'Pedigri ve Soy Ağacı')}</div>
    <div id="familyBox"><p class="empty">Yükleniyor…</p></div>
  </div>`;

// Üstteki "Soy Ağacı" düğmesi: ayrılanlar dahil bütün hayvanlar
function openFamilyTree() {
  if (!ANIMALS.length) return alert('Önce hayvan ekleyin.');
  const group = (label, list) => (list.length
    ? `<optgroup label="${label}">${list.map((a) => `<option value="${a.id}">${cowLabel(a)}</option>`).join('')}</optgroup>` : '');
  showModal('Soy Ağacı', `
    <div class="flex flex-wrap items-end gap-3 mb-4">
      <label class="flex-1 min-w-0"><span class="text-sm text-slate-600">Hayvan</span>
        <select id="treeAnimal" onchange="showInTree(this.value)" class="input mt-1">
          ${group('Sürüde', HERD)}${group('Ayrılanlar', ANIMALS.filter((a) => a.exit_type))}
        </select></label>
      <button onclick="openFromTree()" class="btn">Sayfasını aç</button>
    </div>
    <div id="treeBox"></div>
  `, true);
  showInTree(selectedCowId || (HERD[0] || ANIMALS[0]).id);
}

function showInTree(id) {
  document.getElementById('treeAnimal').value = id;
  return renderFamily('treeBox', id, 'showInTree');
}

function openFromTree() {
  const id = Number(document.getElementById('treeAnimal').value);
  closeModal();
  selectCow(id);
}

// Yavru formu anne/baba dolu açılır; doğum kaydı seçildiyse tarih ve baba da gelir
async function openAddOffspring(parentId, calvingId) {
  const { animal, calvings } = await api.get('/api/pedigree/' + parentId);
  const preset = { breed: animal.breed };
  if (animal.gender === 'male') preset.father_id = animal.id;
  else {
    preset.mother_id = animal.id;
    const calving = calvings.find((c) => c.id === calvingId);
    if (calving) {
      preset.birth_date = calving.date;
      if (calving.sire) Object.assign(preset, calving.sire.external ? { father_name: calving.sire.name } : { father_id: calving.sire.id });
    }
  }
  return openCowForm(null, preset);
}

// ---- Doğum kaydı ----
const MAX_CALF_ROWS = 4;

// recordId: gebelik kaydı (yoksa null; doğum yalnızca ineğe işlenir, ör. tohumlaması girilmemiş kurudaki inek)
async function openCalving(recordId, motherId) {
  if (!OPTIONS) OPTIONS = await api.get('/api/cows/options');
  const mother = await api.get('/api/cows/' + motherId);
  const record = (recordId && mother.reproduction.find((r) => r.id === recordId)) || {};
  const calfFields = (i) => `
    <fieldset class="calf-row border border-slate-200 rounded-lg p-3 mb-3" ${i ? 'hidden' : ''}>
      <legend class="text-sm font-semibold px-1">${i + 1}. buzağı</legend>
      ${field('Küpe No *', `calf${i}_tag_number`, 'text', true)}
      ${selectField('Cinsiyet *', `calf${i}_gender`, [['', '— Seçiniz —'], ...OPTIONS.genders.map((g) => [g.value, g.label])])}
      ${field('İsim', `calf${i}_name`)}
      ${field('Doğum kilosu (kg)', `calf${i}_current_weight`, 'number', false, '', 'min="1" max="2000"')}
    </fieldset>`;
  showModal(recordId ? 'Doğum Kaydı' : 'Doğum Gerçekleşti', `
    ${pastDateField('Doğum Tarihi *', 'actual_calving_date', true, today())}
    ${parentField('sire', 'Babası (boğa veya sperma)', record)}
    ${selectField('Şimdi eklenecek canlı buzağı', 'calf_count', Array.from({ length: MAX_CALF_ROWS + 1 }, (_, n) => [n, n || 'Ekleme']))}
    <p id="calfHelp" class="text-xs text-slate-500 -mt-2 mb-3"></p>
    <div id="calfRows">
      <div id="calfBreedBox">${selectField('Buzağının ırkı', 'calf_breed', [['', '— Seçiniz —'],
        ...OPTIONS.breedGroups.flatMap((g) => g.breeds.map((b) => [esc(b.name), esc(b.name)]))])}</div>
      ${Array.from({ length: MAX_CALF_ROWS }, (_, i) => calfFields(i)).join('')}
    </div>
    <p class="text-xs text-slate-500 mb-2">Laktasyon sayısı 1 artar ve sağım günü bu tarihten sayılır. Son 60 gündeki doğumlarda inek otomatik Sağmal durumuna geçer; ağız sütü dönemi boyunca süt tanka verilmez.</p>
    ${btn('Kaydet', 'saveCalving')}
  `);
  const count = document.getElementById('f_calf_count');
  const breed = document.getElementById('f_calf_breed');
  const sire = document.getElementById('f_sire_id');
  const showRows = () => {
    const n = Number(count.value);
    document.querySelectorAll('.calf-row').forEach((row, i) => { row.hidden = i >= n; });
    document.getElementById('calfBreedBox').hidden = !n;
    document.getElementById('calfHelp').textContent = n
      ? 'Annesi bu inek, babası yukarıda seçilen boğa olarak kaydedilir.'
      : 'Yavru ölü doğduysa veya henüz küpesi yoksa bunu seçin. Yavruyu sonra Soy Ağacı bölümünden ekleyebilirsiniz.';
  };
  // Baba başka ırktansa buzağı melezdir; ırkı otomatik seçilmez
  const suggestBreed = () => {
    const bull = ANIMALS.find((a) => String(a.id) === sire.value);
    breed.value = bull && bull.breed !== mother.breed ? '' : mother.breed || '';
  };
  count.value = 1;
  count.onchange = showRows;
  sire.addEventListener('change', suggestBreed);
  showRows();
  suggestBreed();
  document.getElementById('saveCalving').onclick = () => {
    const keys = ['tag_number', 'gender', 'name', 'current_weight'];
    const calves = Array.from({ length: Number(count.value) }, (_, i) => ({
      breed: breed.value,
      ...Object.fromEntries(keys.map((k) => [k, document.getElementById(`f_calf${i}_${k}`).value])),
    }));
    const date = document.getElementById('f_actual_calving_date').value;
    if (recordId) saveAndRefresh('PUT', `/api/reproduction/${recordId}/calving`, { actual_calving_date: date, ...parentData('sire'), calves });
    else saveAndRefresh('POST', `/api/cows/${motherId}/calving`, { calving_date: date, ...parentData('sire'), calves });
  };
}

// ---- Sürüden ayrılma ----
function exitBanner(cow) {
  if (!cow.exit_type) return '';
  return `
    <div class="bg-slate-50 border border-slate-300 rounded-xl p-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span>${herdTag(cow)} <b>${trDate(cow.exit_date)}</b> tarihinde sürüden ayrıldı</span>
        <button onclick="undoExit(${cow.id})" class="link-btn">↩ Sürüye geri al</button>
      </div>
      ${cow.exit_note ? `<p class="text-sm mt-2 break-words">${esc(cow.exit_note)}</p>` : ''}
      <p class="text-sm text-slate-600 mt-1">Bütün kayıtları saklanıyor. Görevlerde, yem planında ve sağımda yer almaz.</p>
    </div>`;
}

async function openExit(cowId) {
  if (!OPTIONS) OPTIONS = await api.get('/api/cows/options');
  const cow = ANIMALS.find((a) => a.id === cowId);
  showModal('Sürüden Çıkar', `
    <p class="text-sm mb-3"><b>${cowLabel(cow)}</b> “Ayrılanlar” listesine taşınır. <b>Kayıtları silinmez.</b></p>
    ${selectField('Neden *', 'exit_type', [['', '— Seçiniz —'], ...OPTIONS.exitTypes.map((t) => [t.value, t.label])])}
    ${pastDateField('Tarih *', 'exit_date', true, today())}
    ${field('Not (ör. alıcı, fiyat, ölüm nedeni)', 'exit_note')}
    <p id="meatNote" hidden class="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2 text-sm mb-2">
      İlaç kullanıldıysa kesim (et) arınmasının bittiğini kontrol edin. Kayıtlı arınma sürüyorsa onay istenir.
    </p>
    ${btn('Sürüden Çıkar', 'saveExit')}
  `);
  const type = document.getElementById('f_exit_type');
  type.onchange = () => { document.getElementById('meatNote').hidden = !['sold', 'slaughtered'].includes(type.value); };
  document.getElementById('saveExit').onclick = () => {
    clearGateResult();
    return saveAndRefresh('PUT', `/api/cows/${cowId}/exit`, formData(['exit_type', 'exit_date', 'exit_note']));
  };
}

function undoExit(cowId) {
  if (confirm('Hayvan sürüye geri alınsın mı? Ayrılma nedeni, tarihi ve notu silinir.')) {
    clearGateResult();
    saveAndRefresh('DELETE', `/api/cows/${cowId}/exit`);
  }
}
