require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const GEMINI_MODEL = (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim();
const GOOGLE_CLIENT_ID = (process.env.GOOGLE_CLIENT_ID || '').trim();
app.use(cors());
app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, filePath) => {
    const base = path.basename(filePath);
    if (base === 'sw.js' || base === 'index.html' || base === 'manifest.json') {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
  }
}));

// Public runtime config (never exposes GEMINI_API_KEY)
app.get('/api/config', (req, res) => {
  res.json({
    googleClientId: GOOGLE_CLIENT_ID || null,
    aiEnabled: Boolean(GEMINI_API_KEY),
    model: GEMINI_API_KEY ? GEMINI_MODEL : null
  });
});

// AI Car Recognition Endpoint (Gemini Vision API)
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
    tireDiameterIn
  };
}

app.post('/api/identify', async (req, res) => {
  const { imageBase64, mimeType } = req.body || {};
  if (!imageBase64) {
    return res.status(400).json({ error: 'No image data received.' });
  }

  if (!GEMINI_API_KEY) {
    return res.status(503).json({
      error: 'GEMINI_API_KEY is not set on the server. Add your key from Google AI Studio in Render Environment Variables.'
    });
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
    'modType rule: Look carefully for obvious aftermarket builds—do NOT mark heavily modified cars as "none". ' +
    '"drag" (fat rear drag slicks/beadlocks, parachute or chute mount, large pro-stock/drag rear wing or extended ducktail, MISSING HOOD / exposed engine bay / visible supercharger, blower, or turbo piping, cowl hood, hood-exit exhaust, wheelie bars, windshield build banners like "BUILT NOT BOUGHT"), ' +
    '"drift" (aggressive angle kit, drift livery/rear wing, widebody overfenders, stripped/caged interior, bash bar), ' +
    '"stance" (extremely lowered/slammed, deep negative camber, stretched tires, tucked fitment/air suspension), or "none" ONLY if genuinely stock or minor cosmetic accents.',
    'engineSound rule: pick the single closest engine exhaust archetype: v8_muscle (naturally aspirated American muscle V8), v8_super (supercharged V8 like Hellcat/Demon/ZL1/GT500/C7 Z06), v8_turbo (turbo/twin-turbo V8 like AMG 63 biturbo/M5/M8/RS6/Ferrari 488/McLaren), v8_euro (NA European V8 like E92 M3, AMG 6.2, Ferrari 458, R8 V8), v10, v12, flat6 (Porsche 911/Cayman/Boxster), i6_turbo (turbo BMW M3/M4, Supra Turbo, Skyline GT-R), i6 (NA inline-6 like E46 M3, 240Z, NA Supra), v6_super (supercharged V6 like Audi S4/S5 B8, F-Type V6 S), v6_turbo (turbo/twin-turbo V6 like GT-R R35, Giulia QV, AMG 43, Ford GT, EcoBoost), v6 (NA V6 like Chrysler 300 3.6, Charger SXT, 350Z/370Z), i4_turbo (turbo hot hatch/Evo/WRX/A45), i4 (NA sport 4-cyl like S2000, Miata, Civic Si), rotary (RX-7/RX-8), ev (electric), or commuter (everyday economy sedan/van).',
    'carColor rule: dominant exterior paint color as a bright, readable 6-digit hex code (e.g. "#f8fafc" for white/silver, "#ef4444" for red, "#3b82f6" for blue, "#f59e0b" for yellow/orange; for black cars use "#cbd5e1" so glowing text stays visible).',
    'gearbox rule: Provide authentic published manufacturer transmission specs for the EXACT identified model, year, and trim: transmission (short name), redline (integer RPM), finalDrive (ratio number), and gearRatios (array of forward gear ratios from 1st gear descending to top gear). For single-speed EVs, set transmission to "Single-Speed EV", redline to 10000, and gearRatios to [1.0].',
    'Rarity rules (be generous with vintage classics):',
    '- common: Everyday modern sedans, vans, hatchbacks, economy commuters.',
    '- uncommon: Sport trims, hot hatches, entry luxury, popular performance SUVs.',
    '- rare: Modern enthusiast icons, GT cars, high-performance M/AMG/RS trims, desirable 2000s-2010s sports cars.',
    '- epic: Supercars, high-end exotics, and desirable 1990s-2000s performance icons (e.g. Huracan, 488, R8 V10, GT-R).',
    '- legendary: Flagship track specials, hypercars, and ultra-rare modern exotics (e.g. 911 GT3 RS, Aventador SVJ, Revuelto, SF90, Bugatti, Koenigsegg, Pagani).',
    '- collectors: 1-of-1/limited-edition heritage grails, iconic auction legends, AND vintage/classic cars (30+ years old) especially classic muscle cars (e.g. 1969 Dodge Charger, Mustang Fastback, Fox Body, Chevelle), classic Porsches/Ferraris, and heritage JDM legends.'
  ].join('\n');

  try {
    const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
    const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: prompt },
            {
              inline_data: {
                mime_type: mimeType || 'image/jpeg',
                data: cleanBase64
              }
            }
          ]
        }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.15
        }
      })
    });

    if (!response.ok) {
      const errBody = await response.text();
      console.error('Gemini API error:', response.status, errBody);
      let friendly = `Vision API error (${response.status}).`;
      if (response.status === 400 || response.status === 403) {
        friendly = 'Invalid or unauthorized GEMINI_API_KEY. Check your key in Render Environment Variables.';
      } else if (response.status === 404) {
        friendly = `Model "${GEMINI_MODEL}" not found. Try setting GEMINI_MODEL=gemini-2.5-flash.`;
      } else if (response.status === 429) {
        friendly = 'Gemini API rate limit or quota exceeded. Please try again shortly.';
      }
      return res.status(502).json({ error: friendly });
    }

    const data = await response.json();
    let rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      return res.status(502).json({ error: 'Empty response from AI Vision model.' });
    }

    // Strip markdown code fences if present
    rawText = rawText.trim().replace(/^```json\s*/i, '').replace(/```$/, '').trim();
    const parsed = JSON.parse(rawText);

    if (parsed.error) {
      return res.status(422).json({ error: String(parsed.error) });
    }

    const validRarities = ['common', 'uncommon', 'rare', 'epic', 'legendary', 'collectors'];
    const year = Number(parsed.year) || new Date().getFullYear();
    let rarity = validRarities.includes(String(parsed.rarity).toLowerCase())
      ? String(parsed.rarity).toLowerCase()
      : 'common';
    // Treat vintage cars (30+ years old) generously as Collector's Items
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
    function inferEngineSound(t) {
      t = String(t || '').toLowerCase();
      const hasTurbo = /\b(turbo|turbocharged|twin[- ]?turbo|bi[- ]?turbo|biturbo|ecoboost)\b/.test(t);
      const hasSuper = /\b(supercharg|supercharged|kompressor|blower)\b/.test(t);
      if (/\b(tesla|lucid|taycan|rivian|e-tron|etron|model [s3xy]|ioniq 5 n|ev|electric)\b/.test(t)) return 'ev';
      if (/\b(rx-?7|rx-?8|rotary|wankel)\b/.test(t)) return 'rotary';
      if (/\b(v12|v-12|aventador|revuelto|murcielago|812|f12|pagani|huayra)\b/.test(t)) return 'v12';
      if (/\b(v10|v-10|huracan|r8\s*v10|lfa|viper|gallardo)\b/.test(t)) return 'v10';
      if (/\b(flat[- ]?6|boxer[- ]?6|911|gt3|gt2|boxster|cayman|carrera)\b/.test(t)) return 'flat6';

      // Explicit inline-6 / straight-6 (including AMG 53 & Toyota GR Supra!)
      const isI6Model = /\b(gr\s*supra|a90|mk5\s*supra|b58|s58|2jz-?gte|rb26|m340i|m440i|g80|f80|gt\s*53|cls\s*53|e\s*53|gle\s*53|cle\s*53|amg.*53|skyline\s*gt-?r|r32|r33|r34)\b/.test(t);
      const isI6Text = /\b(i6|inline[- ]?6|inline[- ]?six|straight[- ]?6|straight[- ]?six)\b/.test(t);
      if (/\b(e46\s*m3|e36\s*m3|e30\s*m3|240z|260z|280z|s54|s50|m50|m52|m54)\b/.test(t)) return 'i6';
      if (isI6Model) return 'i6_turbo';
      if (isI6Text) return hasTurbo ? 'i6_turbo' : 'i6';

      // Explicit V8 (check forced induction BEFORE generic muscle V8)
      const isV8Text = /\b(v8|v-8)\b/.test(t);
      if ((hasSuper && isV8Text) || /\b(hellcat|demon|redeye|trackhawk|trx|zl1|gt500|c7\s*z06|zr1)\b/.test(t)) return 'v8_super';
      if ((hasTurbo && isV8Text) || /\b(ferrari\s*(roma|488|f8|sf90|portofino|california)|amg.*(63|gt\s*63|gt\s*r)|\bm5\b|\bm8\b|\brs6\b|\brs7\b|mclaren|720s|765lt)\b/.test(t)) return 'v8_turbo';
      if (/\b(e92\s*m3|e90\s*m3|c63.*6\.2|w204|458|f430|360\s*modena|r8\s*v8|granturismo|vantage\s*v8)\b/.test(t)) return 'v8_euro';
      if (isV8Text || /\b(mustang|camaro|challenger|charger.*(r\/t|srt|hemi|scat)|corvette|chevelle|nova|fox body|hemi)\b/.test(t)) return 'v8_muscle';

      // Explicit V6 (check supercharged & turbo BEFORE NA V6 and BEFORE I4 turbo!)
      const isV6Text = /\b(v6|v-6)\b/.test(t);
      if ((hasSuper && isV6Text) || /\b(lotus\s*evora|evora\s*400|f-?type\s*v6|b8.*s4|b8.*s5)\b/.test(t)) return 'v6_super';
      if ((hasTurbo && isV6Text) || /\b(ford\s*gt|gt-?r|r35|nsx|giulia.*qv|quadrifoglio|amg.*43|ecoboost)\b/.test(t)) return 'v6_turbo';
      if (isV6Text || /\b(chrysler\s*300|charger|350z|370z|3\.6l|3\.5l)\b/.test(t)) return 'v6';

      // Inline-4 / Boxer-4
      if (/\b(wrx|sti|evo|lancer|type\s*r|golf\s*r|gti|a45|gr\s*yaris|gr\s*corolla)\b/.test(t) || (hasTurbo && /\b(i4|inline[- ]?4|4[- ]?cyl|four[- ]?cyl|2\.0t|1\.6t|1\.8t)\b/.test(t))) return 'i4_turbo';
      if (/\b(s2000|miata|mx-?5|civic\s*si|integra|rsx|celica|mr2|brz|gr86|\b86\b|s2k)\b/.test(t)) return 'i4';
      if (/\b(m3|m4|supra)\b/.test(t)) return hasTurbo ? 'i6_turbo' : 'i6';
      return 'commuter';
    }
    const inferredSound = inferEngineSound(soundText);
    const engineSound = inferredSound !== 'commuter' ? inferredSound : (validSounds.includes(rawSound) ? rawSound : 'commuter');

    const carName = String(parsed.name || 'Unknown Vehicle');
    let description = String(parsed.description || 'Identified via WAiNK Vision AI.');
    let priceOverride = null;

    // v15.1 custom rules
    if (/chrysler\s*300/i.test(carName)) {
      if (rarity === 'common') rarity = 'uncommon';
      description = "Even though it's common traffic it's a stylish and spacious full-size American sedan parked on a city street at night.";
    }

    const hexToRgb = (hex) => {
      const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
      return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
    };
    const rgb = hexToRgb(carColor);
    const isRedColor = rgb && rgb[0] >= 145 && rgb[0] > rgb[1] * 1.45 && rgb[0] > rgb[2] * 1.45;
    if (/camaro/i.test(carName) && isRedColor) {
      priceOverride = "Daddy's money";
    }

    const priceUSD = Math.max(0, Number(parsed.priceUSD) || 15000);
    const priceSAR = Number(parsed.priceSAR) || Math.round(priceUSD * 3.75);
    const hp = Math.max(30, Number(parsed.hp) || 120);

    const rawMake = String(parsed.make || '').trim();
    const carMake = rawMake || (carName.split(/\s+/)[0] || '');
    const fetchedLogo = await fetchAuthenticBrandSvg(carMake);
    const brandLogoSvg = fetchedLogo ? fetchedLogo.svg : null;
    const brandLogoSource = fetchedLogo ? fetchedLogo.source : null;

    return res.json({
      mode: 'ai',
      car: {
        id: 'ai-' + Date.now(),
        name: carName,
        make: carMake,
        brandLogoSvg,
        brandLogoSource,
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
        description
      }
    });
  } catch (err) {
    console.error('Identify error:', err);
    return res.status(500).json({ error: 'Could not parse AI Vision response. Please try a clearer photo.' });
  }
});



