require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';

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

// AI Car Recognition Endpoint (uses Gemini Vision API when GEMINI_API_KEY is configured)
app.post('/api/identify', async (req, res) => {
  const { imageBase64, mimeType } = req.body || {};
  if (!imageBase64) {
    return res.status(400).json({ error: 'imageBase64 is required' });
  }

  if (!GEMINI_API_KEY) {
    return res.json({
      mode: 'demo',
      message: 'GEMINI_API_KEY not configured on server; client fallback used.'
    });
  }

  const prompt = [
    'Identify the car in this photo. Return ONLY a valid JSON object matching this exact schema:',
    '{',
    '  "name": "Make Model (e.g. Porsche 911 GT3 RS)",',
    '  "year": 2024,',
    '  "trim": "Short trim/engine summary",',
    '  "hp": 518,',
    '  "hpLabel": "518 HP",',
    '  "accel": 3.2,',
    '  "priceUSD": 285000,',
    '  "priceSAR": 1068750,',
    '  "theftRisk": 4,',
    '  "rarity": "common | uncommon | rare | epic | collectors",',
    '  "rarityNote": "Short 2-3 word rarity tag",',
    '  "description": "One concise sentence describing the car."',
    '}',
    'Use theftRisk as an integer from 1 to 5. Use priceSAR = round(priceUSD * 3.75).',
    'Classify rarity accurately: common (everyday cars), uncommon (sport trims / entry luxury), rare (enthusiast icons / GT cars), epic (supercars), collectors (hypercars / ultra-limited classics).'
  ].join('\n');

  try {
    const cleanBase64 = imageBase64.replace(/^data:image\/\w+;base64,/, '');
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
          temperature: 0.2
        }
      })
    });

    if (!response.ok) {
      const errText = await response.text();
      console.error('Gemini API error:', response.status, errText);
      return res.status(502).json({ error: 'Vision API request failed' });
    }

    const data = await response.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      return res.status(502).json({ error: 'Empty response from Vision API' });
    }

    const parsed = JSON.parse(rawText);
    const validRarities = ['common', 'uncommon', 'rare', 'epic', 'collectors'];
    const rarity = validRarities.includes(String(parsed.rarity).toLowerCase())
      ? String(parsed.rarity).toLowerCase()
      : 'uncommon';

    const priceUSD = Math.max(0, Number(parsed.priceUSD) || 40000);
    const priceSAR = Number(parsed.priceSAR) || Math.round(priceUSD * 3.75);

    return res.json({
      mode: 'ai',
      car: {
        id: 'ai-' + Date.now(),
        name: String(parsed.name || 'Unknown Vehicle'),
        year: Number(parsed.year) || new Date().getFullYear(),
        trim: String(parsed.trim || 'Detected Spec'),
        hp: Math.max(50, Number(parsed.hp) || 250),
        hpLabel: String(parsed.hpLabel || `${Number(parsed.hp) || 250} HP`),
        accel: Math.max(1.5, Number(parsed.accel) || 5.5),
        priceUSD,
        priceSAR,
        theftRisk: Math.min(5, Math.max(1, Math.round(Number(parsed.theftRisk) || 3))),
        rarity,
        rarityNote: String(parsed.rarityNote || 'AI Verified'),
        description: String(parsed.description || 'Identified via wAink Vision AI.')
      }
    });
  } catch (err) {
    console.error('Identify error:', err);
    return res.status(500).json({ error: 'Failed to identify vehicle' });
  }
});

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`wAink server running at http://localhost:${PORT}`);
  console.log(`- Google OAuth: ${GOOGLE_CLIENT_ID ? 'Configured' : 'Demo mode (set GOOGLE_CLIENT_ID in .env)'}`);
  console.log(`- AI Vision:    ${GEMINI_API_KEY ? `Enabled (${GEMINI_MODEL})` : 'Demo mode (set GEMINI_API_KEY in .env)'}`);
});
