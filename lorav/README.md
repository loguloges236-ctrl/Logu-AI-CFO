# Lorav CFO

Lorav business app — billing, stock, customers, collection, purchase with landed cost, profit, chat.
Main admin on iPhone (Home Screen app, Face ID), staff on Android (APK) — all connected to one free Cloudflare Worker.

## பாதுகாப்பு
- எல்லா business data-வும் phone-லயே encrypt ஆகி தான் server-க்கு போகும். Server (Cloudflare) படிக்க முடியாது.
- ரெண்டு key: **ops** (bill, stock, customer — approve ஆன எல்லாருக்கும்) and **fin** (landed cost, profit, purchase, expense — Admin + Accountant மட்டும்).
- Staff access: request → Admin approve (Admin phone அவருக்கு key-ஐ encrypt பண்ணி குடுக்கும்) → அப்புறம் login + password மட்டும்.
- Staff bill / payment மாத்தினா, delete பண்ணினா → Admin approval. எல்லாம் Activity log-ல.

## Deploy (Cloudflare dashboard, free)
1. Workers & Pages → Create → Import a repository → `Logu-AI-CFO`
2. Project name: `lorav-cfo` • Production branch: **lorav** • Root directory: **/lorav** • Deploy command: `npx wrangler deploy`
3. Settings → Variables and Secrets → `SETUP_CODE` (Secret) = உங்களுக்கு மட்டும் தெரிஞ்ச code
4. Deploy → `https://lorav-cfo.<your>.workers.dev` திறந்து setup பண்ணுங்க

## Test
`node --test test/biz.test.mjs`
