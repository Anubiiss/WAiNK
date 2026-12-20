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
    '  "rarity": "common | uncommon | rare | epic | collectors",',
    '  "rarityNote": "Short 2-3 word rarity tag",',
    '  "description": "One concise sentence describing the vehicle."',
    '}',
    'Use theftRisk as an integer 1 to 5. Use priceSAR = round(priceUSD * 3.75).',
    'Pricing rule: For cars UNDER 5 years old (2022 or newer), base priceUSD and priceSAR strictly on the current USED / secondary market value rather than new MSRP. For older cars (5+ years old) and classics/collectors, estimate typical clean-example current market or auction value.',
    'theftMethod rules: "hotwire" (classic/vintage cars without modern immobilizers, typically pre-1998), "key_clone" (keyless-entry / push-button start cars vulnerable to relay/fob cloning), "car_hacking" (connected EVs, software-defined cars, or high-end exotics vulnerable to CAN-bus/digital exploits).',
    'Rarity rules (be generous with vintage classics):',
    '- common: Everyday modern sedans, vans, hatchbacks, economy commuters.',
    '- uncommon: Sport trims, hot hatches, entry luxury, popular performance SUVs.',
    '- rare: Modern enthusiast icons, GT cars, high-performance M/AMG/RS trims, desirable 2000s-2010s sports cars.',
    '- epic: Supercars, high-end exotics, track specials (e.g. GT3 RS, Lamborghini, Ferrari), rare 1990s-2000s performance icons.',
    '- collectors: Hypercars, limited-edition builds, AND vintage/classic cars (30+ years old) especially classic muscle cars (e.g. 1969 Dodge Charger, Mustang Fastback, Chevelle), classic Porsches/Ferraris, and heritage JDM legends.'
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

    const validRarities = ['common', 'uncommon', 'rare', 'epic', 'collectors'];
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

    const priceUSD = Math.max(0, Number(parsed.priceUSD) || 15000);
    const priceSAR = Number(parsed.priceSAR) || Math.round(priceUSD * 3.75);
    const hp = Math.max(30, Number(parsed.hp) || 120);

    return res.json({
      mode: 'ai',
      car: {
        id: 'ai-' + Date.now(),
        name: String(parsed.name || 'Unknown Vehicle'),
        year,
        trim: String(parsed.trim || 'Detected Spec'),
        hp,
        hpLabel: String(parsed.hpLabel || `${hp} HP`),
        accel: Math.max(1.5, Number(parsed.accel) || 9.0),
        priceUSD,
        priceSAR,
        theftRisk: Math.min(5, Math.max(1, Math.round(Number(parsed.theftRisk) || 2))),
        theftMethod,
        rarity,
        rarityNote: String(parsed.rarityNote || 'AI Verified'),
        description: String(parsed.description || 'Identified via wAink Vision AI.')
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
