// Pure logic (no DOM) so it can be tested in Node as well as run in the browser.

// ---------------------------------------------------------------------------
// Food: health score + Open Food Facts parsing
// ---------------------------------------------------------------------------

function ratingFor(p) {
  let points;
  switch ((p.nutriScoreGrade || '').toLowerCase()) {
    case 'a': points = 8.5; break;
    case 'b': points = 7.0; break;
    case 'c': points = 5.5; break;
    case 'd': points = 4.0; break;
    case 'e': points = 2.5; break;
    default:  points = 5.5;
  }
  const reasons = [];

  if (p.sugar != null) {
    if (p.sugar > 15) { points -= 1.5; reasons.push('High in sugar'); }
    else if (p.sugar > 8) { points -= 0.75; reasons.push('Moderate sugar'); }
    else if (p.sugar <= 3) points += 0.25;
  }
  if (p.satFat != null) {
    if (p.satFat > 5) { points -= 1.0; reasons.push('High in saturated fat'); }
    else if (p.satFat <= 1.5) points += 0.25;
  }
  if (p.salt != null) {
    if (p.salt > 1.5) { points -= 1.0; reasons.push('High in salt'); }
    else if (p.salt > 0.6) points -= 0.4;
  }
  if (p.fiber != null) {
    if (p.fiber >= 6) { points += 1.0; reasons.push('Good source of fiber'); }
    else if (p.fiber >= 3) points += 0.5;
  }
  if (p.protein >= 15) { points += 0.75; reasons.push('High in protein'); }
  else if (p.protein >= 8) points += 0.25;

  if (p.calories > 450) { points -= 0.75; reasons.push('Very calorie-dense'); }

  if (p.nova === 4) { points -= 1.0; reasons.push('Ultra-processed'); }
  else if (p.nova === 1) { points += 0.5; reasons.push('Minimally processed'); }

  if (p.additives != null && p.additives >= 5) { points -= 0.5; reasons.push('Many additives'); }

  return { score: Math.min(10, Math.max(1, Math.round(points))), reasons };
}

function parseOFF(json, barcode) {
  if (!json || json.status !== 1 || !json.product) return null;
  const pr = json.product, n = pr.nutriments || {};
  const num = k => (n[k] === undefined || n[k] === '' || isNaN(Number(n[k]))) ? null : Number(n[k]);
  const kcal = num('energy-kcal_100g') ?? ((num('energy_100g') ?? 0) / 4.184);
  const sv = Number(pr.serving_quantity);
  return {
    barcode,
    name: pr.product_name || 'Unknown product',
    brand: (pr.brands || '').split(',')[0].trim() || null,
    servingGrams: sv > 0 ? sv : null,
    calories: kcal, protein: num('proteins_100g') ?? 0,
    carbs: num('carbohydrates_100g') ?? 0, fat: num('fat_100g') ?? 0,
    sugar: num('sugars_100g'), fiber: num('fiber_100g'), salt: num('salt_100g'),
    satFat: num('saturated-fat_100g'),
    nova: pr.nova_group ?? null,
    nutriScoreGrade: pr.nutriscore_grade ?? null,
    additives: Array.isArray(pr.additives_tags) ? pr.additives_tags.length : null
  };
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const pad2 = n => String(n).padStart(2, '0');
const fmtDay = d => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());

function daysBetween(a, b) {
  return Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000);
}

function addDays(day, n) {
  const d = new Date(day + 'T12:00:00');
  d.setDate(d.getDate() + n);
  return fmtDay(d);
}

