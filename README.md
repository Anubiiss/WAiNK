# wAink — Real Car Spotting Web App (PWA)

A frosted-glass car spotting Progressive Web App inspired by **wAink** in GTA 6, complete with:
- **Floating Glass Navigation Bar**: Garage, Spot (Camera / Upload), and Profile pages.
- **Emphasized Rarity System**: Common, Uncommon, Rare, Epic,Legendary and Collector's Item tiers with animated glows and foil shimmer.
- **Real AI Car Recognition (`/api/identify`)**: Powered by **Gemini Vision** when you set `GEMINI_API_KEY` in `.env` (graceful demo fallback if unset).
- **Real Google Sign-In (OAuth 2.0 / Google Identity Services)**: Activated automatically when you set `GOOGLE_CLIENT_ID` in `.env` (local demo sign-in fallback if unset).
- **Top 5 Shareable Garage**: Rank by Rarity, Price, HP, or 0–100 km/h, copy formatted text, native share, or download a PNG poster card.
- **PWA Support**: Installable on mobile and desktop with offline shell caching (`manifest.json` + `sw.js`).

## Project Structure
```text
waink-webapp/
├── server.js          # Express server + /api/config + /api/identify (Gemini Vision)
├── package.json
├── .env.example
└── public/
    ├── index.html     # Complete frosted-glass frontend
    ├── manifest.json  # Installable PWA manifest
    ├── sw.js          # Service worker for caching
    └── assets/        # Standalone car photography
```

## Quick Start (Local)
1. Install Node.js 18+.
2. Unzip the project and open a terminal inside `waink-webapp/`:
   ```bash
   npm install
   cp .env.example .env
   npm start
   ```
3. Open **http://localhost:3000** in your browser.

## Enabling Real Google Login & AI Recognition
Edit `.env`:
1. **Google Sign-In (`GOOGLE_CLIENT_ID`)**:
   - Open Google Cloud Console → APIs & Services → Credentials → Create **OAuth 2.0 Client ID (Web application)**.
   - Add `http://localhost:3000` (and your production domain) to **Authorized JavaScript origins**.
   - Paste the Client ID into `GOOGLE_CLIENT_ID=...`.
2. **Real Car Photo Recognition (`GEMINI_API_KEY`)**:
   - Get an API key from Google AI Studio.
   - Paste it into `GEMINI_API_KEY=...`.
   - Restart `npm start`. Uploaded photos and live camera captures will now be identified by Gemini Vision automatically!

## Deploying Online
- **Render / Railway / Fly.io**: Push this folder to GitHub, connect the repo, set build command `npm install` and start command `npm start`, and add `GOOGLE_CLIENT_ID` and `GEMINI_API_KEY` as environment variables.
- Note: Use HTTPS in production so mobile browsers allow live camera access (`getUserMedia`) and PWA installation.
