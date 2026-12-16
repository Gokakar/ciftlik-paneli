// Laktasyon dönemi: sağım günü (DIM, doğumdan bu yana geçen gün) ve laktasyon evresi.
// Sağım günü son doğumdan hesaplanır (bkz. calving.js lastCalving); doğum günü 0. gündür.
const db = require('../db');
const { lastCalving, recordedCalving } = require('./calving');
const { currentStatus, isCalf } = require('./animalStatus');
const { today, daysUntil, requirePastDate } = require('../utils/dates');
const { fail, isEmpty, toNumber } = require('../utils/http');

const MAX_LACTATIONS = 20;

const EARLY_MAX_DIM = 100; // 0–100: erken
const MID_MAX_DIM = 200; // 101–200: orta, 201+: geç

const PHASES = {
  early: 'Erken Laktasyon',
  mid: 'Orta Laktasyon',
  late: 'Geç Laktasyon',
  dry: 'Kuru Dönem',
};

/** Sağım gününe göre evre: early | mid | late; sağım günü bilinmiyorsa null */
function phaseForDim(dim) {
  if (dim == null || dim < 0) return null;
  if (dim <= EARLY_MAX_DIM) return 'early';
  return dim <= MID_MAX_DIM ? 'mid' : 'late';
}

/** Verilen gündeki sağım günü (son doğumdan bu yana geçen gün); doğum bilinmiyorsa null */
function daysInMilk(cowId, on = today()) {
  const calving = lastCalving(cowId, on);
  return calving ? daysUntil(on, calving) : null;
}

/**
 * Hayvanın laktasyon bilgisi. Erkek, buzağı ve düvede null.
 * Kurudaki inek "dry" evresindedir; sağım günü yalnızca sağılan (veya durumu seçilmemiş) inekte hesaplanır.
 * Sürüden ayrılan hayvanda ayrıldığı güne göre hesaplanır.
 * @returns {{lactation_number: number, last_calving_date: string|null, dim: number|null, phase: string|null, phase_label: string|null}|null}
 */
function getLactation(cow) {
  if (!cow || cow.gender === 'male' || isCalf(cow)) return null;
  const status = currentStatus(cow);
  if (status === 'heifer') return null;
  const on = cow.exit_date || today();
  const calving = lastCalving(cow.id, on);
  const dim = status === 'dry' || !calving ? null : daysUntil(on, calving);
  const phase = status === 'dry' ? 'dry' : phaseForDim(dim);
  const number = db.prepare('SELECT lactation_number FROM cows WHERE id = ?').get(cow.id).lactation_number || 0;
  return {
    lactation_number: number,
    last_calving_date: calving,
    dim,
    phase,
    phase_label: phase ? PHASES[phase] : null,
  };
}

/**
 * Formdan elle girilen laktasyon bilgisi (ör. sağımdayken satın alınan inek). Gönderilmeyen alan korunur.
 * Doğum kaydıyla girilen tarihten daha eski bir son doğum tarihi girilemez.
 * @param body form alanları  @param animal kaydedilecek hayvan (yeni cinsiyet ve doğum tarihiyle)  @param cowId mevcut hayvan
 * @returns {{last_calving_date?: string|null, lactation_number?: number}}
 */
function parseLactationInput(body, animal, cowId = null) {
  const out = {};
  const date = body.last_calving_date;
  const number = body.lactation_number;
  if (animal.gender === 'male') {
    if (!isEmpty(date) || (!isEmpty(number) && toNumber(number) !== 0)) fail(400, 'Erkek hayvana laktasyon bilgisi girilemez');
    return out;
  }
  if (date !== undefined) {
    out.last_calving_date = isEmpty(date) ? null : requirePastDate(date, 'Son doğum tarihi');
    if (out.last_calving_date) {
      if (isCalf(animal, out.last_calving_date)) fail(400, 'Hayvan bu son doğum tarihinde henüz buzağı dönemindeydi');
      const recorded = cowId && recordedCalving(cowId);
      if (recorded && out.last_calving_date < recorded) {
        fail(400, `Doğum kayıtlarına göre son doğum ${recorded}. Daha eski bir tarih girilemez`);
      }
    }
  }
  if (number !== undefined) {
    const n = isEmpty(number) ? 0 : toNumber(number);
    if (!Number.isInteger(n) || n < 0 || n > MAX_LACTATIONS) fail(400, `Laktasyon sayısı 0–${MAX_LACTATIONS} arası tam sayı olmalı`);
    out.lactation_number = n;
  }
  const finalDate = out.last_calving_date !== undefined ? out.last_calving_date : animal.last_calving_date;
  const finalNumber = out.lactation_number !== undefined ? out.lactation_number : animal.lactation_number || 0;
  if (finalDate && finalNumber < 1) fail(400, 'Son doğum tarihi girildiyse laktasyon sayısı en az 1 olmalı');
  return out;
}

module.exports = { parseLactationInput, EARLY_MAX_DIM, MID_MAX_DIM, PHASES, phaseForDim, daysInMilk, getLactation };