// The Sunday-to-Saturday week that contains `day`.
function weekOf(day) {
  const start = addDays(day, -new Date(day + 'T12:00:00').getDay());
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

// Weeks (Sun-Sat) of 'YYYY-MM-DD' strings for a month; null for padding cells.
function monthMatrix(year, month0) {
  const lead = new Date(year, month0, 1).getDay();
  const count = new Date(year, month0 + 1, 0).getDate();
  const cells = Array(lead).fill(null);
  for (let d = 1; d <= count; d++) cells.push(`${year}-${pad2(month0 + 1)}-${pad2(d)}`);
  while (cells.length % 7) cells.push(null);
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

// ---------------------------------------------------------------------------
// Lifts
// ---------------------------------------------------------------------------

const round05 = n => Math.round(n * 2) / 2;
const round25 = n => Math.round(n / 2.5) * 2.5;
const keyOf = n => String(n || '').trim().toLowerCase().replace(/\s+/g, ' ');

// Estimated one-rep max (Epley formula)
function e1rm(w, r) {
  w = Number(w); r = Number(r);
  if (!(w > 0) || !(r > 0)) return 0;
  return r === 1 ? w : w * (1 + r / 30);
}

const workingSets = sets => (sets || []).filter(s => s.w > 0 && s.r > 0);

function topSet(sets) {
  let best = null, b = 0;
  workingSets(sets).forEach(s => { const v = e1rm(s.w, s.r); if (v > b) { b = v; best = s; } });
  return best ? { w: best.w, r: best.r, e1rm: b } : null;
}

const volumeOf = sets => workingSets(sets).reduce((t, s) => t + s.w * s.r, 0);
const isLift = i => (i.type || 'lift') === 'lift';

// Logged sessions of one lift, oldest first.
function historyFor(items, name) {
  const k = keyOf(name);
  return (items || [])
    .filter(i => isLift(i) && keyOf(i.name) === k && i.log && workingSets(i.log.sets).length)
    .sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : (a.t || 0) - (b.t || 0));
}

// Double-progression style suggestion for the next session of a lift.
// o: { targetReps, increment }
function suggestNext(history, o) {
  o = o || {};
  if (!history || !history.length) return null;
  const inc = o.increment > 0 ? o.increment : 5;
  const last = history[history.length - 1];
  const sets = workingSets(last.log.sets);
  if (!sets.length) return null;

  const topW = Math.max(...sets.map(s => s.w));
  const reps = o.targetReps > 0 ? o.targetReps : (last.plan && last.plan.reps > 0 ? Number(last.plan.reps) : 8);
  const hit = sets.filter(s => s.w === topW).every(s => s.r >= reps);

  if (hit) return { weight: round05(topW + inc), kind: 'add',
    reason: `You hit ${reps}+ reps at ${topW}, so add ${inc}` };

  let prevMissed = false;
  if (history.length > 1) {
    const ps = workingSets(history[history.length - 2].log.sets);
    const pTop = ps.length ? Math.max(...ps.map(s => s.w)) : 0;
    if (pTop >= topW) prevMissed = ps.filter(s => s.w === pTop).some(s => s.r < reps);
  }
  if (prevMissed) return { weight: round25(topW * 0.9), kind: 'deload',
    reason: 'Missed reps two sessions in a row, so drop about 10% and build back up' };

  return { weight: topW, kind: 'repeat',
    reason: `Missed ${reps} reps, so repeat ${topW} and aim for ${reps} on every set` };
}

// One point per logged day for charts. metric: 'top' | 'e1rm' | 'volume'
function liftSeries(history, metric) {
  const byDay = {};
  (history || []).forEach(h => {
    const t = topSet(h.log.sets);
    if (!t) return;
    const v = metric === 'e1rm' ? t.e1rm
      : metric === 'volume' ? volumeOf(h.log.sets)
      : Math.max(...workingSets(h.log.sets).map(s => s.w));
    byDay[h.day] = Math.max(byDay[h.day] || 0, v);
  });
  return Object.keys(byDay).sort().map(day => ({ day, value: Math.round(byDay[day] * 10) / 10 }));
}

const RANGE_DAYS = { W: 7, M: 30, '6M': 182, Y: 365 };

// Days covered by a range ending on `today`, or null for "all".
function rangeStart(range, today) {
  const n = RANGE_DAYS[range];
  return n ? addDays(today, -(n - 1)) : null;
}

function filterRange(points, range, today) {
  const start = rangeStart(range, today);
  if (!start) return points.slice();
  return points.filter(p => p.day >= start);
}

function liftSummary(history) {
  if (!history || !history.length) return null;
  let heaviest = null, bestE = null;
  history.forEach(h => {
    workingSets(h.log.sets).forEach(s => {
      if (!heaviest || s.w > heaviest.w || (s.w === heaviest.w && s.r > heaviest.r)) heaviest = { w: s.w, r: s.r, day: h.day };
      const e = e1rm(s.w, s.r);
      if (!bestE || e > bestE.e1rm) bestE = { w: s.w, r: s.r, e1rm: e, day: h.day };
    });
  });
  return { sessions: history.length, last: history[history.length - 1], heaviest, bestE };
}

// ---------------------------------------------------------------------------
// Food totals
// ---------------------------------------------------------------------------

function dayTotals(entries, day) {
  const t = { calories: 0, protein: 0, carbs: 0, fat: 0 };
  (entries || []).forEach(e => {
    if (e.day !== day) return;
    t.calories += e.calories || 0; t.protein += e.protein || 0; t.carbs += e.carbs || 0; t.fat += e.fat || 0;
  });
  return t;
}

// The n days ending on endDay (inclusive), oldest first, with totals for each.
function foodDaily(entries, endDay, n) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const day = addDays(endDay, -i);
    out.push(Object.assign({ day }, dayTotals(entries, day)));
  }
  return out;
}

if (typeof module !== 'undefined') module.exports = {
  ratingFor, parseOFF,
  daysBetween, addDays, weekOf, monthMatrix, fmtDay,
  e1rm, topSet, volumeOf, keyOf, historyFor, suggestNext, liftSeries,
  rangeStart, filterRange, liftSummary, dayTotals, foodDaily
};
