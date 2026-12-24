// Corleone Fight server: serves the game and passes each player's state to the others.
// Nobody receives or sends anything until they prove they hold one of the eight secret codes.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { webcrypto, randomBytes } from 'node:crypto';
import { WebSocketServer } from 'ws';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', png: 'image/png', webmanifest: 'application/manifest+json', woff2: 'font/woff2' };

// Only these files are ever served.
const files = new Map();
for (const f of fs.readdirSync(DIR)) {
  const ext = f.split('.').pop();
  if (!TYPES[ext] || f === 'server.js') continue;
  const raw = fs.readFileSync(path.join(DIR, f));
  files.set('/' + f, { raw, gz: /png|woff2/.test(ext) ? null : zlib.gzipSync(raw), type: TYPES[ext], cache: ext === 'html' || f === 'net.js' ? 'no-cache' : 'public, max-age=86400' });
}
files.set('/', files.get('/index.html'));

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/health') return res.end('ok');
  const f = files.get(url);
  if (!f || (req.method !== 'GET' && req.method !== 'HEAD')) { res.writeHead(404); return res.end('Bulunamadı'); }
  const h = { 'Content-Type': f.type, 'Cache-Control': f.cache, 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" };
  const gz = f.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  if (gz) h['Content-Encoding'] = 'gzip';
  res.writeHead(200, h);
  res.end(req.method === 'HEAD' ? undefined : gz ? f.gz : f.raw);
});

// The public half of each character's key is read from the page itself, so there is one place to change codes.
const LOCK = JSON.parse(files.get('/index.html').raw.toString().match(/const LOCK=(\[\[.*?\]\]);/)[1]);
const EC = { name: 'ECDSA', namedCurve: 'P-256' };
const KEYS = await Promise.all(LOCK.map(l => webcrypto.subtle.importKey('raw', Buffer.from(l[0], 'base64'), EC, false, ['verify'])));
async function whoIs(id, sg) {
  const s = Buffer.from(sg, 'base64');
  for (let c = 0; c < KEYS.length; c++) {
    if (await webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, KEYS[c], s, new TextEncoder().encode(`corleone|${id}|${c}`))) return c;
  }
  return -1;
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 8192 });
const socks = new Set();          // every open connection
const seats = new Map();          // reconnect token -> { id, at }
const MAX_SOCKETS = 60;

server.on('upgrade', (req, sock, head) => {
  const url = new URL(req.url, 'http://x');
  let same = false;
  try { same = new URL(req.headers.origin).host === req.headers.host; } catch {}
  if (url.pathname !== '/oyun' || !same || socks.size >= MAX_SOCKETS) return sock.destroy();
  wss.handleUpgrade(req, sock, head, ws => join(ws, url.searchParams.get('t') || ''));
});

const inGame = () => [...socks].filter(s => s.char >= 0);
const say = (ws, m) => { if (ws.readyState === 1 && ws.bufferedAmount < 262144) ws.send(JSON.stringify(m)); };

function join(ws, token) {
  let seat = seats.get(token);
  if (seat) { for (const s of socks) if (s.id === seat.id) { s.replaced = true; drop(s); s.terminate(); } }
  else { token = randomBytes(18).toString('base64url'); seat = { id: randomBytes(9).toString('base64url') }; seats.set(token, seat); }
  seat.at = Date.now();
  Object.assign(ws, { id: seat.id, token, char: -1, state: {}, dirty: null, budget: 120, alive: true, sig: '' });
  socks.add(ws);
  say(ws, { t: 'hi', id: ws.id, k: token });
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', d => onMessage(ws, d));
  ws.on('close', () => drop(ws));
  ws.on('error', () => {});
}
function drop(ws) {
  if (!socks.delete(ws)) return;
  if (ws.char >= 0) for (const s of inGame()) say(s, { t: 'x', id: ws.id });
}

async function onMessage(ws, data) {
  if (--ws.budget < 0) return;
  let m; try { m = JSON.parse(data); } catch { return; }
  if (!m || typeof m.p !== 'object' || !m.p) return;
  const next = { ...ws.state };
  for (const [k, v] of Object.entries(m.p)) {
    if (!/^[a-z]{1,4}$/.test(k)) return;
    if (v === null) delete next[k]; else next[k] = v;
  }
  if (Buffer.byteLength(JSON.stringify(next)) > 6000) return;
  ws.state = next;
  if (ws.char >= 0) ws.dirty = { ...ws.dirty, ...m.p };
  if ('sg' in m.p && m.p.sg !== ws.sig) {
    const sg = ws.sig = m.p.sg;
    let c = -1;
    if (typeof sg === 'string' && sg.length < 120) { try { c = await whoIs(ws.id, sg); } catch {} }
    if (ws.sig !== sg || !socks.has(ws)) return;
    if (c >= 0 && ws.char < 0) {                       // let in: exchange full states
      const all = {};
      for (const s of inGame()) { all[s.id] = s.state; say(s, { t: 'f', a: { [ws.id]: ws.state } }); }
      ws.char = c; ws.dirty = null;
      say(ws, { t: 'f', a: all });
    } else if (c < 0 && ws.char >= 0) {                // logged out
      ws.char = -1;
      for (const s of inGame()) { say(s, { t: 'x', id: ws.id }); say(ws, { t: 'x', id: s.id }); }
    } else ws.char = c;
  }
}

// Changes are gathered and sent together, 20 times a second.
setInterval(() => {
  const l = inGame(), ch = l.filter(s => s.dirty);
  if (!ch.length) return;
  for (const s of l) {
    const a = {}; let n = 0;
    for (const o of ch) if (o !== s) { a[o.id] = o.dirty; n++; }
    if (n) say(s, { t: 'd', a });
  }
  for (const o of ch) o.dirty = null;
}, 50);
setInterval(() => { for (const s of socks) s.budget = Math.min(120, s.budget + 45); }, 1000);
setInterval(() => {
  for (const s of socks) { if (!s.alive) { drop(s); s.terminate(); continue; } s.alive = false; s.ping(); }
  const used = new Set([...socks].map(s => s.token)), old = Date.now() - 600000;
  for (const [k, v] of seats) if (used.has(k)) v.at = Date.now(); else if (v.at < old) seats.delete(k);
}, 8000);

server.listen(PORT, () => console.log('Corleone Fight açık: port ' + PORT));
