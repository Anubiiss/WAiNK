/* WAiNK Cloudflare Worker + SQLite Durable Object (10 Hz WebSockets) */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

/* ============================================================
   AI SPECS & GEARBOX HELPERS (ported verbatim from server.js)
============================================================ */
function parseSpecNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  const s = String(v ?? '').replace(/,/g, '').trim();
  const m = s.match(/-?\d+(?:\.\d+)?/);
  return m ? parseFloat(m[0]) : NaN;
}

function sanitizeGearboxSpecs(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawTx = String(raw.transmission || '').trim().slice(0, 48);
  const redlineNum = parseSpecNumber(raw.redline);
  const redline = (Number.isFinite(redlineNum) && redlineNum >= 4000 && redlineNum <= 12500)
    ? Math.round(redlineNum / 50) * 50
    : null;
  const fdNum = parseSpecNumber(raw.finalDrive);
  const finalDrive = (Number.isFinite(fdNum) && fdNum >= 1.5 && fdNum <= 9.5)
    ? Math.round(fdNum * 1000) / 1000
    : null;
  let gearRatios = null;
  if (Array.isArray(raw.gearRatios) && raw.gearRatios.length >= 1 && raw.gearRatios.length <= 10) {
    const cleaned = raw.gearRatios
      .map(parseSpecNumber)
      .filter(v => Number.isFinite(v) && v >= 0.35 && v <= 8.5)
      .map(v => Math.round(v * 1000) / 1000);
    if (cleaned.length === raw.gearRatios.length) {
      let nonIncreasing = true;
      for (let i = 1; i < cleaned.length; i++) {
        if (cleaned[i] > cleaned[i - 1] + 0.05) { nonIncreasing = false; break; }
      }
      if (nonIncreasing) gearRatios = cleaned;
    }
  }
  if (!gearRatios && !redline && !rawTx) return null;
  const tdNum = parseSpecNumber(raw.tireDiameterIn);
  const tireDiameterIn = (Number.isFinite(tdNum) && tdNum >= 20 && tdNum <= 36)
    ? Math.round(tdNum * 10) / 10
    : null;
  return {
    transmission: rawTx || null,
    redline,
    finalDrive,
    gearRatios,
    tireDiameterIn,
  };
}

function inferEngineSound(t) {
  t = String(t || '').toLowerCase();
  const hasTurbo = /\b(turbo|turbocharged|twin[- ]?turbo|bi[- ]?turbo|biturbo|ecoboost)\b/.test(t);
  const hasSuper = /\b(supercharg|supercharged|kompressor|blower)\b/.test(t);
  if (/\b(tesla|lucid|taycan|rivian|e-tron|etron|model [s3xy]|ioniq 5 n|ev|electric)\b/.test(t)) return 'ev';
  if (/\b(rx-?7|rx-?8|rotary|wankel)\b/.test(t)) return 'rotary';
  if (/\b(v12|v-12|aventador|revuelto|murcielago|812|f12|pagani|huayra)\b/.test(t)) return 'v12';
  if (/\b(v10|v-10|huracan|r8\s*v10|lfa|viper|gallardo)\b/.test(t)) return 'v10';
  if (/\b(flat[- ]?6|boxer[- ]?6|911|gt3|gt2|boxster|cayman|carrera)\b/.test(t)) return 'flat6';

  const isI6Model = /\b(gr\s*supra|a90|mk5\s*supra|b58|s58|2jz-?gte|rb26|m340i|m440i|g80|f80|gt\s*53|cls\s*53|e\s*53|gle\s*53|cle\s*53|amg.*53|skyline\s*gt-?r|r32|r33|r34)\b/.test(t);
  const isI6Text = /\b(i6|inline[- ]?6|inline[- ]?six|straight[- ]?6|straight[- ]?six)\b/.test(t);
  if (/\b(e46\s*m3|e36\s*m3|e30\s*m3|240z|260z|280z|s54|s50|m50|m52|m54)\b/.test(t)) return 'i6';
  if (isI6Model) return 'i6_turbo';
  if (isI6Text) return hasTurbo ? 'i6_turbo' : 'i6';

  const isV8Text = /\b(v8|v-8)\b/.test(t);
  if ((hasSuper && isV8Text) || /\b(hellcat|demon|redeye|trackhawk|trx|zl1|gt500|c7\s*z06|zr1)\b/.test(t)) return 'v8_super';
  if ((hasTurbo && isV8Text) || /\b(ferrari\s*(roma|488|f8|sf90|portofino|california)|amg.*(63|gt\s*63|gt\s*r)|\bm5\b|\bm8\b|\brs6\b|\brs7\b|mclaren|720s|765lt)\b/.test(t)) return 'v8_turbo';
  if (/\b(e92\s*m3|e90\s*m3|c63.*6\.2|w204|458|f430|360\s*modena|r8\s*v8|granturismo|vantage\s*v8)\b/.test(t)) return 'v8_euro';
  if (isV8Text || /\b(mustang|camaro|challenger|charger.*(r\/t|srt|hemi|scat)|corvette|chevelle|nova|fox body|hemi)\b/.test(t)) return 'v8_muscle';

  const isV6Text = /\b(v6|v-6)\b/.test(t);
  if ((hasSuper && isV6Text) || /\b(lotus\s*evora|evora\s*400|f-?type\s*v6|b8.*s4|b8.*s5)\b/.test(t)) return 'v6_super';
  if ((hasTurbo && isV6Text) || /\b(ford\s*gt|gt-?r|r35|nsx|giulia.*qv|quadrifoglio|amg.*43|ecoboost)\b/.test(t)) return 'v6_turbo';
  if (isV6Text || /\b(chrysler\s*300|charger|350z|370z|3\.6l|3\.5l)\b/.test(t)) return 'v6';

  if (/\b(wrx|sti|evo|lancer|type\s*r|golf\s*r|gti|a45|gr\s*yaris|gr\s*corolla)\b/.test(t) || (hasTurbo && /\b(i4|inline[- ]?4|4[- ]?cyl|four[- ]?cyl|2\.0t|1\.6t|1\.8t)\b/.test(t))) return 'i4_turbo';
  if (/\b(s2000|miata|mx-?5|civic\s*si|integra|rsx|celica|mr2|brz|gr86|\b86\b|s2k)\b/.test(t)) return 'i4';
  if (/\b(m3|m4|supra)\b/.test(t)) return hasTurbo ? 'i6_turbo' : 'i6';
  return 'commuter';
}

/* ============================================================
   DYNAMIC AUTHENTIC BRAND SVG FETCH (no hardcoded logos)
============================================================ */
const brandLogoCache = new Map();

function sanitizeBrandLogoSvg(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  const sIdx = trimmed.toLowerCase().indexOf('<svg');
  const eIdx = trimmed.toLowerCase().lastIndexOf('</svg>');
  if (sIdx < 0 || eIdx < 0 || eIdx <= sIdx) return null;
  const slice = trimmed.slice(sIdx, eIdx + 6);
  if (/<(script|foreignobject|iframe|object|embed|image|link|style)/i.test(slice)) return null;
  if (/on[a-z]+\s*=|javascript:|data:/i.test(slice)) return null;
  return slice.slice(0, 60000);
}

function normalizeSvgForTint(clean) {
  return clean.replace(/<svg\b([^>]*)>/i, (m, attrs) => {
    const a = attrs
      .replace(/\s*(width|height)="[^"]*"/gi, '')
      .replace(/\s*(width|height)='[^']*'/gi, '')
      .replace(/\s*fill="[^"]*"/gi, '')
      .replace(/\s*fill='[^']*'/gi, '');
    return `<svg${a} fill="currentColor">`;
  });
}

