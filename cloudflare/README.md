# Logu AI CFO — Free Cloudflare + iPhone App

முழுக்க **₹0 செலவு**: Cloudflare Workers (free) + D1 database (free) + Cron (free) + iPhone PWA (Add to Home Screen).
Developer Mode இல்லை, App Store இல்லை, Apple fee இல்லை.

## இதுல என்ன இருக்கு

| Feature | என்ன பண்ணும் |
|---|---|
| 1. Money Dashboard | Personal / Business / Trading — இந்த மாசம் வந்தது, போனது, மிச்சம்; Net worth INR + QAR |
| 2. Debt + Cash flow | Avalanche / Snowball, debt-free date, what-if extra payment, சம்பளம் வந்தவுடன் பணம் எங்க போகணும், invest signal, SIP date, withdraw order |
| 2b. Stock purchase | Sales speed, எத்தனை நாள் stock வரும், reorder alert, எவ்வளவு வாங்கணும், supplier rate compare, dead stock, client/supplier பாக்கி |
| 3. Trading | Risk per trade, daily/weekly loss limit STOP, drawdown, setup வாரியா P&L, Dhan auto sync, profit withdraw alert |
| 4. Goals | Inflation சேர்த்த target, மாசம் எவ்வளவு, on-track check, retirement corpus + SIP |
| 5. Tax | NRI நாள் count, trading segment வாரியா P&L, GST estimate, advance tax / ITR dates |
| 6. Currency | QAR→INR live rate (தானா), 30/90 நாள் avg, rate target alert, remittance service compare |
| 7. Alerts + Chat | 🔴🟡🟢 alerts, iPhone push notification, காலை summary, Tamil/English chat ("petrol 50 QAR", "2L stock வாங்கலாமா?") |
| 8. Automation | Bank SMS → Shortcuts → தானா entry; Dhan + rate cron; CSV import/export |

AI brain இல்லாமலே எல்லா கணக்கும் வேலை செய்யும் (rule-based). பணம் அனுப்புறது/வாங்குறது எதையும் app தானா பண்ணாது.

## Setup (ஒரு தடவை, ~15 நிமிஷம், command line வேண்டாம்)

1. **Cloudflare free account**: <https://dash.cloudflare.com/sign-up> (email மட்டும் போதும்).
2. **Workers & Pages → Create → Import a repository** → GitHub connect → `Logu-AI-CFO` repo select.
   - Production branch: `cloudflare-pwa`
   - **Root directory: `cloudflare`**
   - Build command: காலியா விடுங்க • Deploy command: `npx wrangler deploy`
   - **Deploy** அழுத்துங்க. D1 database (`logu-cfo`) தானா உருவாகும்.
3. Deploy முடிஞ்சதும் Worker → **Settings → Variables and Secrets → Add** (type: **Secret**):
   - `SETUP_CODE` = நீங்க மட்டும் தெரிஞ்ச ஒரு code (முதல் password set பண்ண வேணும் — வேற யாரும் உங்க app-ஐ claim பண்ண முடியாது)
   - `ENC_KEY` = நீளமான random text (Dhan token encrypt பண்ண)
4. iPhone **Safari**-ல `https://logu-ai-cfo.<your-name>.workers.dev` open → Setup code + **backup password (12+ எழுத்து)** → **Face ID** கேக்கும் → ஓகே பண்ணுங்க. (iOS 18.4+, iCloud Keychain on)
5. **Share ⬆️ → Add to Home Screen** → Home Screen icon-ல இருந்து open → 👤 Face ID-ல திற.
6. **Laptop**: Chrome/Edge-ல link open → "Face ID-ல திற" → "phone / QR" select → iPhone-ல scan → Face ID. (அல்லது backup password)
7. App-ல **More → 📱 iPhone**:
   - 🔔 Notifications **On**
   - 🔑 Shortcuts key உருவாக்கி, அங்க காட்டுற steps படி Bank SMS automation (ஒவ்வொரு bank-க்கும் ஒன்னு, **Run Immediately**)
   - Dhan Client ID + Access token save

### D1 தானா உருவாகலன்னா
Storage & Databases → D1 → Create `logu-cfo` → Worker → Settings → Bindings → Add → D1 database → Variable name `DB` → Save. Tables app முதல் தடவை open ஆகும்போது தானா உருவாகும்.

## Automatic schedules (UTC)
- ஒவ்வொரு 6 மணி நேரமும்: QAR→INR rate + புது alerts push
- 03:00 UTC (Qatar 6AM): காலை summary
- திங்கள்–வெள்ளி 10:30 UTC (India 4PM): Dhan P&L + fund sync

## Security — Zero-knowledge
- **Data இந்த device-லயே AES-256-GCM-ல encrypt ஆகும்.** Server (Cloudflare D1)-ல ciphertext மட்டும். Cloudflare-ஆல, developer-ஆல, hacker-ஆல படிக்க முடியாது.
- **Key = உங்க Face ID** (passkey + WebAuthn PRF). Backup: உங்க password (PBKDF2 600,000 rounds). Server-க்கு key-ம் password-ம் போகவே போகாது — ஒரு auth hash மட்டும்.
- **Bank SMS / Dhan**: server உங்க *public key*-ஆல உடனே seal பண்ணும்; திறக்குற private key உங்க device-ல மட்டும். (Dhan data API call நேரத்துல மட்டும் server memory-ல இருக்கும், save ஆகுறது encrypted.)
- **Notifications**: alert text device-லயே encrypt ஆகி schedule ஆகும்; server-க்கு date மட்டும் தெரியும்.
- 5 தப்பு try → 15 நிமிஷம் lock • 5 நிமிஷம் background-ல இருந்தா auto-lock • HttpOnly cookie + CSRF header.
- ⚠️ **Face ID passkey-ம் backup password-ம் ரெண்டுமே போனா data-வை யாராலயும் மீட்க முடியாது.** Password-ஐ எழுதி பத்திரமா வெச்சுக்குங்க.
- Server-க்கு தெரியுறது: QAR rate (public), rate alert target, push subscription, Dhan token (ENC_KEY-ல encrypted, sync-க்கு தேவை).

## Developer
```
cd cloudflare && npm install
npm test            # calculation + SMS/chat parser tests
npx wrangler dev    # local
```
