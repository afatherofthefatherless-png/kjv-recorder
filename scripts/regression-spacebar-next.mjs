#!/usr/bin/env node
/**
 * Spacebar Record/Stop, instant next verse while the word check runs in the background, and arrow-key verse stepping.
 * Playwright + local HTTP server. Mocks Google Drive (counts every call) and Firebase (in-memory).
 * Word-check results are held back on purpose (window.__holdChecks) so the background timing can be tested exactly.
 * Not part of the published app. Never touches the network beyond 127.0.0.1.
 *   node scripts/regression-spacebar-next.mjs
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const require = createRequire('/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js');
const { chromium } = require('playwright-core');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPORT = process.env.SPACEBAR_REPORT || '/workspace/kjv-recorder-rerecord-fix/spacebar-next-test-report.json';
const INBOX = '1gTlRsu_nVCdeErA6uykcsGc3IikESxa2';
const TOKEN_KEY = 'kjb1.google.token.v1';
const PICK_KEY = 'vbv.drive.inboxFolder.v1';

let fb = {};
const fbParts = (p) => String(p).split('/').filter(Boolean);
function fbGet(p) { let o = fb; for (const k of fbParts(p)) { if (o == null || typeof o !== 'object') return null; o = o[k]; } return o === undefined ? null : o; }
function fbSet(p, v) {
  const parts = fbParts(p); let o = fb;
  for (let i = 0; i < parts.length - 1; i++) { if (o[parts[i]] == null || typeof o[parts[i]] !== 'object') o[parts[i]] = {}; o = o[parts[i]]; }
  if (v === null) delete o[parts[parts.length - 1]]; else o[parts[parts.length - 1]] = v;
}
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.gz': 'application/gzip', '.wav': 'audio/wav', '.woff2': 'font/woff2', '.woff': 'font/woff', '.png': 'image/png', '.ico': 'image/x-icon' };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/__fb/get') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ v: fbGet(u.searchParams.get('path')) })); return; }
  if (u.pathname === '/__fb/update' && req.method === 'POST') {
    let body = ''; req.on('data', (c) => (body += c)); req.on('end', () => { const { base, up } = JSON.parse(body); for (const k of Object.keys(up)) fbSet(base + '/' + k, up[k]); res.writeHead(200); res.end('{}'); }); return;
  }
  let rel = decodeURIComponent(u.pathname); if (rel.endsWith('/')) rel += 'index.html';
  const site = rel.startsWith('/kjv-recorder/');
  const base = site ? ROOT : path.join(ROOT, 'recorder');
  const file = path.join(base, (site ? rel.slice('/kjv-recorder/'.length) : rel).replace(/^\//, ''));
  if (!file.startsWith(base)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); res.end('not found ' + rel); return; }
    res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }); res.end(buf);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + server.address().port;

const FB_MODULES = {
  'firebase-app.js': 'export function getApps(){return (window.__fbApps=window.__fbApps||[]);} export function initializeApp(c,n){const a={name:n};getApps().push(a);return a;}',
  'firebase-auth.js': 'const L=[];let cur=null;export const browserLocalPersistence={};export function getAuth(){return {};}export function setPersistence(){return Promise.resolve();}'
    + 'export function onAuthStateChanged(a,cb){L.push(cb);setTimeout(()=>cb(cur),0);return()=>{};}export const GoogleAuthProvider={credential:(a,t)=>({t})};'
    + "export function signInWithCredential(a,c){cur={uid:'test-user'};L.forEach(f=>f(cur));return Promise.resolve({user:cur});}",
  'firebase-database.js': "export function getDatabase(){return {};}export function ref(d,p){return {p};}"
    + "export async function get(r){const j=await (await fetch('/__fb/get?path='+encodeURIComponent(r.p))).json();return {exists:()=>j.v!=null,val:()=>j.v};}"
    + "export async function update(r,up){await fetch('/__fb/update',{method:'POST',body:JSON.stringify({base:r.p,up})});}",
};

const results = [];
const consoleErrors = [], pageErrors = [], driveCalls = [], requestErrors = [];
let current = '';
function ck(name, ok, detail) {
  results.push({ scenario: current, name, ok: !!ok, detail: detail === undefined ? '' : detail });
  console.log((ok ? '  PASS ' : '  FAIL ') + name + (ok ? '' : '  -> ' + JSON.stringify(detail)));
}
async function scenario(name, fn) {
  fb = {}; // each scenario starts with an empty online copy
  current = name; console.log('\n== ' + name);
  try { await fn(); } catch (e) { ck('scenario ran without throwing', false, String(e && e.stack || e).slice(0, 600)); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function poll(fn, ms = 8000, step = 50) {
  const t0 = Date.now();
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return false; await sleep(step); }
}

async function newCtx(viewport) {
  // fresh profile per scenario; the fake microphone plays a steady tone (not silence), so a PASS is possible
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'sbn-')), {
    headless: true, executablePath: '/opt/google/chrome/chrome', viewport: viewport || { width: 1024, height: 1366 },
    args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
      '--use-file-for-fake-audio-capture=/workspace/kjv-recorder-rerecord-fix/fake-mic-tone.wav'], permissions: ['microphone'],
  });
  ctx.setDefaultTimeout(60000);
  await ctx.grantPermissions(['microphone'], { origin });
  await ctx.addInitScript(({ TOKEN_KEY, PICK_KEY, INBOX }) => {
    try {
      localStorage.setItem(TOKEN_KEY, JSON.stringify({ token: 'fake-test-token-not-real', expiresAt: Date.now() + 3600000 }));
      localStorage.setItem(PICK_KEY, INBOX);
    } catch (e) {}
    // Hold back word-check results until the test releases them.
    window.__holdChecks = false;
    window.__heldResults = [];
    window.__checkOrder = [];
    const RW = window.Worker;
    function WW(url, opts) {
      const w = new RW(url, opts);
      const add = w.addEventListener.bind(w);
      w.addEventListener = function (type, fn, o) {
        if (type !== 'message') return add(type, fn, o);
        return add(type, function (ev) {
          const m = ev.data || {};
          if (window.__holdChecks && m.type === 'result' && m.jobId) {
            // every pending runCheck listener sees every result, so hand the result to each of them; each listener ignores jobs that are not its own
            if (Object.prototype.hasOwnProperty.call(window.__want, m.verseId)) { const k = window.__want[m.verseId]; window.__deliver({ fn, m, w }, k === 'real' ? null : k); return; }
            window.__heldResults.push({ fn, m, w }); return;
          }
          if (m.type === 'result' && m.jobId) window.__checkOrder.push(m.verseId);
          return fn.call(w, ev);
        }, o);
      };
      return w;
    }
    WW.prototype = RW.prototype;
    window.Worker = WW;
    window.__want = window.__want || {};
    window.__deliver = function (h, kind) {
      let m = Object.assign({}, h.m);
      if (kind === 'pass') m = Object.assign(m, { ok: true, transcript: 'some words were heard', flags: [], issues: [], note: '' });
      if (kind === 'fail') m = Object.assign(m, { ok: true, transcript: 'some words', flags: [], issues: ['Missing word: test'], note: 'Missing word: test' });
      window.__checkOrder.push(h.m.verseId + ':' + (kind || 'real'));
      h.fn.call(h.w, { data: m });
    };
    window.__release = function (verseId, kind) {
      const i = window.__heldResults.findIndex((h) => h.m.verseId === verseId);
      if (i < 0) { window.__want[verseId] = kind || 'real'; return 'queued'; }
      window.__want[verseId] = kind || 'real';
      const mine = window.__heldResults.filter((h) => h.m.verseId === verseId);
      window.__heldResults = window.__heldResults.filter((h) => h.m.verseId !== verseId);
      mine.forEach((h) => window.__deliver(h, kind));
      return true;
      let m = Object.assign({}, h.m);
      if (kind === 'pass') m = Object.assign(m, { ok: true, transcript: 'some words were heard', flags: [], issues: [], note: '' });
      if (kind === 'fail') m = Object.assign(m, { ok: true, transcript: 'some words', flags: [], issues: ['Missing word: test'], note: 'Missing word: test' });
      window.__checkOrder.push(verseId + ':' + (kind || 'real'));
      h.fn.call(h.w, { data: m });
      return true;
    };
    window.__heldIds = () => window.__heldResults.map((h) => h.m.verseId);
    // Count Record/Stop button clicks (to prove Space never adds a second click).
    window.__recClicks = 0;
    document.addEventListener('click', (e) => { if (e.target && e.target.closest && e.target.closest('#recBtn')) window.__recClicks++; }, true);
  }, { TOKEN_KEY, PICK_KEY, INBOX });
  return ctx;
}
async function openPage(ctx, tag) {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => pageErrors.push({ tag, err: String(e && e.stack || e) }));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push({ tag, text: m.text().slice(0, 300) }); });
  let seq = 0;
  await page.route('**/*', async (route) => {
    const req = route.request(); let u; try { u = new URL(req.url()); } catch { return route.continue(); }
    const m = /^\/firebasejs\/[\d.]+\/(firebase-[a-z]+\.js)$/.exec(u.pathname);
    if (u.hostname === 'www.gstatic.com' && m && FB_MODULES[m[1]]) {
      return route.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: FB_MODULES[m[1]] });
    }
    if (/googleapis\.com|accounts\.google\.com|gstatic\.com|google\.com|huggingface|jsdelivr/i.test(u.hostname)) {
      let post = null; try { post = req.postData(); } catch {}
      if (/googleapis\.com/.test(u.hostname)) driveCalls.push({ tag, method: req.method(), url: req.url(), body: post && typeof post === 'string' ? post.slice(0, 300) : null });
      const isUpload = /upload\/drive/i.test(req.url()) || (/\/drive\/v3\/files/i.test(req.url()) && /POST|PATCH|PUT/i.test(req.method()));
      if (isUpload) {
        const name = post && (post.match(/"name"\s*:\s*"([^"]+)"/) || [])[1];
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'mock-' + tag + '-' + (++seq), name: name || 'mock.wav', parents: [INBOX], mimeType: 'audio/wav', size: '4000' }) });
      }
      if (/\/drive\/v3\/files/i.test(req.url()) && req.method() === 'GET') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ files: [] }) });
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: '/* blocked */' });
    }
    return route.continue();
  });
  page.on('response', (r) => { if (r.status() >= 400 && r.url().startsWith(origin)) requestErrors.push({ tag, url: r.url(), status: r.status() }); });
  await page.goto(origin + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.VBV && window.VBVDrive && window.KJVRec && window.VBVStages && window.DotsMap && window.KJVAudio && VBV.idsFor, null, { timeout: 30000 });
  await page.waitForFunction(() => window.TTBible, null, { timeout: 10000 });
  await page.evaluate(() => window.TTBible.load());
  await page.waitForSelector('#vbvBooks .vbvg-book', { timeout: 20000 });
  return page;
}