function buildBrandSlugs(makeStr) {
  const raw = String(makeStr || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .trim();
  const hyph = raw.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const flat = hyph.replace(/-/g, '');
  const set = new Set();
  const add = (s) => { if (s) set.add(s); };
  add(hyph); add(flat);
  if (flat === 'mercedesbenz' || flat === 'merc' || flat === 'amg') { add('mercedes-benz'); add('mercedes'); add('mercedesbenz'); }
  if (flat === 'vw') add('volkswagen');
  if (flat === 'chevy' || flat === 'corvette' || flat === 'camaro') { add('chevrolet'); add('corvette'); }
  if (flat === 'srt') add('dodge');
  if (flat === 'rangerover') { add('land-rover'); add('landrover'); }
  if (flat === 'rollsroycemotorcars') { add('rolls-royce'); add('rollsroyce'); }
  if (flat === 'aston') { add('aston-martin'); add('astonmartin'); }
  return [...set];
}

async function fetchUrlWithTimeout(url, ms = 3500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'WAiNK-App/1.0 (Cloudflare Workers)' },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAuthenticBrandSvg(makeStr) {
  const key = String(makeStr || '').trim().toLowerCase();
  if (!key) return null;
  if (brandLogoCache.has(key)) return brandLogoCache.get(key);

  const slugs = buildBrandSlugs(makeStr);
  const candidates = [];
  for (const s of slugs) {
    candidates.push({ source: 'thesvg', url: `https://cdn.jsdelivr.net/gh/glincker/thesvg@main/public/icons/${encodeURIComponent(s)}/mono.svg` });
    candidates.push({ source: 'thesvg', url: `https://cdn.jsdelivr.net/gh/glincker/thesvg@main/public/icons/${encodeURIComponent(s)}/default.svg` });
    candidates.push({ source: 'simpleicons', url: `https://cdn.simpleicons.org/${encodeURIComponent(s)}/ffffff` });
    candidates.push({ source: 'simpleicons', url: `https://cdn.jsdelivr.net/npm/simple-icons@latest/icons/${encodeURIComponent(s)}.svg` });
  }

  for (const c of candidates) {
    try {
      const resp = await fetchUrlWithTimeout(c.url, 3200);
      if (!resp.ok) continue;
      const clean = sanitizeBrandLogoSvg(await resp.text());
      if (!clean) continue;
      const out = { svg: normalizeSvgForTint(clean), source: c.source };
      brandLogoCache.set(key, out);
      return out;
    } catch {}
  }

  try {
    const q = encodeURIComponent(`${makeStr} car logo svg`);
    const wmUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${q}&gsrnamespace=6&gsrlimit=4&prop=imageinfo&iiprop=url|mime&format=json`;
    const resp = await fetchUrlWithTimeout(wmUrl, 4000);
    if (resp.ok) {
      const data = await resp.json();
      const pages = Object.values((data.query && data.query.pages) || {});
      for (const p of pages) {
        const info = p.imageinfo && p.imageinfo[0];
        if (!info || info.mime !== 'image/svg+xml' || !info.url) continue;
        const svgResp = await fetchUrlWithTimeout(info.url, 3500);
        if (!svgResp.ok) continue;
        const clean = sanitizeBrandLogoSvg(await svgResp.text());
        if (!clean) continue;
        const out = { svg: normalizeSvgForTint(clean), source: 'wikimedia' };
        brandLogoCache.set(key, out);
        return out;
      }
    }
  } catch {}

  return null;
}

/* ============================================================
   AI ENDPOINT HANDLERS
============================================================ */

async function callGeminiWithFallback(env, payload) {
  const apiKey = (env.GEMINI_API_KEY || '').trim();
  const primary = (env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
  const candidates = [...new Set([primary, 'gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash'])];
  let lastResponse = null;
  let lastModel = primary;
  for (const m of candidates) {
    lastModel = m;
    const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (response.ok) return { response, model: m };
    lastResponse = response;
    // Retry next fallback model on temporary overload (503), rate limit (429), or retired model (404)
    if (response.status === 503 || response.status === 429 || response.status === 404) {
      continue;
    }
    return { response, model: m };
  }
  return { response: lastResponse, model: lastModel };
}

async function handleIdentify(request, env) {
  const apiKey = (env.GEMINI_API_KEY || '').trim();
  const model = (env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
  const { imageBase64, mimeType } = await readJson(request);
  if (!imageBase64) return jsonResponse({ error: 'No image data received.' }, 400);
  if (!apiKey) {
    return jsonResponse({
      error: 'GEMINI_API_KEY is not set on Cloudflare. Add it under Worker Settings → Variables and Secrets.',
    }, 503);
  }

  const prompt = [
    'Identify the exact vehicle in this image. Be strictly honest—do NOT guess a sports car if it is a sedan, hatchback, SUV, or van (e.g., Nissan Sunny, Toyota Camry, Hyundai H1).',
    'If no vehicle is clearly visible in the photo, return {"error": "No vehicle detected in this image."}.',
    'Otherwise return ONLY a valid JSON object matching this exact schema (no markdown fences):',
    '{',
    '  "name": "Make Model (e.g. Nissan Sunny, Hyundai H-1, Porsche 911 GT3 RS)",',
    '  "make": "Exact manufacturer/brand name (e.g. Nissan, Hyundai, Porsche)",',
    '  "year": 2020,',
    '  "generation": "7th-gen-facelift-2015-2023",',
    '  "trim": "Short trim/engine summary",',
    '  "hp": 109,',
    '  "hpLabel": "109 HP",',
    '  "accel": 12.2,',
    '  "priceUSD": 13500,',
    '  "priceSAR": 50625,',
    '  "theftRisk": 2,',
    '  "theftMethod": "hotwire | key_clone | car_hacking",',
    '  "inMotion": false,',
    '  "modType": "none | drag | drift | stance",',
    '  "carColor": "#ffffff",',
    '  "transmission": "6-Speed Manual | 8-Speed DCT | Single-Speed EV | etc.",',
    '  "redline": 7000,',
    '  "finalDrive": 3.73,',
    '  "gearRatios": [3.643, 2.08, 1.361, 1.024, 0.83, 0.686],',
    '  "tireDiameterIn": 26.5,',
    '  "rarity": "common | uncommon | rare | epic | legendary | collectors",',
    '  "rarityNote": "Short 2-3 word rarity tag",',
    '  "description": "One concise sentence describing the vehicle."',
    '}',
    'Use theftRisk as an integer 1 to 5. Use priceSAR = round(priceUSD * 3.75).',
    'generation rule: Provide a short lowercase canonical chassis/generation/facelift slug so different generations or major facelifts never group together, while different trims/specs/colors in the same generation share the exact same slug. Example: Dodge Charger 1968-1970 = "2nd-gen-1968-1970", 2011-2014 = "7th-gen-pre-2011-2014", 2015-2023 = "7th-gen-face-2015-2023" (facelift counts as a separate generation!). Mustang 2015-2017 = "s550-pre-2015-2017", 2018-2023 = "s550-face-2018-2023".',
    'Pricing rule: For cars UNDER 5 years old (2022 or newer), base priceUSD and priceSAR strictly on the current USED / secondary market value rather than new MSRP. For older cars (5+ years old) and classics/collectors, estimate typical clean-example current market or auction value.',
    'theftMethod rules: "hotwire" (classic/vintage cars without modern immobilizers, typically pre-1998), "key_clone" (keyless-entry / push-button start cars vulnerable to relay/fob cloning), "car_hacking" (connected EVs, software-defined cars, or high-end exotics vulnerable to CAN-bus/digital exploits).',
    'inMotion rule: true if the car appears to be moving/driving on a road—including rolling shots taken from inside another moving car (side mirror, window pillar, or dashboard visible), motion blur on the asphalt/background/wheels, highway or multi-lane road driving at night with streaked lights, or active taillights/brake lights on an open road. false ONLY if clearly parked/stationary.',
    'modType rule: Look carefully for obvious aftermarket builds—do NOT mark heavily modified cars as "none". "drag" (fat rear drag slicks/beadlocks, parachute or chute mount, large pro-stock/drag rear wing or extended ducktail, MISSING HOOD / exposed engine bay / visible supercharger, blower, or turbo piping, cowl hood, hood-exit exhaust, wheelie bars, windshield build banners like "BUILT NOT BOUGHT"), "drift" (aggressive angle kit, drift livery/rear wing, widebody overfenders, stripped/caged interior, bash bar), "stance" (extremely lowered/slammed, deep negative camber, stretched tires, tucked fitment/air suspension), or "none" ONLY if genuinely stock or minor cosmetic accents.',
    'engineSound rule: pick the single closest engine exhaust archetype: v8_muscle, v8_super, v8_turbo, v8_euro, v10, v12, flat6, i6_turbo, i6, v6_super, v6_turbo, v6, i4_turbo, i4, rotary, ev, or commuter.',
    'carColor rule: dominant exterior paint color as a bright, readable 6-digit hex code (e.g. "#f8fafc" for white/silver, "#ef4444" for red, "#3b82f6" for blue, "#f59e0b" for yellow/orange; for black cars use "#cbd5e1" so glowing text stays visible).',
    'gearbox rule: Provide authentic published manufacturer transmission specs for the EXACT identified model, year, and trim: transmission (short name), redline (integer RPM), finalDrive (ratio number), and gearRatios (array of forward gear ratios from 1st gear descending to top gear). For single-speed EVs, set transmission to "Single-Speed EV", redline to 10000, and gearRatios to [1.0].',
    'Rarity rules (be generous with vintage classics): common, uncommon, rare, epic, legendary, collectors (30+ year old classics/muscle cars/heritage legends are collectors).',
  ].join('\n');

  try {
    const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
    const { response, model: usedModel } = await callGeminiWithFallback(env, {
      contents: [{
        parts: [
          { text: prompt },
          { inline_data: { mime_type: mimeType || 'image/jpeg', data: cleanBase64 } },
        ],
      }],
      generationConfig: { responseMimeType: 'application/json' },
    });

    if (!response.ok) {
      let friendly = `Vision API error (${response.status}).`;
      if (response.status === 400 || response.status === 403) {
        friendly = 'Invalid or unauthorized GEMINI_API_KEY. Check your Worker Secrets in Cloudflare.';
      } else if (response.status === 404) {
        friendly = `Model "${usedModel}" not found. Try setting GEMINI_MODEL=gemini-3.5-flash-lite.`;
      } else if (response.status === 429) {
        friendly = 'Gemini API rate limit or quota exceeded. Please try again shortly.';
      } else if (response.status === 503) {
        friendly = 'Gemini AI is temporarily busy (503). Please try again in a few seconds.';
      }
      return jsonResponse({ error: friendly }, 502);
    }

    const data = await response.json();
    let rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) return jsonResponse({ error: 'Empty response from AI Vision model.' }, 502);

    rawText = rawText.trim().replace(/^```json\s*/i, '').replace(/```$/, '').trim();
    const parsed = JSON.parse(rawText);
    if (parsed.error) return jsonResponse({ error: String(parsed.error) }, 422);

    const validRarities = ['common', 'uncommon', 'rare', 'epic', 'legendary', 'collectors'];
    const year = Number(parsed.year) || new Date().getFullYear();
    let rarity = validRarities.includes(String(parsed.rarity).toLowerCase())
      ? String(parsed.rarity).toLowerCase()
      : 'common';
    if (year > 1900 && year <= new Date().getFullYear() - 30 && rarity !== 'collectors') {
      rarity = 'collectors';
    }

    const validMethods = ['hotwire', 'key_clone', 'car_hacking'];
    const rawMethod = String(parsed.theftMethod || '').toLowerCase();
    const theftMethod = validMethods.includes(rawMethod)
      ? rawMethod
      : (year < 1998 ? 'hotwire' : year >= 2022 ? 'car_hacking' : 'key_clone');

    const carMetaText = `${parsed.name || ''} ${parsed.trim || ''} ${parsed.rarityNote || ''} ${parsed.description || ''}`;
    let inMotion = Boolean(parsed.inMotion);
    if (!inMotion && !/\bparked\b/i.test(carMetaText) && /\b(in\s*motion|moving|driving|cruising|speeding|rolling\s*shot|highway|freeway|open\s*road)\b/i.test(carMetaText)) {
      inMotion = true;
    }

    const validMods = ['none', 'drag', 'drift', 'stance'];
    const rawMod = String(parsed.modType || 'none').toLowerCase();
    let modType = validMods.includes(rawMod) ? rawMod : 'none';
    if (modType === 'none') {
      if (/\b(drag|pro[- ]?stock|parachute|chute|wheelie\s*bar|slicks|beadlock|blower|supercharg|missing\s*hood|no\s*hood|exposed\s*engine|turbo\s*build|hood[- ]?exit|built\s*not\s*bought)\b/i.test(carMetaText)) {
        modType = 'drag';
      } else if (/\b(drift|angle\s*kit|bash\s*bar|drift\s*wing)\b/i.test(carMetaText)) {
        modType = 'drift';
      } else if (/\b(stance|slammed|camber|bagged|air\s*ride|air\s*suspension|stretched\s*tires)\b/i.test(carMetaText)) {
        modType = 'stance';
      } else if (/\bmodified\b/i.test(carMetaText) && /\b(mustang|fox\s*body|camaro|charger|challenger|corvette|chevelle|nova|firebird|trans\s*am)\b/i.test(carMetaText)) {
        modType = 'drag';
      }
    }

    const rawColor = String(parsed.carColor || '').trim();
    const carColor = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor : '#f8fafc';
    const validSounds = ['v8_muscle', 'v8_super', 'v8_turbo', 'v8_euro', 'v10', 'v12', 'flat6', 'i6_turbo', 'i6', 'v6_super', 'v6_turbo', 'v6', 'i4_turbo', 'i4', 'rotary', 'ev', 'commuter'];
    const rawSound = String(parsed.engineSound || '').toLowerCase().trim();
    const soundText = `${parsed.name || ''} ${parsed.trim || ''} ${parsed.description || ''}`.toLowerCase();
    const inferredSound = inferEngineSound(soundText);
    const engineSound = inferredSound !== 'commuter' ? inferredSound : (validSounds.includes(rawSound) ? rawSound : 'commuter');

    const carName = String(parsed.name || 'Unknown Vehicle');
    let description = String(parsed.description || 'Identified via WAiNK Vision AI.');
    let priceOverride = null;
    if (/chrysler\s*300/i.test(carName)) {
      if (rarity === 'common') rarity = 'uncommon';
      description = "Even though it's common traffic it's a stylish and spacious full-size American sedan parked on a city street at night.";
    }
    const hexM = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(carColor);
    const isRedColor = hexM && (() => {
      const r = parseInt(hexM[1], 16), g = parseInt(hexM[2], 16), b = parseInt(hexM[3], 16);
      return r >= 145 && r > g * 1.45 && r > b * 1.45;
    })();
    if (/camaro/i.test(carName) && isRedColor) priceOverride = "Daddy's money";

    const priceUSD = Math.max(0, Number(parsed.priceUSD) || 15000);
    const priceSAR = Number(parsed.priceSAR) || Math.round(priceUSD * 3.75);
    const hp = Math.max(30, Number(parsed.hp) || 120);

    const rawMake = String(parsed.make || '').trim();
    const carMake = rawMake || (carName.split(/\s+/)[0] || '');
    const fetchedLogo = await fetchAuthenticBrandSvg(carMake);

    return jsonResponse({
      mode: 'ai',
      car: {
        id: 'ai-' + Date.now(),
        name: carName,
        make: carMake,
        brandLogoSvg: fetchedLogo ? fetchedLogo.svg : null,
        brandLogoSource: fetchedLogo ? fetchedLogo.source : null,
        year,
        generation: String(parsed.generation || '').trim().toLowerCase().replace(/[^a-z0-9\-_]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || null,
        trim: String(parsed.trim || 'Detected Spec'),
        hp,
        hpLabel: String(parsed.hpLabel || `${hp} HP`),
        accel: Math.max(1.5, Number(parsed.accel) || 9.0),
        priceUSD,
        priceSAR,
        priceOverride,
        theftRisk: Math.min(5, Math.max(1, Math.round(Number(parsed.theftRisk) || 2))),
        theftMethod,
        inMotion,
        modType,
        carColor,
        engineSound,
        ...(sanitizeGearboxSpecs(parsed) || {}),
        rarity,
        rarityNote: String(parsed.rarityNote || 'AI Verified'),
        description,
      },
    });
  } catch (err) {
    return jsonResponse({ error: 'Could not parse AI Vision response. Please try a clearer photo.' }, 500);
  }
}

async function handleSpecChange(request, env) {
  const apiKey = (env.GEMINI_API_KEY || '').trim();
  const model = (env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
  const { imageBase64, mimeType, currentCar } = await readJson(request);
  if (!imageBase64) return jsonResponse({ error: 'Missing imageBase64' }, 400);
  if (!apiKey) return jsonResponse({ error: 'GEMINI_API_KEY is not configured.' }, 503);

  const carInfo = currentCar || {};
  const prompt = [
    'You are WAiNK Spec Verifier, an automotive emblem, badge, engine bay plaque, and spec-tag expert.',
    `The user previously spotted this car: ${carInfo.year || ''} ${carInfo.name || 'Unknown'} (${carInfo.trim || 'Base'}).`,
    'Inspect this close-up photo of an emblem, badge, trim tag, window sticker, engine plaque, or interior detail.',
    'Update the car specifications based strictly on what the badge/tag/emblem reveals.',
    'If unreadable or not a badge/spec tag, return updated:false and explain why in note.',
    'Return ONLY raw valid JSON (no markdown fences):',
    '{ "updated": true, "note": "short reason", "name": "Make Model", "year": "YYYY", "trim": "Exact Trim / Engine", "hp": 300, "hpLabel": "300 HP", "accel": 5.2, "priceUSD": 45000, "rarity": "common|uncommon|rare|epic|legendary|collectors", "rarityNote": "short label", "theftRisk": 3, "theftMethod": "hotwire|key_clone|car_hacking", "description": "1-2 sentence accurate bio including engine layout", "engineSound": "v8_muscle|v8_super|v8_turbo|v8_euro|v10|v12|flat6|i6_turbo|i6|v6_super|v6_turbo|v6|i4_turbo|i4|rotary|ev|commuter" }',
  ].join('\n');

  try {
    const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
    const { response } = await callGeminiWithFallback(env, {
      contents: [{
        parts: [
          { text: prompt },
          { inline_data: { mime_type: mimeType || 'image/jpeg', data: cleanBase64 } },
        ],
      }],
      generationConfig: { response_mime_type: 'application/json' },
    });
    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      return jsonResponse({ error: `AI Vision error: ${errText.slice(0, 200)}` }, response.status);
    }
    const data = await response.json();
    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const parsed = JSON.parse(raw.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim());

    const validRarities = ['common', 'uncommon', 'rare', 'epic', 'legendary', 'collectors'];
    let rarity = validRarities.includes(parsed.rarity) ? parsed.rarity : (carInfo.rarity || 'common');
    const yearStr = String(parsed.year || carInfo.year || '');
    const yearNum = parseInt(yearStr.slice(0, 4), 10);
    if (!Number.isNaN(yearNum) && (new Date().getFullYear() - yearNum) >= 30) rarity = 'collectors';

    const hp = Math.max(30, Number(parsed.hp) || Number(carInfo.hp) || 150);
    const priceUSD = Math.max(0, Number(parsed.priceUSD) || Number(carInfo.priceUSD) || 15000);
    const validMethods = ['hotwire', 'key_clone', 'car_hacking'];

    return jsonResponse({
      updated: parsed.updated !== false,
      note: String(parsed.note || 'Specs updated from badge/tag.'),
      patch: {
        name: String(parsed.name || carInfo.name || 'Unknown Vehicle'),
        year: yearStr || '2020',
        trim: String(parsed.trim || carInfo.trim || 'Updated Spec'),
        hp,
        hpLabel: String(parsed.hpLabel || `${hp} HP`),
        accel: Math.max(1.5, Number(parsed.accel) || Number(carInfo.accel) || 7.0),
        priceUSD,
        priceSAR: Math.round(priceUSD * 3.75),
        rarity,
        rarityNote: String(parsed.rarityNote || carInfo.rarityNote || 'Spec Verified'),
        theftRisk: Math.min(5, Math.max(1, Math.round(Number(parsed.theftRisk) || Number(carInfo.theftRisk) || 2))),
        theftMethod: validMethods.includes(parsed.theftMethod) ? parsed.theftMethod : (carInfo.theftMethod || 'key_clone'),
        description: String(parsed.description || carInfo.description || ''),
        engineSound: String(parsed.engineSound || ''),
      },
    });
  } catch {
    return jsonResponse({ error: 'Could not read badge or spec tag. Try a closer, clearer shot.' }, 500);
  }
}

async function handleVerifyCarPhoto(request, env) {
  const apiKey = (env.GEMINI_API_KEY || '').trim();
  const model = (env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
  const { imageBase64, mimeType, currentCar } = await readJson(request);
  if (!imageBase64) return jsonResponse({ error: 'Missing imageBase64' }, 400);
  if (!apiKey) return jsonResponse({ error: 'GEMINI_API_KEY is not configured.' }, 503);

  const carInfo = currentCar || {};
  const prompt = [
    `The user is adding an extra photo to their Garage card for: ${carInfo.year || ''} ${carInfo.name || 'Unknown'} (${carInfo.trim || ''}).`,
    'Check if this photo reasonably shows the SAME car model/generation.',
    'Reject only if it clearly shows a DIFFERENT car model or is not a car photo at all.',
    'Return ONLY raw JSON (no markdown fences): { "match": true, "reason": "short 1-line explanation" }',
  ].join('\n');

  try {
    const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
    const { response } = await callGeminiWithFallback(env, {
      contents: [{
        parts: [
          { text: prompt },
          { inline_data: { mime_type: mimeType || 'image/jpeg', data: cleanBase64 } },
        ],
      }],
      generationConfig: { response_mime_type: 'application/json' },
    });
    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      return jsonResponse({ error: `AI Vision error: ${errText.slice(0, 200)}` }, response.status);
    }
    const data = await response.json();
    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const parsed = JSON.parse(raw.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim());
    return jsonResponse({
      match: Boolean(parsed.match),
      reason: String(parsed.reason || (parsed.match ? 'Photo verified!' : 'Does not match this car.')),
    });
  } catch {
    return jsonResponse({ error: 'Could not verify photo right now.' }, 500);
  }
}

async function handleBrandLogo(request) {
  try {
    const body = await readJson(request);
    const make = String(body.make || '').trim();
    if (!make) return jsonResponse({ error: 'Missing make' }, 400);
    const found = await fetchAuthenticBrandSvg(make);
    if (!found) return jsonResponse({ error: 'Authentic SVG not found' }, 404);
    return jsonResponse({ make, brandLogoSvg: found.svg, brandLogoSource: found.source });
  } catch {
    return jsonResponse({ error: 'Brand logo lookup failed' }, 500);
  }
}

async function handleGearRatios(request, env) {
  const apiKey = (env.GEMINI_API_KEY || '').trim();
  const model = (env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
  if (!apiKey) return jsonResponse({ ok: false, error: 'GEMINI_API_KEY is not configured.' }, 503);

  try {
    const body = await readJson(request);
    const name = String(body.name || '').trim().slice(0, 80);
    const year = Number(body.year || 0) || '';
    const trim = String(body.trim || '').trim().slice(0, 60);
    if (!name) return jsonResponse({ ok: false, error: 'Missing car name' }, 400);

    const prompt = [
      `Return the authentic published manufacturer transmission specifications for: ${year ? year + ' ' : ''}${name}${trim ? ' (' + trim + ')' : ''}.`,
      'Return ONLY a valid JSON object matching this exact schema (no markdown fences):',
      '{',
      '  "transmission": "Short transmission name (e.g. 7-Speed PDK, 6-Speed Manual, 8-Speed Auto, Single-Speed EV)",',
      '  "redline": 7000,',
      '  "finalDrive": 3.73,',
      '  "gearRatios": [3.643, 2.08, 1.361, 1.024, 0.83, 0.686],',
      '  "tireDiameterIn": 26.5',
      '}',
      'gearRatios must be the forward gear ratios from 1st gear descending to top gear (numeric array, 1-10 gears). For single-speed EVs use gearRatios: [1.0] and redline: 10000.',
    ].join('\n');

    const { response } = await callGeminiWithFallback(env, {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json' },
    });
    if (!response.ok) return jsonResponse({ ok: false, error: `Gear ratio lookup failed (${response.status})` }, 502);

    const data = await response.json();
    let rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) return jsonResponse({ ok: false, error: 'Empty AI response' }, 502);
    rawText = rawText.trim().replace(/^```json\s*/i, '').replace(/```$/, '').trim();
    const specs = sanitizeGearboxSpecs(JSON.parse(rawText));
    if (!specs || !specs.gearRatios) {
      return jsonResponse({ ok: false, error: 'Could not determine valid gear ratios' }, 422);
    }
    return jsonResponse({ ok: true, ...specs });
  } catch {
    return jsonResponse({ ok: false, error: 'Gear ratio lookup failed' }, 500);
  }
}

/* ============================================================
   DURABLE OBJECT: RaceRoom (SQLite-backed + 10 Hz WebSockets)
   Strips car.image from live progress broadcasts (~99% BW cut)
============================================================ */
function sanitizeRaceCar(car) {
  if (!car || typeof car !== 'object') return null;
  return {
    uid: String(car.uid || ''),
    name: String(car.name || 'Unknown Car').slice(0, 60),
    year: Number(car.year) || 2020,
    trim: String(car.trim || '').slice(0, 50),
    hp: Math.max(40, Math.min(3000, Number(car.hp) || 200)),
    accel: Math.max(1.2, Math.min(25, Number(car.accel) || 7.5)),
    priceUSD: Math.max(0, Number(car.priceUSD) || 0),
    priceSAR: Math.max(0, Number(car.priceSAR) || 0),
    rarity: String(car.rarity || 'common'),
    rarityNote: String(car.rarityNote || '').slice(0, 40),
    theftRisk: Math.min(5, Math.max(1, Math.round(Number(car.theftRisk) || 2))),
    theftMethod: String(car.theftMethod || 'key_clone'),
    modType: String(car.modType || 'none'),
    ...(sanitizeGearboxSpecs(car) || {}),
    description: String(car.description || '').slice(0, 220),
    generation: car.generation || null,
    image: typeof car.image === 'string' && car.image.length < 300000 ? car.image : '',
  };
}

function sanitizeRoom(room, { light = false } = {}) {
  return {
    code: room.code,
    mode: room.mode,
    pinkSlip: Boolean(room.pinkSlip),
    status: room.status,
    circuitIdx: Number(room.circuitIdx) || 0,
    rarityLock: room.rarityLock || 'open',
    serverNow: Date.now(),
    raceStartMs: room.raceStartMs || null,
    winnerId: room.winnerId || null,
    trackSeed: room.trackSeed,
    _light: light,
    players: room.players.map(p => ({
      id: p.id,
      name: p.name,
      isHost: p.isHost,
      isBot: Boolean(p.isBot),
      ready: Boolean(p.ready),
      // Omit car (and its ~300 KB base64 image) on live 10 Hz progress ticks
      ...(light ? {} : { car: p.car }),
      mods: Array.isArray(p.mods) ? p.mods : [],
      progress: Number(p.progress) || 0,
      progressAtMs: Number(p.progressAtMs) || 0,
      speed: Number(p.speed) || 0,
      finishMs: p.finishMs || null,
      bonusCount: Number(p.bonusCount) || 0,
      crashed: Boolean(p.crashed),
      swayY: Number(p.swayY) || 0,
      spinDeg: Number(p.spinDeg) || 0,
      burnout: Boolean(p.burnout),
      boosting: Boolean(p.boosting),
      rematchReady: Boolean(p.rematchReady),
    })),
  };
}

export class RaceRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.room = null;
  }

  async ensureLoaded() {
    if (!this.room) {
      this.room = await this.ctx.storage.get('room');
    }
    return this.room;
  }

  async saveRoom() {
    if (this.room) {
      await this.ctx.storage.put('room', this.room);
    }
  }

  broadcast(room, { light = false } = {}) {
    if (!room) return;
    const payload = JSON.stringify({ type: 'room', room: sanitizeRoom(room, { light }) });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(payload);
      } catch {
        try { ws.close(1011, 'Send failed'); } catch {}
      }
    }
  }

  applyProgress(room, msg) {
    const p = room.players.find(x => x.id === msg.playerId);
    if (!p) return false;
    const maxProg = room.mode === 'track' ? 3 : 1;
    const incomingProg = Math.max(0, Math.min(maxProg, Number(msg.progress) || 0));
    if (!p.finishMs) {
      p.progress = Math.max(p.progress || 0, incomingProg);
    }
    p.progressAtMs = Date.now();
    p.speed = Math.max(0, Math.round(Number(msg.speed) || 0));
    p.crashed = Boolean(msg.crashed);
    if (typeof msg.swayY === 'number') p.swayY = Math.max(-60, Math.min(60, msg.swayY));
    if (typeof msg.spinDeg === 'number') p.spinDeg = Math.max(-90, Math.min(90, msg.spinDeg));
    p.burnout = Boolean(msg.burnout);
    p.boosting = Boolean(msg.boosting);
    if (typeof msg.bonusCount === 'number') p.bonusCount = msg.bonusCount;

    let finishedChanged = false;
    if (msg.finishMs && !p.finishMs) {
      p.finishMs = Math.max(100, Math.round(Number(msg.finishMs)));
      p.progress = maxProg;
      finishedChanged = true;
    }

    const finishers = room.players.filter(x => typeof x.finishMs === 'number' && x.finishMs > 0);
    if (room.players.length >= 2 && finishers.length === room.players.length) {
      const sorted = [...finishers].sort((a, b) => (a.finishMs - b.finishMs) || a.id.localeCompare(b.id));
      room.winnerId = sorted[0].id;
      room.status = 'finished';
      finishedChanged = true;
    } else if (room.players.length === 2 && finishers.length === 1) {
      room.winnerId = null;
    }
    if (room.status === 'countdown' && room.raceStartMs && Date.now() >= room.raceStartMs) {
      room.status = 'racing';
      finishedChanged = true;
    }
    room.updatedAt = Date.now();
    return finishedChanged;
  }

  // WebSocket Hibernation handler (10 Hz ticks count 20:1 on Cloudflare Free tier)
  async webSocketMessage(ws, raw) {
    try {
      const msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
      if (!msg || msg.type === 'ping') {
        try { ws.send(JSON.stringify({ type: 'pong', serverNow: Date.now() })); } catch {}
        return;
      }
      const room = await this.ensureLoaded();
      if (!room) return;
      if (msg.type === 'progress') {
        const important = this.applyProgress(room, msg);
        if (important) await this.saveRoom();
        this.broadcast(room, { light: !important });
      }
    } catch {}
  }

  webSocketClose(ws) {
    try { ws.close(); } catch {}
  }

  webSocketError(ws) {
    try { ws.close(); } catch {}
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;

    // WebSocket upgrade: /api/race/ws/:code
    if (path.startsWith('/api/race/ws/')) {
      const upgradeHeader = request.headers.get('Upgrade') || '';
      if (upgradeHeader.toLowerCase() !== 'websocket') {
        return new Response('Expected WebSocket', { status: 426 });
      }
      const room = await this.ensureLoaded();
      if (!room) return new Response('Room not found', { status: 404 });

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      try {
        server.send(JSON.stringify({ type: 'room', room: sanitizeRoom(room, { light: false }) }));
      } catch {}
      return new Response(null, { status: 101, webSocket: client });
    }

    if (request.method === 'POST' && path === '/api/race/create') {
      const body = await readJson(request);
      const existing = await this.ensureLoaded();
      const stale = !existing || (Date.now() - (existing.updatedAt || existing.createdAt) > 2 * 60 * 60 * 1000);
      if (!stale && !body.force) {
        return jsonResponse({ error: 'Room code collision' }, 409);
      }
      this.room = {
        code: String(body.code || '').toUpperCase(),
        mode: body.mode === 'track' ? 'track' : 'drag',
        pinkSlip: Boolean(body.pinkSlip),
        rarityLock: 'open',
        status: 'lobby',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        raceStartMs: null,
        winnerId: null,
        trackSeed: Math.floor(Math.random() * 100000),
        players: [{
          id: String(body.playerId),
          name: String(body.playerName || 'Driver 1').slice(0, 28),
          isHost: true,
          isBot: false,
          ready: false,
          car: null,
          mods: [],
          progress: 0,
          progressAtMs: 0,
          speed: 0,
          finishMs: null,
          bonusCount: 0,
        }],
      };
      await this.saveRoom();
      return jsonResponse({ room: sanitizeRoom(this.room, { light: false }) });
    }

    const room = await this.ensureLoaded();
    if (!room) return jsonResponse({ error: 'Room not found. Check the 4-letter code.' }, 404);

    if (request.method === 'POST' && path === '/api/race/join') {
      const body = await readJson(request);
      const playerId = String(body.playerId || '');
      const playerName = String(body.playerName || 'Driver 2').slice(0, 28);
      let existing = room.players.find(p => p.id === playerId);
      if (!existing) {
        if (room.players.length >= 2) return jsonResponse({ error: 'Room is already full (2/2).' }, 409);
        existing = {
          id: playerId, name: playerName, isHost: false, isBot: false,
          ready: false, car: null, mods: [], progress: 0, progressAtMs: 0, speed: 0, finishMs: null, bonusCount: 0,
        };
        room.players.push(existing);
      }
      room.updatedAt = Date.now();
      await this.saveRoom();
      this.broadcast(room, { light: false });
      return jsonResponse({ room: sanitizeRoom(room, { light: false }) });
    }

    if (request.method === 'POST' && path === '/api/race/settings') {
      const { playerId, mode, pinkSlip, circuitIdx, rarityLock } = await readJson(request);
      const p = room.players.find(x => x.id === playerId);
      if (!p || !p.isHost) return jsonResponse({ error: 'Only host can change settings' }, 403);
      if (mode === 'drag' || mode === 'track') room.mode = mode;
      if (typeof pinkSlip === 'boolean') room.pinkSlip = pinkSlip;
      if (typeof circuitIdx === 'number' && Number.isFinite(circuitIdx)) {
        room.circuitIdx = Math.max(0, Math.min(10, Math.floor(circuitIdx)));
      }
      const allowedRarities = new Set(['open', 'common', 'uncommon', 'rare', 'epic', 'legendary', 'collectors']);
      if (typeof rarityLock === 'string' && allowedRarities.has(rarityLock)) {
        room.rarityLock = rarityLock;
        if (rarityLock !== 'open') {
          room.players.forEach(x => {
            if (x.car && (x.car.rarity || 'common') !== rarityLock) x.ready = false;
          });
        }
      }
      room.updatedAt = Date.now();
      await this.saveRoom();
      this.broadcast(room, { light: false });
      return jsonResponse({ room: sanitizeRoom(room, { light: false }) });
    }

    if (request.method === 'POST' && path === '/api/race/select') {
      const { playerId, car, mods } = await readJson(request);
      const p = room.players.find(x => x.id === playerId);
      if (!p) return jsonResponse({ error: 'Player not in room' }, 404);
      const safeCar = sanitizeRaceCar(car);
      if (safeCar) {
        if (room.rarityLock && room.rarityLock !== 'open' && (safeCar.rarity || 'common') !== room.rarityLock) {
          return jsonResponse({ error: `Room is locked to ${room.rarityLock} cars only.` }, 400);
        }
        p.car = safeCar;
      }
      const maxMods = (p.car && p.car.modType === 'drag') ? 3 : 2;
      const allowed = new Set(['slicks', 'wing', 'weight', 'turbo', 'super']);
      p.mods = Array.isArray(mods) ? [...new Set(mods.filter(m => allowed.has(m)))].slice(0, maxMods) : [];
      room.updatedAt = Date.now();
      await this.saveRoom();
      this.broadcast(room, { light: false });
      return jsonResponse({ room: sanitizeRoom(room, { light: false }) });
    }

    if (request.method === 'POST' && path === '/api/race/ready') {
      const { playerId, ready } = await readJson(request);
      const p = room.players.find(x => x.id === playerId);
      if (!p) return jsonResponse({ error: 'Player not in room' }, 404);
      if (Boolean(ready) && room.rarityLock && room.rarityLock !== 'open') {
        if (!p.car || (p.car.rarity || 'common') !== room.rarityLock) {
          return jsonResponse({ error: `Select a ${room.rarityLock} car to ready up.` }, 400);
        }
      }
      p.ready = Boolean(ready);
      if (room.players.length === 2 && room.players.every(x => x.ready && x.car)) {
        room.status = 'countdown';
        room.raceStartMs = Date.now() + 5600;
        room.winnerId = null;
        room.players.forEach(x => { x.progress = 0; x.progressAtMs = 0; x.speed = 0; x.finishMs = null; x.bonusCount = 0; x.rematchReady = false; });
      }
      room.updatedAt = Date.now();
      await this.saveRoom();
      this.broadcast(room, { light: false });
      return jsonResponse({ room: sanitizeRoom(room, { light: false }) });
    }

    if (request.method === 'POST' && path === '/api/race/progress') {
      const body = await readJson(request);
      const important = this.applyProgress(room, body);
      if (important) await this.saveRoom();
      this.broadcast(room, { light: !important });
      return jsonResponse({ room: sanitizeRoom(room, { light: !important }) });
    }

    if (request.method === 'POST' && path === '/api/race/rematch') {
      const { playerId } = await readJson(request);
      if (playerId) {
        const p = room.players.find(x => x.id === playerId);
        if (!p) return jsonResponse({ error: 'Player not in room' }, 404);
        p.rematchReady = true;
      }
      const allAccepted = room.players.length < 2 || !playerId || room.players.every(x => x.rematchReady);
      if (allAccepted) {
        room.status = 'lobby';
        room.raceStartMs = null;
        room.winnerId = null;
        room.trackSeed = Math.floor(Math.random() * 100000);
        room.players.forEach(x => {
          x.ready = false;
          x.rematchReady = false;
          x.progress = 0;
          x.progressAtMs = 0;
          x.speed = 0;
          x.finishMs = null;
          x.bonusCount = 0;
          x.crashed = false;
          x.swayY = 0;
          x.spinDeg = 0;
          x.burnout = false;
          x.boosting = false;
        });
      }
      room.updatedAt = Date.now();
      await this.saveRoom();
      this.broadcast(room, { light: false });
      return jsonResponse({ room: sanitizeRoom(room, { light: false }), accepted: allAccepted });
    }

    if (request.method === 'GET' && path.startsWith('/api/race/state/')) {
      if (room.status === 'countdown' && room.raceStartMs && Date.now() >= room.raceStartMs) {
        room.status = 'racing';
      }
      return jsonResponse({ room: sanitizeRoom(room, { light: false }) });
    }

    return jsonResponse({ error: 'Not found' }, 404);
  }
}


/* ============================================================
   CLOUD SYNC: D1 (metadata/history) + R2 (car photos)
   Secured by verified Google OAuth ID token
============================================================ */
async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 20);
}

function base64ToBytes(dataUrl) {
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(String(dataUrl || ''));
  if (!m) return null;
  const contentType = m[1];
  const binStr = atob(m[2]);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
  return { contentType, bytes };
}

async function verifyGoogleToken(request, env) {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return null;
  const clientId = (env.GOOGLE_CLIENT_ID || '').trim();
  try {
    const resp = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(token)}`);
    if (!resp.ok) return null;
    const info = await resp.json();
    if (!info || !info.email) return null;
    if (info.email_verified !== 'true' && info.email_verified !== true) return null;
    if (clientId && info.aud !== clientId) return { _error: 'Google Client ID mismatch (aud)' };
    return {
      email: String(info.email).toLowerCase().trim(),
      name: String(info.name || info.email.split('@')[0]).slice(0, 60),
      picture: typeof info.picture === 'string' ? info.picture : null,
    };
  } catch {
    return null;
  }
}

