#!/usr/bin/env node
/**
 * Checks screen: no fail note, top item highlighted, Left = Listen, Right = Ignore, Space = open record page (no recording).
 * Playwright + local HTTP server, mock Google Drive and Firebase. Not part of the published app.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const require = createRequire('/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js');
const { chromium } = require('playwright-core');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = '/workspace/kjv-recorder-rerecord-fix/checks-keys';
const REPORT = process.env.SPACEBAR_REPORT || '/workspace/kjv-recorder-rerecord-fix/checks-keys-test-report.json';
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
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'chk-')), {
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

// Track Listen playback: count Audio.play() calls and remember the audio source.
const checksState = (page) => page.evaluate(async () => {
  const rows = [...document.querySelectorAll('#checkList .chk-row')].map((r) => ({ id: r.dataset.id, top: r.classList.contains('is-top'),
    outline: getComputedStyle(r).outlineStyle + ' ' + getComputedStyle(r).outlineWidth + ' ' + getComputedStyle(r).outlineColor,
    text: r.textContent.replace(/\s+/g, ' ').trim(), note: !!r.querySelector('.chk-note'), btns: [...r.querySelectorAll('.chk-btn')].map((b) => b.textContent) }));
  const alerts = (await KJVRec.alerts()).map((a) => ({ id: a.id, note: a.note }));
  return { rows, alerts, checks: !document.getElementById('view-checks').hidden, recorder: !document.getElementById('view-recorder').hidden,
    cur: KJVRec.currentVerse(), rec: document.getElementById('recBtn').textContent, status: document.getElementById('recStatus').textContent,
    plays: window.__plays || 0, empty: /Nothing to check/.test(document.getElementById('checkList').textContent), y: scrollY, tab: document.getElementById('tab-checks').textContent };
});
// Seed 3 flagged verses (Ruth 1.2, 1.4, 1.5) with real audio, in time order.
async function seedFlags(page) {
  await page.evaluate(async () => {
    const A = window.KJVAudio, sr = 48000;
    const wav = (f) => { const n = sr * 1.2 | 0, s = new Float32Array(n); for (let i = 0.2 * sr | 0; i < n - 0.2 * sr; i++) s[i] = 0.08 * Math.sin(2 * Math.PI * f * (i / sr)); return A.encodeWav(A.normalize(s, sr).samples, sr); };
    const db = await new Promise((res) => { const r = indexedDB.open('kjvrec.alerts.v1', 1); r.onsuccess = () => res(r.result); });
    const t0 = Date.now() - 60000; let k = 0;
    for (const [id, note] of [['RUT.1.2', 'Missing word: and'], ['RUT.1.4', 'Silence, or no words heard'], ['RUT.1.5', 'Added word: test']]) {
      const w = wav(300 + 40 * k);
      const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', w))).map((x) => x.toString(16).padStart(2, '0')).join('');
      await new Promise((res) => { const t = db.transaction('alerts', 'readwrite'); t.objectStore('alerts').put({ id, file: id + '.wav', sha256: sha, note, issues: [note], flags: [], wav: w, at: new Date(t0 + k * 1000).toISOString() }); t.oncomplete = res; });
      k++;
    }
  });
  await page.click('#tab-checks');
  await poll(() => page.evaluate(() => document.querySelectorAll('#checkList .chk-row').length === 3), 5000);
  await page.evaluate(() => { document.activeElement && document.activeElement.blur(); });
}
const rowsIds = async (page) => (await checksState(page)).rows.map((r) => r.id);
const topId = async (page) => ((await checksState(page)).rows.find((r) => r.top) || {}).id;

await scenario('C1 Checks list: no fail note, top item highlighted, highlight moves on', async () => {
  const ctx = await newCtx(); const page = await openPage(ctx, 'c1');
  await seedFlags(page);
  let s = await checksState(page);
  ck('three flagged items listed in order 1.2, 1.4, 1.5', JSON.stringify(s.rows.map((r) => r.id)) === JSON.stringify(['RUT.1.2', 'RUT.1.4', 'RUT.1.5']), s.rows);
  ck('no fail note line is shown on any item (no .chk-note, no "Missing word"/"Silence"/"Added word" text)', s.rows.every((r) => !r.note && !/Missing|Silence|Added|Flagged/.test(r.text)), s.rows.map((r) => r.text));
  ck('each item shows its verse and Listen / Ignore / Re-record', s.rows.every((r, i) => r.text.startsWith(['Ruth 1.2', 'Ruth 1.4', 'Ruth 1.5'][i]) && JSON.stringify(r.btns) === JSON.stringify(['Listen', 'Ignore', 'Re-record'])), s.rows);
  ck('the stored alert data still keeps its note', s.alerts.length === 3 && s.alerts.every((a) => a.note), s.alerts);
  ck('only the top item is highlighted, with a strong outline', s.rows[0].top && !s.rows[1].top && !s.rows[2].top && /solid 4px/.test(s.rows[0].outline), s.rows.map((r) => [r.id, r.top, r.outline]));
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, 'checks-highlight-1024x1366.png'), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 }); await sleep(300);
  await page.screenshot({ path: path.join(SHOTS, 'checks-highlight-1280x900-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 }); await sleep(300);
  await page.screenshot({ path: path.join(SHOTS, 'checks-highlight-390x844-phone.png'), fullPage: true });
  for (const W of [390, 360]) {
    await page.setViewportSize({ width: W, height: 844 }); await sleep(300);
    const fit = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth,
      over: [...document.querySelectorAll('#checkList .chk-row, #checkList .chk-btn')].filter((e) => e.getBoundingClientRect().right > innerWidth + 0.5).length,
      topOutline: getComputedStyle(document.querySelector('#checkList .chk-row.is-top')).outlineWidth }));
    ck(W + 'px phone: no sideways overflow, all items and buttons inside the screen, highlight visible', fit.doc <= fit.vw && fit.over === 0 && fit.topOutline === '4px', fit);
    if (W === 360) await page.screenshot({ path: path.join(SHOTS, 'checks-highlight-360x844-phone.png'), fullPage: true });
  }
  await page.setViewportSize({ width: 1024, height: 1366 }); await sleep(200);
  await page.keyboard.press('ArrowRight');
  await poll(async () => (await rowsIds(page)).length === 2, 5000);
  s = await checksState(page);
  ck('after the top item is ignored, the next item (1.4) becomes the top and is highlighted', JSON.stringify(s.rows.map((r) => r.id)) === JSON.stringify(['RUT.1.4', 'RUT.1.5']) && s.rows[0].top && !s.rows[1].top, s.rows);
  await page.click('.chk-row[data-id="RUT.1.4"] .chk-btn[data-act="ignore"]');
  await poll(async () => (await rowsIds(page)).length === 1, 5000);
  s = await checksState(page);
  ck('ignoring with the button also moves the highlight on (1.5 now top)', s.rows.length === 1 && s.rows[0].id === 'RUT.1.5' && s.rows[0].top, s.rows);
  await ctx.close();
});

await scenario('C2 Left = Listen, Right = Ignore, on the top item only', async () => {
  const ctx = await newCtx(); const page = await openPage(ctx, 'c2');
  await page.evaluate(() => { window.__plays = 0; const p = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = function () { window.__plays++; return p.apply(this, arguments); }; });
  await seedFlags(page);
  await page.keyboard.press('ArrowLeft');
  ck('Left arrow plays the top item (Listen)', await poll(() => page.evaluate(() => window.__plays === 1), 5000));
  let s = await checksState(page);
  ck('...and removes nothing; still 3 items, 1.2 still top', s.rows.length === 3 && s.rows[0].top && s.rows[0].id === 'RUT.1.2', s.rows);
  await page.evaluate(() => { for (let i = 0; i < 5; i++) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', repeat: true, bubbles: true, cancelable: true })); });
  await sleep(300);
  ck('holding Right (repeat keydowns) does not ignore anything', (await rowsIds(page)).length === 3);
  for (const mod of ['Control', 'Meta', 'Alt']) { await page.keyboard.down(mod); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('Space'); await page.keyboard.up(mod); await sleep(150); }
  s = await checksState(page);
  ck('Ctrl/Cmd/Alt + arrows/Space ignored: still on Checks with 3 items', s.checks && s.rows.length === 3, { checks: s.checks, n: s.rows.length });
  await page.evaluate(() => { document.body.style.minHeight = '4000px'; window.scrollTo(0, 0); });
  await page.keyboard.press('ArrowRight');
  await poll(async () => (await rowsIds(page)).length === 2, 5000);
  s = await checksState(page);
  ck('Right arrow ignores the top item (1.2 gone), 1.4 now top', JSON.stringify(s.rows.map((r) => r.id)) === JSON.stringify(['RUT.1.4', 'RUT.1.5']) && s.rows[0].top, s.rows);
  ck('arrow keys did not scroll the page', s.y === 0, s.y);
  // focused button: Right/Left must not also click it
  await page.focus('.chk-row[data-id="RUT.1.5"] .chk-btn[data-act="ignore"]');
  await page.keyboard.press('ArrowLeft');
  ck('Left with an Ignore button focused plays the TOP item and does not click that button', (await poll(() => page.evaluate(() => window.__plays === 2), 5000)) && (await rowsIds(page)).length === 2);
  // typing / settings guards
  await page.evaluate(() => { const i = document.createElement('input'); i.id = 'tmpIn'; document.getElementById('view-checks').appendChild(i); i.focus(); });
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('Space'); await sleep(300);
  s = await checksState(page);
  ck('arrows/Space while an input has focus do nothing', s.checks && s.rows.length === 2, { checks: s.checks, n: s.rows.length });
  await page.evaluate(() => document.getElementById('tmpIn').remove());
  await page.click('#settingsBtn'); await sleep(300);
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('Space'); await sleep(300);
  s = await checksState(page);
  ck('arrows/Space while Settings is open do nothing', s.checks && s.rows.length === 2, { checks: s.checks, n: s.rows.length });
  await page.click('#settingsClose'); await sleep(300);
  await ctx.close();
});

await scenario('C3 Space opens the record page on the top item without recording; next Space starts recording', async () => {
  const ctx = await newCtx(); const page = await openPage(ctx, 'c3');
  await seedFlags(page);
  await page.focus('.chk-row[data-id="RUT.1.2"] .chk-btn[data-act="rerecord"]');
  await page.keyboard.press('Space');
  await poll(() => page.evaluate(() => !document.getElementById('view-recorder').hidden), 5000);
  await sleep(800);
  let s = await checksState(page);
  ck('Space on Checks opens the record page on the top verse (1.2)', s.recorder && !s.checks && s.cur === 'RUT.1.2', s);
  ck('...and does NOT start recording (even with the Re-record button focused)', s.rec === 'Record' && !/Recording…/.test(s.status), { rec: s.rec, status: s.status });
  ck('opening from Checks clears that verse\'s old flag straight away (fresh check, as the button does)', !s.alerts.some((a) => a.id === 'RUT.1.2'), s.alerts);
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press('Space');
  ck('a NEW Space press on the record page starts recording', await poll(() => page.evaluate(() => document.getElementById('recBtn').textContent === 'Stop'), 10000));
  await sleep(1600);
  await page.keyboard.press('Space');
  const saved = await poll(() => page.evaluate(() => (VBVStages.get('RUT.1.2') || {}).sha256), 20000, 100);
  ck('Space stops and the retake is saved', !!saved);
  await page.click('#tab-checks'); await sleep(600);
  s = await checksState(page);
  ck('back on Checks: 1.2 is gone, 1.4 is now the top highlighted item', !s.rows.some((r) => r.id === 'RUT.1.2') && s.rows[0] && s.rows[0].id === 'RUT.1.4' && s.rows[0].top, s.rows);
  // Space with a button focused on Checks must open once only
  await page.focus('.chk-row[data-id="RUT.1.5"] .chk-btn[data-act="listen"]');
  await page.keyboard.press('Space');
  await poll(() => page.evaluate(() => !document.getElementById('view-recorder').hidden), 5000); await sleep(600);
  s = await checksState(page);
  ck('Space with a Listen button focused opens 1.4 (top) once and does not start recording or play', s.recorder && s.cur === 'RUT.1.4' && s.rec === 'Record', s);
  await ctx.close();
});

await scenario('C4 empty list, Tracker and recorder keys unchanged', async () => {
  const ctx = await newCtx(); const page = await openPage(ctx, 'c4');
  await page.click('#tab-checks'); await sleep(400);
  let s = await checksState(page);
  ck('Checks list starts empty', s.empty && s.rows.length === 0, s);
  await page.keyboard.press('Space'); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowRight'); await sleep(500);
  s = await checksState(page);
  ck('empty Checks list: Space and arrows do nothing (stay on Checks, nothing opens or records)', s.checks && !s.recorder && s.rec === 'Record', s);
  await page.click('#tab-tracker'); await sleep(300);
  await page.keyboard.press('Space'); await page.keyboard.press('ArrowRight'); await sleep(400);
  s = await checksState(page);
  ck('Tracker: Space/arrows do not open the recorder', !s.recorder && !s.checks, s);
  await page.evaluate(() => { const u = VBV.idsFor('RUT', 1); VBV.openVerseRecorder(u, 'RUT.1.3'); });
  await page.waitForFunction(() => !document.getElementById('view-recorder').hidden);
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press('ArrowRight'); await sleep(200);
  ck('recorder screen: Right arrow still steps to the next verse', (await checksState(page)).cur === 'RUT.1.4');
  await page.keyboard.press('ArrowLeft'); await sleep(200);
  ck('recorder screen: Left arrow still steps back', (await checksState(page)).cur === 'RUT.1.3');
  await page.keyboard.press('Space');
  ck('recorder screen: Space still starts recording', await poll(() => page.evaluate(() => document.getElementById('recBtn').textContent === 'Stop'), 10000));
  await sleep(1200); await page.keyboard.press('Space');
  ck('recorder screen: Space still stops recording', await poll(() => page.evaluate(() => document.getElementById('recBtn').textContent === 'Record'), 10000));
  await ctx.close();
});

await scenario('C6 King James verse words shown in each Checks item, byte for byte, long verse wraps', async () => {
  const ctx = await newCtx(); const page = await openPage(ctx, 'c6');
  await page.evaluate(async () => {
    const A = window.KJVAudio, sr = 48000;
    const wav = (f) => { const n = sr * 1.2 | 0, s = new Float32Array(n); for (let i = 0.2 * sr | 0; i < n - 0.2 * sr; i++) s[i] = 0.08 * Math.sin(2 * Math.PI * f * (i / sr)); return A.encodeWav(A.normalize(s, sr).samples, sr); };
    const db = await new Promise((res) => { const r = indexedDB.open('kjvrec.alerts.v1', 1); r.onsuccess = () => res(r.result); });
    const t0 = Date.now() - 60000; let k = 0;
    for (const [id, note] of [['EST.8.9', 'Missing word: and'], ['RUT.1.4', 'Silence, or no words heard'], ['PSA.119.105', 'Added word: test']]) {
      const w = wav(300 + 40 * k);
      await new Promise((res) => { const t = db.transaction('alerts', 'readwrite'); t.objectStore('alerts').put({ id, file: id + '.wav', sha256: 'a'.repeat(64), note, issues: [note], flags: [], wav: w, at: new Date(t0 + k * 1000).toISOString() }); t.oncomplete = res; });
      k++;
    }
  });
  await page.setViewportSize({ width: 1024, height: 1366 });
  await page.click('#tab-checks');
  await poll(() => page.evaluate(() => document.querySelectorAll('#checkList .chk-row').length === 3), 5000);
  await sleep(300);
  const read = () => page.evaluate(() => [...document.querySelectorAll('#checkList .chk-row')].map((r) => {
    const v = r.querySelector('.chk-verse');
    return { id: r.dataset.id, label: (r.querySelector('.chk-head strong') || {}).textContent, verse: v ? v.textContent : null, missing: !!(v && v.classList.contains('is-missing')),
      src: TTBible.verseById(r.dataset.id), font: v ? getComputedStyle(v).fontFamily : '', size: v ? parseFloat(getComputedStyle(v).fontSize) : 0, color: v ? getComputedStyle(v).color : '',
      lines: v ? Math.round(v.getBoundingClientRect().height / parseFloat(getComputedStyle(v).lineHeight)) : 0,
      btns: [...r.querySelectorAll('.chk-btn')].map((b) => { const q = b.getBoundingClientRect(); return { t: b.textContent, l: q.left, r: q.right, h: q.height, w: q.width }; }),
      note: !!r.querySelector('.chk-note'), top: r.classList.contains('is-top') };
  }));
  let rows = await read();
  ck('three items: Esther 8.9 (long), Ruth 1.4, Psalm 119.105', JSON.stringify(rows.map((r) => r.id)) === JSON.stringify(['EST.8.9', 'RUT.1.4', 'PSA.119.105']), rows.map((r) => r.id));
  ck('each item keeps its verse label as a heading', JSON.stringify(rows.map((r) => r.label)) === JSON.stringify(['Esther 8.9', 'Ruth 1.4', 'Psalm 119.105']), rows.map((r) => r.label));
  ck('each item shows the verse words, exactly equal to the record page source (TTBible), byte for byte', rows.every((r) => r.verse && r.src && r.verse === r.src && !r.missing), rows.map((r) => ({ id: r.id, same: r.verse === r.src, len: (r.verse || '').length })));
  ck('Esther 8.9 is the long verse (' + (rows[0].verse || '').length + ' characters) and starts/ends exactly as the source', rows[0].verse.length > 400 && rows[0].verse === rows[0].src, (rows[0].verse || '').slice(0, 60));
  ck('verse words are OpenDyslexic, at least 18px, white (high contrast), and no fail note shown', rows.every((r) => /OpenDyslexic/.test(r.font) && r.size >= 18 && r.color === 'rgb(255, 255, 255)' && !r.note), rows.map((r) => [r.font, r.size, r.color]));
  ck('top item still highlighted', rows[0].top && !rows[1].top && !rows[2].top);
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const [W, H, name] of [[1024, 1366, 'checks-verse-text-1024x1366-ipad.png'], [1280, 900, 'checks-verse-text-1280x900-desktop.png'], [390, 844, 'checks-verse-text-390x844-phone.png'], [360, 844, 'checks-verse-text-360x844-phone.png']]) {
    await page.setViewportSize({ width: W, height: H }); await sleep(400);
    rows = await read();
    const fit = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth,
      over: [...document.querySelectorAll('#checkList .chk-row, #checkList .chk-btn, #checkList .chk-verse')].filter((e) => { const q = e.getBoundingClientRect(); return q.right > innerWidth + 0.5 || q.left < -0.5; }).length,
      clipped: [...document.querySelectorAll('#checkList .chk-verse')].filter((e) => e.scrollWidth > e.clientWidth + 1).length }));
    const btnsOk = rows.every((r) => r.btns.length === 3 && r.btns.every((b) => b.l >= 0 && b.r <= W + 0.5 && b.h >= 24 && b.w > 30));
    ck(W + 'x' + H + ': no sideways overflow, verse text not clipped, all Listen/Ignore/Re-record buttons inside the screen, text still exact', fit.doc <= fit.vw && fit.over === 0 && fit.clipped === 0 && btnsOk && rows.every((r) => r.verse === r.src), { fit, btnsOk, lines: rows.map((r) => r.lines) });
    if (W === 360) ck('360px: the long Esther 8.9 verse wraps onto several lines (' + rows[0].lines + ')', rows[0].lines >= 6, rows[0].lines);
    await page.screenshot({ path: path.join(SHOTS, name), fullPage: true });
  }
  // keys still work with the verse text shown
  await page.setViewportSize({ width: 1024, height: 1366 }); await sleep(200);
  await page.evaluate(() => { document.activeElement && document.activeElement.blur(); window.__plays = 0; const p = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = function () { window.__plays++; return p.apply(this, arguments); }; });
  await page.keyboard.press('ArrowLeft');
  ck('Left arrow still plays the top item', await poll(() => page.evaluate(() => window.__plays === 1), 5000));
  await page.keyboard.press('ArrowRight');
  await poll(() => page.evaluate(() => document.querySelectorAll('#checkList .chk-row').length === 2), 5000);
  rows = await read();
  ck('Right arrow still ignores the top item; Ruth 1.4 becomes top, highlighted, with its exact verse text', rows[0].id === 'RUT.1.4' && rows[0].top && rows[0].verse === rows[0].src, rows.map((r) => [r.id, r.top]));
  await page.keyboard.press('Space');
  await poll(() => page.evaluate(() => !document.getElementById('view-recorder').hidden), 5000); await sleep(600);
  const rec = await page.evaluate(() => ({ cur: KJVRec.currentVerse(), btn: document.getElementById('recBtn').textContent }));
  ck('Space still opens the record page on the top verse (Ruth 1.4) without recording', rec.cur === 'RUT.1.4' && rec.btn === 'Record', rec);
  await page.keyboard.press('Space');
  ck('a new Space press still starts recording', await poll(() => page.evaluate(() => document.getElementById('recBtn').textContent === 'Stop'), 10000));
  await sleep(1500); await page.keyboard.press('Space');
  ck('Space stops and the take is saved', await poll(() => page.evaluate(() => (VBVStages.get('RUT.1.4') || {}).sha256), 20000, 100));
  await ctx.close();
});

await scenario('C7 verse text that cannot load: label plus a short clear line, no fail message', async () => {
  const ctx = await newCtx(); const page = await openPage(ctx, 'c7');
  await page.evaluate(async () => {
    const db = await new Promise((res) => { const r = indexedDB.open('kjvrec.alerts.v1', 1); r.onsuccess = () => res(r.result); });
    await new Promise((res) => { const t = db.transaction('alerts', 'readwrite'); t.objectStore('alerts').put({ id: 'RUT.2.3', file: 'Ruth 2.3.wav', sha256: 'b'.repeat(64), note: 'Missing word: and', issues: ['Missing word: and'], flags: [], at: new Date().toISOString() }); t.oncomplete = res; });
    // make the verse text unavailable
    TTBible.verseById = () => '';
    if (VBV.verseText) VBV.verseText = () => '';
  });
  await page.click('#tab-checks');
  await poll(() => page.evaluate(() => document.querySelectorAll('#checkList .chk-row').length === 1), 5000);
  const r = await page.evaluate(() => { const row = document.querySelector('#checkList .chk-row'); return { label: row.querySelector('.chk-head strong').textContent, verse: (row.querySelector('.chk-verse') || {}).textContent, missing: !!(row.querySelector('.chk-verse') || {}).classList?.contains('is-missing'), text: row.textContent }; });
  ck('text unavailable: label shown plus "The verse text could not load.", and no fail message', r.label === 'Ruth 2.3' && r.verse === 'The verse text could not load.' && r.missing && !/Missing word/.test(r.text), r);
  await ctx.close();
});

await scenario('C5 Drive safety + health', async () => {
  const bad = driveCalls.filter((c) => c.method === 'DELETE' || /trashed/i.test(c.body || '') || /\/trash\b/.test(c.url));
  ck('zero Drive delete / trash calls (' + driveCalls.length + ' Drive calls seen)', bad.length === 0, bad.slice(0, 3));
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