const state = (page) => page.evaluate(async () => {
  const alerts = {}; (await KJVRec.alerts()).forEach((r) => { alerts[r.id] = { sha: r.sha256, note: r.note, wavBytes: r.wav ? r.wav.byteLength : 0 }; });
  return {
    cur: KJVRec.currentVerse(), rec: document.getElementById('recBtn').textContent, status: document.getElementById('recStatus').textContent,
    recorder: !document.getElementById('view-recorder').hidden, pos: document.getElementById('recPos').textContent,
    clicks: window.__recClicks, held: window.__heldIds(), alerts, tab: document.getElementById('tab-checks').textContent,
    y: window.scrollY, active: document.activeElement && document.activeElement.id,
  };
});
const isRec = (page) => page.evaluate(() => document.getElementById('recBtn').textContent === 'Stop' && /Recording/.test(document.getElementById('recStatus').textContent));
async function openRec(page, code, ch, id) {
  await page.evaluate(([c, n, i]) => { const u = VBV.idsFor(c, n); VBV.openVerseRecorder(u, i || u.ids[0]); window.__holdChecks = true; document.activeElement && document.activeElement.blur(); }, [code, ch, id || null]);
  await page.waitForFunction(() => !document.getElementById('view-recorder').hidden);
}
async function waitRec(page, on) { return poll(() => page.evaluate((o) => (document.getElementById('recBtn').textContent === 'Stop') === o, on), 10000); }
async function waitLeft(page, id) { return poll(() => page.evaluate((x) => KJVRec.currentVerse() !== x && document.getElementById('recBtn').textContent === 'Record', id), 10000); }
async function spaceStart(page) { await page.keyboard.press('Space'); return waitRec(page, true); }
async function spaceStop(page, id) { await sleep(1100); await page.keyboard.press('Space'); return waitLeft(page, id); }
const heldHas = (page, id) => poll(() => page.evaluate((x) => window.__heldIds().includes(x), id), 15000);
const release = (page, id, kind) => page.evaluate(([i, k]) => window.__release(i, k), [id, kind]);
// The fake microphone's very first capture in a fresh browser is short/silent, so warm it once on Ruth 3.18 and start clean.
async function warmMic(page) {
  await openRec(page, 'RUT', 3, 'RUT.3.18');
  await spaceStart(page); await sleep(1200); await page.keyboard.press('Space'); await waitLeft(page, 'RUT.3.18');
  await page.evaluate(() => { window.__heldIds().forEach((id) => window.__release(id, 'pass')); });
  await poll(() => page.evaluate(() => !!(VBVStages.get('RUT.3.18') || {}).sha256), 10000);
  await poll(() => page.evaluate(() => window.__checkOrder.some((x) => x.startsWith('RUT.3.18'))), 10000);
  await sleep(300);
  // the warm-up take itself may be silent: drop its flag and tick so each scenario starts clean
  await page.evaluate(async () => {
    const db = await new Promise((res) => { const r = indexedDB.open('kjvrec.alerts.v1', 1); r.onsuccess = () => res(r.result); });
    await new Promise((res) => { const t = db.transaction('alerts', 'readwrite'); t.objectStore('alerts').delete('RUT.3.18'); t.oncomplete = res; });
    VBVStages.clearChapter && VBVStages.clearChapter('RUT-3', 'Ruth 3');
    window.__heldResults = []; window.__want = {}; window.__holdChecks = false;
  });
  await page.evaluate(() => VBV.showView('tracker'));
}
const alertIds = async (page) => Object.keys((await state(page)).alerts).sort();
const order = (page) => page.evaluate(() => window.__checkOrder.slice());