async function handleSyncPull(request, env) {
  if (!env.DB) return jsonResponse({ ok: false, error: 'D1 binding (DB) not configured yet.' }, 503);
  const user = await verifyGoogleToken(request, env);
  if (!user || user._error) return jsonResponse({ ok: false, error: (user && user._error) || 'Token invalid/expired — sign in with Google again.' }, 401);

  try {
    const { results: carRows } = await env.DB
      .prepare('SELECT uid, data_json, photo_key, updated_at FROM cars WHERE user_email = ? ORDER BY updated_at DESC')
      .bind(user.email)
      .all();

    const garage = (carRows || []).map(row => {
      try {
        const car = JSON.parse(row.data_json);
        if (row.photo_key) {
          car.image = `/api/sync/photo/${encodeURIComponent(row.photo_key)}`;
        }
        return car;
      } catch {
        return null;
      }
    }).filter(Boolean);

    const meta = await env.DB
      .prepare('SELECT match_history_json, lost_pink_slips_json, updated_at FROM user_meta WHERE user_email = ?')
      .bind(user.email)
      .first();

    let matchHistory = [];
    let lostPinkSlips = [];
    try { if (meta && meta.match_history_json) matchHistory = JSON.parse(meta.match_history_json) || []; } catch {}
    try { if (meta && meta.lost_pink_slips_json) lostPinkSlips = JSON.parse(meta.lost_pink_slips_json) || []; } catch {}

    return jsonResponse({
      ok: true,
      user,
      garage,
      matchHistory,
      lostPinkSlips,
      serverTime: Date.now(),
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: 'Cloud pull failed.' }, 500);
  }
}

