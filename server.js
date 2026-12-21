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
app.use(express.static(path.join(__dirname, 'public')));

// Public runtime config (never exposes GEMINI_API_KEY)
app.get('/api/config', (req, res) => {
  res.json({
    googleClientId: GOOGLE_CLIENT_ID || null,
    aiEnabled: Boolean(GEMINI_API_KEY),
    model: GEMINI_API_KEY ? GEMINI_MODEL : null
  });
});

// AI Car Recognition Endpoint (Gemini Vision API)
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
    '  "year": 2020,',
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
    '  "rarity": "common | uncommon | rare | epic | legendary | collectors",',
    '  "rarityNote": "Short 2-3 word rarity tag",',
    '  "description": "One concise sentence describing the vehicle."',
    '}',
    'Use theftRisk as an integer 1 to 5. Use priceSAR = round(priceUSD * 3.75).',
    'Pricing rule: For cars UNDER 5 years old (2022 or newer), base priceUSD and priceSAR strictly on the current USED / secondary market value rather than new MSRP. For older cars (5+ years old) and classics/collectors, estimate typical clean-example current market or auction value.',
    'theftMethod rules: "hotwire" (classic/vintage cars without modern immobilizers, typically pre-1998), "key_clone" (keyless-entry / push-button start cars vulnerable to relay/fob cloning), "car_hacking" (connected EVs, software-defined cars, or high-end exotics vulnerable to CAN-bus/digital exploits).',
    'inMotion rule: true if the car appears to be moving/driving on a road—including rolling shots taken from inside another moving car (side mirror, window pillar, or dashboard visible), motion blur on the asphalt/background/wheels, highway or multi-lane road driving at night with streaked lights, or active taillights/brake lights on an open road. false ONLY if clearly parked/stationary.',
    'modType rule: Look carefully for obvious aftermarket builds—do NOT mark heavily modified cars as "none". ' +
    '"drag" (fat rear drag slicks/beadlocks, parachute or chute mount, large pro-stock/drag rear wing or extended ducktail, MISSING HOOD / exposed engine bay / visible supercharger, blower, or turbo piping, cowl hood, hood-exit exhaust, wheelie bars, windshield build banners like "BUILT NOT BOUGHT"), ' +
    '"drift" (aggressive angle kit, drift livery/rear wing, widebody overfenders, stripped/caged interior, bash bar), ' +
    '"stance" (extremely lowered/slammed, deep negative camber, stretched tires, tucked fitment/air suspension), or "none" ONLY if genuinely stock or minor cosmetic accents.',
    'engineSound rule: pick the single closest engine exhaust archetype: v8_muscle (naturally aspirated American muscle V8), v8_super (supercharged V8 like Hellcat/Demon/ZL1/GT500/C7 Z06), v8_turbo (turbo/twin-turbo V8 like AMG 63 biturbo/M5/M8/RS6/Ferrari 488/McLaren), v8_euro (NA European V8 like E92 M3, AMG 6.2, Ferrari 458, R8 V8), v10, v12, flat6 (Porsche 911/Cayman/Boxster), i6_turbo (turbo BMW M3/M4, Supra Turbo, Skyline GT-R), i6 (NA inline-6 like E46 M3, 240Z, NA Supra), v6_super (supercharged V6 like Audi S4/S5 B8, F-Type V6 S), v6_turbo (turbo/twin-turbo V6 like GT-R R35, Giulia QV, AMG 43, Ford GT, EcoBoost), v6 (NA V6 like Chrysler 300 3.6, Charger SXT, 350Z/370Z), i4_turbo (turbo hot hatch/Evo/WRX/A45), i4 (NA sport 4-cyl like S2000, Miata, Civic Si), rotary (RX-7/RX-8), ev (electric), or commuter (everyday economy sedan/van).',
    'carColor rule: dominant exterior paint color as a bright, readable 6-digit hex code (e.g. "#f8fafc" for white/silver, "#ef4444" for red, "#3b82f6" for blue, "#f59e0b" for yellow/orange; for black cars use "#cbd5e1" so glowing text stays visible).',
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
      if (/\b(tesla|lucid|taycan|rivian|e-tron|etron|model [s3xy]|ioniq 5 n|ev|electric)\b/.test(t)) return 'ev';
      if (/rx-?7|rx-?8|rotary/.test(t)) return 'rotary';
      if (/huracan|r8\s*v10|lfa|viper|gallardo|\bv10\b/.test(t)) return 'v10';
      if (/aventador|revuelto|murcielago|812|f12|pagani|huayra|\bv12\b/.test(t)) return 'v12';
      if (/911|gt3|gt2|boxster|cayman|carrera|flat[- ]?6/.test(t)) return 'flat6';
      if (/e46\s*m3|e36\s*m3|e30\s*m3|240z|260z|280z|s54|s50|m50|m52|m54/.test(t)) return 'i6';
      if (/m3|m4|supra|skyline|r32|r33|r34|rb26|2jz|b58|s58|\bi6\b|inline[- ]?6/.test(t)) return /turbo|biturbo|g80|f80|mk5|a90|gt-?r/.test(t) ? 'i6_turbo' : 'i6';
      if (/supercharg.*\bv8\b|\bv8\b.*supercharg|hellcat|demon|redeye|trackhawk|trx|zl1|gt500|c7\s*z06|zr1/.test(t)) return 'v8_super';
      if (/(twin[- ]?turbo|bi[- ]?turbo|turbo).*\bv8\b|\bv8\b.*(twin[- ]?turbo|bi[- ]?turbo|turbo)|ferrari\s*(roma|488|f8|sf90|portofino|california)|amg.*(63|gt\s*63|gt\s*r)|\bm5\b|\bm8\b|\brs6\b|\brs7\b|mclaren|720s|765lt/.test(t)) return 'v8_turbo';
      if (/e92\s*m3|e90\s*m3|c63.*6\.2|w204|458|f430|360\s*modena|r8\s*v8|granturismo|vantage\s*v8/.test(t)) return 'v8_euro';
      if (/mustang|camaro|challenger|charger.*(r\/t|srt|hemi|scat)|corvette|chevelle|nova|fox body|hemi|\bv8\b/.test(t)) return 'v8_muscle';
      if (/supercharg.*\bv6\b|\bv6\b.*supercharg|lotus\s*evora|evora\s*400|f-?type\s*v6|b8.*s4|b8.*s5/.test(t)) return 'v6_super';
      if (/(twin[- ]?turbo|bi[- ]?turbo|turbo).*\bv6\b|\bv6\b.*(twin[- ]?turbo|bi[- ]?turbo|turbo)|gt-?r|r35|nsx|giulia.*qv|quadrifoglio|ford\s*gt|amg.*(43|53)|ecoboost/.test(t)) return 'v6_turbo';
      if (/chrysler\s*300|charger|350z|370z|\bv6\b|3\.6l|3\.5l/.test(t)) return 'v6';
      if (/s2000|miata|mx-?5|civic\s*si|integra|rsx|celica|mr2|brz|gr86|\b86\b|s2k/.test(t)) return 'i4';
      if (/wrx|sti|evo|lancer|type\s*r|golf\s*r|gti|a45|gr\s*yaris|gr\s*corolla|turbo.*4|i4.*turbo/.test(t)) return 'i4_turbo';
      return 'commuter';
    }
    const inferredSound = inferEngineSound(soundText);
    const engineSound = (validSounds.includes(rawSound) && rawSound !== 'commuter')
      ? rawSound
      : (inferredSound !== 'commuter' ? inferredSound : 'commuter');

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

    return res.json({
      mode: 'ai',
      car: {
        id: 'ai-' + Date.now(),
        name: carName,
        year,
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


// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`wAink server running at http://localhost:${PORT}`);
  console.log(`- Google OAuth: ${GOOGLE_CLIENT_ID ? 'Configured' : 'Not set (demo login available)'}`);
  console.log(`- AI Vision:    ${GEMINI_API_KEY ? `Enabled (${GEMINI_MODEL})` : 'NOT SET — /api/identify will return 503'}`);
});