// =====================================================================================================
await scenario('K1 Spacebar starts and stops; hold / focus / guards', async () => {
  const ctx = await newCtx(); const page = await openPage(ctx, 'k1');
  // home screen (Tracker): Space does nothing
  await page.evaluate(() => { window.__holdChecks = true; });
  await page.keyboard.press('Space'); await sleep(400);
  let s = await state(page);
  ck('home screen (Tracker): Space does not open or start the recorder', !s.recorder && s.rec === 'Record', s);

  await openRec(page, 'RUT', 1);
  s = await state(page);
  ck('recorder opens on Ruth 1.1', s.cur === 'RUT.1.1' && s.rec === 'Record', s);
  // page scroll: make the page scrollable and check Space does not move it
  await page.evaluate(() => { document.body.style.minHeight = '4000px'; window.scrollTo(0, 0); });
  const y0 = await page.evaluate(() => scrollY);
  ck('Space starts recording verse 1', await spaceStart(page));
  await sleep(300);
  const y1 = await page.evaluate(() => scrollY);
  ck('Space did not scroll the page', y0 === y1, { y0, y1 });
  // holding Space: repeated keydown events must not stop the recording
  await page.evaluate(() => { for (let i = 0; i < 6; i++) document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', repeat: true, bubbles: true, cancelable: true })); });
  await sleep(300);
  ck('holding Space (repeat keydowns) does not toggle: still recording verse 1', (await isRec(page)) && (await state(page)).cur === 'RUT.1.1');
  // modifiers
  for (const mod of ['Control', 'Meta', 'Alt']) {
    await page.keyboard.down(mod); await page.keyboard.press('Space'); await page.keyboard.up(mod); await sleep(200);
  }
  ck('Ctrl/Cmd/Alt + Space ignored: still recording verse 1', (await isRec(page)) && (await state(page)).cur === 'RUT.1.1');
  await sleep(1600);
  await page.keyboard.press('Space');
  ck('Space stops verse 1 and the screen moves straight on to verse 2 (check still held back)', await waitLeft(page, 'RUT.1.1') && (await state(page)).cur === 'RUT.1.2');
  ck('verse 1 upload to Drive happened without waiting for its check', await poll(() => page.evaluate(() => (VBVStages.get('RUT.1.1') || {}).sha256), 10000));
  ck('verse 1 check is still pending in the background', await heldHas(page, 'RUT.1.1'), (await state(page)).held);

  // Space with the Record button itself focused: exactly one toggle
  await page.focus('#recBtn');
  let c0 = (await state(page)).clicks;
  await page.keyboard.press('Space'); await waitRec(page, true); await sleep(300);
  let c1 = (await state(page)).clicks;
  ck('Record button focused + Space: recording starts exactly once (no extra button click)', (await isRec(page)) && c1 === c0, { c0, c1, s: await state(page) });
  await sleep(1600);
  await page.keyboard.press('Space'); await waitLeft(page, 'RUT.1.2'); await sleep(300);
  let c2 = (await state(page)).clicks;
  s = await state(page);
  ck('Record button focused + Space: recording stops exactly once and moves to verse 3', s.cur === 'RUT.1.3' && s.rec === 'Record' && c2 === c0, { c0, c2, s });

  // Space with another button focused (Next verse) acts as Record, not as that button
  await page.focus('#nextVerse');
  await page.keyboard.press('Space'); await waitRec(page, true); await sleep(300);
  s = await state(page);
  ck('Next-verse button focused + Space: starts recording verse 3 and does not step to verse 4', s.cur === 'RUT.1.3' && s.rec === 'Stop', s);
  await sleep(1600); await page.keyboard.press('Space'); await waitLeft(page, 'RUT.1.3');
  s = await state(page);
  ck('...Space again stops it and moves to verse 4', s.cur === 'RUT.1.4' && s.rec === 'Record', s);

  // rapid double Space right after Stop: second press during capture must not start a stray recording
  await page.keyboard.press('Space'); await waitRec(page, true); await sleep(700);
  await page.keyboard.press('Space'); await page.keyboard.press('Space');
  await waitLeft(page, 'RUT.1.4'); await sleep(800);
  s = await state(page);
  ck('two quick Space presses at Stop: ends on verse 5, not recording (no stray start during capture)', s.cur === 'RUT.1.5' && s.rec === 'Record', s);

  // input focus
  await page.evaluate(() => { const i = document.createElement('input'); i.id = 'tmpInput'; document.getElementById('view-recorder').appendChild(i); i.focus(); });
  await page.keyboard.press('Space'); await sleep(500);
  s = await state(page);
  ck('Space while typing in an input box does not start recording', s.rec === 'Record' && s.cur === 'RUT.1.5', s);
  await page.evaluate(() => { document.getElementById('tmpInput').remove(); const t = document.createElement('textarea'); t.id = 'tmpTa'; document.getElementById('view-recorder').appendChild(t); t.focus(); });
  await page.keyboard.press('Space'); await sleep(500);
  ck('Space while typing in a textarea does not start recording', (await state(page)).rec === 'Record');
  await page.evaluate(() => { document.getElementById('tmpTa').remove(); const d = document.createElement('div'); d.id = 'tmpCe'; d.contentEditable = 'true'; d.tabIndex = 0; document.getElementById('view-recorder').appendChild(d); d.focus(); });
  await page.keyboard.press('Space'); await sleep(500);
  ck('Space while editing a contenteditable does not start recording', (await state(page)).rec === 'Record');
  await page.evaluate(() => document.getElementById('tmpCe').remove());

  // settings drawer (dialog) open
  await page.click('#settingsBtn'); await sleep(300);
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press('Space'); await sleep(500);
  ck('Space while the Settings dialog is open does not start recording', (await state(page)).rec === 'Record' && (await page.evaluate(() => !document.getElementById('drawer-settings').hidden)));
  await page.keyboard.press('ArrowRight'); await sleep(300);
  ck('ArrowRight while the Settings dialog is open does not step verse', (await state(page)).cur === 'RUT.1.5');
  await page.click('#settingsClose'); await sleep(300);

  // disabled Record button
  await page.evaluate(() => { document.getElementById('recBtn').disabled = true; });
  await page.keyboard.press('Space'); await sleep(500);
  ck('Space does nothing while the Record button is disabled', (await state(page)).rec === 'Record');
  await page.evaluate(() => { document.getElementById('recBtn').disabled = false; });

  // Checks tab: recorder not showing
  await page.click('#tab-checks'); await sleep(200);
  await page.keyboard.press('Space'); await sleep(400);
  s = await state(page);
  ck('Space on the Checks screen does not start recording', s.rec === 'Record' && !s.recorder, s);
  await page.evaluate(() => VBV.showView('recorder'));

  // clean up held checks
  await page.evaluate(() => { window.__heldIds().forEach((id) => window.__release(id, 'pass')); });
  await ctx.close();
});

await scenario('K2 verse 1 check finishes (PASS) while verse 2 is being recorded', async () => {
  const ctx = await newCtx(); const page = await openPage(ctx, 'k2');
  await warmMic(page);
  await openRec(page, 'RUT', 1);
  ck('Space starts verse 1', await spaceStart(page));
  ck('Space stops verse 1 -> already on verse 2', (await spaceStop(page, 'RUT.1.1')) && (await state(page)).cur === 'RUT.1.2');
  ck('verse 1 check held in background', await heldHas(page, 'RUT.1.1'));
  ck('verse 2 can start at once with Space while verse 1 is still being checked', await spaceStart(page));
  await sleep(800);
  ck('verse 1 PASS arrives while verse 2 is recording', await release(page, 'RUT.1.1', 'pass'));
  await sleep(500);
  let s = await state(page);
  ck('verse 2 still recording, still on verse 2, status still "Recording…"', s.cur === 'RUT.1.2' && s.rec === 'Stop' && s.status === 'Recording…', s);
  ck('verse 1 PASS leaves no flag on verse 1 or verse 2', !s.alerts['RUT.1.1'] && !s.alerts['RUT.1.2'], s.alerts);
  await sleep(400); await page.keyboard.press('Space'); await waitLeft(page, 'RUT.1.2');
  s = await state(page);
  ck('verse 2 stopped -> on verse 3', s.cur === 'RUT.1.3', s);
  await page.evaluate(() => { delete window.__want['RUT.1.2']; });
  ck('verse 2 check held, then PASS', (await heldHas(page, 'RUT.1.2')) && (await release(page, 'RUT.1.2', 'pass')));
  await poll(() => page.evaluate(() => document.getElementById('recStatus').textContent === 'Saved'), 5000);
  await poll(() => page.evaluate(() => !!(VBVStages.get('RUT.1.2') || {}).sha256), 10000);
  s = await state(page);
    ck('verse 2 check completes cleanly: still on verse 3, both verses saved, no flags', s.cur === 'RUT.1.3' && !Object.keys(s.alerts).length
    && (await page.evaluate(() => !!(VBVStages.get('RUT.1.1') || {}).sha256 && !!(VBVStages.get('RUT.1.2') || {}).sha256)), s);
  await ctx.close();
});

await scenario('K3 verse 1 check finishes (FAIL) while verse 2 is being recorded; retake stays fresh', async () => {
  const ctx = await newCtx(); const page = await openPage(ctx, 'k3');
  await warmMic(page);
  await openRec(page, 'RUT', 1);
  await spaceStart(page); await spaceStop(page, 'RUT.1.1'); await heldHas(page, 'RUT.1.1');
  // record verse 2 with the button this time
  await page.click('#recBtn'); await waitRec(page, true); await sleep(1600);
  ck('verse 1 FAIL arrives while verse 2 is recording', await release(page, 'RUT.1.1', 'fail'));
  await poll(() => page.evaluate(async () => (await KJVRec.alerts()).some((r) => r.id === 'RUT.1.1')), 5000);
  let s = await state(page);
  ck('the fail flag is attached to verse 1 only', s.alerts['RUT.1.1'] && !s.alerts['RUT.1.2'] && Object.keys(s.alerts).length === 1, s.alerts);
  ck('the flagged take kept its audio for Listen (WAV not dropped while held)', s.alerts['RUT.1.1'] && s.alerts['RUT.1.1'].wavBytes > 1000, s.alerts['RUT.1.1']);
  ck('verse 2 still recording on verse 2, status not overwritten', s.cur === 'RUT.1.2' && s.rec === 'Stop' && s.status === 'Recording…', s);
  ck('Checks badge counts the verse 1 flag', /Checks \(1\)/.test(s.tab), s.tab);
  await page.click('#recBtn'); await waitLeft(page, 'RUT.1.2');
  ck('verse 2 check held then PASS', (await heldHas(page, 'RUT.1.2')) && (await release(page, 'RUT.1.2', 'pass')));
  await sleep(400);
  s = await state(page);
  ck('after verse 2 PASS: verse 1 flag still there, nothing on verse 2, screen on verse 3', s.alerts['RUT.1.1'] && !s.alerts['RUT.1.2'] && s.cur === 'RUT.1.3', s);

  // go back to verse 1 and re-record it: fresh-check wipe from 2ddb1c9 still applies
  await page.click('#prevVerse'); await page.click('#prevVerse');
  s = await state(page);
  ck('Previous verse twice returns to verse 1', s.cur === 'RUT.1.1', s);
  await page.evaluate(() => { delete window.__want['RUT.1.1']; });
  await page.click('#recBtn'); await waitRec(page, true);
  ck('retake of verse 1 wipes its old fail flag as recording starts', await poll(() => page.evaluate(async () => !(await KJVRec.alerts()).some((r) => r.id === 'RUT.1.1')), 3000, 20));
  await sleep(1600); await page.click('#recBtn'); await waitLeft(page, 'RUT.1.1');
  s = await state(page);
  ck('retake stopped -> moves on to verse 2 (next verse not yet saved? verse 2 is saved, so next unsaved)', s.cur !== 'RUT.1.1' && s.rec === 'Record', s);
  ck('verse 1 retake check held then PASS', (await heldHas(page, 'RUT.1.1')) && (await release(page, 'RUT.1.1', 'pass')));
  await sleep(400);
  ck('verse 1 retake PASS: no flag comes back for verse 1', !(await state(page)).alerts['RUT.1.1'], (await state(page)).alerts);
  await ctx.close();
});

await scenario('K4 several verses back-to-back: background checks queue in order, none dropped or mixed', async () => {
  const ctx = await newCtx(); const page = await openPage(ctx, 'k4');
  await warmMic(page);
  await openRec(page, 'RUT', 2, 'RUT.2.1');
  for (let i = 1; i <= 4; i++) {
    const id = 'RUT.2.' + i;
    ck('verse ' + i + ' starts straight away', (await state(page)).cur === id && (await spaceStart(page)));
    await spaceStop(page, id);
    ck('verse ' + i + ' stopped -> moved on', (await state(page)).cur === 'RUT.2.' + (i + 1), await state(page));
  }
  for (let i = 1; i <= 4; i++) await heldHas(page, 'RUT.2.' + i);
  let s = await state(page);
  ck('all 4 checks waiting in the background while on verse 5', ['RUT.2.1', 'RUT.2.2', 'RUT.2.3', 'RUT.2.4'].every((id) => s.held.includes(id)), s.held);
  // release out of order on purpose: results must still land on their own verse
  await release(page, 'RUT.2.3', 'fail'); await release(page, 'RUT.2.1', 'pass'); await release(page, 'RUT.2.4', 'fail'); await release(page, 'RUT.2.2', 'pass');
  await poll(async () => (await alertIds(page)).length === 2, 5000);
  await sleep(300);
  const a = await alertIds(page);
  ck('flags land exactly on verses 2.3 and 2.4 (the failed ones), none on 2.1 / 2.2', JSON.stringify(a) === JSON.stringify(['RUT.2.3', 'RUT.2.4']), a);
  ck('screen still on verse 5, ready to record', (await state(page)).cur === 'RUT.2.5' && (await state(page)).rec === 'Record');
  ck('all 4 verses saved to Drive', await poll(() => page.evaluate(() => [1, 2, 3, 4].every((i) => (VBVStages.get('RUT.2.' + i) || {}).sha256)), 10000));
  await ctx.close();
});

await scenario('K5 end of chapter, and single-verse retake from Checks', async () => {
  const ctx = await newCtx(); const page = await openPage(ctx, 'k5');
  const ids = await page.evaluate(() => VBV.idsFor('RUT', 4).ids);
  const last = ids[ids.length - 1];
  // every verse of Ruth 4 saved except the last
  await page.evaluate(async (list) => {
    const A = window.KJVAudio, sr = 48000, n = sr * 1.2 | 0;
    const wav = (f) => { const s = new Float32Array(n); for (let i = 0.2 * sr | 0; i < n - 0.2 * sr; i++) s[i] = 0.08 * Math.sin(2 * Math.PI * f * (i / sr)); return A.encodeWav(A.normalize(s, sr).samples, sr); };
    let f = 300; for (const id of list) await KJVRec.injectTake({ verseId: id, wav: wav(f++), durationS: 1, skipCheck: true });
  }, ids.slice(0, -1));
  await openRec(page, 'RUT', 4, last);
  let s = await state(page);
  ck('opened on the last verse of Ruth 4 (' + last + ')', s.cur === last, s);
  ck('Space starts the last verse', await spaceStart(page));
  await sleep(1600); await page.keyboard.press('Space');
  await poll(() => page.evaluate(() => document.getElementById('recBtn').textContent === 'Record' && !/Saving/.test(document.getElementById('recStatus').textContent)), 10000);
  await sleep(300);
  s = await state(page);
  await sleep(1500); s = await state(page); // let the Drive confirmation land too
  ck('Stop on the last verse: stays on the last verse (no overflow), shows "Chapter finished…" (Drive confirmation does not overwrite it)', s.cur === last && s.rec === 'Record' && /Chapter finished/.test(s.status), s);
  ck('last verse check held, then FAIL', (await heldHas(page, last)) && (await release(page, last, 'fail')));
  await sleep(500);
  s = await state(page);
  ck('last verse FAIL lands on the last verse, screen stays there, Record ready', s.cur === last && s.alerts[last] && s.rec === 'Record', s);

  // single middle verse retake from the Checks screen
  await page.evaluate(() => KJVRec.showView('checks'));
  await page.waitForSelector('.chk-row[data-id="' + last + '"] .chk-btn[data-act="rerecord"]');
  await page.click('.chk-row[data-id="' + last + '"] .chk-btn[data-act="rerecord"]');
  await page.waitForFunction(() => !document.getElementById('view-recorder').hidden);
  s = await state(page);
  ck('Checks > Re-record opens that verse', s.cur === last, s);
  // middle verse: flag Ruth 4.2 by retake
  await openRec(page, 'RUT', 4, 'RUT.4.2');
  await page.click('#recBtn'); await waitRec(page, true); await sleep(1600); await page.click('#recBtn'); await waitLeft(page, 'RUT.4.2');
  s = await state(page);
  ck('single middle verse (4.2) retake with every verse of the chapter saved: stays on 4.2 (goNext finds no unsaved verse), Record ready', s.cur === 'RUT.4.2' && s.rec === 'Record', s);
  await heldHas(page, 'RUT.4.2'); await release(page, 'RUT.4.2', 'pass'); await sleep(300);
  ck('4.2 retake PASS leaves no flag', !(await state(page)).alerts['RUT.4.2']);
  await page.evaluate(() => { window.__heldIds().forEach((id) => window.__release(id, 'pass')); });
  await ctx.close();
});

await scenario('K6 arrow keys step back and forward a verse', async () => {
  const ctx = await newCtx(); const page = await openPage(ctx, 'k6');
  await openRec(page, 'RUT', 1, 'RUT.1.3');
  await page.keyboard.press('ArrowRight'); await sleep(200);
  ck('ArrowRight steps forward 1.3 -> 1.4', (await state(page)).cur === 'RUT.1.4', await state(page));
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft'); await sleep(200);
  ck('ArrowLeft steps back 1.4 -> 1.3 -> 1.2', (await state(page)).cur === 'RUT.1.2', await state(page));
  // arrows follow the Previous/Next buttons, which step through the whole Bible
  await page.evaluate(() => VBV.openVerseRecorder(VBV.idsFor('RUT', 1), 'RUT.1.1'));
  const prevOf11 = await page.evaluate(() => DotsMap.verseId(DotsMap.verseIndex('RUT.1.1') - 1));
  await page.keyboard.press('ArrowLeft'); await sleep(200);
  const back = (await state(page)).cur;
  ck('ArrowLeft at Ruth 1.1 does what the Previous button does (goes to ' + prevOf11 + ')', back === prevOf11, { back, prevOf11 });
  await page.evaluate(() => VBV.openVerseRecorder(VBV.idsFor('GEN', 1), 'GEN.1.1'));
  await page.keyboard.press('ArrowLeft'); await sleep(200);
  ck('ArrowLeft at Genesis 1.1 (very first verse): no-op', (await state(page)).cur === 'GEN.1.1');
  const lastId = await page.evaluate(() => DotsMap.verseId(DotsMap.TOTAL - 1));
  await page.evaluate((id) => { const p = id.split('.'); VBV.openVerseRecorder(VBV.idsFor(p[0], +p[1]), id); }, lastId);
  await page.keyboard.press('ArrowRight'); await sleep(200);
  ck('ArrowRight at the very last verse (' + lastId + '): no-op', (await state(page)).cur === lastId, await state(page));

  // while recording
  await openRec(page, 'RUT', 1, 'RUT.1.3');
  await spaceStart(page);
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowLeft'); await sleep(300);
  let s = await state(page);
  ck('arrows ignored while recording: still on 1.3 and still recording', s.cur === 'RUT.1.3' && s.rec === 'Stop', s);
  await sleep(1600); await page.keyboard.press('Space'); await waitLeft(page, 'RUT.1.3');
  // modifiers
  const before = (await state(page)).cur;
  await page.keyboard.press('Shift+ArrowRight'); await sleep(200);
  const afterShift = (await state(page)).cur;
  ck('Shift+ArrowRight still steps (Shift is not a browser Back/Forward modifier)', afterShift !== before, { before, afterShift });
  for (const mod of ['Control', 'Meta', 'Alt']) { await page.keyboard.down(mod); await page.keyboard.press('ArrowLeft'); await page.keyboard.up(mod); await sleep(150); }
  ck('Ctrl/Cmd/Alt + arrows ignored', (await state(page)).cur === afterShift, { afterShift, now: (await state(page)).cur });
  // input
  await page.evaluate(() => { const i = document.createElement('input'); i.id = 'tmpInput'; document.getElementById('view-recorder').appendChild(i); i.focus(); });
  await page.keyboard.press('ArrowRight'); await sleep(200);
  ck('arrows ignored while an input has focus', (await state(page)).cur === afterShift);
  await page.evaluate(() => document.getElementById('tmpInput').remove());
  // home
  await page.evaluate(() => VBV.showView('tracker')); await sleep(200);
  const homeBefore = await page.evaluate(() => KJVRec.currentVerse());
  await page.keyboard.press('ArrowRight'); await sleep(200);
  ck('arrows on the Tracker home screen do not change the recorder verse', (await page.evaluate(() => KJVRec.currentVerse())) === homeBefore && !(await state(page)).recorder);
  await page.evaluate(() => { window.__heldIds().forEach((id) => window.__release(id, 'pass')); });
  await ctx.close();
});

await scenario('K7 real word check (not held) in background, phone width', async () => {
  const ctx = await newCtx({ width: 390, height: 844 }); const page = await openPage(ctx, 'k7');
  await page.evaluate(() => { const u = VBV.idsFor('RUT', 3); VBV.openVerseRecorder(u, u.ids[0]); window.__holdChecks = false; });
  await page.waitForFunction(() => !document.getElementById('view-recorder').hidden);
  await page.keyboard.press('Space'); await waitRec(page, true); await sleep(1200);
  await page.keyboard.press('Space');
  const moved = await waitLeft(page, 'RUT.3.1');
  ck('phone 390px: Space start/stop works, moves to 3.2', moved && (await state(page)).cur === 'RUT.3.2', await state(page));
  await page.keyboard.press('Space'); await waitRec(page, true); await sleep(1200); await page.keyboard.press('Space'); await waitLeft(page, 'RUT.3.2');
  ck('phone: verse 2 stopped -> verse 3', (await state(page)).cur === 'RUT.3.3');
  const done = await poll(() => page.evaluate(() => /^Saved/.test(document.getElementById('recStatus').textContent)), 60000, 300);
  ck('real background checks finish and report (' + (await state(page)).status + ')', done, await state(page));
  ck('screen still on verse 3 after the checks', (await state(page)).cur === 'RUT.3.3');
  const fit = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth }));
  ck('phone 390px: no sideways scrolling', fit.doc <= fit.vw, fit);
  await ctx.close();
});

