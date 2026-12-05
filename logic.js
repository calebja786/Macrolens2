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

// ---------------------------------------------------------------------------
// Workouts: several exercises per day, grouped under one session id (sid)
// ---------------------------------------------------------------------------

// Groups lift items into sessions. Items saved before sessions existed have no sid,
// so each one counts as its own one-exercise session.
function groupSessions(items) {
  const m = new Map();
  (items || []).filter(isLift).forEach(i => {
    const sid = i.sid || i.id;
    if (!m.has(sid)) m.set(sid, { sid, day: i.day, name: i.session || '', items: [] });
    const s = m.get(sid);
    if (!s.name && i.session) s.name = i.session;
    s.items.push(i);
  });
  const out = [...m.values()];
  out.forEach(s => {
    s.items.sort((a, b) => (a.t || 0) - (b.t || 0));
    s.t = s.items[0].t || 0;
    s.logged = s.items.some(i => i.log && workingSets(i.log.sets).length > 0);
  });
  return out.sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : a.t - b.t);
}

// ---------------------------------------------------------------------------
// Major lifts, accessory suggestions
// ---------------------------------------------------------------------------

const DEFAULT_MAJOR = ['Bench Press', 'Incline Bench Press', 'Squat', 'Deadlift', 'Overhead Press'];
const MAJOR_LABEL = { bench: 'Bench', incline: 'Incline bench', squat: 'Squat', deadlift: 'Deadlift', ohp: 'Overhead press' };

// Which of the big barbell lifts a name refers to (or null for everything else).
function majorLiftOf(name) {
  const k = keyOf(name);
  if (!k) return null;
  const has = re => re.test(k);
  if (has(/\b(romanian|rdl|stiff|good morning)\b/)) return null;
  if (has(/\bincline\b/) && has(/\bbench\b/)) return has(/\b(dumbbell|db)\b/) ? null : 'incline';
  if (has(/\bbench\b/)) return has(/\b(dumbbell|db|decline|close grip|close-grip|spoto)\b/) ? null : 'bench';
  if (has(/\b(overhead press|ohp|military press|standing press|shoulder press)\b/)) return has(/\b(dumbbell|db|machine|arnold)\b/) ? null : 'ohp';
  if (has(/\bdeadlift\b/)) return has(/\b(single|dumbbell|db)\b/) ? null : 'deadlift';
  if (has(/\bsquat\b/)) return has(/\b(split|bulgarian|goblet|hack|overhead|jump|zercher|pistol)\b/) ? null : 'squat';
  return null;
}

// History for a goal lift. Uses the exact name first; if that was never logged, falls back to
// the same kind of lift (e.g. "Back Squat" counts for "Squat"), skipping names that have their own goal.
function majorHistory(items, name, otherNames) {
  const exact = historyFor(items, name);
  if (exact.length) return exact;
  const cat = majorLiftOf(name);
  if (!cat) return exact;
  const others = new Set((otherNames || []).map(keyOf));
  return (items || [])
    .filter(i => isLift(i) && i.log && workingSets(i.log.sets).length && majorLiftOf(i.name) === cat && !others.has(keyOf(i.name)))
    .sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : (a.t || 0) - (b.t || 0));
}

// Common accessories for each big lift: [name, sets, reps, what it hits]
const ACCESSORIES = {
  bench: [['Incline Dumbbell Press', 3, 10, 'Upper chest'], ['Dumbbell Fly', 3, 12, 'Chest'], ['Tricep Pushdown', 3, 12, 'Triceps'],
    ['Overhead Tricep Extension', 3, 12, 'Triceps'], ['Dips', 3, 10, 'Chest and triceps'], ['Lateral Raise', 3, 15, 'Side delts']],
  incline: [['Cable Fly', 3, 12, 'Chest'], ['Dumbbell Bench Press', 3, 10, 'Chest'], ['Lateral Raise', 3, 15, 'Side delts'],
    ['Tricep Pushdown', 3, 12, 'Triceps'], ['Push-ups', 3, 15, 'Chest'], ['Face Pull', 3, 15, 'Rear delts']],
  squat: [['Leg Press', 3, 10, 'Quads'], ['Romanian Deadlift', 3, 8, 'Hamstrings'], ['Leg Extension', 3, 12, 'Quads'],
    ['Leg Curl', 3, 12, 'Hamstrings'], ['Walking Lunge', 3, 12, 'Quads and glutes'], ['Standing Calf Raise', 4, 12, 'Calves'], ['Hanging Leg Raise', 3, 12, 'Abs']],
  deadlift: [['Barbell Row', 3, 8, 'Back'], ['Lat Pulldown', 3, 10, 'Lats'], ['Pull-up', 3, 8, 'Lats'],
    ['Back Extension', 3, 12, 'Lower back'], ['Leg Curl', 3, 12, 'Hamstrings'], ['Face Pull', 3, 15, 'Rear delts'], ['Dumbbell Shrug', 3, 12, 'Traps']],
  ohp: [['Lateral Raise', 4, 15, 'Side delts'], ['Face Pull', 3, 15, 'Rear delts'], ['Rear Delt Fly', 3, 15, 'Rear delts'],
    ['Dumbbell Shoulder Press', 3, 10, 'Shoulders'], ['Skull Crusher', 3, 10, 'Triceps'], ['Tricep Pushdown', 3, 12, 'Triceps']]
};

