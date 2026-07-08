// grab-by-id.js — paste into the DevTools Console of ANY logged-in zapier.com tab
// (your normal Chrome / Profile 1 — e.g. https://zapier.com/app/zaps).
//
// It fetches the FULL definition of each Zap ID below directly from the editor's
// storage service (same-origin, using your live session), and downloads one bundle
// file: zap-defs.json. No opening editors, no clicking steps.
//
// Claude fills in ZAP_IDS from the Zap names on the ticket before giving you this.
(async () => {
  const ZAP_IDS = ['371855254']; // <-- Claude pre-fills these

  const sess = await (await fetch('/api/v4/session/', { headers: { accept: 'application/json' }, credentials: 'include' }).catch(() => null))?.json().catch(() => null);
  if (!sess || !sess.is_logged_in) { console.error('grab-by-id: not logged in to zapier.com in this tab. Open your Zapier dashboard and re-run.'); return; }
  const acct = sess.current_account_id;
  console.log('%cgrab-by-id: account ' + acct + ', fetching ' + ZAP_IDS.length + ' zap(s)...', 'color:#635bff;font-weight:bold');

  const out = { account_id: acct, fetchedAt: new Date().toISOString(), zaps: [] };
  for (const id of ZAP_IDS) {
    try {
      const r = await fetch(`/api/gulliver/storage/v1/zaps/${id}?account_id=${acct}`, { headers: { accept: 'application/json' }, credentials: 'include' });
      const body = r.status === 200 ? await r.json().catch(() => null) : null;
      const title = body?.current_version?.zdl?.title || null;
      out.zaps.push({ id, status: r.status, title, definition: body });
      console.log(`  ${r.status === 200 ? '✓' : '✗'} ${id} [${r.status}] ${title || ''}`);
    } catch (e) {
      out.zaps.push({ id, status: -1, error: String(e) });
      console.warn(`  ✗ ${id} error: ${e}`);
    }
  }

  const txt = JSON.stringify(out);
  try {
    const blob = new Blob([txt], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'zap-defs.json';
    document.body.appendChild(a); a.click(); a.remove();
    console.log('%cgrab-by-id: DONE — downloaded zap-defs.json (' + txt.length + ' chars). Tell Claude.', 'color:green;font-weight:bold;font-size:14px');
  } catch (e) {
    console.warn('grab-by-id: download failed (' + e + '). Object below — right-click Copy object, paste to Claude:');
  }
  console.log(out);
})();