// Spec Change via Emblem / Badge / Spec Tag Close-Up
app.post('/api/spec-change', async (req, res) => {
  const { imageBase64, mimeType, currentCar } = req.body || {};
  if (!imageBase64) return res.status(400).json({ error: 'Missing imageBase64' });
  if (!GEMINI_API_KEY) return res.status(503).json({ error: 'GEMINI_API_KEY is not configured.' });

  const carInfo = currentCar || {};
  const prompt = [
    'You are WAiNK Spec Verifier, an automotive emblem, badge, engine bay plaque, and spec-tag expert.',
    `The user previously spotted this car: ${carInfo.year || ''} ${carInfo.name || 'Unknown'} (${carInfo.trim || 'Base'}).`,
    'Inspect this close-up photo of an emblem, badge, trim tag, window sticker, engine plaque, or interior detail.',
    'Update the car specifications based strictly on what the badge/tag/emblem reveals (e.g. GT, Cobra, Mach 1, M Competition, AMG 63 S, GT 53, RS, Turbo S, Performance, Manual, etc.).',
    'If the image is unreadable or does not show a badge/spec tag, still return your best JSON with updated:false and explain why in note.',
    'Return ONLY raw valid JSON (no markdown fences) with these exact fields:',
    '{ "updated": true, "note": "short reason", "name": "Make Model", "year": "YYYY", "trim": "Exact Trim / Engine", "hp": 300, "hpLabel": "300 HP", "accel": 5.2, "priceUSD": 45000, "rarity": "common|uncommon|rare|epic|legendary|collectors", "rarityNote": "short label", "theftRisk": 3, "theftMethod": "hotwire|key_clone|car_hacking", "description": "1-2 sentence accurate bio including engine layout", "engineSound": "v8_muscle|v8_super|v8_turbo|v8_euro|v10|v12|flat6|i6_turbo|i6|v6_super|v6_turbo|v6|i4_turbo|i4|rotary|ev|commuter" }'
  ].join('\n');

  try {
    const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
    const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: prompt },
            { inline_data: { mime_type: mimeType || 'image/jpeg', data: cleanBase64 } }
          ]
        }],
        generationConfig: { temperature: 0.15, response_mime_type: 'application/json' }
      })
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      return res.status(response.status).json({ error: `AI Vision error: ${errText.slice(0, 200)}` });
    }
    const data = await response.json();
    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const cleaned = raw.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
    const parsed = JSON.parse(cleaned);

    const validRarities = ['common', 'uncommon', 'rare', 'epic', 'legendary', 'collectors'];
    let rarity = validRarities.includes(parsed.rarity) ? parsed.rarity : (carInfo.rarity || 'common');
    const yearStr = String(parsed.year || carInfo.year || '');
    const yearNum = parseInt(yearStr.slice(0, 4), 10);
    if (!Number.isNaN(yearNum) && (new Date().getFullYear() - yearNum) >= 30) {
      rarity = 'collectors';
    }
    const hp = Math.max(30, Number(parsed.hp) || Number(carInfo.hp) || 150);
    const priceUSD = Math.max(0, Number(parsed.priceUSD) || Number(carInfo.priceUSD) || 15000);
    const priceSAR = Math.round(priceUSD * 3.75);
    const validMethods = ['hotwire', 'key_clone', 'car_hacking'];
    const theftMethod = validMethods.includes(parsed.theftMethod) ? parsed.theftMethod : (carInfo.theftMethod || 'key_clone');

    return res.json({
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
        priceSAR,
        rarity,
        rarityNote: String(parsed.rarityNote || carInfo.rarityNote || 'Spec Verified'),
        theftRisk: Math.min(5, Math.max(1, Math.round(Number(parsed.theftRisk) || Number(carInfo.theftRisk) || 2))),
        theftMethod,
        description: String(parsed.description || carInfo.description || ''),
        engineSound: String(parsed.engineSound || '')
      }
    });
  } catch (err) {
    console.error('Spec change error:', err);
    return res.status(500).json({ error: 'Could not read badge or spec tag. Try a closer, clearer shot.' });
  }
});

