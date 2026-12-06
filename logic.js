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

// ---------------------------------------------------------------------------
// Profile: calories and macros from age, height, weight, activity and goal
// ---------------------------------------------------------------------------

const ACTIVITY = [
  ['sedentary', 'Mostly sitting', 1.2, 'Desk job, little exercise'],
  ['light', 'Lightly active', 1.375, 'Exercise 1 to 3 days a week'],
  ['moderate', 'Moderately active', 1.55, 'Training 3 to 5 days a week'],
  ['very', 'Very active', 1.725, 'Hard training 6 to 7 days a week'],
  ['extra', 'Extremely active', 1.9, 'Hard training plus a physical job']
];
const WEIGHT_GOALS = [
  ['maintain', 'Maintain my weight', 'Eat at maintenance'],
  ['recomp', 'Gain muscle, stay the same weight', 'Maintenance calories, high protein'],
  ['cutmuscle', 'Lose weight, keep muscle', 'Moderate deficit, very high protein'],
  ['lose', 'Lose weight', 'Steady deficit'],
  ['bulk', 'Gain weight (bulk)', 'Small surplus to build size']
];
const GOAL_FACTOR = { maintain: 1, recomp: 1, cutmuscle: 0.85, lose: 0.8, bulk: 1.1 };
const GOAL_PROTEIN = { maintain: 0.8, recomp: 1.0, cutmuscle: 1.1, lose: 0.9, bulk: 0.9 };   // grams per lb of body weight

// Mifflin-St Jeor resting energy, kcal/day
function bmrOf(p) {
  const kg = p.weightLb * 0.45359237, cm = p.heightIn * 2.54;
  return 10 * kg + 6.25 * cm - 5 * p.age + (p.sex === 'female' ? -161 : 5);
}

// p: { age, sex:'male'|'female', heightIn, weightLb, activity, weightGoal }
function calcMacros(p) {
  if (!p || !(p.age > 0) || !(p.heightIn > 0) || !(p.weightLb > 0) || !p.sex) return null;
  const act = (ACTIVITY.find(a => a[0] === p.activity) || ACTIVITY[2])[2];
  const bmr = bmrOf(p), tdee = bmr * act, bmi = p.weightLb * 703 / (p.heightIn * p.heightIn);
  let goal = GOAL_FACTOR[p.weightGoal] ? p.weightGoal : 'maintain';
  const notes = [];
  if ((goal === 'lose' || goal === 'cutmuscle') && (p.age < 18 || bmi < 18.5)) {
    notes.push(p.age < 18
      ? 'You are under 18, so these are maintenance calories. Talk with a doctor before trying to lose weight.'
      : 'Your BMI is already low, so these are maintenance calories. Talk with a doctor before trying to lose weight.');
    goal = 'maintain';
  }
  let kcal = tdee * GOAL_FACTOR[goal];
  const floor = p.sex === 'female' ? 1200 : 1500;
  if (GOAL_FACTOR[goal] < 1 && kcal < floor) { kcal = Math.min(floor, tdee); notes.push('Calories are held at a safe minimum.'); }
  kcal = Math.round(kcal / 10) * 10;
  let protein = Math.min(GOAL_PROTEIN[goal] * p.weightLb, kcal * 0.4 / 4);
  let fat = Math.max(kcal * 0.25 / 9, 0.3 * p.weightLb);
  protein = Math.round(protein); fat = Math.round(fat);
  const carbs = Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4));
  return { calories: kcal, protein, carbs, fat, bmr: Math.round(bmr), tdee: Math.round(tdee), goal, notes,
    deltaPct: Math.round((GOAL_FACTOR[goal] - 1) * 100) };
}

// ---------------------------------------------------------------------------
// Training plan from goals (a starting point, not a prescription)
// ---------------------------------------------------------------------------