// Accessories for every big lift in a list of exercise names, minus ones already in the workout.
function accessoriesFor(names, limit) {
  const have = new Set((names || []).map(keyOf));
  const majors = [...new Set((names || []).map(majorLiftOf).filter(Boolean))];
  const seen = new Set(), out = [];
  const depth = Math.max(0, ...majors.map(m => ACCESSORIES[m].length));
  for (let i = 0; i < depth; i++) {            // interleave so each big lift gets represented
    majors.forEach(m => {
      const a = ACCESSORIES[m][i]; if (!a) return;
      const k = keyOf(a[0]);
      if (have.has(k) || seen.has(k)) return;
      seen.add(k); out.push({ name: a[0], sets: a[1], reps: a[2], note: a[3], for: m });
    });
  }
  return out.slice(0, limit || 8);
}

// ---------------------------------------------------------------------------
// Goals with no deadline
// ---------------------------------------------------------------------------

// What a given estimated max is worth at a different rep count.
const equivWeight = (e, reps) => { reps = Number(reps) > 0 ? Number(reps) : 1; return reps === 1 ? e : e / (1 + reps / 30); };

// One point per logged day: the best set that day, converted to the goal's rep count.
function goalSeries(history, reps) {
  const byDay = {};
  (history || []).forEach(h => {
    const t = topSet(h.log.sets); if (!t) return;
    byDay[h.day] = Math.max(byDay[h.day] || 0, equivWeight(t.e1rm, reps));
  });
  return Object.keys(byDay).sort().map(day => ({ day, value: Math.round(byDay[day] * 10) / 10 }));
}

// Least-squares slope (value per day) of a list of {day, value}.
function slopePerDay(points) {
  if (!points || points.length < 2) return 0;
  const d0 = points[0].day, xs = points.map(p => daysBetween(d0, p.day)), ys = points.map(p => p.value);
  const n = xs.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  xs.forEach((x, i) => { num += (x - mx) * (ys[i] - my); den += (x - mx) * (x - mx); });
  return den ? num / den : 0;
}

// goal: { goal, reps }. Returns how far along it is and how much is left to add.
function majorProgress(goal, history, today, increment) {
  const target = Number(goal.goal) || 0, reps = Number(goal.reps) > 0 ? Number(goal.reps) : 1;
  const out = { target, reps, current: null, pct: 0, need: null, jumps: null, paceMonth: null, monthsLeft: null, status: 'nodata' };
  const series = goalSeries(history, reps);
  if (!series.length) { out.status = target > 0 ? 'nodata' : 'nogoal'; return out; }
  const recent = series.filter(p => daysBetween(p.day, today) <= 90);
  out.current = Math.round(Math.max(...(recent.length ? recent : series).map(p => p.value)) * 2) / 2;
  if (!(target > 0)) { out.status = 'nogoal'; return out; }
  out.pct = Math.max(0, Math.min(1, out.current / target));
  out.need = Math.round((target - out.current) * 10) / 10;
  if (out.need <= 0) { out.status = 'achieved'; return out; }
  const step = increment > 0 ? increment : 5;
  out.jumps = Math.ceil(out.need / step);
  const win = series.filter(p => daysBetween(p.day, today) <= 120);
  if (win.length >= 2 && daysBetween(win[0].day, win[win.length - 1].day) >= 14) {
    const perMonth = slopePerDay(win) * 30.4;
    if (perMonth > 0.05) { out.paceMonth = Math.round(perMonth * 10) / 10; out.monthsLeft = out.need / perMonth; }
  }
  out.status = 'ok';
  return out;
}

// ---------------------------------------------------------------------------
// Body weight
// ---------------------------------------------------------------------------

function weightSeries(weights) {
  const byDay = {};
  (weights || []).slice().sort((a, b) => (a.t || 0) - (b.t || 0)).forEach(w => { if (w.w > 0) byDay[w.day] = Number(w.w); });
  return Object.keys(byDay).sort().map(day => ({ day, value: byDay[day] }));
}

