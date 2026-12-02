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
  const num = k => (q.has(k) && q.get(k) !== '' && !isNaN(Number(q.get(k)))) ? Number(q.get(k)) : null;
  const activity = {};
  const map = { steps: 'steps', cal: 'activeCalories', ex: 'exerciseMinutes', stand: 'standHours', hr: 'heartRate', rhr: 'restingHeartRate' };
  let any = false;
  for (const [param, key] of Object.entries(map)) {
    const v = num(param);
    if (v !== null) { activity[key] = Math.round(v); any = true; }
  }
  const workouts = [];
  (q.get('workouts') || '').split(';').forEach(w => {
    const [name, min, kcal, mi] = w.split('|');
    if (name && name.trim() && !isNaN(Number(min))) {
      workouts.push({
        name: name.trim(), minutes: Number(min),
        kcal: kcal && !isNaN(Number(kcal)) ? Number(kcal) : null,
        miles: mi && !isNaN(Number(mi)) ? Number(mi) : null
      });
    }
  });
  return { activity: any ? activity : null, workouts };
}

if (typeof module !== 'undefined') module.exports = { ratingFor, parseOFF, parseImport };
