// fetch-zap.mjs — pull a Zap's FULL definition JSON from Zapier, unattended.
//
// How it works: Zapier's public API hides step config (Find Zap => steps:null).
// The only endpoint with the real config is the editor's internal storage service:
//   /api/gulliver/storage/v1/zaps/<zapId>?account_id=<acct>
// It authenticates with your logged-in zapier.com session. So we log in ONCE
// (persisted to ./.pw-profile), then reuse that session to hit the endpoint directly.
//
// Usage:
//   node fetch-zap.mjs login             # one-time: opens Chrome, you log into Zapier; session saved
//   node fetch-zap.mjs fetch <zapId>     # unattended: writes ../zaps/<zapId>.definition.json
//   node fetch-zap.mjs whoami            # prints whether the saved session is still valid + account id
//
// Re-run `login` whenever the session expires (fetch will tell you if it has).
// The ./.pw-profile dir holds your live session — LOCAL ONLY, never commit or share it.

import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { writeFileSync, mkdirSync } from 'node:fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROFILE_DIR = join(__dirname, '.pw-profile');
const ZAPS_DIR = join(__dirname, '..', 'zaps');
mkdirSync(ZAPS_DIR, { recursive: true });

const mode = process.argv[2];
const zapId = process.argv[3];
const HEADLESS = process.env.HEADLESS !== '0'; // default headless; set HEADLESS=0 to watch

// Authoritative session check via the cookie jar; returns the session object or null.
async function session(ctx) {
  try {
    const r = await ctx.request.get('https://zapier.com/api/v4/session/', { headers: { accept: 'application/json' } });
    if (!r.ok()) return null;
    const s = await r.json();
    return s && s.is_logged_in === true ? s : null;
  } catch { return null; }
}

async function open(headless) {
  return chromium.launchPersistentContext(PROFILE_DIR, {
    headless,
    channel: 'chrome',
    viewport: { width: 1400, height: 950 },
  });
}

async function login() {
  const ctx = await open(false);
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://zapier.com/app/login', { waitUntil: 'domcontentloaded' }).catch(() => {});
  console.log('LOGIN_WINDOW_OPEN: complete the Zapier login (incl. SSO/Google) in the browser window...');

  const deadline = Date.now() + 8 * 60 * 1000;
  let s = null;
  while (Date.now() < deadline) {
    await page.waitForTimeout(3000);
    s = await session(ctx);
    if (s) break;
  }
  await ctx.close();
  if (s) console.log(`LOGIN_OK: session saved. account_id=${s.current_account_id}`);
  else { console.log('LOGIN_TIMEOUT: not authenticated within 8 minutes.'); process.exitCode = 2; }
}

async function whoami() {
  const ctx = await open(true);
  const s = await session(ctx);
  await ctx.close();
  if (s) console.log(`SESSION_OK: logged in as account_id=${s.current_account_id} (${s.email || 'unknown email'})`);
  else { console.log('SESSION_EXPIRED: run `node fetch-zap.mjs login`.'); process.exitCode = 3; }
}

// Pull the gulliver storage record. Tries a same-origin page fetch first (replays the
// exact cookies/headers the editor uses), then falls back to intercepting the editor's
// own request while the editor loads.
async function fetchZap(id) {
  const ctx = await open(HEADLESS);
  const s = await session(ctx);
  if (!s) {
    console.log('NEED_LOGIN: saved session is missing/expired. Run `node fetch-zap.mjs login` first.');
    await ctx.close();
    process.exitCode = 3;
    return;
  }
  const account = s.current_account_id;
  const gulliver = (acct) => `/api/gulliver/storage/v1/zaps/${id}?account_id=${acct}`;

  const page = ctx.pages()[0] || (await ctx.newPage());

  // Intercept the editor's own gulliver response as a fallback (guaranteed-authed).
  let intercepted = null;
  page.on('response', async (res) => {
    try {
      if (/\/api\/gulliver\/storage\/v1\/zaps\//.test(res.url()) && res.status() === 200) {
        intercepted = await res.json().catch(() => null);
      }
    } catch {}
  });

  // Strategy A: warm an authenticated same-origin context, then fetch gulliver directly.
  await page.goto('https://zapier.com/app/zaps', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  let body = await page.evaluate(async (url) => {
    try {
      const r = await fetch(url, { headers: { accept: 'application/json' }, credentials: 'include' });
      return { status: r.status, json: r.status === 200 ? await r.json().catch(() => null) : null };
    } catch (e) { return { status: -1, error: String(e) }; }
  }, gulliver(account));

  let def = body && body.status === 200 && body.json ? body.json : null;

  // Strategy B: open the editor and let the app fetch it for us.
  if (!def) {
    await page.goto(`https://zapier.com/editor/${id}`, { waitUntil: 'load', timeout: 90000 }).catch(() => {});
    for (let i = 0; i < 20 && !intercepted; i++) await page.waitForTimeout(500);
    def = intercepted;
  }

  await ctx.close();

  if (!def || !def.current_version) {
    console.log(`FETCH_FAILED: could not retrieve definition for zap ${id}. directStatus=${body && body.status}, intercepted=${!!intercepted}`);
    process.exitCode = 4;
    return;
  }

  const outPath = join(ZAPS_DIR, `${id}.definition.json`);
  writeFileSync(outPath, JSON.stringify(def, null, 2), 'utf8');

  // Quick human summary so you can eyeball it without opening the file.
  const zdl = def.current_version.zdl || {};
  const steps = (zdl.steps || []).map((st) => `${st.app} / ${st.action}`);
  console.log(`SAVED: ${outPath}`);
  console.log(`TITLE: ${zdl.title}`);
  console.log(`ENABLED: ${def.is_enabled} | STEPS: ${steps.length}`);
  steps.forEach((st, i) => console.log(`  ${i + 1}. ${st}`));
}

if (mode === 'login') await login();
else if (mode === 'whoami') await whoami();
else if (mode === 'fetch' && zapId) await fetchZap(zapId);
else { console.log('usage: node fetch-zap.mjs login | whoami | fetch <zapId>'); process.exitCode = 1; }