async function handleSyncPush(request, env) {
  if (!env.DB) return jsonResponse({ ok: false, error: 'D1 binding (DB) not configured yet.' }, 503);
  const user = await verifyGoogleToken(request, env);
  if (!user || user._error) return jsonResponse({ ok: false, error: (user && user._error) || 'Token invalid/expired — sign in with Google again.' }, 401);

  const body = await readJson(request);
  const now = Date.now();
  const garage = Array.isArray(body.garage) ? body.garage : [];
  const matchHistory = Array.isArray(body.matchHistory) ? body.matchHistory.slice(0, 60) : [];
  const lostPinkSlips = Array.isArray(body.lostPinkSlips) ? body.lostPinkSlips.slice(0, 200) : [];

  try {
    const userHash = await sha256Hex(user.email);

    // Upsert user profile
    await env.DB
      .prepare('INSERT INTO users (email, name, picture, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET name=excluded.name, picture=excluded.picture, updated_at=excluded.updated_at')
      .bind(user.email, user.name, user.picture || '', now)
      .run();

    // Load existing photo_keys so we never lose an R2 photo if client sends a photo URL back
    const { results: existingRows } = await env.DB
      .prepare('SELECT uid, photo_key FROM cars WHERE user_email = ?')
      .bind(user.email)
      .all();
    const existingKeys = new Map();
    for (const r of (existingRows || [])) existingKeys.set(r.uid, r.photo_key);

    const incomingUids = new Set();
    const stmts = [];
    for (const rawCar of garage) {
      if (!rawCar || !rawCar.uid) continue;
      const uid = String(rawCar.uid).slice(0, 100);
      incomingUids.add(uid);

      let photoKey = existingKeys.get(uid) || null;
      const rawImg = typeof rawCar.image === 'string' ? rawCar.image : '';
      if (rawImg.startsWith('data:image/') && env.PHOTOS) {
        const decoded = base64ToBytes(rawImg);
        if (decoded && decoded.bytes.length < 2_500_000) {
          const ext = decoded.contentType.includes('png') ? 'png' : 'jpg';
          photoKey = `${userHash}/${uid}.${ext}`;
          try {
            await env.PHOTOS.put(photoKey, decoded.bytes, {
              httpMetadata: {
                contentType: decoded.contentType,
                cacheControl: 'public, max-age=31536000, immutable',
              },
            });
          } catch (r2Err) {
            photoKey = null;
          }
        }
      } else if (rawImg.startsWith('/api/sync/photo/')) {
        photoKey = decodeURIComponent(rawImg.slice('/api/sync/photo/'.length));
      }

      // Store lightweight metadata in D1 without base64 images
      const slim = { ...rawCar };
      if (photoKey) {
        delete slim.image;
      } else if (rawImg.length > 100000) {
        delete slim.image;
      }
      // Strip oversized extra base64 photos from D1 row
      if (Array.isArray(slim.extraPhotos)) {
        slim.extraPhotos = slim.extraPhotos.filter(x => typeof x === 'string' && !x.startsWith('data:image/'));
      }

      stmts.push(
        env.DB
          .prepare('INSERT INTO cars (user_email, uid, data_json, photo_key, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_email, uid) DO UPDATE SET data_json=excluded.data_json, photo_key=COALESCE(excluded.photo_key, cars.photo_key), updated_at=excluded.updated_at')
          .bind(user.email, uid, JSON.stringify(slim), photoKey, now)
      );
    }

    // Remove deleted cars from D1 (and delete orphaned R2 photo)
    if (body.replaceAll === true && incomingUids.size > 0) {
      for (const [oldUid, oldKey] of existingKeys.entries()) {
        if (!incomingUids.has(oldUid)) {
          stmts.push(
            env.DB.prepare('DELETE FROM cars WHERE user_email = ? AND uid = ?').bind(user.email, oldUid)
          );
          if (oldKey && env.PHOTOS) {
            try { await env.PHOTOS.delete(oldKey); } catch {}
          }
        }
      }
    }

    if (matchHistory.length > 0 || lostPinkSlips.length > 0) {
      stmts.push(
        env.DB
          .prepare('INSERT INTO user_meta (user_email, match_history_json, lost_pink_slips_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_email) DO UPDATE SET match_history_json=CASE WHEN length(excluded.match_history_json) > 2 THEN excluded.match_history_json ELSE user_meta.match_history_json END, lost_pink_slips_json=CASE WHEN length(excluded.lost_pink_slips_json) > 2 THEN excluded.lost_pink_slips_json ELSE user_meta.lost_pink_slips_json END, updated_at=excluded.updated_at')
          .bind(user.email, JSON.stringify(matchHistory), JSON.stringify(lostPinkSlips), now)
      );
    }

    if (stmts.length > 0) {
      await env.DB.batch(stmts);
    }

    return jsonResponse({ ok: true, count: incomingUids.size, serverTime: now });
  } catch (err) {
    return jsonResponse({ ok: false, error: 'Cloud push failed: ' + String((err && err.message) || err).slice(0, 140) }, 500);
  }
}