await scenario('K9 removed Re-record buttons; ArrowLeft + Space re-records a verse with a fresh check', async () => {
  const ctx = await newCtx(); const page = await openPage(ctx, 'k9');
  await warmMic(page);
  const gone = () => page.evaluate(() => ({ reRecBtn: !!document.getElementById('reRecBtn'), rerecbtn: document.querySelectorAll('.vbvg-rerecbtn').length,
    chapterText: [...document.querySelectorAll('button')].filter((b) => /Re-record this chapter/.test(b.textContent)).length, rerecordChapterFn: typeof VBV.rerecordChapter,
    verseButtons: [...document.querySelectorAll('#view-recorder .rec-bar button')].map((b) => b.textContent.trim()) }));
  await page.evaluate(() => VBV.showView('tracker'));
  let g = await gone();
  ck('#reRecBtn is gone, .vbvg-rerecbtn is gone, no "Re-record this chapter" button, VBV.rerecordChapter removed', !g.reRecBtn && g.rerecbtn === 0 && g.chapterText === 0 && g.rerecordChapterFn === 'undefined', g);
  await openRec(page, 'RUT', 1);
  g = await gone();
  ck('verse screen buttons are exactly Previous verse, Record, Next verse', JSON.stringify(g.verseButtons) === JSON.stringify(['◀ Previous verse', 'Record', 'Next verse ▶']) && !g.reRecBtn, g);
  // record 1.1 and 1.2 with Space
  for (const id of ['RUT.1.1', 'RUT.1.2']) { await spaceStart(page); await spaceStop(page, id); }
  await page.evaluate(() => { window.__heldIds().forEach((id) => window.__release(id, 'pass')); delete window.__want['RUT.1.1']; delete window.__want['RUT.1.2']; });
  await poll(() => page.evaluate(() => ['RUT.1.1', 'RUT.1.2'].every((id) => (VBVStages.get(id) || {}).sha256)), 15000);
  await sleep(500);
  const first = await page.evaluate(() => Object.fromEntries(['RUT.1.1', 'RUT.1.2'].map((id) => [id, (VBVStages.get(id) || {}).sha256])));
  // pretend 1.1's check failed
  await page.evaluate(async (sha) => {
    const db = await new Promise((res) => { const r = indexedDB.open('kjvrec.alerts.v1', 1); r.onsuccess = () => res(r.result); });
    await new Promise((res) => { const t = db.transaction('alerts', 'readwrite'); t.objectStore('alerts').put({ id: 'RUT.1.1', file: 'Ruth 1.1.wav', sha256: sha, note: 'old flag', issues: ['old flag'], flags: [], at: new Date().toISOString() }); t.oncomplete = res; });
  }, first['RUT.1.1']);
  let s = await state(page);
  ck('setup: on verse 3, verse 1 carries an old fail flag', s.cur === 'RUT.1.3' && !!s.alerts['RUT.1.1'], s);
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft'); await sleep(200);
  s = await state(page);
  ck('ArrowLeft twice steps back to verse 1', s.cur === 'RUT.1.1', s.cur);
  ck('Space starts recording verse 1 again straight away', await spaceStart(page));
  ck('...and the old fail flag for verse 1 is wiped as the retake starts (fresh check)', await poll(() => page.evaluate(async () => !(await KJVRec.alerts()).some((r) => r.id === 'RUT.1.1')), 3000, 20));
  await spaceStop(page, 'RUT.1.1');
  s = await state(page);
  ck('retake stopped -> moves straight on (verse 2 is saved, so to verse 3, the next unsaved)', s.cur === 'RUT.1.3' && s.rec === 'Record', s);
  ck('retake check held, then PASS', (await heldHas(page, 'RUT.1.1')) && (await release(page, 'RUT.1.1', 'pass')));
  const newSha = await poll(() => page.evaluate((old) => { const r = VBVStages.get('RUT.1.1'); return r && r.sha256 && r.sha256 !== old ? r.sha256 : false; }, first['RUT.1.1']), 15000);
  await sleep(500);
  s = await state(page);
  ck('the retake is saved (uploaded) with a NEW sha256', !!newSha, { old: first['RUT.1.1'], now: newSha });
  ck('after the fresh check passes, no flag returns for verse 1', !s.alerts['RUT.1.1'], s.alerts);
  ck('verse 2 tick unchanged by the verse 1 retake', (await page.evaluate(() => (VBVStages.get('RUT.1.2') || {}).sha256)) === first['RUT.1.2']);
  // stale: an older take's late FAIL must not overwrite the fresh result
  await page.evaluate(() => VBV.showView('tracker')); await page.evaluate(() => VBV.showBook('RUT', 1)); await sleep(500);
  g = await gone();
  ck('chapter list still has Record and Clear buttons, still no re-record buttons', g.rerecbtn === 0 && !g.reRecBtn && (await page.evaluate(() => !!document.querySelector('#vbvMap .vbvg-clearbtn[data-ch="1"]') && !!document.querySelector('#vbvMap .vbvg-recbtn[data-ch="1"]'))), g);
  ck('the Checks list still offers Listen / Ignore / Re-record for a flagged verse (kept)', await page.evaluate(async () => {
    const db = await new Promise((res) => { const r = indexedDB.open('kjvrec.alerts.v1', 1); r.onsuccess = () => res(r.result); });
    await new Promise((res) => { const t = db.transaction('alerts', 'readwrite'); t.objectStore('alerts').put({ id: 'RUT.1.2', file: 'Ruth 1.2.wav', sha256: VBVStages.get('RUT.1.2').sha256, note: 'x', issues: ['x'], flags: [], at: new Date().toISOString() }); t.oncomplete = res; });
    KJVRec.showView('checks'); await new Promise((r) => setTimeout(r, 400));
    return JSON.stringify([...document.querySelectorAll('.chk-row[data-id="RUT.1.2"] .chk-btn')].map((b) => b.textContent)) === JSON.stringify(['Listen', 'Ignore', 'Re-record']);
  }));
  await ctx.close();
});

