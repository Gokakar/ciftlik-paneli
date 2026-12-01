// Kilo kontrolü arayüzü: inek detayındaki bölüm, plan ve tartım formları.
// Yardımcılar (api, field, showModal, saveAndRefresh vb.) app.js ve herd.js'te tanımlıdır.

let weightCow = null; // detayda açık olan ineğin planı (formları doldurmak için)

function weightSection(cow) {
  weightCow = cow;
  const plan = cow.weight_plan;
  const repeat = plan && plan.interval_days ? `${plan.interval_days} günde bir` : 'tek seferlik';
  const late = plan && plan.next_date < today();
  const history = cow.weight_history.map((w, i) => {
    const prev = cow.weight_history[i + 1];
    const diff = prev ? Math.round((w.weight_kg - prev.weight_kg) * 10) / 10 : null;
    const diffText = diff ? `<span class="text-xs text-slate-500">(${diff > 0 ? '+' : ''}${diff} kg)</span>` : '';
    return `<div class="border-t py-1.5 text-sm flex justify-between"><span>${trDate(w.weighed_date)}</span><span><b>${w.weight_kg} kg</b> ${diffText}</span></div>`;
  }).join('');
  return `
    <div class="card">
      <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
        ${sectionTitle('scale', 'Kilo Kontrolü')}
        <span data-edit class="flex flex-wrap gap-3 text-sm font-semibold text-emerald-800">
          <button onclick="openWeighing()" class="hover:underline">+ Kilo Gir</button>
          <button onclick="openWeightPlan(${cow.id})" class="hover:underline">${plan ? 'Planı Değiştir' : 'Plan Yap'}</button>
          ${plan ? `<button onclick="deleteWeightPlan(${cow.id})" class="text-red-600 hover:underline">Planı Sil</button>` : ''}
        </span>
      </div>
      <p data-edit class="text-sm mb-3">${plan
        ? `Sıradaki kontrol: <b class="${late ? 'text-red-600' : ''}">${trDate(plan.next_date)}${late ? ' (gecikti)' : ''}</b> · ${repeat}`
        : '<span class="text-slate-500">Planlanmış kilo kontrolü yok.</span>'}</p>
      ${history ? `<div class="max-h-60 overflow-y-auto">${history}</div>` : '<p class="empty">Henüz tartım kaydı yok.</p>'}
    </div>`;
}

// cowId verilmezse (dashboard'dan açılınca) tüm sürü seçili gelir
function openWeightPlan(cowId) {
  if (!HERD.length) return alert('Önce inek ekleyin.');
  const plan = cowId && weightCow && weightCow.id === cowId ? weightCow.weight_plan : null;
  showModal('Kilo Kontrol Planı', `
    ${selectField('Kimin için *', 'cow_id', [['all', 'Tüm sürü'], ...HERD.map((c) => [c.id, cowLabel(c)])])}
    <p id="planAllNote" class="text-xs text-amber-800 mb-3">Tüm hayvanların mevcut kilo planı bu tarihle değiştirilir.</p>
    ${field('Kontrol Tarihi *', 'next_date', 'date', true, plan ? plan.next_date : '', `min="${today()}"`)}
    ${field('Kaç günde bir tekrarlansın? (boşsa tek seferlik)', 'interval_days', 'number', false, (plan && plan.interval_days) || '', 'min="1" max="730"')}
    <p class="text-xs text-slate-500 mb-2">5 gün kala, 1 gün kala ve o gün bildirim verilir.</p>
    ${btn('Kaydet', 'savePlan')}
  `);
  const select = document.getElementById('f_cow_id');
  const updateNote = () => { document.getElementById('planAllNote').hidden = select.value !== 'all'; };
  select.onchange = updateNote;
  if (cowId) select.value = cowId;
  updateNote();
  document.getElementById('savePlan').onclick = () =>
    saveAndRefresh('PUT', '/api/weights/plan', formData(['cow_id', 'next_date', 'interval_days']));
}

function deleteWeightPlan(cowId) {
  if (confirm('Bu ineğin kilo kontrol planı silinsin mi? Tartım geçmişi korunur.')) {
    saveAndRefresh('DELETE', '/api/weights/plan/' + cowId);
  }
}

function openWeighing() {
  const cow = weightCow;
  const interval = cow.weight_plan && cow.weight_plan.interval_days;
  showModal('Kilo Gir', `
    ${field('Kilo (kg) *', 'weight_kg', 'number', true, '', 'min="1" max="2000"')}
    ${pastDateField('Tartım Tarihi *', 'weighed_date', true, today())}
    ${field('Sonraki Kontrol Tarihi', 'next_date', 'date')}
    <p class="text-xs text-slate-500 mb-2">${interval ? `${interval} günlük plana göre dolduruldu, değiştirebilirsiniz. ` : ''}Sonraki tarihi boş bırakırsanız plan kapanır ve yeni hatırlatma yapılmaz.</p>
    ${btn('Kaydet', 'saveWeight')}
  `);
  const weighed = document.getElementById('f_weighed_date');
  const fillNext = () => {
    if (interval && weighed.value) document.getElementById('f_next_date').value = shiftDate(weighed.value, interval);
  };
  weighed.onchange = fillNext;
  fillNext();
  document.getElementById('saveWeight').onclick = () =>
    saveAndRefresh('POST', '/api/weights', { cow_id: cow.id, ...formData(['weight_kg', 'weighed_date', 'next_date']) });
}

function shiftDate(date, days) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