function trainingPlan(p) {
  if (!p || !p.goals || !p.goals.length) return null;
  const order = ['stronger', 'muscle', 'lose', 'cardio', 'longevity', 'maintain'];
  const main = order.find(g => p.goals.includes(g)) || 'maintain';
  const days = Math.max(1, Math.min(7, Math.round(p.daysPerWeek) || 3));
  const strength = main === 'stronger';
  const split = n => {
    if (n <= 2) return ['Full body A', 'Full body B'].slice(0, n);
    if (n === 3) return strength ? ['Squat + Bench', 'Deadlift + Overhead', 'Bench + Squat'] : ['Full body A', 'Full body B', 'Full body C'];
    if (n === 4) return ['Upper', 'Lower', 'Upper', 'Lower'];
    if (n === 5) return strength ? ['Squat day', 'Bench day', 'Deadlift day', 'Overhead day', 'Accessories'] : ['Push', 'Pull', 'Legs', 'Upper', 'Lower'];
    return strength ? ['Squat', 'Bench', 'Deadlift', 'Overhead press', 'Volume day', 'Accessories'] : ['Push', 'Pull', 'Legs', 'Push', 'Pull', 'Legs'];
  };
  const base = {
    stronger: { title: 'Strength', summary: 'Heavy compound lifts with small, steady jumps in weight.', main: '3 to 5 reps', accessory: '8 to 12 reps', defaultReps: 5, runs: 1 },
    muscle: { title: 'Build muscle', summary: 'Moderate weights with plenty of sets close to failure.', main: '6 to 10 reps', accessory: '10 to 15 reps', defaultReps: 10, runs: 1 },
    lose: { title: 'Lose fat, keep muscle', summary: 'Keep lifting heavy to hold on to muscle, and add some cardio.', main: '5 to 8 reps', accessory: '8 to 12 reps', defaultReps: 8, runs: 2 },
    cardio: { title: 'Endurance', summary: 'Regular runs with two strength days to stay durable.', main: '8 to 12 reps', accessory: '12 to 15 reps', defaultReps: 10, runs: 3 },
    longevity: { title: 'Long-term health', summary: 'Strength training a few days a week plus easy cardio you can keep up for years.', main: '8 to 12 reps', accessory: '10 to 15 reps', defaultReps: 10, runs: 2 },
    maintain: { title: 'Maintain', summary: 'A simple routine to hold your strength and fitness.', main: '6 to 10 reps', accessory: '8 to 12 reps', defaultReps: 8, runs: 1 }
  }[main];
  let lift = days;
  if (main === 'cardio') lift = Math.min(days, 3);
  if (main === 'longevity') lift = Math.min(days, 3);
  const runs = main === 'cardio' ? (days >= 5 ? 2 : 3) : days >= 6 ? Math.min(base.runs, 1) : base.runs;
  const tips = [];
  if (strength) tips.push('Add weight only when you hit every planned rep.');
  if (main === 'muscle') tips.push('Aim for about 10 to 20 hard sets per muscle each week.');
  if (main === 'lose') tips.push('Keep the weights heavy as you lose weight. That tells your body to keep muscle.');
  if (main === 'cardio') tips.push('Keep most runs easy, and make one a little longer each week.');
  if (main === 'longevity') tips.push('Add a few walks and some mobility work on rest days.');
  if (p.goals.includes('cardio') && main !== 'cardio') tips.push('Keep runs easy on days before heavy leg work.');
  return { focus: main, title: base.title, summary: base.summary, week: split(lift), liftDays: lift, runsPerWeek: runs,
    mainReps: base.main, accessoryReps: base.accessory, defaultReps: base.defaultReps, tips };
}

// ---------------------------------------------------------------------------
// Running: pace, weekly totals, and what to run next
// ---------------------------------------------------------------------------

const fmtClock = secs => {
  secs = Math.round(secs);
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(s).padStart(2, '0');
};
const round1 = x => Math.round(x * 10) / 10;

function runWeeks(runs, today, n) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const wk = weekOf(addDays(today, -7 * i)), start = wk[0], end = wk[6];
    const rs = (runs || []).filter(r => r.day >= start && r.day <= end);
    const timed = rs.filter(r => r.secs > 0 && r.miles > 0);
    const tm = timed.reduce((s, r) => s + r.miles, 0), ts = timed.reduce((s, r) => s + r.secs, 0);
    out.push({ start, end, miles: Math.round(rs.reduce((s, r) => s + (r.miles || 0), 0) * 100) / 100, runs: rs.length, pace: tm > 0 ? ts / tm : null });
  }
  return out;
}

function runStats(runs, today) {
  const weeks = runWeeks(runs, today, 12), cur = weeks[weeks.length - 1];
  const first = weeks.findIndex(w => w.runs > 0);
  let win = [];
  if (first >= 0) { const done = weeks.slice(first, -1); win = done.length ? done.slice(-4) : [cur]; }
  const avg = k => win.length ? win.reduce((s, w) => s + w[k], 0) / win.length : 0;
  const timed = (runs || []).filter(r => r.secs > 0 && r.miles > 0);
  const recent = timed.filter(r => daysBetween(r.day, today) <= 28), use = recent.length ? recent : timed;
  const um = use.reduce((s, r) => s + r.miles, 0), us = use.reduce((s, r) => s + r.secs, 0);
  return { weeks: weeks.slice(-8), thisWeek: cur, avgMiles: avg('miles'), avgRuns: avg('runs'), avgPace: um > 0 ? us / um : null,
    longest: (runs || []).reduce((m, r) => Math.max(m, r.miles || 0), 0), total: (runs || []).length, weeksCounted: win.length };
}

// Days per week you lift, averaged over the last 4 weeks (or less if you're new)
function liftDaysPerWeek(items, today) {
  const days = [...new Set((items || []).filter(i => isLift(i) && i.log && workingSets(i.log.sets).length && daysBetween(i.day, today) >= 0 && daysBetween(i.day, today) < 28).map(i => i.day))].sort();
  if (!days.length) return 0;
  const weeks = Math.min(4, Math.max(1, Math.ceil((daysBetween(days[0], today) + 1) / 7)));
  return Math.round(days.length / weeks * 10) / 10;
}

