// The game talks to a "room"; this file provides one over the site's own server.
(() => {
  let ws = null, up = false, id = '', mine = {}, sent = {}, timer = 0, wait = 500, queued = false;
  const all = new Map(), hearers = new Set(), watchers = new Set();
  let token = ''; try { token = sessionStorage.cfSeat || ''; } catch {}
  const peer = (k, presence, me) => Object.freeze({ peer: k, by: null, isMe: me, sameTab: me, kind: 'viewer', guest: false, presence, updatedAt: Date.now() });
  const list = () => [...(id ? [peer(id, mine, true)] : []), ...[...all].map(([k, v]) => peer(k, v, false))];
  const fire = () => { if (queued) return; queued = true; setTimeout(() => { queued = false; const peers = list(); for (const f of hearers) f({ peers, joined: [], left: [], updated: [] }); }, 12); };
  const link = v => { if (up === v) return; up = v; for (const f of watchers) f(v); };
  const merge = (o, d) => { const n = { ...o }; for (const k in d) if (d[k] === null) delete n[k]; else n[k] = d[k]; return n; };
  function flush() {
    timer = 0;
    if (!ws || ws.readyState !== 1 || !id) return;
    const d = {}; let n = 0;
    for (const k of new Set([...Object.keys(sent), ...Object.keys(mine)])) { const v = k in mine ? JSON.stringify(mine[k]) : undefined; if (sent[k] !== v) { d[k] = v === undefined ? null : mine[k]; if (v === undefined) delete sent[k]; else sent[k] = v; n++; } }
    if (n) ws.send(JSON.stringify({ p: d }));
  }
  const soon = () => { if (!timer) timer = setTimeout(flush, 40); };
  function open() {
    if (ws && ws.readyState < 2) return;
    const s = ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/oyun?t=${encodeURIComponent(token)}`);
    s.onmessage = e => {
      if (s !== ws) return;
      const m = JSON.parse(e.data);
      if (m.t === 'hi') { if (id !== m.id) mine = merge(mine, { sg: null }); id = m.id; token = m.k; try { sessionStorage.cfSeat = token; } catch {} all.clear(); sent = {}; wait = 500; link(true); soon(); }
      else if (m.t === 'f') for (const k in m.a) all.set(k, m.a[k]);
      else if (m.t === 'd') { for (const k in m.a) if (all.has(k)) all.set(k, merge(all.get(k), m.a[k])); }
      else if (m.t === 'x') all.delete(m.id);
      fire();
    };
    s.onclose = () => { if (s !== ws) return; ws = null; all.clear(); link(false); fire(); setTimeout(open, wait); wait = Math.min(8000, wait * 1.7); };
    s.onerror = () => {};
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { wait = 500; open(); } });
  addEventListener('online', open);
  const room = {
    presence: async p => { mine = merge(mine, JSON.parse(JSON.stringify(p))); soon(); fire(); },
    onPeers: f => { hearers.add(f); fire(); return () => hearers.delete(f); },
    onConnection: f => { watchers.add(f); setTimeout(() => f(up), 0); return () => watchers.delete(f); },
    peers: list, connected: () => up,
  };
  window.claude = { use: async n => { if (n !== 'room') return null; open(); return room; } };
  // iPhone / Android: a hint on how to put the game on the home screen, once.
  addEventListener('DOMContentLoaded', () => {
    const app = matchMedia('(display-mode: standalone)').matches || navigator.standalone, ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
    let seen = false; try { seen = localStorage.cfTip === '1'; } catch {}
    if (app || seen || !matchMedia('(pointer: coarse)').matches) return;
    const d = document.createElement('div'); d.id = 'tip';
    d.innerHTML = `<p><b>Uygulama gibi kur</b>${ios ? "Safari'de Paylaş düğmesine bas, <b>Ana Ekrana Ekle</b>'yi seç." : "Tarayıcının menüsünden <b>Ana ekrana ekle</b>'yi seç."}</p><button type="button">Tamam</button>`;
    d.querySelector('button').onclick = () => { d.remove(); try { localStorage.cfTip = '1'; } catch {} };
    document.getElementById('hello')?.append(d);
  });
})();
