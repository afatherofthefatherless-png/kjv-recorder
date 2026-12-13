#!/usr/bin/env node
/**
 * Re-record "fresh check" regression for /recorder/ (Playwright + local HTTP server).
 * Mocks: Google Drive (counts every call, fails on any delete) and Firebase (in-memory realtime database served by this script).
 * Not part of the published app. Never touches the network beyond 127.0.0.1.
 *   node scripts/regression-rerecord.mjs     (SHOT_DIR, RERECORD_REPORT optional)
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const require = createRequire('/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js');
const { chromium } = require('playwright-core');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOT_DIR = process.env.SHOT_DIR || '/workspace/kjv-recorder-rerecord-fix/screenshots';
const REPORT = process.env.RERECORD_REPORT || '/workspace/kjv-recorder-rerecord-fix/rerecord-test-report.json';
fs.mkdirSync(SHOT_DIR, { recursive: true });
const INBOX = '1gTlRsu_nVCdeErA6uykcsGc3IikESxa2';
const TOKEN_KEY = 'kjb1.google.token.v1';
const PICK_KEY = 'vbv.drive.inboxFolder.v1';
const FB_BASE = 'users/test-user/recorder-progress';

// ---------- mock Firebase realtime database (in memory, shared by every browser context) ----------
let fb = {};
const fbParts = (p) => String(p).split('/').filter(Boolean);
function fbGet(p) { let o = fb; for (const k of fbParts(p)) { if (o == null || typeof o !== 'object') return null; o = o[k]; } return o === undefined ? null : o; }
function fbSet(p, v) {
  const parts = fbParts(p); let o = fb;
  for (let i = 0; i < parts.length - 1; i++) { if (o[parts[i]] == null || typeof o[parts[i]] !== 'object') o[parts[i]] = {}; o = o[parts[i]]; }
  if (v === null) delete o[parts[parts.length - 1]]; else o[parts[parts.length - 1]] = v;
}
function fbPrune(o) { // like the real database, empty nodes do not exist
  for (const k of Object.keys(o)) { if (o[k] && typeof o[k] === 'object') { fbPrune(o[k]); if (!Object.keys(o[k]).length) delete o[k]; } }
}
const cloud = () => fbGet(FB_BASE);
const clone = (x) => (x == null ? x : JSON.parse(JSON.stringify(x)));

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.gz': 'application/gzip', '.wav': 'audio/wav', '.woff2': 'font/woff2', '.woff': 'font/woff', '.png': 'image/png', '.ico': 'image/x-icon' };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/__fb/get') {
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ v: fbGet(u.searchParams.get('path')) })); return;
  }
  if (u.pathname === '/__fb/update' && req.method === 'POST') {
    let body = ''; req.on('data', (c) => (body += c)); req.on('end', () => {
      const { base, up } = JSON.parse(body);
      for (const k of Object.keys(up)) fbSet(base + '/' + k, up[k]);
      fbPrune(fb); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}');
    }); return;
  }
  let rel = decodeURIComponent(u.pathname); if (rel.endsWith('/')) rel += 'index.html';
  // the recorder lives at /kjv-recorder/recorder/ online; its logo links point at /kjv-recorder/assets/, so serve the repo there too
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

// ---------- results ----------
const results = [];
const consoleErrors = [], pageErrors = [], driveCalls = [];
let current = '';
function ck(name, ok, detail) {
  results.push({ scenario: current, name, ok: !!ok, detail: detail === undefined ? '' : detail });
  console.log((ok ? '  PASS ' : '  FAIL ') + name + (ok ? '' : '  -> ' + JSON.stringify(detail)));
}
async function scenario(name, fn) {
  current = name; console.log('\n== ' + name);
  try { await fn(); } catch (e) { ck('scenario ran without throwing', false, String(e && e.message || e).slice(0, 400)); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function poll(fn, ms = 8000, step = 60) {
  const t0 = Date.now();
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return false; await sleep(step); }
}

// ---------- browser plumbing ----------
async function newCtx(viewport) {
  const ctx = await chromium.launchPersistentContext('', {
    headless: true, executablePath: '/opt/google/chrome/chrome', viewport: viewport || { width: 1024, height: 1366 },
    args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'], permissions: ['microphone'],
  });
  ctx.setDefaultTimeout(60000);
  await ctx.grantPermissions(['microphone'], { origin });
  await ctx.addInitScript(({ TOKEN_KEY, PICK_KEY, INBOX }) => {
    try {
      localStorage.setItem(TOKEN_KEY, JSON.stringify({ token: 'fake-test-token-not-real', expiresAt: Date.now() + 3600000 }));
      localStorage.setItem(PICK_KEY, INBOX);
    } catch (e) {}
    window.__d = {};
    window.__t = {
      wav(freq) {
        const A = window.KJVAudio, sr = 48000, n = sr * 1.2 | 0, s = new Float32Array(n);
        for (let i = 0.2 * sr | 0; i < n - 0.2 * sr; i++) s[i] = 0.08 * Math.sin(2 * Math.PI * freq * (i / sr));
        return A.encodeWav(A.normalize(s, sr).samples, sr);
      },
      async sha(w) { const b = await crypto.subtle.digest('SHA-256', w); return Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, '0')).join(''); },
      defer(n) { let r; const p = new Promise((x) => (r = x)); window.__d[n] = { p, r, done: false }; return p; },
      resolve(n, v) { window.__d[n].done = true; window.__d[n].r(v); },
    };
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
  await page.goto(origin + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.VBV && window.VBVDrive && window.KJVRec && window.VBVStages && window.DotsMap && window.KJVAudio && VBV.idsFor, null, { timeout: 30000 });
  await page.waitForFunction(() => window.TTBible, null, { timeout: 10000 });
  await page.evaluate(() => window.TTBible.load());
  await page.waitForSelector('#vbvBooks .vbvg-book', { timeout: 20000 });
  return page;
}
const onlineReady = (page) => poll(() => page.evaluate(() => !!(window.VBVOnline && VBVOnline.state().ready)), 15000);
const dialogs = [];
function dialogMode(page, accept) { page.removeAllListeners('dialog'); page.on('dialog', async (d) => { dialogs.push(d.message()); accept ? await d.accept() : await d.dismiss(); }); }

const FLAG = { skipCheck: true, silent: true };
// Drive confirms each upload a moment later and stamps the verse's time again, so wait until every tick has stopped changing.
async function stable(page) {
  let prev = '';
  for (let i = 0; i < 60; i++) {
    const cur = await page.evaluate(() => JSON.stringify(VBVStages.doc().verses));
    if (i > 0 && cur === prev && i >= 6) return true;
    if (cur !== prev) i = 0;
    prev = cur;
    await sleep(250);
  }
  return false;
}
async function seedRuth(page, opts = {}) {
  return page.evaluate(async (o) => {
    const u1 = VBV.idsFor('RUT', 1), u2 = VBV.idsFor('RUT', 2), out = {};
    VBV.openVerseRecorder(u1, u1.ids[0]);
    for (let i = 1; i <= 5; i++) {
      const id = 'RUT.1.' + i, flagged = i === 3 || i === 4;
      const wav = __t.wav(200 + i * 13); out[id] = await __t.sha(wav);
      await KJVRec.injectTake({ verseId: id, wav, durationS: 1, skipCheck: true, silent: flagged });
    }
    VBV.openVerseRecorder(u2, u2.ids[0]);
    for (let i = 1; i <= 3; i++) {
      const id = 'RUT.2.' + i, flagged = i === 2;
      const wav = __t.wav(400 + i * 13); out[id] = await __t.sha(wav);
      await KJVRec.injectTake({ verseId: id, wav, durationS: 1, skipCheck: true, silent: flagged });
    }
    VBV.openVerseRecorder(u1, 'RUT.1.3');
    return out;
  }, opts);
}
const settled = (page, shas) => poll(() => page.evaluate((s) => Object.keys(s).every((id) => (VBVStages.get(id) || {}).sha256 === s[id]), shas), 15000);
async function snap(page) {
  return page.evaluate(async () => {
    const ticks = {}, rows = await KJVRec.alerts(), alerts = {};
    for (const ch of [1, 2]) for (const id of VBV.idsFor('RUT', ch).ids) { const r = VBVStages.get(id); if (r) ticks[id] = { st: r.st, sha: r.sha256 || null, at: r.at }; }
    rows.forEach((r) => { alerts[r.id] = { sha: r.sha256 || null, note: r.note, at: r.at }; });
    const doc = VBVStages.doc();
    return { ticks, alerts, cleared: doc.cleared || {}, cur: KJVRec.currentVerse(), tab: document.getElementById('tab-checks').textContent,
      recorderShown: !document.getElementById('view-recorder').hidden, recBtn: document.getElementById('recBtn').textContent, pos: document.getElementById('recPos').textContent, status: document.getElementById('recStatus').textContent };
  });
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const pick = (o, pred) => Object.fromEntries(Object.entries(o).filter(([k]) => pred(k)));
const shot = (page, name, full) => page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: full !== false });

// =====================================================================================================
await scenario('S1 single-verse retake that PASSES wipes only that verse\'s old fail flag', async () => {
  const ctx = await newCtx(); const page = await openPage(ctx, 's1');
  const shas = await seedRuth(page); await settled(page, shas); await stable(page);
  const A = await snap(page);
  ck('seed: RUT.1.3 has an alert bound to its take hash', A.alerts['RUT.1.3'] && A.alerts['RUT.1.3'].sha === shas['RUT.1.3'], A.alerts['RUT.1.3']);
  ck('seed: alerts exist for 1.3, 1.4, 2.2', ['RUT.1.3', 'RUT.1.4', 'RUT.2.2'].every((id) => A.alerts[id]), Object.keys(A.alerts));
  const newSha = await page.evaluate(() => { const w = __t.wav(777); window.__w777 = w; return __t.sha(w); });
  await page.evaluate(() => { window.__p = KJVRec.injectTake({ verseId: 'RUT.1.3', wav: window.__w777, durationS: 1, check: __t.defer('c1') }); });
  const wiped = await poll(() => page.evaluate(async () => !(await KJVRec.alerts()).some((r) => r.id === 'RUT.1.3')), 3000, 20);
  const pending = await page.evaluate(() => !window.__d.c1.done);
  ck('old fail flag wiped immediately, while the new check is still running', wiped && pending, { wiped, pending });
  const mid = await snap(page);
  ck('during the retake the other verses\' alerts are untouched (1.4, 2.2)', same(pick(mid.alerts, (k) => k !== 'RUT.1.3'), pick(A.alerts, (k) => k !== 'RUT.1.3')), mid.alerts);
  await page.evaluate(() => __t.resolve('c1', { status: 'ok', note: '', issues: [], flags: [], silence: false }));
  await page.evaluate(() => window.__p);
  const ok = await settled(page, { 'RUT.1.3': newSha });
  const B = await snap(page);
  ck('retake saved with the NEW sha256 (differs from the old take)', ok && B.ticks['RUT.1.3'].sha === newSha && newSha !== shas['RUT.1.3'], B.ticks['RUT.1.3']);
  ck('0 alerts remain for the retaken verse', !B.alerts['RUT.1.3'], B.alerts);
  ck('every other verse\'s tick (sha) is unchanged', same(pick(B.ticks, (k) => k !== 'RUT.1.3'), pick(A.ticks, (k) => k !== 'RUT.1.3')), B.ticks);
  ck('every other verse\'s alert is unchanged (1.4, 2.2)', same(pick(B.alerts, () => true), pick(A.alerts, (k) => k !== 'RUT.1.3')), B.alerts);
  await ctx.close();
});

await scenario('S1b real Record / Stop buttons on a flagged verse (fake microphone)', async () => {
  const ctx = await newCtx(); const page = await openPage(ctx, 's1b');
  const shas = await seedRuth(page); await settled(page, shas); await stable(page);
  const A = await snap(page);
  await page.evaluate(() => { VBV.openVerseRecorder(VBV.idsFor('RUT', 1), 'RUT.1.3'); });
  await page.click('#recBtn');
  await page.waitForFunction(() => /Recording/.test(document.getElementById('recStatus').textContent));
  const wiped = await poll(() => page.evaluate(async () => !(await KJVRec.alerts()).some((r) => r.id === 'RUT.1.3')), 3000, 20);
  ck('Record pressed on a flagged verse: its old fail flag is wiped as the retake starts', wiped);
  const mid = await snap(page);
  ck('...and the Checks tab badge dropped from 3 to 2', /Checks \(2\)/.test(mid.tab) && /Checks \(3\)/.test(A.tab), { before: A.tab, now: mid.tab });
  await sleep(1500); await page.click('#recBtn');
  const saved = await poll(() => page.evaluate((old) => { const r = VBVStages.get('RUT.1.3'); return r && r.sha256 && r.sha256 !== old; }, shas['RUT.1.3']), 20000, 100);
  ck('Stop: the new take is saved with a new sha256', saved);
  await poll(() => page.evaluate(() => /Saved/.test(document.getElementById('recStatus').textContent)), 20000, 150);
  const B = await snap(page);
  const fresh = B.alerts['RUT.1.3'];
  ck('after the new check: no stale flag (a flag may only exist bound to the new sha)', !fresh || fresh.sha === B.ticks['RUT.1.3'].sha, { fresh, tick: B.ticks['RUT.1.3'], status: B.status });
  ck('other verses untouched', same(pick(B.ticks, (k) => k !== 'RUT.1.3'), pick(A.ticks, (k) => k !== 'RUT.1.3')) && same(pick(B.alerts, (k) => k !== 'RUT.1.3'), pick(A.alerts, (k) => k !== 'RUT.1.3')));
  await ctx.close();
});

await scenario('S2 single-verse retake that FAILS again; stale checks from older takes are ignored', async () => {
  const ctx = await newCtx(); const page = await openPage(ctx, 's2');
  const shas = await seedRuth(page); await settled(page, shas); await stable(page);
  const A = await snap(page);
  const [s2, s3, s4, s5] = await page.evaluate(async () => { window.__w = [888, 999, 1010, 1111].map((f) => __t.wav(f)); return Promise.all(window.__w.map((w) => __t.sha(w))); });
  const FAIL = (note) => ({ status: 'flagged', note, issues: [note], flags: [], silence: false });
  // take 2 starts (check slow), then take 3 starts and fails fast
  await page.evaluate(() => { window.__p2 = KJVRec.injectTake({ verseId: 'RUT.1.3', wav: window.__w[0], durationS: 1, check: __t.defer('c2') }); });
  await poll(() => page.evaluate(async () => !(await KJVRec.alerts()).some((r) => r.id === 'RUT.1.3')), 3000, 20);
  const r3 = await page.evaluate((f) => KJVRec.injectTake({ verseId: 'RUT.1.3', wav: window.__w[1], durationS: 1, check: f }), FAIL('NEW fail'));
  const m1 = await snap(page);
  ck('the new take\'s failure creates the only alert for 1.3, bound to the NEW sha256', m1.alerts['RUT.1.3'] && m1.alerts['RUT.1.3'].note === 'NEW fail' && m1.alerts['RUT.1.3'].sha === s3, m1.alerts['RUT.1.3']);
  await page.evaluate((f) => __t.resolve('c2', f), FAIL('STALE fail from older take'));
  const r2 = await page.evaluate(() => window.__p2);
  const m2 = await snap(page);
  ck('a stale check result arriving afterwards is discarded', r2 && (r2.stale === true || r2.checked === null), r2 && { stale: r2.stale, checked: r2.checked });
  ck('...and it cannot overwrite the fresh fail flag (note + sha unchanged)', m2.alerts['RUT.1.3'] && m2.alerts['RUT.1.3'].note === 'NEW fail' && m2.alerts['RUT.1.3'].sha === s3, m2.alerts['RUT.1.3']);
  ck('exactly one alert for 1.3', (await page.evaluate(async () => (await KJVRec.alerts()).filter((r) => r.id === 'RUT.1.3').length)) === 1);
  const okTick = await settled(page, { 'RUT.1.3': s3 });
  ck('the verse\'s recorded sha256 is the newest take\'s', okTick);
  // a stale PASS can never clear a fresh fail either
  await page.evaluate(() => { window.__p4 = KJVRec.injectTake({ verseId: 'RUT.1.3', wav: window.__w[2], durationS: 1, check: __t.defer('c4') }); });
  await poll(() => page.evaluate(async () => !(await KJVRec.alerts()).some((r) => r.id === 'RUT.1.3')), 3000, 20);
  await page.evaluate((f) => KJVRec.injectTake({ verseId: 'RUT.1.3', wav: window.__w[3], durationS: 1, check: f }), FAIL('FRESH fail'));
  await page.evaluate(() => __t.resolve('c4', { status: 'ok', note: '', issues: [], flags: [], silence: false }));
  await page.evaluate(() => window.__p4);
  const m3 = await snap(page);
  ck('a stale PASS from an older take does not erase the fresh fail', m3.alerts['RUT.1.3'] && m3.alerts['RUT.1.3'].note === 'FRESH fail' && m3.alerts['RUT.1.3'].sha === s5, m3.alerts['RUT.1.3']);
  ck('other verses untouched through all of this', same(pick(m3.alerts, (k) => k !== 'RUT.1.3'), pick(A.alerts, (k) => k !== 'RUT.1.3')) && same(pick(m3.ticks, (k) => k !== 'RUT.1.3'), pick(A.ticks, (k) => k !== 'RUT.1.3')));
  // reading side: an alert for an older take (other sha, older than the verse's saved take) is ignored and removed; one newer than the saved take (upload pending) is kept
  const old = await page.evaluate(async () => {
    const stageAt = VBVStages.get('RUT.1.1').at;
    const db = await new Promise((res) => { const r = indexedDB.open('kjvrec.alerts.v1', 1); r.onsuccess = () => res(r.result); });
    const put = (row) => new Promise((res) => { const t = db.transaction('alerts', 'readwrite'); t.objectStore('alerts').put(row); t.oncomplete = res; });
    await put({ id: 'RUT.1.1', sha256: '0'.repeat(64), note: 'ancient', issues: [], flags: [], at: new Date(Date.parse(stageAt) - 60000).toISOString() });
    await put({ id: 'RUT.1.2', sha256: 'f'.repeat(64), note: 'pending-upload', issues: [], flags: [], at: new Date(Date.now() + 3600000).toISOString() });
    KJVRec.showView('checks');
    await new Promise((r) => setTimeout(r, 400));
    return { shown: [...document.querySelectorAll('.chk-row')].map((r) => r.dataset.id), rows: (await KJVRec.alerts()).map((r) => r.id) };
  });
  ck('Checks screen hides + removes an alert whose sha256 no longer matches the verse\'s saved take', !old.shown.includes('RUT.1.1') && !old.rows.includes('RUT.1.1'), old);
  ck('...but keeps a newer alert whose upload has not landed yet', old.shown.includes('RUT.1.2'), old);
  await ctx.close();
});

await scenario('S3 Re-record tapped on the Checks screen clears that alert at once', async () => {
  const ctx = await newCtx(); const page = await openPage(ctx, 's3');
  const shas = await seedRuth(page); await settled(page, shas); await stable(page);
  await page.evaluate(() => KJVRec.showView('checks'));
  await page.waitForSelector('.chk-row[data-id="RUT.1.3"] .chk-btn[data-act="rerecord"]');
  const A = await snap(page);
  await shot(page, 'checks-before-rerecord-1024x1366.png');
  await page.click('.chk-row[data-id="RUT.1.3"] .chk-btn[data-act="rerecord"]');
  const gone = await poll(() => page.evaluate(async () => !(await KJVRec.alerts()).some((r) => r.id === 'RUT.1.3')), 3000, 20);
  const B = await snap(page);
  ck('tapping Re-record clears the old alert immediately (no recording started, nothing checked yet)', gone && B.recBtn === 'Record', { gone, rec: B.recBtn });
  ck('recorder opens on that very verse', B.recorderShown && B.cur === 'RUT.1.3', { shown: B.recorderShown, cur: B.cur });
  ck('badge now counts only the remaining alerts', /Checks \(2\)/.test(B.tab), B.tab);
  ck('other alerts and every tick untouched', same(pick(B.alerts, () => true), pick(A.alerts, (k) => k !== 'RUT.1.3')) && same(B.ticks, A.ticks), B.alerts);
  await shot(page, 'recorder-after-checks-rerecord-1024x1366.png');
  await page.evaluate(() => KJVRec.showView('checks'));
  await sleep(300);
  ck('Checks list no longer shows RUT.1.3', await page.evaluate(() => ![...document.querySelectorAll('.chk-row')].some((r) => r.dataset.id === 'RUT.1.3')));
  await ctx.close();
});

await scenario('S4 "Clear this chapter" resets the chapter; removed re-record buttons are gone; step back + Record gives a fresh check', async () => {
  const ctx = await newCtx(); const page = await openPage(ctx, 's4');
  const shas = await seedRuth(page); await settled(page, shas); await stable(page);
  const A = await snap(page);
  ck('the verse-screen "Re-record" button (#reRecBtn) is gone from the page', await page.evaluate(() => !document.getElementById('reRecBtn') && ![...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Re-record' && b.closest('#view-recorder'))));
  // a check for one of Ruth 1's takes is still running when the chapter is cleared
  const wX = await page.evaluate(() => { window.__wx = __t.wav(555); return __t.sha(window.__wx); });
  await page.evaluate(() => { window.__px = KJVRec.injectTake({ verseId: 'RUT.1.5', wav: window.__wx, durationS: 1, check: __t.defer('cx') }); });
  await settled(page, { 'RUT.1.5': wX });
  await page.evaluate(() => { VBV.showView('tracker'); VBV.showBook('RUT', 1); });
  await page.waitForSelector('#vbvMap .vbvg-clearbtn[data-ch="1"]', { state: 'visible' });
  const ui = await page.evaluate(() => ({ rerec: document.querySelectorAll('.vbvg-rerecbtn').length, rerecText: [...document.querySelectorAll('button')].filter((b) => /Re-record this chapter/.test(b.textContent)).length,
    clear: !!document.querySelector('#vbvMap .vbvg-clearbtn[data-ch="1"]'), rec: !!document.querySelector('#vbvMap .vbvg-recbtn[data-ch="1"]'),
    clearH: document.querySelector('#vbvMap .vbvg-clearbtn[data-ch="1"]').getBoundingClientRect().height, rerecordChapterFn: typeof VBV.rerecordChapter }));
  ck('"Re-record this chapter" (.vbvg-rerecbtn) is gone from the chapter list, and VBV.rerecordChapter no longer exists', ui.rerec === 0 && ui.rerecText === 0 && ui.rerecordChapterFn === 'undefined', ui);
  ck('Record and Clear buttons are still there; Clear is finger-sized (>= 44px tall)', ui.clear && ui.rec && ui.clearH >= 44, ui);
  await sleep(1500);
  await shot(page, 'tracker-clear-button-1024x1366.png');
  for (const W of [390, 360]) {
    await page.setViewportSize({ width: W, height: 844 }); await sleep(1200);
    const fit = await page.evaluate(() => {
      const out = [];
      document.querySelectorAll('#vbvMap .vbvg-rec button').forEach((b) => {
        if (b.hidden || !b.offsetParent) return;
        const rg = document.createRange(); rg.selectNodeContents(b);
        const t = rg.getBoundingClientRect(), r = b.getBoundingClientRect(), cs = getComputedStyle(b);
        const bl = parseFloat(cs.borderLeftWidth) || 0, br = parseFloat(cs.borderRightWidth) || 0;
        out.push({ text: b.textContent, scrollW: b.scrollWidth, clientW: b.clientWidth, gapL: Math.round(t.left - (r.left + bl)), gapR: Math.round((r.right - br) - t.right), h: Math.round(r.height), right: Math.round(r.right) });
      });
      return { out, docScroll: document.documentElement.scrollWidth, vw: innerWidth };
    });
    const bad = fit.out.filter((b) => !(b.scrollW <= b.clientW && b.gapL >= 8 && b.gapR >= 8 && b.h >= 44 && b.right <= fit.vw));
    ck(W + 'px phone: all ' + fit.out.length + ' chapter button labels fit inside their borders with >= 8px space each side, tap height >= 44, nothing past the screen edge',
      fit.out.length >= 4 && bad.length === 0 && fit.docScroll <= fit.vw, { bad, all: fit.out, docScroll: fit.docScroll });
    if (W === 360) await shot(page, 'tracker-clear-button-360x844-phone.png');
  }
  await page.setViewportSize({ width: 1024, height: 1366 }); await sleep(250);
  dialogMode(page, false); dialogs.length = 0;
  const B0 = await snap(page); // state just before Clear is tapped (includes the 1.5 take seeded above)
  await page.click('#vbvMap .vbvg-clearbtn[data-ch="1"]'); await sleep(300);
  const C = await snap(page);
  ck('Cancel on the Clear confirmation changes nothing', same(C.ticks, B0.ticks) && same(B0.alerts, A.alerts) && same(C.alerts, A.alerts) && Object.keys(C.cleared).length === 0 && dialogs.length === 1, { cleared: C.cleared, dialogs });
  ck('Clear confirmation says no Drive file is deleted', /does not delete any file in Drive/i.test(dialogs[0] || ''), dialogs[0]);
  dialogMode(page, true);
  await page.click('#vbvMap .vbvg-clearbtn[data-ch="1"]'); await sleep(500);
  // the slow check of the old take now finishes: must not bring a flag back
  await page.evaluate(() => __t.resolve('cx', { status: 'flagged', note: 'old take flag', issues: ['old take flag'], flags: [], silence: false }));
  await page.evaluate(() => window.__px); await sleep(200);
  const B = await snap(page);
  ck('Clear: every old tick in Ruth 1 is gone', Object.keys(B.ticks).filter((k) => k.startsWith('RUT.1.')).length === 0, B.ticks);
  ck('Clear: every old fail flag in Ruth 1 is gone (1.3, 1.4) - including one whose check finished after the reset', Object.keys(B.alerts).filter((k) => k.startsWith('RUT.1.')).length === 0, B.alerts);
  ck('Ruth 2 ticks are untouched', same(pick(B.ticks, (k) => k.startsWith('RUT.2.')), pick(A.ticks, (k) => k.startsWith('RUT.2.'))), B.ticks);
  ck('Ruth 2 fail flag is untouched', same(pick(B.alerts, () => true), pick(A.alerts, (k) => k.startsWith('RUT.2.'))), B.alerts);
  ck('"cleared" tombstones written for the chapter and its unit', !!B.cleared['RUT-1'] && !!B.cleared['Ruth 1'] && !B.cleared['RUT-2'], B.cleared);
  ck('the Drive register forgot the chapter (no remembered file id for 1.1)', await page.evaluate(() => VBV.storage.fileIdOf('RUT.1.1') === null && VBV.storage.fileIdOf('RUT.1.5') === null));
  // record Ruth 1 again from verse 1 with the real Record button
  await page.evaluate(() => VBV.openVerseRecorder(VBV.idsFor('RUT', 1), 'RUT.1.1'));
  let S = await snap(page);
  ck('recorder opens fresh at verse 1 of 22', S.recorderShown && S.cur === 'RUT.1.1' && /^1 of 22$/.test(S.pos), { cur: S.cur, pos: S.pos });
  for (const id of ['RUT.1.1', 'RUT.1.2', 'RUT.1.3']) {
    await page.click('#recBtn'); await page.waitForFunction(() => document.getElementById('recBtn').textContent === 'Stop');
    await sleep(1600); await page.click('#recBtn');
    await poll(() => page.evaluate((x) => KJVRec.currentVerse() !== x && document.getElementById('recBtn').textContent === 'Record', id), 30000, 100);
  }
  await poll(() => page.evaluate(() => ['RUT.1.1', 'RUT.1.2', 'RUT.1.3'].every((id) => (VBVStages.get(id) || {}).sha256)), 30000, 100);
  await poll(() => page.evaluate(() => /^Saved/.test(document.getElementById('recStatus').textContent)), 30000, 100);
  const first = await page.evaluate(() => Object.fromEntries(['RUT.1.1', 'RUT.1.2', 'RUT.1.3'].map((id) => [id, (VBVStages.get(id) || {}).sha256])));
  S = await snap(page);
  ck('after Clear, recording Ruth 1.1-1.3 with Record saves all three and moves on to 1.4', !!first['RUT.1.1'] && !!first['RUT.1.2'] && !!first['RUT.1.3'] && S.cur === 'RUT.1.4', { first, cur: S.cur });
  // flag 1.2 as if its check failed, then step back with ArrowLeft and record it again
  await page.evaluate(async (sha) => {
    const db = await new Promise((res) => { const r = indexedDB.open('kjvrec.alerts.v1', 1); r.onsuccess = () => res(r.result); });
    await new Promise((res) => { const t = db.transaction('alerts', 'readwrite'); t.objectStore('alerts').put({ id: 'RUT.1.2', file: 'Ruth 1.2.wav', sha256: sha, note: 'old flag', issues: ['old flag'], flags: [], at: new Date().toISOString() }); t.oncomplete = res; });
  }, first['RUT.1.2']);
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft');
  S = await snap(page);
  ck('ArrowLeft twice steps back from 1.4 to 1.2', S.cur === 'RUT.1.2', S.cur);
  ck('#reRecBtn still absent on the verse screen', await page.evaluate(() => !document.getElementById('reRecBtn')));
  await page.keyboard.press('Space');
  await page.waitForFunction(() => document.getElementById('recBtn').textContent === 'Stop');
  const wiped = await poll(() => page.evaluate(async () => !(await KJVRec.alerts()).some((r) => r.id === 'RUT.1.2')), 3000, 20);
  ck('step back + Space = Record on 1.2: starts recording and wipes its old fail flag straight away (fresh check)', wiped);
  await sleep(1600); await page.keyboard.press('Space');
  await poll(() => page.evaluate((x) => KJVRec.currentVerse() !== x, 'RUT.1.2'), 30000, 100);
  const newSha = await poll(() => page.evaluate((old) => { const r = VBVStages.get('RUT.1.2'); return r && r.sha256 && r.sha256 !== old ? r.sha256 : false; }, first['RUT.1.2']), 30000, 100);
  await poll(() => page.evaluate(() => /^Saved/.test(document.getElementById('recStatus').textContent)), 30000, 100);
  S = await snap(page);
  ck('the new take of 1.2 is saved with a new sha256', !!newSha, { old: first['RUT.1.2'], now: newSha });
  ck('after the fresh check: any flag on 1.2 is bound to the NEW take, never the old one', !S.alerts['RUT.1.2'] || S.alerts['RUT.1.2'].sha === newSha, S.alerts['RUT.1.2']);
  ck('1.1 and 1.3 ticks unchanged by the 1.2 retake', S.ticks['RUT.1.1'].sha === first['RUT.1.1'] && S.ticks['RUT.1.3'].sha === first['RUT.1.3'], S.ticks);
  await page.evaluate(() => { VBV.showView('tracker'); VBV.showBook('RUT', 1); }); await sleep(300);
  await shot(page, 'tracker-after-clear-1024x1366.png');
  await ctx.close();
});

await scenario('S5 reload + online sync: the tombstone keeps old ticks gone', async () => {
  fb = {};
  const ctx = await newCtx(); const page = await openPage(ctx, 's5a');
  ck('online save connected (mock Firebase)', await onlineReady(page), await page.evaluate(() => VBVOnline.state()));
  const shas = await page.evaluate(async () => {
    const out = {}, u = VBV.idsFor('RUT', 1); VBV.openVerseRecorder(u, u.ids[0]);
    for (let i = 1; i <= 5; i++) { const id = 'RUT.1.' + i, w = __t.wav(200 + i * 11); out[id] = await __t.sha(w); await KJVRec.injectTake({ verseId: id, wav: w, durationS: 1, skipCheck: true }); }
    const u2 = VBV.idsFor('RUT', 2); VBV.openVerseRecorder(u2, u2.ids[0]);
    for (let i = 1; i <= 2; i++) { const id = 'RUT.2.' + i, w = __t.wav(300 + i * 11); out[id] = await __t.sha(w); await KJVRec.injectTake({ verseId: id, wav: w, durationS: 1, skipCheck: true }); }
    VBVStages.setVerse('RUT.1.1', { st: 2, at: new Date().toISOString(), sha256: out['RUT.1.1'], force: true }); // as if stitched
    return out;
  });
  await settled(page, shas); await stable(page);
  const upOk = await poll(() => { const c = cloud(); return c && c.verses && c.verses['RUT-1'] && Object.keys(c.verses['RUT-1']).length === 5 && c.verses['RUT-2'] && Object.keys(c.verses['RUT-2']).length === 2; }, 10000, 100);
  ck('seed: online copy holds Ruth 1 (5 verses) and Ruth 2 (2 verses)', upOk, Object.keys((cloud() || {}).verses || {}));
  const oldV1 = clone(cloud().verses['RUT-1'].v1);
  ck('seed: online Ruth 1 v1 is the old stitched record (st 2)', oldV1 && oldV1.st === 2, oldV1);
  await sleep(300);
  await page.evaluate(() => { VBV.showView('tracker'); VBV.showBook('RUT', 1); });
  dialogMode(page, true);
  await page.click('#vbvMap .vbvg-clearbtn[data-ch="1"]');
  const pushed = await poll(() => { const c = cloud(); return c && c.cleared && c.cleared['RUT-1'] && c.cleared['Ruth 1']; }, 10000, 100);
  ck('online sync PUSHES the tombstone (cleared RUT-1 + "Ruth 1")', !!pushed, (cloud() || {}).cleared);
  ck('old tick rows stay in the online copy by design (merge-only), the tombstone is what hides them', Object.keys(cloud().verses['RUT-1']).length === 5);
  // (1) reload, online copy still holds the old ticks
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.VBV && window.KJVRec && window.VBVStages && VBV.idsFor && window.VBVOnline);
  ck('after reload the online copy is read again', await onlineReady(page));
  await sleep(1200);
  let S = await snap(page);
  ck('reload + online copy still holding old ticks: NO Ruth 1 tick comes back', Object.keys(S.ticks).filter((k) => k.startsWith('RUT.1.')).length === 0, S.ticks);
  ck('Ruth 2 ticks still there after reload', Object.keys(S.ticks).filter((k) => k.startsWith('RUT.2.')).length === 2, S.ticks);
  ck('local tombstone survives the reload', !!S.cleared['RUT-1'], S.cleared);
  ck('reload did not push the old ticks back as new records', same(cloud().verses['RUT-1'], { v1: oldV1, ...Object.fromEntries(Object.entries(cloud().verses['RUT-1']).filter(([k]) => k !== 'v1')) }) && cloud().verses['RUT-1'].v1.at === oldV1.at, cloud().verses['RUT-1'].v1);
  // (2) the tombstone never reached the cloud (was offline): the device's own tombstone still wins and is re-pushed
  const tomb = clone(cloud().cleared); delete fb.users['test-user']['recorder-progress'].cleared;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.VBV && window.KJVRec && window.VBVStages && VBV.idsFor && window.VBVOnline);
  await onlineReady(page); await sleep(1200);
  S = await snap(page);
  ck('tombstone missing online (was offline when cleared): old ticks still do not return', Object.keys(S.ticks).filter((k) => k.startsWith('RUT.1.')).length === 0, S.ticks);
  ck('...and the tombstone is pushed again on that reload', !!(cloud().cleared && cloud().cleared['RUT-1'] === tomb['RUT-1']), cloud().cleared);
  // (3) new take after the reset, while the online copy still has the OLD higher-stage (stitched) record for that verse
  const newSha = await page.evaluate(async () => { const u = VBV.idsFor('RUT', 1); VBV.openVerseRecorder(u, u.ids[0]); const w = __t.wav(640); const s = await __t.sha(w); await KJVRec.injectTake({ verseId: 'RUT.1.1', wav: w, durationS: 1, skipCheck: true }); return s; });
  await settled(page, { 'RUT.1.1': newSha });
  await poll(() => (cloud().verses['RUT-1'].v1 || {}).sha256 === newSha, 8000, 100);
  fb.users['test-user']['recorder-progress'].verses['RUT-1'].v1 = oldV1; // another device re-uploads the old stitched record
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.VBV && window.KJVRec && window.VBVStages && VBV.idsFor && window.VBVOnline);
  await onlineReady(page); await sleep(1500);
  S = await snap(page);
  ck('new take recorded after the reset survives a sync that offers the old higher-stage record', S.ticks['RUT.1.1'] && S.ticks['RUT.1.1'].sha === newSha && S.ticks['RUT.1.1'].st === 1, S.ticks['RUT.1.1']);
  ck('...and the other old Ruth 1 ticks (v2-v5) stay gone', ['RUT.1.2', 'RUT.1.3', 'RUT.1.4', 'RUT.1.5'].every((id) => !S.ticks[id]), S.ticks);
  await poll(() => (cloud().verses['RUT-1'].v1 || {}).sha256 === newSha, 8000, 100);
  ck('online copy repaired with the new take', (cloud().verses['RUT-1'].v1 || {}).sha256 === newSha, cloud().verses['RUT-1'].v1);
  // (4) second device: empty browser, same online copy
  const ctxB = await newCtx(); const pageB = await openPage(ctxB, 's5b');
  await onlineReady(pageB); await sleep(1500);
  const SB = await snap(pageB);
  ck('second device: Ruth 1 shows only the new take (old ticks hidden by the tombstone)', Object.keys(SB.ticks).filter((k) => k.startsWith('RUT.1.')).join() === 'RUT.1.1' && SB.ticks['RUT.1.1'].sha === newSha, SB.ticks);
  ck('second device: Ruth 2 ticks arrive', Object.keys(SB.ticks).filter((k) => k.startsWith('RUT.2.')).length === 2, SB.ticks);
  await ctxB.close();
  // (5) online copy holds ONLY the tombstone (Firebase drops empty nodes); a device with old local ticks must still honour it
  fb = {};
  const ctxC = await newCtx(); const pageC = await openPage(ctxC, 's5c');
  await onlineReady(pageC);
  await pageC.evaluate(async () => { const u = VBV.idsFor('RUT', 1); VBV.openVerseRecorder(u, u.ids[0]); for (let i = 1; i <= 2; i++) await KJVRec.injectTake({ verseId: 'RUT.1.' + i, wav: __t.wav(250 + i), durationS: 1, skipCheck: true }); });
  await poll(() => { const c = cloud(); return c && c.verses && c.verses['RUT-1'] && Object.keys(c.verses['RUT-1']).length === 2; }, 8000, 100);
  fb = { users: { 'test-user': { 'recorder-progress': { app: 'bible-coverage-tracker.vbv', version: 1, saved: new Date().toISOString(), cleared: { 'RUT-1': new Date(Date.now() + 60000).toISOString(), 'Ruth 1': new Date(Date.now() + 60000).toISOString() } } } } };
  await pageC.reload({ waitUntil: 'domcontentloaded' });
  await pageC.waitForFunction(() => window.VBV && window.KJVRec && window.VBVStages && VBV.idsFor && window.VBVOnline);
  await onlineReady(pageC); await sleep(1200);
  const SC = await snap(pageC);
  ck('online copy with only a tombstone (no verses node): this device\'s older Ruth 1 ticks are dropped', Object.keys(SC.ticks).filter((k) => k.startsWith('RUT.1.')).length === 0, SC.ticks);
  ck('...and they are not pushed back online', !(cloud().verses && cloud().verses['RUT-1']), cloud().verses);
  await ctxC.close();
  await ctx.close();
});

// =====================================================================================================
await scenario('S6 Drive safety', async () => {
  const bad = driveCalls.filter((c) => c.method === 'DELETE' || /trashed/i.test(c.body || '') || /\/trash\b/.test(c.url));
  const uploads = driveCalls.filter((c) => /upload\/drive|\/drive\/v3\/files/.test(c.url) && /POST|PATCH|PUT/.test(c.method));
  ck('zero Drive delete / trash calls across every scenario (' + driveCalls.length + ' Drive calls seen, ' + uploads.length + ' uploads)', bad.length === 0 && uploads.length > 0, bad.slice(0, 3));
  ck('no Drive request used a method other than GET/POST/PATCH/PUT', driveCalls.every((c) => /^(GET|POST|PATCH|PUT|OPTIONS|HEAD)$/.test(c.method)), [...new Set(driveCalls.map((c) => c.method))]);
});
await scenario('S7 console / JS health', async () => {
  ck('0 uncaught page errors', pageErrors.length === 0, pageErrors.slice(0, 3));
  ck('0 console errors', consoleErrors.length === 0, consoleErrors.slice(0, 5));
});

const failed = results.filter((r) => !r.ok);
console.log('\n' + (results.length - failed.length) + ' / ' + results.length + ' checks passed' + (failed.length ? ', FAILED: ' + failed.length : ''));
fs.writeFileSync(REPORT, JSON.stringify({ when: new Date().toISOString(), total: results.length, failed: failed.length, results, driveCalls: driveCalls.length, pageErrors, consoleErrors, dialogs }, null, 2));
server.close();
server.closeAllConnections();
process.exit(failed.length ? 1 : 0);