// Verify Extra Uploaded Car Photo Matches the Existing Car
app.post('/api/verify-car-photo', async (req, res) => {
  const { imageBase64, mimeType, currentCar } = req.body || {};
  if (!imageBase64) return res.status(400).json({ error: 'Missing imageBase64' });
  if (!GEMINI_API_KEY) return res.status(503).json({ error: 'GEMINI_API_KEY is not configured.' });

  const carInfo = currentCar || {};
  const prompt = [
    `The user is adding an extra photo to their Garage card for: ${carInfo.year || ''} ${carInfo.name || 'Unknown'} (${carInfo.trim || ''}).`,
    'Check if this photo reasonably shows the SAME car model/generation (front, rear, side, rolling shot, night shot, wheel, interior, emblem, or engine bay are all valid).',
    'Reject only if it clearly shows a DIFFERENT car model or is not a car photo at all.',
    'Return ONLY raw JSON (no markdown fences): { "match": true, "reason": "short 1-line explanation" }'
  ].join('\n');

  try {
    const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
    const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: prompt },
            { inline_data: { mime_type: mimeType || 'image/jpeg', data: cleanBase64 } }
          ]
        }],
        generationConfig: { temperature: 0.1, response_mime_type: 'application/json' }
      })
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      return res.status(response.status).json({ error: `AI Vision error: ${errText.slice(0, 200)}` });
    }
    const data = await response.json();
    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const cleaned = raw.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
    const parsed = JSON.parse(cleaned);
    return res.json({
      match: Boolean(parsed.match),
      reason: String(parsed.reason || (parsed.match ? 'Photo verified!' : 'Does not match this car.'))
    });
  } catch (err) {
    console.error('Verify photo error:', err);
    return res.status(500).json({ error: 'Could not verify photo right now.' });
  }
});


