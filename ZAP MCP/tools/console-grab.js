// ZapierGrab v2 — paste into the DevTools Console of a Zapier Zap editor tab (logged in).
// It passively records the editor's OWN api responses (the real zap definition) as you
// click through the steps, then downloads them as a file: zap-<id>.json in your Downloads.
// Hand that file (or its path) back to Claude.
(async () => {
  const ID = (location.pathname.match(/(\d{6,})/) || [])[1] || 'unknown';
  const DEF = /"nodes"|"root_id"|"selected_api"|"action_id"|"params"|"steps"|"type_of"|"meta"/;
  const seen = [];
  const keep = (url, status, body) => {
    if (body == null) return;
    let text; try { text = JSON.stringify(body); } catch { return; }
    if (text.includes(String(ID)) || DEF.test(text)) {
      seen.push({ url, status, body });
    }
  };

  // --- hook fetch ---
  const origFetch = window.fetch;
  window.fetch = function (...a) {
    const url = typeof a[0] === 'string' ? a[0] : (a[0] && a[0].url) || '';
    return origFetch.apply(this, a).then((res) => {
      try {
        if (/zapier\.com\/(api|app|graphql)|\/graphql/i.test(url) && (res.headers.get('content-type') || '').includes('json')) {
          res.clone().json().then((b) => keep(url, res.status, b)).catch(() => {});
        }
      } catch {}
      return res;
    });
  };

  // --- hook XHR ---
  const OX = window.XMLHttpRequest;
  const origOpen = OX.prototype.open, origSend = OX.prototype.send;
  OX.prototype.open = function (m, u) { this.__u = u; return origOpen.apply(this, arguments); };
  OX.prototype.send = function () {
    this.addEventListener('load', function () {
      try {
        const u = this.__u || '';
        const ct = this.getResponseHeader('content-type') || '';
        if (/zapier\.com\/(api|app|graphql)|\/graphql/i.test(u) && ct.includes('json')) {
          let b = null; try { b = JSON.parse(this.responseText); } catch {}
          keep(u, this.status, b);
        }
      } catch {}
    });
    return origSend.apply(this, arguments);
  };

  console.log('%cZapierGrab v2: RECORDING. Now click through EVERY step of the Zap (trigger + each action) so the editor loads their config. You have 30s...', 'color:#635bff;font-weight:bold;font-size:14px');
  for (let i = 0; i < 60; i++) { await new Promise((r) => setTimeout(r, 500)); if (i % 10 === 9) console.log(`ZapierGrab: ${30 - Math.round(i / 2)}s left, ${seen.length} definition responses captured...`); }

  window.fetch = origFetch;
  OX.prototype.open = origOpen; OX.prototype.send = origSend;

  const out = { zapId: ID, capturedAt: new Date().toISOString(), count: seen.length, results: seen };
  const txt = JSON.stringify(out);
  try {
    const blob = new Blob([txt], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `zap-${ID}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    console.log(`%cZapierGrab: DONE — downloaded zap-${ID}.json (${txt.length} chars, ${seen.length} responses). Tell Claude it's in your Downloads.`, 'color:green;font-weight:bold;font-size:14px');
  } catch (e) {
    console.warn('ZapierGrab: download failed (' + e + '). Object logged below — right-click → Copy object, paste to Claude:');
  }
  console.log(out);
})();