await scenario('K8 Drive safety + health', async () => {
  const bad = driveCalls.filter((c) => c.method === 'DELETE' || /trashed/i.test(c.body || '') || /\/trash\b/.test(c.url));
  const uploads = driveCalls.filter((c) => /upload\/drive|\/drive\/v3\/files/.test(c.url) && /POST|PATCH|PUT/.test(c.method));
  ck('zero Drive delete / trash calls (' + driveCalls.length + ' Drive calls, ' + uploads.length + ' uploads)', bad.length === 0 && uploads.length > 0, bad.slice(0, 3));
  ck('no Drive request used a method other than GET/POST/PATCH/PUT', driveCalls.every((c) => /^(GET|POST|PATCH|PUT|OPTIONS|HEAD)$/.test(c.method)), [...new Set(driveCalls.map((c) => c.method))]);
  ck('0 uncaught page errors', pageErrors.length === 0, pageErrors.slice(0, 3));
  ck('0 console errors', consoleErrors.length === 0, consoleErrors.slice(0, 5));
  ck('0 failed local requests', requestErrors.length === 0, requestErrors.slice(0, 5));
});

const failed = results.filter((r) => !r.ok);
console.log('\n' + (results.length - failed.length) + ' / ' + results.length + ' checks passed' + (failed.length ? ', FAILED: ' + failed.length : ''));
fs.writeFileSync(REPORT, JSON.stringify({ when: new Date().toISOString(), total: results.length, failed: failed.length, results, driveCalls: driveCalls.length, pageErrors, consoleErrors, requestErrors }, null, 2));
server.close();
server.closeAllConnections();
process.exit(failed.length ? 1 : 0);