/* ============================================================
   WAiNK OFF — MULTIPLAYER RACE ROOMS (v23.0, zero extra deps)
============================================================ */
const raceRooms = new Map();
const RACE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function makeRoomCode() {
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = '';
    for (let i = 0; i < 4; i++) code += RACE_LETTERS[Math.floor(Math.random() * RACE_LETTERS.length)];
    if (!raceRooms.has(code)) return code;
  }
  return String(Date.now()).slice(-4);
}

function cleanupOldRooms() {
  const now = Date.now();
  for (const [code, room] of raceRooms.entries()) {
    if (now - (room.updatedAt || room.createdAt) > 2 * 60 * 60 * 1000) raceRooms.delete(code);
  }
}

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
    image: typeof car.image === 'string' && car.image.length < 300000 ? car.image : ''
  };
}

function sanitizeRoom(room) {
  return {
    code: room.code,
    mode: room.mode,
    pinkSlip: Boolean(room.pinkSlip),
    status: room.status,
    circuitIdx: Number(room.circuitIdx) || 0,
    rarityLock: room.rarityLock || 'open',
    serverNow: Date.now(), // 'lobby' | 'countdown' | 'racing' | 'finished'
    raceStartMs: room.raceStartMs || null,
    winnerId: room.winnerId || null,
    trackSeed: room.trackSeed,
    players: room.players.map(p => ({
      id: p.id,
      name: p.name,
      isHost: p.isHost,
      isBot: Boolean(p.isBot),
      ready: Boolean(p.ready),
      car: p.car,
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
      rematchReady: Boolean(p.rematchReady)
    }))
  };
}

