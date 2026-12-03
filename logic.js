// Pure logic (no DOM) so it can be tested in Node as well as run in the browser.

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

// Reads numbers passed by an Apple Shortcut, e.g.
// index.html?steps=8200&cal=410&ex=32&stand=9&hr=71&rhr=58&workouts=Run|35|320|3.1;Strength|50|280|
// Workout format: name|minutes|kcal|miles(optional), separated by ";"
function parseImport(search) {
  const q = new URLSearchParams(search);
  // Shortcuts can format numbers like "8,200", so drop thousands separators first
  const clean = k => (q.get(k) || '').replace(/,/g, '').trim();
  const num = k => (q.has(k) && clean(k) !== '' && !isNaN(Number(clean(k)))) ? Number(clean(k)) : null;
  const activity = {};
  const map = { steps: 'steps', cal: 'activeCalories', ex: 'exerciseMinutes', stand: 'standHours', hr: 'heartRate', rhr: 'restingHeartRate' };
  let any = false;
  for (const [param, key] of Object.entries(map)) {
    const v = num(param);
    if (v !== null) { activity[key] = Math.round(v); any = true; }
  }
  const workouts = [];
  // Workouts may be separated by ";" or new lines. Numbers may carry units
  // ("35 min", "320 kcal", "3.1 mi"), so pull out just the number.
  const lead = s => {
    const m = String(s ?? '').replace(/,/g, '').match(/-?\d+(\.\d+)?/);
    return m ? Number(m[0]) : null;
  };
  (q.get('workouts') || '').split(/[;\n]/).forEach(w => {
    const [name, min, kcal, mi] = w.split('|');
    const minutes = lead(min);
    if (name && name.trim() && minutes !== null) {
      workouts.push({
        name: name.trim(), minutes: Math.round(minutes),
        kcal: lead(kcal) !== null ? Math.round(lead(kcal)) : null,
        miles: lead(mi)
      });
    }
  });
  return { activity: any ? activity : null, workouts };
}

// ---------------------------------------------------------------------------
// Training: progression, goal pacing, calendar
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

function topSet(sets) {
  let best = null, b = 0;
  (sets || []).forEach(s => { const v = e1rm(s.w, s.r); if (v > b) { b = v; best = s; } });
  return best ? { w: best.w, r: best.r, e1rm: b } : null;
}

function daysBetween(a, b) {
  return Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000);
}

// Logged sessions of one exercise, oldest first.
function historyFor(items, name, type) {
  const k = keyOf(name);
  return (items || [])
    .filter(i => keyOf(i.name) === k && i.type === type && i.log &&
      (type === 'lift' ? (i.log.sets || []).some(s => s.w > 0 && s.r > 0) : i.log.miles > 0))
    .sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : (a.t || 0) - (b.t || 0));
}

// Double-progression style suggestion for the next session of a lift.
// o: { targetReps, increment }
function suggestNext(history, o) {
  o = o || {};
  if (!history || !history.length) return null;
  const inc = o.increment > 0 ? o.increment : 5;
  const worked = it => (it.log.sets || []).filter(s => s.w > 0 && s.r > 0);
  const last = history[history.length - 1];
  const sets = worked(last);
  if (!sets.length) return null;

  const topW = Math.max(...sets.map(s => s.w));
  const reps = o.targetReps > 0 ? o.targetReps : (last.plan && last.plan.reps > 0 ? Number(last.plan.reps) : 8);
  const hit = sets.filter(s => s.w === topW).every(s => s.r >= reps);

  if (hit) return { weight: round05(topW + inc), kind: 'add',
    reason: `You hit ${reps}+ reps at ${topW}, so add ${inc}` };

  let prevMissed = false;
  if (history.length > 1) {
    const ps = worked(history[history.length - 2]);
    const pTop = ps.length ? Math.max(...ps.map(s => s.w)) : 0;
    if (pTop >= topW) prevMissed = ps.filter(s => s.w === pTop).some(s => s.r < reps);
  }
  if (prevMissed) return { weight: round25(topW * 0.9), kind: 'deload',
    reason: `Missed reps two sessions in a row, so drop about 10% and build back up` };

  return { weight: topW, kind: 'repeat',
    reason: `Missed ${reps} reps, so repeat ${topW} and aim for ${reps} on every set` };
}

// How far along a goal is, and how much to add per week / month to reach it.
// goal: { type:'lift'|'run', weight, reps, miles, date, increment }
function goalProgress(goal, history, today) {
  const recent = (history || []).filter(h => daysBetween(h.day, today) <= 90);
  const src = recent.length ? recent : (history || []);
  let current = null, target;

  if (goal.type === 'run') {
    target = Number(goal.miles) || 0;
    const longest = Math.max(0, ...src.map(h => Number(h.log.miles) || 0));
    if (longest > 0) current = Math.round(longest * 10) / 10;
  } else {
    target = Number(goal.weight) || 0;
    const reps = Number(goal.reps) > 0 ? Number(goal.reps) : 1;
    let best = 0;
    src.forEach(h => { const t = topSet(h.log.sets); if (t && t.e1rm > best) best = t.e1rm; });
    if (best > 0) current = round05(reps === 1 ? best : best / (1 + reps / 30));
  }

  const weeksLeft = goal.date ? daysBetween(today, goal.date) / 7 : null;
  const out = { current, target, weeksLeft, pct: 0, need: null, perWeek: null, perMonth: null,
    status: 'nodata', aggressive: false };
  if (current === null || !(target > 0)) return out;

  out.pct = Math.max(0, Math.min(1, current / target));
  out.need = Math.round((target - current) * 10) / 10;
  if (out.need <= 0) { out.status = 'achieved'; return out; }
  if (weeksLeft === null) { out.status = 'nodate'; return out; }
  if (weeksLeft <= 0) { out.status = 'past'; return out; }

  out.status = 'ok';
  out.perWeek = Math.round(out.need / weeksLeft * 10) / 10;
  out.perMonth = Math.round(out.perWeek * (52 / 12) * 10) / 10;
  out.aggressive = goal.type === 'run' ? out.perWeek > current * 0.1 : out.perWeek > 5;
  return out;
}

// Weeks (Sun-Sat) of 'YYYY-MM-DD' strings for a month; null for padding cells.
function monthMatrix(year, month0) {
  const pad = n => String(n).padStart(2, '0');
  const lead = new Date(year, month0, 1).getDay();
  const count = new Date(year, month0 + 1, 0).getDate();
  const cells = Array(lead).fill(null);
  for (let d = 1; d <= count; d++) cells.push(`${year}-${pad(month0 + 1)}-${pad(d)}`);
  while (cells.length % 7) cells.push(null);
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

if (typeof module !== 'undefined') module.exports = {
  ratingFor, parseOFF, parseImport,
  e1rm, topSet, keyOf, daysBetween, historyFor, suggestNext, goalProgress, monthMatrix
};