function weightSummary(weights) {
  const s = weightSeries(weights);
  if (!s.length) return null;
  const a = s[0], b = s[s.length - 1];
  return { start: a.value, startDay: a.day, current: b.value, currentDay: b.day, change: Math.round((b.value - a.value) * 10) / 10, count: s.length };
}

// ---------------------------------------------------------------------------
// Meals
// ---------------------------------------------------------------------------

const MEALS = [['breakfast', 'Breakfast'], ['lunch', 'Lunch'], ['dinner', 'Dinner'], ['snacks', 'Snacks']];
const mealForHour = h => h < 11 ? 'breakfast' : h < 16 ? 'lunch' : h < 21 ? 'dinner' : 'snacks';

function entriesByMeal(entries, day) {
  const out = {};
  MEALS.forEach(([k]) => { out[k] = []; });
  (entries || []).filter(e => e.day === day).sort((a, b) => (a.t || 0) - (b.t || 0))
    .forEach(e => { (out[e.meal] || out.snacks).push(e); });
  return out;
}

const mealKcal = list => (list || []).reduce((s, e) => s + (e.calories || 0), 0);

// The most recent earlier day (within `lookback` days) that has foods in this meal.
function lastDayWithMeal(entries, meal, beforeDay, lookback) {
  for (let i = 1; i <= (lookback || 30); i++) {
    const d = addDays(beforeDay, -i);
    if ((entries || []).some(e => e.day === d && e.meal === meal)) return d;
  }
  return null;
}

// ---------------------------------------------------------------------------
// USDA FoodData Central (online food search): parsing
// ---------------------------------------------------------------------------

const FDC_NUTRIENTS = { calories: [['208', 1008], ['957', 2047], ['958', 2048]], protein: [['203', 1003]], carbs: [['205', 1005]], fat: [['204', 1004]] };
function fdcValue(food, pairs) {
  const list = food.foodNutrients || [];
  for (const [num, id] of pairs) {
    for (const n of list) {
      const nn = String(n.nutrientNumber != null ? n.nutrientNumber : (n.nutrient && n.nutrient.number) || '');
      const ni = n.nutrientId != null ? n.nutrientId : (n.nutrient && n.nutrient.id);
      const unit = String(n.unitName || (n.nutrient && n.nutrient.unitName) || '').toUpperCase();
      if (nn !== num && ni !== id) continue;
      if (unit === 'KJ') continue;
      const v = Number(n.value != null ? n.value : n.amount);
      if (!isNaN(v)) return v;
    }
  }
  return null;
}

// One search result -> macros per 100 g (or null if it has no usable data)
function parseFDC(food) {
  if (!food || !food.description) return null;
  const r1 = x => Math.round(x * 10) / 10;
  const p = fdcValue(food, FDC_NUTRIENTS.protein), c = fdcValue(food, FDC_NUTRIENTS.carbs), f = fdcValue(food, FDC_NUTRIENTS.fat);
  let k = fdcValue(food, FDC_NUTRIENTS.calories);
  if (k == null && (p != null || c != null || f != null)) k = 4 * (p || 0) + 4 * (c || 0) + 9 * (f || 0);
  if (k == null) return null;
  return { id: food.fdcId, name: String(food.description).trim(), calories: r1(k), protein: r1(p || 0), carbs: r1(c || 0), fat: r1(f || 0) };
}

// A food's detail record -> serving sizes you can pick from [{label, grams}]
function parseFDCPortions(detail) {
  const out = [], seen = new Set();
  ((detail && detail.foodPortions) || []).forEach(p => {
    const g = Number(p.gramWeight); if (!(g > 0)) return;
    const unit = p.measureUnit && p.measureUnit.name && !/undetermined/i.test(p.measureUnit.name) ? p.measureUnit.name : '';
    let label = p.portionDescription && !/quantity not specified/i.test(p.portionDescription)
      ? p.portionDescription : [p.amount || 1, unit, p.modifier].filter(Boolean).join(' ');
    label = String(label).trim(); if (!label) return;
    label += ' (' + Math.round(g) + ' g)';
    if (seen.has(label)) return; seen.add(label);
    out.push({ label, grams: g });
  });
  return out;
}

if (typeof module !== 'undefined') module.exports = {
  ratingFor, parseOFF,
  daysBetween, addDays, weekOf, monthMatrix, fmtDay,
  e1rm, topSet, volumeOf, keyOf, historyFor, suggestNext, liftSeries,
  rangeStart, filterRange, liftSummary, dayTotals, foodDaily,
  groupSessions, majorLiftOf, majorHistory, MAJOR_LABEL, accessoriesFor, ACCESSORIES, DEFAULT_MAJOR, equivWeight, goalSeries, slopePerDay, majorProgress,
  parseFDC, parseFDCPortions, weightSeries, weightSummary, MEALS, mealForHour, entriesByMeal, mealKcal, lastDayWithMeal
};