app.post('/api/race/create', (req, res) => {
  cleanupOldRooms();
  const { playerId, playerName, mode, pinkSlip } = req.body || {};
  if (!playerId) return res.status(400).json({ error: 'Missing playerId' });
  const code = makeRoomCode();
  const room = {
    code,
    mode: mode === 'track' ? 'track' : 'drag',
    pinkSlip: Boolean(pinkSlip),
    rarityLock: 'open',
    status: 'lobby',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    raceStartMs: null,
    winnerId: null,
    trackSeed: Math.floor(Math.random() * 100000),
    players: [{
      id: String(playerId),
      name: String(playerName || 'Driver 1').slice(0, 28),
      isHost: true,
      isBot: false,
      ready: false,
      car: null,
      mods: [],
      progress: 0,
      speed: 0,
      finishMs: null,
      bonusCount: 0
    }]
  };
  raceRooms.set(code, room);
  res.json({ room: sanitizeRoom(room) });
});

app.post('/api/race/join', (req, res) => {
  cleanupOldRooms();
  const code = String((req.body && req.body.code) || '').trim().toUpperCase();
  const playerId = String((req.body && req.body.playerId) || '');
  const playerName = String((req.body && req.body.playerName) || 'Driver 2').slice(0, 28);
  const room = raceRooms.get(code);
  if (!room) return res.status(404).json({ error: 'Room not found. Check the 4-letter code.' });
  let existing = room.players.find(p => p.id === playerId);
  if (!existing) {
    if (room.players.length >= 2) return res.status(409).json({ error: 'Room is already full (2/2).' });
    existing = {
      id: playerId, name: playerName, isHost: false, isBot: false,
      ready: false, car: null, mods: [], progress: 0, speed: 0, finishMs: null, bonusCount: 0
    };
    room.players.push(existing);
  }
  room.updatedAt = Date.now();
  broadcastRaceRoom(room);
  res.json({ room: sanitizeRoom(room) });
});