async function handleSyncPhotoGet(request, env, key) {
  if (!env.PHOTOS) return new Response('R2 binding (PHOTOS) not configured', { status: 503 });
  try {
    const obj = await env.PHOTOS.get(key);
    if (!obj) return new Response('Not found', { status: 404 });
    const headers = new Headers();
    obj.writeHttpMetadata(headers);
    headers.set('etag', obj.httpEtag);
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    headers.set('Access-Control-Allow-Origin', '*');
    return new Response(obj.body, { headers });
  } catch {
    return new Response('Error reading photo', { status: 500 });
  }
}

/* ============================================================
   MAIN WORKER ROUTER
============================================================ */
const RACE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function randomRoomCode() {
  let code = '';
  for (let i = 0; i < 4; i++) code += RACE_LETTERS[Math.floor(Math.random() * RACE_LETTERS.length)];
  return code;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS' && path.startsWith('/api/')) {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (path === '/api/config' && request.method === 'GET') {
      const hasKey = Boolean((env.GEMINI_API_KEY || '').trim());
      return jsonResponse({
        googleClientId: (env.GOOGLE_CLIENT_ID || '').trim() || null,
        aiEnabled: hasKey,
        model: hasKey ? ((env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim()) : null,
        cloudSyncEnabled: Boolean(env.DB),
      });
    }

    if (path === '/api/identify' && request.method === 'POST') return handleIdentify(request, env);
    if (path === '/api/spec-change' && request.method === 'POST') return handleSpecChange(request, env);
    if (path === '/api/verify-car-photo' && request.method === 'POST') return handleVerifyCarPhoto(request, env);
    if (path === '/api/brand-logo' && request.method === 'POST') return handleBrandLogo(request);
    if (path === '/api/gear-ratios' && request.method === 'POST') return handleGearRatios(request, env);
    if (path === '/api/sync/pull' && request.method === 'GET') return handleSyncPull(request, env);
    if (path === '/api/sync/push' && request.method === 'POST') return handleSyncPush(request, env);
    if (path.startsWith('/api/sync/photo/') && request.method === 'GET') {
      const key = decodeURIComponent(path.slice('/api/sync/photo/'.length));
      return handleSyncPhotoGet(request, env, key);
    }

    // Create room: allocate a fresh 4-letter code in Durable Objects
    if (path === '/api/race/create' && request.method === 'POST') {
      const body = await readJson(request);
      if (!body.playerId) return jsonResponse({ error: 'Missing playerId' }, 400);
      for (let attempt = 0; attempt < 8; attempt++) {
        const code = randomRoomCode();
        const stub = env.RACE_ROOMS.get(env.RACE_ROOMS.idFromName(code));
        const res = await stub.fetch(new Request(request.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...body, code }),
        }));
        if (res.status !== 409) return res;
      }
      return jsonResponse({ error: 'Could not allocate room code. Try again.' }, 503);
    }

    // Route WebSocket & state GET endpoints by path code
    if (path.startsWith('/api/race/ws/') || path.startsWith('/api/race/state/')) {
      const parts = path.split('/');
      const code = String(parts[4] || '').trim().toUpperCase();
      if (!code) return jsonResponse({ error: 'Missing room code' }, 400);
      const stub = env.RACE_ROOMS.get(env.RACE_ROOMS.idFromName(code));
      return stub.fetch(request);
    }

    // Route all other /api/race/* POSTs by body.code
    if (path.startsWith('/api/race/') && request.method === 'POST') {
      const body = await readJson(request);
      const code = String(body.code || '').trim().toUpperCase();
      if (!code) return jsonResponse({ error: 'Missing room code' }, 400);
      const stub = env.RACE_ROOMS.get(env.RACE_ROOMS.idFromName(code));
      return stub.fetch(new Request(request.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, code }),
      }));
    }

    // Static assets (free & unlimited bandwidth via Cloudflare Workers Assets)
    const assetRes = await env.ASSETS.fetch(request);
    const fileName = path.split('/').pop() || '';
    if (path === '/' || fileName === 'index.html' || fileName === 'sw.js' || fileName === 'manifest.json') {
      const headers = new Headers(assetRes.headers);
      headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      return new Response(assetRes.body, { status: assetRes.status, headers });
    }
    return assetRes;
  },
};