// What to run next. Changes one thing at a time: distance first, then speed, with a lighter run now and then.
function suggestRun(runs, today, liftDays) {
  const rs = (runs || []).filter(r => r.miles > 0 && r.secs > 0).sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : (a.t || 0) - (b.t || 0));
  if (!rs.length) return { kind: 'start', title: 'Start easy', miles: 1.5, paceLow: null, paceHigh: null,
    lines: ['Run or walk about 1.5 miles at a pace where you could talk.', 'Log it here and the suggestions will start fitting you.'], plan: [], faster: null, weekTarget: null, runsPerWeek: 1 };
  const last = rs[rs.length - 1], prev = rs.length > 1 ? rs[rs.length - 2] : null;
  const lastPace = last.secs / last.miles, prevPace = prev ? prev.secs / prev.miles : null;
  const heavy = liftDays >= 5, lines = [];
  let streak = 0;
  for (let i = rs.length - 1; i > 0 && rs[i].miles >= rs[i - 1].miles * 1.05; i--) streak++;
  const stats = runStats(rs, today);
  const rpw = Math.max(1, Math.round(stats.avgRuns || 1));
  let kind, miles, lo, hi, title;
  if (rs.length >= 2 && streak >= 3) {
    kind = 'cutback'; title = 'Lighter run'; miles = round1(last.miles * 0.8); lo = lastPace + 10; hi = lastPace + 25;
    lines.push('You have added distance 3 runs in a row. A lighter run lets your body catch up.');
  } else if (prev && last.miles < prev.miles * 0.85) {
    kind = 'rebuild'; title = 'Build back up'; miles = round1(prev.miles); lo = lastPace - 5; hi = lastPace + 5;
    lines.push('Your last run was shorter, so go back to ' + round1(prev.miles) + ' miles.');
  } else if (prev && lastPace > prevPace * 1.08 && last.miles > prev.miles) {
    kind = 'hold'; title = 'Hold the distance'; miles = last.miles; lo = lastPace - 10; hi = lastPace - 3;
    lines.push('Your pace slowed when the distance grew. Run the same distance again and settle into it.');
  } else {
    kind = 'build'; title = 'Go a little farther';
    const cap = heavy ? 0.5 : 1;
    const delta = Math.min(cap, Math.max(0.2, last.miles * 0.1));
    miles = round1(last.miles + delta);
    lo = heavy ? lastPace + 5 : lastPace; hi = heavy ? lastPace + 20 : lastPace + 10;
    lines.push('Add about 10% to your last run (' + round1(last.miles) + ' miles) and keep the pace about the same.');
  }
  if (heavy) lines.push('You lift ' + (Math.round(liftDays * 10) / 10) + ' days a week, so keep this one easy and avoid the day before heavy leg work.');
  else if (liftDays >= 3) lines.push('Your lifting load is moderate, so you have room to build a bit.');
  const faster = { miles: round1(last.miles), pace: Math.round(lastPace - 10), secs: Math.round(last.miles * (lastPace - 10)) };
  let weekTarget = null, plan = [];
  if (rpw >= 2) {
    const base = stats.avgMiles || last.miles * rpw;
    weekTarget = round1(base * (kind === 'cutback' ? 0.8 : 1.1));
    const long = round1(weekTarget * Math.max(0.4, 1 / rpw + 0.1)), rest = round1((weekTarget - long) / (rpw - 1));
    plan = [{ label: 'Long run', miles: long }].concat(Array.from({ length: rpw - 1 }, () => ({ label: 'Easy run', miles: rest })));
    lines.push('You run about ' + rpw + ' times a week. Aim for about ' + weekTarget + ' miles this week.');
  }
  return { kind, title, miles, paceLow: Math.round(lo), paceHigh: Math.round(hi), timeLow: Math.round(miles * lo), timeHigh: Math.round(miles * hi),
    lines, plan, faster, weekTarget, runsPerWeek: rpw };
}

if (typeof module !== 'undefined') module.exports = {
  ratingFor, parseOFF,
  daysBetween, addDays, weekOf, monthMatrix, fmtDay,
  e1rm, topSet, volumeOf, keyOf, historyFor, suggestNext, liftSeries,
  rangeStart, filterRange, liftSummary, dayTotals, foodDaily,
  groupSessions, majorLiftOf, majorHistory, MAJOR_LABEL, accessoriesFor, ACCESSORIES, DEFAULT_MAJOR, equivWeight, goalSeries, slopePerDay, majorProgress,
  parseFDC, parseFDCPortions, ACTIVITY, WEIGHT_GOALS, bmrOf, calcMacros, trainingPlan, fmtClock, round1, runWeeks, runStats, liftDaysPerWeek, suggestRun, weightSeries, weightSummary, MEALS, mealForHour, entriesByMeal, mealKcal, lastDayWithMeal
};