app.post('/api/race/settings', (req, res) => {
  const { code, playerId, mode, pinkSlip, circuitIdx, rarityLock } = req.body || {};
  const room = raceRooms.get(String(code || '').toUpperCase());
  if (!room) return res.status(404).json({ error: 'Room not found' });
  const p = room.players.find(x => x.id === playerId);
  if (!p || !p.isHost) return res.status(403).json({ error: 'Only host can change settings' });
  if (mode === 'drag' || mode === 'track') room.mode = mode;
  if (typeof pinkSlip === 'boolean') room.pinkSlip = pinkSlip;
  if (typeof circuitIdx === 'number' && Number.isFinite(circuitIdx)) {
    room.circuitIdx = Math.max(0, Math.min(10, Math.floor(circuitIdx)));
  }
  const allowedRarities = new Set(['open', 'common', 'uncommon', 'rare', 'epic', 'legendary', 'collectors']);
  if (typeof rarityLock === 'string' && allowedRarities.has(rarityLock)) {
    room.rarityLock = rarityLock;
    // Unready players whose selected car no longer matches the new rarity lock
    if (rarityLock !== 'open') {
      room.players.forEach(x => {
        if (x.car && (x.car.rarity || 'common') !== rarityLock) {
          x.ready = false;
        }
      });
    }
  }
  room.updatedAt = Date.now();
  broadcastRaceRoom(room);
  res.json({ room: sanitizeRoom(room) });
});

app.post('/api/race/select', (req, res) => {
  const { code, playerId, car, mods } = req.body || {};
  const room = raceRooms.get(String(code || '').toUpperCase());
  if (!room) return res.status(404).json({ error: 'Room not found' });
  const p = room.players.find(x => x.id === playerId);
  if (!p) return res.status(404).json({ error: 'Player not in room' });
  const safeCar = sanitizeRaceCar(car);
  if (safeCar) {
    if (room.rarityLock && room.rarityLock !== 'open' && (safeCar.rarity || 'common') !== room.rarityLock) {
      return res.status(400).json({ error: `Room is locked to ${room.rarityLock} cars only.` });
    }
    p.car = safeCar;
  }
  const maxMods = (p.car && p.car.modType === 'drag') ? 3 : 2;
  const allowed = new Set(['slicks', 'wing', 'weight', 'turbo', 'super']);
  p.mods = Array.isArray(mods) ? [...new Set(mods.filter(m => allowed.has(m)))].slice(0, maxMods) : [];
  room.updatedAt = Date.now();
  broadcastRaceRoom(room);
  res.json({ room: sanitizeRoom(room) });
});

app.post('/api/race/ready', (req, res) => {
  const { code, playerId, ready } = req.body || {};
  const room = raceRooms.get(String(code || '').toUpperCase());
  if (!room) return res.status(404).json({ error: 'Room not found' });
  const p = room.players.find(x => x.id === playerId);
  if (!p) return res.status(404).json({ error: 'Player not in room' });
  if (Boolean(ready) && room.rarityLock && room.rarityLock !== 'open') {
    if (!p.car || (p.car.rarity || 'common') !== room.rarityLock) {
      return res.status(400).json({ error: `Select a ${room.rarityLock} car to ready up.` });
    }
  }
  p.ready = Boolean(ready);
  if (room.players.length === 2 && room.players.every(x => x.ready && x.car)) {
    room.status = 'countdown';
    room.raceStartMs = Date.now() + 5600;
    room.winnerId = null;
    room.players.forEach(x => { x.progress = 0; x.speed = 0; x.finishMs = null; x.bonusCount = 0; x.rematchReady = false; });
  }
  room.updatedAt = Date.now();
  broadcastRaceRoom(room);
  res.json({ room: sanitizeRoom(room) });
});

app.post('/api/race/progress', (req, res) => {
  const { code, playerId, progress, speed, finishMs, bonusCount, crashed, swayY, spinDeg, burnout, boosting } = req.body || {};
  const room = raceRooms.get(String(code || '').toUpperCase());
  if (!room) return res.status(404).json({ error: 'Room not found' });
  const p = room.players.find(x => x.id === playerId);
  if (!p) return res.status(404).json({ error: 'Player not in room' });
  const maxProg = room.mode === 'track' ? 3 : 1;
  const incomingProg = Math.max(0, Math.min(maxProg, Number(progress) || 0));
  // Keep progress monotonic per race so out-of-order HTTP responses never jump backward
  if (!p.finishMs) {
    p.progress = Math.max(p.progress || 0, incomingProg);
  }
  p.progressAtMs = Date.now();
  p.speed = Math.max(0, Math.round(Number(speed) || 0));
  p.crashed = Boolean(crashed);
  if (typeof swayY === 'number') p.swayY = Math.max(-60, Math.min(60, swayY));
  if (typeof spinDeg === 'number') p.spinDeg = Math.max(-90, Math.min(90, spinDeg));
  p.burnout = Boolean(burnout);
  p.boosting = Boolean(boosting);
  if (typeof bonusCount === 'number') p.bonusCount = bonusCount;
  if (finishMs && !p.finishMs) {
    p.finishMs = Math.max(100, Math.round(Number(finishMs)));
    p.progress = maxProg;
  }
  // Authoritative winner strictly determined by LOWEST finishMs once both finish (never arrival order!)
  const finishers = room.players.filter(x => typeof x.finishMs === 'number' && x.finishMs > 0);
  if (room.players.length >= 2 && finishers.length === room.players.length) {
    const sorted = [...finishers].sort((a, b) => (a.finishMs - b.finishMs) || a.id.localeCompare(b.id));
    room.winnerId = sorted[0].id;
    room.status = 'finished';
  } else if (room.players.length === 2 && finishers.length === 1) {
    // Provisional only; do NOT lock winnerId until rival finishes
    room.winnerId = null;
  }
  if (room.status === 'countdown' && room.raceStartMs && Date.now() >= room.raceStartMs) {
    room.status = 'racing';
  }
  room.updatedAt = Date.now();
  broadcastRaceRoom(room);
  res.json({ room: sanitizeRoom(room) });
});

app.post('/api/race/rematch', (req, res) => {
  const { code, playerId } = req.body || {};
  const room = raceRooms.get(String(code || '').toUpperCase());
  if (!room) return res.status(404).json({ error: 'Room not found' });
  if (playerId) {
    const p = room.players.find(x => x.id === playerId);
    if (!p) return res.status(404).json({ error: 'Player not in room' });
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
  broadcastRaceRoom(room);
  res.json({ room: sanitizeRoom(room), accepted: allAccepted });
});

// v24.6: Real-time live SSE push hub (zero extra npm dependencies)
const raceStreams = new Map(); // code -> Set<res>

function broadcastRaceRoom(room) {
  if (!room) return;
  const set = raceStreams.get(room.code);
  if (!set || set.size === 0) return;
  const payload = `data: ${JSON.stringify({ room: sanitizeRoom(room) })}\n\n`;
  for (const res of set) {
    try { res.write(payload); } catch (e) { set.delete(res); }
  }
}

app.get('/api/race/stream/:code', (req, res) => {
  const code = String(req.params.code || '').toUpperCase();
  const room = raceRooms.get(code);
  if (!room) return res.status(404).end();
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (res.flushHeaders) res.flushHeaders();
  if (!raceStreams.has(code)) raceStreams.set(code, new Set());
  const set = raceStreams.get(code);
  set.add(res);
  // Push immediate snapshot on connect
  res.write(`data: ${JSON.stringify({ room: sanitizeRoom(room) })}\n\n`);
  const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) {} }, 15000);
  req.on('close', () => {
    clearInterval(hb);
    set.delete(res);
    if (set.size === 0) raceStreams.delete(code);
  });
});

app.get('/api/race/state/:code', (req, res) => {
  const room = raceRooms.get(String(req.params.code || '').toUpperCase());
  if (!room) return res.status(404).json({ error: 'Room not found' });
  if (room.status === 'countdown' && room.raceStartMs && Date.now() >= room.raceStartMs) {
    room.status = 'racing';
  }
  res.json({ room: sanitizeRoom(room) });
});

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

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
    let a = attrs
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

const brandLogoCache = new Map();

async function fetchUrlWithTimeout(url, ms = 3500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'WAiNK-App/1.0 (https://waink-3esc.onrender.com)' }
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
      const raw = await resp.text();
      const clean = sanitizeBrandLogoSvg(raw);
      if (!clean) continue;
      const out = { svg: normalizeSvgForTint(clean), source: c.source };
      brandLogoCache.set(key, out);
      return out;
    } catch (e) {}
  }

  // Fallback: Wikimedia Commons real SVG search (still authentic vector, never AI-drawn shapes)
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
  } catch (e) {}

  return null;
}

app.post('/api/brand-logo', async (req, res) => {
  try {
    const make = String((req.body && req.body.make) || '').trim();
    if (!make) return res.status(400).json({ error: 'Missing make' });
    const found = await fetchAuthenticBrandSvg(make);
    if (!found) return res.status(404).json({ error: 'Authentic SVG not found' });
    return res.json({ make, brandLogoSvg: found.svg, brandLogoSource: found.source });
  } catch (e) {
    return res.status(500).json({ error: 'Brand logo lookup failed' });
  }
});

app.post('/api/gear-ratios', async (req, res) => {
  try {
    if (!GEMINI_API_KEY) {
      return res.status(503).json({ ok: false, error: 'GEMINI_API_KEY is not configured.' });
    }
    const name = String((req.body && req.body.name) || '').trim().slice(0, 80);
    const year = Number((req.body && req.body.year) || 0) || '';
    const trim = String((req.body && req.body.trim) || '').trim().slice(0, 60);
    if (!name) return res.status(400).json({ ok: false, error: 'Missing car name' });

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
      'gearRatios must be the forward gear ratios from 1st gear descending to top gear (numeric array, 1-10 gears). For single-speed EVs use gearRatios: [1.0] and redline: 10000.'
    ].join('\n');

    const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.1
        }
      })
    });
    if (!response.ok) {
      const errTxt = await response.text().catch(() => '');
      console.error('Gear ratios Gemini error:', response.status, errTxt.slice(0, 300));
      return res.status(502).json({ ok: false, error: `Gear ratio lookup failed (${response.status})` });
    }
    const data = await response.json();
    let rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) return res.status(502).json({ ok: false, error: 'Empty AI response' });
    rawText = rawText.trim().replace(/^```json\s*/i, '').replace(/```$/, '').trim();
    const parsed = JSON.parse(rawText);
    const specs = sanitizeGearboxSpecs(parsed);
    if (!specs || !specs.gearRatios) {
      console.error('Gear ratios invalid parsed JSON for', name, rawText.slice(0, 300));
      return res.status(422).json({ ok: false, error: 'Could not determine valid gear ratios' });
    }
    return res.json({ ok: true, ...specs });
  } catch (err) {
    console.error('Gear ratios error:', err);
    return res.status(500).json({ ok: false, error: 'Gear ratio lookup failed' });
  }
});

app.listen(PORT, () => {
  console.log(`wAink server running at http://localhost:${PORT}`);
  console.log(`- Google OAuth: ${GOOGLE_CLIENT_ID ? 'Configured' : 'Not set (demo login available)'}`);
  console.log(`- AI Vision:    ${GEMINI_API_KEY ? `Enabled (${GEMINI_MODEL})` : 'NOT SET — /api/identify will return 503'}`);
});
