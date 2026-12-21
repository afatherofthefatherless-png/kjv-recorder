/* Light tracker + verse-by-verse recorder. Save uses live VBVDrive unchanged. */
(function () {
  "use strict";
  var VBV = window.VBV = window.VBV || {};
  var $ = function (id) { return document.getElementById(id); };
  var FS_KEY = "kjvrec.light.fontScale.v1";
  var NUM_KEY = "kjvrec.light.verseNums.v1";
  var ALERT_DB = "kjvrec.alerts.v1";
  var CHECK_CAP_MS = 10000;

  var ramTake = null; // only one take's WAV in RAM
  var heldTakes = []; // takes whose background word check is still running: their WAV is kept until that check has been stored
  var recording = false;
  var micBusy = false; // true while the microphone is starting, or while Stop is still capturing the take
  var capture = null;
  var unitCur = null;
  var verseId = null;
  var storage = null;
  var worker = null;
  var checkSeq = 0;
  var recGen = 0;
  var takeSeq = 0;
  var latestTake = {}; // verse id -> token of that verse's newest take (or "pending" while it is being re-recorded); an older take's check may never act
  var SCRIPT_SRC = (document.currentScript && document.currentScript.src) || location.href;

  function refBookName(code) {
    var b = window.DotsMap && DotsMap.BOOKS.find(function (x) { return x.code === code; });
    if (!b) return code;
    return b.code === "PSA" ? "Psalm" : b.name;
  }
  function verseRef(id) {
    var p = String(id).split(".");
    return refBookName(p[0]) + " " + p[1] + "." + p[2];
  }
  function verseFileName(id) {
    // Live format: 'Ruth 1.1.wav'. Any leftover colon becomes a hyphen.
    return (verseRef(id) + ".wav").replace(/:/g, "-");
  }
  function verseText(id) {
    return (window.TTBible && TTBible.verseById(id)) || (VBV.verseText && VBV.verseText(id)) || "";
  }

  /* ---------- alerts IndexedDB (flagged takes only; not RAM) ---------- */
  function alertDb() {
    if (alertDb.p) return alertDb.p;
    alertDb.p = new Promise(function (res, rej) {
      var r = indexedDB.open(ALERT_DB, 1);
      r.onupgradeneeded = function () {
        var d = r.result;
        if (!d.objectStoreNames.contains("alerts")) d.createObjectStore("alerts", { keyPath: "id" });
      };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
    return alertDb.p;
  }
  function alertTx(mode, fn) {
    return alertDb().then(function (d) {
      return new Promise(function (res, rej) {
        var t = d.transaction("alerts", mode), s = t.objectStore("alerts"), out;
        var q = fn(s);
        if (q) q.onsuccess = function () { out = q.result; };
        t.oncomplete = function () { res(out); };
        t.onerror = function () { rej(t.error); };
      });
    });
  }
  var putAlert = function (row) { return alertTx("readwrite", function (s) { return s.put(row); }); };
  var delAlert = function (id) { return alertTx("readwrite", function (s) { return s.delete(id); }); };
  var getAlert = function (id) { return alertTx("readonly", function (s) { return s.get(id); }); };
  var allAlerts = function () { return alertTx("readonly", function (s) { return s.getAll(); }); };
  var noop = function () {};

  /* ---------- fresh check for every take ---------- */
  function takeSha(wav) {
    return crypto.subtle.digest("SHA-256", wav).then(function (buf) {
      return Array.prototype.map.call(new Uint8Array(buf), function (x) { return ("0" + x.toString(16)).slice(-2); }).join("");
    });
  }
  // A new take becomes its verse's newest straight away (token), then gets its sha256 (the same hash Drive stores).
  function beginTake(take) {
    take.token = "t" + Date.now() + "-" + (++takeSeq);
    latestTake[take.verseId] = take.token;
    return takeSha(take.wav).then(function (h) { take.sha256 = h; });
  }
  // A retake of this verse has started: its old fail flag goes now, and any check still running for an older take is dropped.
  function startRetake(id) {
    latestTake[id] = "pending";
    return delAlert(id).catch(noop).then(updateCheckBadge);
  }
  // A fail flag is stale when a newer take of the verse has been saved since (different sha256, saved later than the flag was written).
  function staleAlert(row) {
    var rec = window.VBVStages && VBVStages.get(row.id);
    return !!(rec && rec.sha256 && row.sha256 && rec.sha256 !== row.sha256 && Date.parse(rec.at) > Date.parse(row.at));
  }
  function liveAlerts() {
    return allAlerts().then(function (rows) {
      return (rows || []).filter(function (row) {
        if (!staleAlert(row)) return true;
        delAlert(row.id).catch(noop);
        return false;
      });
    });
  }
  // Writes (or clears) the flag for a take's check result, only if that take is still its verse's newest. Returns the result used, or null if it was stale.
  async function applyCheck(take, checked) {
    if (latestTake[take.verseId] !== take.token) return null;
    if (take.silent && checked.status === "ok") {
      checked = { status: "flagged", note: "Silence, or no words heard", issues: ["Silence, or no words heard"], flags: [], silence: true };
    }
    if (checked.status === "flagged") {
      await putAlert({
        id: take.verseId,
        file: take.fileName,
        sha256: take.sha256,
        note: checked.note || "Flagged",
        issues: checked.issues || [],
        flags: checked.flags || [],
        silence: !!checked.silence,
        wav: take.wav,
        at: new Date().toISOString()
      });
    } else {
      await delAlert(take.verseId).catch(noop);
    }
    return checked;
  }
  // Real Record / Stop: the screen already moved on at Stop, so a finished background check only reports its result.
  // It never moves the screen, and never writes over "Recording…" or a microphone error.
  function reportOutcome(checked) {
    updateCheckBadge();
    var cur = $("recStatus").textContent;
    if (recording || micBusy || cur === "Recording…" || /^Recording failed/.test(cur) || /^Could not use the microphone/.test(cur)) return;
    if (checked.status === "ok" && /^Chapter finished/.test(cur)) return;
    if (checked.status === "flagged") setStatus("Saved · flagged — see Checks", "warn");
    else if (checked.status === "not-checked") setStatus("Saved · Not checked", "warn");
    else setStatus("Saved", "ok");
  }
  function holdTake(take) { heldTakes.push(take); }
  function releaseTake(take) {
    var i = heldTakes.indexOf(take);
    if (i >= 0) heldTakes.splice(i, 1);
    if (take !== ramTake && heldTakes.indexOf(take) < 0) take.wav = null;
  }
  function driveFailed(e) {
    if (recording || micBusy) return; // a later verse is being recorded: its status stays as it is
    var k = e && e.kind;
    if (k === "signin" || k === "auth" || k === "folder") {
      setStatus("Not signed in to Google Drive. Sign in, then it will upload.", "err");
    } else {
      setStatus((e && e.message) || "Not saved. Try again.", "err");
    }
  }

  function showOutcome(checked) {
    clearRam();
    if (checked.status === "flagged") {
      setStatus("Saved · flagged — see Checks", "warn");
      updateCheckBadge();
    } else if (checked.status === "not-checked") {
      setStatus("Saved · Not checked", "warn");
    } else if ($("recStatus").textContent === "Saving…" || $("recStatus").textContent === "") {
      setStatus("Saved", "ok");
    }
    goNext();
  }

  function setRam(take) {
    if (ramTake && ramTake.wav && ramTake !== take && heldTakes.indexOf(ramTake) < 0) ramTake.wav = null;
    ramTake = take;
    window.__kjvRamTakes = ramTake && ramTake.wav ? 1 : 0;
  }
  function clearRam() {
    if (ramTake && heldTakes.indexOf(ramTake) < 0) ramTake.wav = null;
    ramTake = null;
    window.__kjvRamTakes = 0;
  }

  /* ---------- word check: one reused worker, 10 s cap ---------- */
  function getWorker() {
    if (worker) return worker;
    worker = new Worker(new URL("../word-check-worker.js", SCRIPT_SRC), { type: "module" });
    return worker;
  }
  function warmupCheck() {
    try { getWorker().postMessage({ type: "warmup" }); } catch (e) {}
  }
  function runCheck(opts) {
    var w = getWorker();
    var jobId = "j" + (++checkSeq);
    var wavCopy = opts.wav.slice(0);
    return new Promise(function (resolve) {
      var done = false;
      function finish(result) {
        if (done) return;
        done = true;
        w.removeEventListener("message", onMsg);
        resolve(result);
      }
      var timer = setTimeout(function () {
        finish({ status: "not-checked", note: "Not checked", issues: [], flags: [], silence: false });
      }, CHECK_CAP_MS);
      function onMsg(e) {
        var m = e.data || {};
        if (m.jobId !== jobId && m.takeToken !== opts.takeToken) return;
        if (m.type !== "result") return;
        clearTimeout(timer);
        var flags = m.flags || [];
        var issues = m.issues || [];
        var silence = false;
        if (m.ok === false && (!issues.length)) {
          finish({ status: "not-checked", note: "Not checked", issues: [], flags: [], silence: false, error: m.error });
          return;
        }
        if ((!m.transcript && !flags.length) || /no words heard/i.test(m.note || "")) silence = true;
        if (silence && !issues.length) issues = ["Silence, or no words heard"];
        var hasWord = flags.some(function (f) {
          var k = (f && (f.kind || f.type || f.op)) || "";
          return k === "ins" || k === "del" || k === "extra" || k === "missing" || k === "add" || k === "inserted" || k === "deleted" || k === "swap" || k === "sub";
        }) || issues.some(function (line) {
          return /missing|added|extra|silence|no words|swap|instead/i.test(String(line));
        });
        var flagged = silence || hasWord || (issues.length > 0);
        finish({
          status: flagged ? "flagged" : "ok",
          note: silence && !m.note ? "Silence, or no words heard" : (m.note || (flagged ? issues[0] : "")),
          issues: issues,
          flags: flags,
          silence: silence,
          transcript: m.transcript || ""
        });
      }
      w.addEventListener("message", onMsg);
      w.postMessage({
        type: "enqueue",
        jobId: jobId,
        verseId: opts.verseId,
        takeToken: opts.takeToken,
        wav: wavCopy,
        text: opts.text,
        ref: verseRef(opts.verseId),
        wavName: verseFileName(opts.verseId)
      }, [wavCopy]);
    });
  }

  /* ---------- views ---------- */
  function showView(name) {
    ["tracker", "recorder", "checks", "free"].forEach(function (v) {
      var el = $("view-" + v);
      if (el) el.hidden = v !== name;
      var tab = $("tab-" + v);
      if (tab) tab.setAttribute("aria-selected", v === name ? "true" : "false");
    });
    if (window.KJB) KJB.setTop();
    if (name === "checks") renderChecks();
    if (name === "tracker" && window.KJB) requestAnimationFrame(KJB.setTop);
  }
  VBV.showView = showView;

  function setStatus(text, kind) {
    var el = $("recStatus");
    if (!el) return;
    el.textContent = text || "";
    el.className = "rec-status" + (kind ? " is-" + kind : "");
  }

  function applyFont() {
    var n = parseInt(localStorage.getItem(FS_KEY) || "3", 10);
    if (!isFinite(n)) n = 3;
    n = Math.max(1, Math.min(6, n));
    document.documentElement.style.setProperty("--verse-fs", (18 + n * 4) + "px");
    localStorage.setItem(FS_KEY, String(n));
  }
  function showNums() {
    try { return localStorage.getItem(NUM_KEY) !== "0"; } catch (e) { return true; }
  }
  function renderVerse() {
    var box = $("verseText");
    var refEl = $("verseRef");
    if (!box || !verseId) return;
    if (refEl) refEl.textContent = verseRef(verseId);
    var t = verseText(verseId);
    var p = verseId.split(".");
    box.textContent = "";
    if (showNums()) {
      var num = document.createElement("span");
      num.className = "verse-num";
      num.textContent = p[2] + " ";
      box.appendChild(num);
    }
    box.appendChild(document.createTextNode(t || "Loading the verse text…"));
    $("recPos").textContent = positionLabel();
    updateNav();
  }
  function positionLabel() {
    if (!unitCur || !verseId) return "";
    var i = unitCur.ids.indexOf(verseId);
    return (i + 1) + " of " + unitCur.ids.length;
  }

  function neighborId(delta) {
    if (!verseId || !window.DotsMap) return null;
    var g = DotsMap.verseIndex(verseId);
    if (g < 0) return null;
    var n = g + delta;
    if (n < 0 || n >= DotsMap.TOTAL) return null;
    return DotsMap.verseId(n);
  }
  function showTrackedVerse(id) {
    if (!id) return;
    verseId = id;
    if (!unitCur || unitCur.ids.indexOf(id) < 0) {
      var p = id.split(".");
      if (VBV.idsFor) {
        unitCur = VBV.idsFor(p[0], +p[1]);
        var ch = $("recChapter");
        if (ch) ch.textContent = unitCur && unitCur.name ? unitCur.name : "";
      }
    }
    renderVerse();
  }
  function updateNav() {
    var prev = $("prevVerse"), next = $("nextVerse");
    if (prev) prev.disabled = !!recording || micBusy || !neighborId(-1);
    if (next) next.disabled = !!recording || micBusy || !neighborId(1);
  }
  function goTrack(delta) {
    if (recording || micBusy) return;
    var id = neighborId(delta);
    if (!id) return;
    setStatus("", "");
    showTrackedVerse(id);
  }

  function firstUnsaved(fromId) {
    if (!unitCur) return fromId;
    if (fromId && unitCur.ids.indexOf(fromId) >= 0) return fromId;
    for (var i = 0; i < unitCur.ids.length; i++) {
      var st = VBV.stageOf ? VBV.stageOf(unitCur.ids[i]) : 0;
      if (!st) return unitCur.ids[i];
    }
    return unitCur.ids[0];
  }

  VBV.openVerseRecorder = function (unit, fromId) {
    unitCur = unit;
    verseId = firstUnsaved(fromId);
    $("recChapter").textContent = unit && unit.name ? unit.name : "";
    renderVerse();
    setStatus("", "");
    updateToggle(false);
    showView("recorder");
    warmupCheck();
  };

  /* ---------- Drive save + ticks ---------- */
  function onSaved(h) {
    if (!h || !h.id) return;
    try {
      VBVStages.setVerse(h.id, { st: 1, at: h.take_at || new Date().toISOString(), drive_id: h.drive_id || null, sha256: h.sha256 || null, force: true });
    } catch (e) { console.warn(e); }
    if (VBV.setSaveState) VBV.setSaveState([{ index: h.id, state: "saved" }]);
    // A Drive confirmation landing later must not write "Saved" over "Recording…" or the "Chapter finished" note.
    if (verseId === h.id && !recording && !micBusy && !/^Chapter finished/.test($("recStatus").textContent)) setStatus("Saved", "ok");
  }

  // justSaved: the verse just recorded at Stop. Its Drive tick may not be written yet, so count it as saved
  // (otherwise, when it is the only verse left, goNext would pick it again and never say "Chapter finished").
  function goNext(justSaved) {
    if (!unitCur) return;
    var saved = function (id) { return id === justSaved || !!(VBV.stageOf && VBV.stageOf(id)); };
    var i = unitCur.ids.indexOf(verseId);
    var next = null;
    for (var k = i + 1; k < unitCur.ids.length; k++) {
      if (!saved(unitCur.ids[k])) { next = unitCur.ids[k]; break; }
    }
    if (!next) {
      for (k = 0; k < unitCur.ids.length; k++) {
        if (!saved(unitCur.ids[k])) { next = unitCur.ids[k]; break; }
      }
    }
    if (!next) {
      setStatus("Chapter finished. Open Checks if anything was flagged, or go back to the Tracker.", "ok");
      return;
    }
    verseId = next;
    renderVerse();
  }

  async function saveTake(take) {
    if (!storage) throw new Error("Drive is not ready");
    // Word/silence flags must not block the upload. The live adapter only accepts PASS/WARN/WARN-OK.
    return storage.saveVerse(take.verseId, take.wav, {
      file: take.fileName,
      take_at: new Date().toISOString(),
      retake: !!take.retake,
      duration_s: take.durationS,
      resampled: !!take.resampled,
      gate: { overall: "PASS" }
    });
  }

  /* ---------- Record / Stop ---------- */
  function updateToggle(on) {
    var b = $("recBtn");
    if (!b) return;
    b.textContent = on ? "Stop" : "Record";
    b.setAttribute("aria-pressed", on ? "true" : "false");
    b.classList.toggle("is-stop", on);
    updateNav();
  }

  async function onRecordStop() {
    if (micBusy) return; // the microphone is still starting or the last take is still being captured
    if (recording) {
      micBusy = true;
      recGen++;
      var g = recGen;
      recording = false;
      updateToggle(false);
      setStatus("Saving…", "busy");
      var result;
      try { result = await capture.stop(); }
      catch (e) {
        setStatus((e && e.message) || "Recording failed.", "err");
        capture = null;
        micBusy = false;
        updateNav();
        return;
      }
      capture = null;
      if (g !== recGen) { micBusy = false; updateNav(); return; }
      var take = {
        verseId: verseId,
        wav: result.wav,
        fileName: verseFileName(verseId),
        durationS: result.durationS,
        resampled: result.resampled,
        silent: !!result.silent,
        retake: true
      };
      setRam(take);
      holdTake(take); // keep this take's WAV until its background check is stored (the next verse may start meanwhile)
      try { await beginTake(take); }
      catch (e) {
        releaseTake(take);
        setStatus((e && e.message) || "Recording failed.", "err");
        micBusy = false;
        updateNav();
        return;
      }
      var checkP = runCheck({ verseId: take.verseId, takeToken: take.token, wav: take.wav, text: verseText(take.verseId) });
      if (VBV.setSaveState) VBV.setSaveState([{ index: take.verseId, state: "saving" }]);
      saveTake(take).catch(driveFailed);
      // Straight on to the next verse (same choice goNext always made): no waiting for the word check or the Drive upload.
      goNext(take.verseId);
      micBusy = false;
      updateToggle(false);
      // The word check finishes in the background and attaches its result to THIS take's verse only (latestTake token).
      checkP.then(function (checked) { return applyCheck(take, checked); }).then(function (applied) {
        releaseTake(take);
        if (applied) reportOutcome(applied);
      }, function (e) {
        releaseTake(take);
        console.warn(e);
      });
      return;
    }

    if (!verseId) return;
    micBusy = true;
    recGen++;
    try {
      capture = new KJVCapture();
      await capture.start();
    } catch (e) {
      var en = e && e.name;
      var msg = "Could not use the microphone.";
      if (en === "NotAllowedError" || en === "SecurityError") {
        msg = "Recording failed: the microphone is blocked for this site. On iPad: tap aA in the Safari address bar, Website Settings, Microphone, Allow. Then reload the page.";
      } else if (en === "NotFoundError") {
        msg = "Recording failed: no microphone was found.";
      } else if (e && e.message) msg = "Recording failed: " + e.message;
      setStatus(msg, "err");
      capture = null;
      micBusy = false;
      updateNav();
      return;
    }
    recording = true;
    micBusy = false;
    updateToggle(true);
    setStatus("Recording…", "rec");
    startRetake(verseId);
    warmupCheck();
  }

  /* ---------- Checks page ---------- */
  async function updateCheckBadge() {
    var rows = [];
    try { rows = await liveAlerts(); } catch (e) { rows = []; }
    var n = (rows || []).length;
    var badge = $("checkCount");
    if (badge) {
      badge.textContent = n ? String(n) : "";
      badge.hidden = !n;
    }
    var tab = $("tab-checks");
    if (tab) tab.textContent = n ? "Checks (" + n + ")" : "Checks";
    return rows;
  }

  async function renderChecks() {
    var list = $("checkList");
    if (!list) return;
    var rows = await updateCheckBadge();
    list.textContent = "";
    if (!rows.length) {
      var p = document.createElement("p");
      p.className = "kjb-muted";
      p.textContent = "Nothing to check. Flagged takes stay here so you can listen and decide.";
      list.appendChild(p);
      return;
    }
    rows.sort(function (a, b) { return String(a.at).localeCompare(String(b.at)); });
    rows.forEach(function (row, i) {
      var item = document.createElement("div");
      item.className = i === 0 ? "chk-row is-top" : "chk-row"; // the top item is the one the keys operate on
      if (i === 0) item.setAttribute("aria-current", "true");
      item.dataset.id = row.id;
      var head = document.createElement("div");
      head.className = "chk-head";
      var ref = document.createElement("strong");
      ref.textContent = verseRef(row.id);
      head.appendChild(ref); // the fail note is kept in the alert data but no longer shown (Robin, 14 Dec 2026)
      // The King James verse words, from the same source as the record page, unchanged, so Robin can read along while listening.
      var words = document.createElement("span");
      words.className = "chk-verse";
      var vt = verseText(row.id);
      if (vt) words.textContent = vt;
      else { words.textContent = "The verse text could not load."; words.classList.add("is-missing"); }
      head.appendChild(words);
      var acts = document.createElement("div");
      acts.className = "chk-acts";
      [["Listen", "listen"], ["Ignore", "ignore"], ["Re-record", "rerecord"]].forEach(function (pair) {
        var b = document.createElement("button");
        b.type = "button";
        b.className = "chk-btn";
        b.dataset.act = pair[1];
        b.dataset.id = row.id;
        b.textContent = pair[0];
        acts.appendChild(b);
      });
      item.appendChild(head);
      item.appendChild(acts);
      list.appendChild(item);
    });
  }

  var listenUrl = null;
  var listenAudio = null;
  async function listenAlert(id) {
    var row = await getAlert(id);
    if (!row || !row.wav) return;
    if (listenAudio) { try { listenAudio.pause(); } catch (e) {} listenAudio = null; }
    if (listenUrl) URL.revokeObjectURL(listenUrl);
    var blob = new Blob([row.wav], { type: "audio/wav" });
    listenUrl = URL.createObjectURL(blob);
    listenAudio = new Audio(listenUrl);
    listenAudio.addEventListener("ended", function () {
      if (listenUrl) { URL.revokeObjectURL(listenUrl); listenUrl = null; }
      listenAudio = null;
    });
    await listenAudio.play();
  }
  async function ignoreAlert(id) {
    if (listenAudio) { try { listenAudio.pause(); } catch (e) {} listenAudio = null; }
    await delAlert(id);
    await renderChecks();
  }
  async function rerecordAlert(id) {
    if (listenAudio) { try { listenAudio.pause(); } catch (e) {} listenAudio = null; }
    await startRetake(id);
    var p = String(id).split(".");
    var unit = VBV.idsFor ? VBV.idsFor(p[0], +p[1]) : { code: p[0], chapter: +p[1], name: verseRef(id).replace(/\.\d+$/, ""), ids: [id] };
    VBV.openVerseRecorder(unit, id);
  }

  /* ---------- Clear / re-record this chapter (local register only; never Drive) ---------- */
  function resetChapter(code, ch, name) {
    var unit = VBV.idsFor(code, ch);
    try { VBVStages.clearChapter(code + "-" + ch, name); } catch (e) { console.warn(e); }
    if (storage && storage.forget) try { storage.forget(unit.ids); } catch (e) {}
    if (VBV.setSaveState) VBV.setSaveState(unit.ids.map(function (id) { return { index: id, state: null }; }));
    unit.ids.forEach(function (id) { latestTake[id] = "reset"; delAlert(id).catch(noop); });
    if (ramTake && unit.ids.indexOf(ramTake.verseId) >= 0) clearRam();
    updateCheckBadge();
    return unit;
  }
  VBV.clearChapter = function (code, ch, label) {
    var name = label || (refBookName(code) + " " + ch);
    if (!confirm("Clear " + name + " on this page? This does not delete any file in Drive.")) return;
    resetChapter(code, ch, name);
  };
  /* ---------- Mark a chapter recorded by hand or from a Free Recorder chapter save (progress only; never Checks, never Drive) ---------- */
  // Marks every verse of the chapter as recorded (stage 1) unless it is already recorded, so a later stage is never lowered.
  // Uses the same per-verse store as the verse recorder, so book counts, the header count and the online save follow as usual.
  VBV.markChapterRecorded = function (code, ch) {
    if (!window.VBVStages || !VBV.idsFor) return 0;
    var unit = VBV.idsFor(code, ch), at = new Date().toISOString(), n = 0;
    unit.ids.forEach(function (id) {
      var cur = null;
      try { cur = VBVStages.get(id); } catch (e) { cur = null; }
      if (cur && (cur.st | 0) > 0) return;
      try { VBVStages.setVerse(id, { st: 1, at: at }); n++; } catch (e) { console.warn(e); }
    });
    return n;
  };
  /* ---------- settings ---------- */
  function bindSettings() {
    var open = $("settingsBtn"), close = $("settingsClose"), scrim = $("scrim-settings"), drawer = $("drawer-settings");
    function hide() {
      if (drawer) { drawer.classList.remove("open"); drawer.hidden = true; }
      if (scrim) scrim.hidden = true;
      document.documentElement.classList.remove("kjb-drawer-open");
    }
    function show() {
      if (drawer) { drawer.hidden = false; drawer.classList.add("open"); }
      if (scrim) scrim.hidden = false;
      document.documentElement.classList.add("kjb-drawer-open");
    }
    if (open) open.addEventListener("click", show);
    if (close) close.addEventListener("click", hide);
    if (scrim) scrim.addEventListener("click", hide);
    $("ptSmaller") && $("ptSmaller").addEventListener("click", function () {
      localStorage.setItem(FS_KEY, String(Math.max(1, (parseInt(localStorage.getItem(FS_KEY) || "3", 10) || 3) - 1)));
      applyFont();
    });
    $("ptBigger") && $("ptBigger").addEventListener("click", function () {
      localStorage.setItem(FS_KEY, String(Math.min(6, (parseInt(localStorage.getItem(FS_KEY) || "3", 10) || 3) + 1)));
      applyFont();
    });
    var nums = $("ptNums");
    if (nums) {
      nums.checked = showNums();
      nums.addEventListener("change", function () {
        localStorage.setItem(NUM_KEY, nums.checked ? "1" : "0");
        renderVerse();
      });
    }
  }

  /* ---------- keyboard: Space = Record / Stop, Left / Right arrows = Previous / Next verse ---------- */
  function recorderShown() {
    var v = $("view-recorder");
    return !!(v && !v.hidden && verseId);
  }
  function inTextField(el) {
    if (!el || el === document.body) return false;
    var tag = (el.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return true;
    return !!(el.isContentEditable || (el.closest && el.closest("[contenteditable]:not([contenteditable='false'])")));
  }
  function dialogOpen() {
    var d = $("drawer-settings");
    if (d && !d.hidden) return true;
    return !!document.querySelector("dialog[open], [role='dialog']:not([hidden]), [aria-modal='true']:not([hidden])");
  }
  function checksShown() {
    var v = $("view-checks");
    return !!(v && !v.hidden);
  }
  // The highlighted top item of the Checks list (null when the list is empty).
  function topCheckId() {
    var row = document.querySelector("#checkList .chk-row.is-top");
    return row ? row.dataset.id : null;
  }
  function bindKeys() {
    document.addEventListener("keydown", function (e) {
      var space = e.code === "Space" || e.key === " " || e.key === "Spacebar";
      var arrow = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
      if (!space && !arrow) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return; // browser shortcuts (e.g. Alt+Left = Back) keep working
      if (checksShown() && !recorderShown()) {
        if (inTextField(e.target) || inTextField(document.activeElement)) return;
        if (dialogOpen()) return;
        // No page scroll, and a focused button never also gets its own Space/arrow "click".
        e.preventDefault();
        if (e.repeat) return;
        var id = topCheckId();
        if (!id) return; // empty list: nothing to do
        if (space) rerecordAlert(id); // opens the record page on that verse; recording starts only on a new Space press there
        else if (arrow === -1) listenAlert(id);
        else ignoreAlert(id);
        return;
      }
      if (!recorderShown()) return;
      if (inTextField(e.target) || inTextField(document.activeElement)) return;
      if (dialogOpen()) return;
      // Handled here: no page scroll, and a focused button never also gets its own Space "click".
      e.preventDefault();
      if (e.repeat) return; // holding the key down never toggles again and again
      if (space) {
        var b = $("recBtn");
        if (!b || b.disabled || micBusy) return;
        onRecordStop().catch(function (err) { setStatus((err && err.message) || String(err), "err"); });
        return;
      }
      if (recording || micBusy) return; // never step away in the middle of a take
      goTrack(arrow);
    }, true);
    // Buttons fire on Space key-up in some browsers; swallow that too while the recorder is showing.
    document.addEventListener("keyup", function (e) {
      var space = e.code === "Space" || e.key === " " || e.key === "Spacebar";
      if (!space || e.ctrlKey || e.metaKey || e.altKey) return;
      if (checksShown() && !recorderShown()) {
        if (inTextField(e.target) || inTextField(document.activeElement)) return;
        if (dialogOpen()) return;
        e.preventDefault();
        return;
      }
      if (!recorderShown()) return;
      if (inTextField(e.target) || inTextField(document.activeElement)) return;
      if (dialogOpen()) return;
      e.preventDefault();
    }, true);
  }

  function bind() {
    $("recBtn").addEventListener("click", function () { onRecordStop().catch(function (e) { setStatus((e && e.message) || String(e), "err"); }); });
    $("prevVerse") && $("prevVerse").addEventListener("click", function () { goTrack(-1); });
    $("nextVerse") && $("nextVerse").addEventListener("click", function () { goTrack(1); });
    $("tab-tracker").addEventListener("click", function () { if (recording || micBusy || (window.FreeRecorder && FreeRecorder.busy())) return; showView("tracker"); });
    $("tab-checks").addEventListener("click", function () { if (recording || micBusy || (window.FreeRecorder && FreeRecorder.busy())) return; showView("checks"); });
    $("backTracker") && $("backTracker").addEventListener("click", function () { if (recording || micBusy) return; showView("tracker"); });
    bindKeys();
    $("checkList").addEventListener("click", function (e) {
      var b = e.target.closest && e.target.closest(".chk-btn");
      if (!b) return;
      var id = b.dataset.id, act = b.dataset.act;
      if (act === "listen") listenAlert(id);
      else if (act === "ignore") ignoreAlert(id);
      else if (act === "rerecord") rerecordAlert(id);
    });
    // One tap on a lined-up verse opens the recorder for that verse.
    document.addEventListener("click", function (e) {
      var b = e.target.closest && e.target.closest("#vbvLined .vbvh-row");
      if (!b) return;
      var unit = VBV.unit && VBV.unit();
      if (!unit) return;
      var shown = (b.querySelector(".vbvh-ref") || {}).textContent || "";
      var id = unit.ids.filter(function (i) { return i.split(".").slice(1).join(":") === shown; })[0];
      if (!id) return;
      e.preventDefault();
      e.stopPropagation();
      VBV.openVerseRecorder(unit, id);
    }, true);
  }

  function bootStorage() {
    storage = VBVDrive.createStorage({
      refOf: function (id) { return verseRef(id); }
    });
    storage.onVerseSaved(onSaved);
    VBV.storage = storage;
    storage.onQueueChange && storage.onQueueChange(function (q) {
      if (!VBV.setSaveState) return;
      VBV.setSaveState((q || []).map(function (it) {
        return { index: it.id, state: it.state === "saved" ? "saved" : (it.state === "failed" || it.error ? "failed" : "saving") };
      }));
    });
  }

  function boot() {
    applyFont();
    bindSettings();
    bind();
    bootStorage();
    updateCheckBadge();
    showView("tracker");
    if (window.KJB) KJB.setTop();
    warmupCheck();
    window.__kjvRamTakes = 0;
    window.KJVRec = {
      verseFileName: verseFileName,
      verseRef: verseRef,
      showView: showView,
      ramTakes: function () { return window.__kjvRamTakes || 0; },
      alerts: allAlerts,
      currentVerse: function () { return verseId; },
      // Test hook: stands in for Record/Stop. opts.skipCheck = instant check (silent -> flagged); opts.check = a check result (or a promise of one).
      injectTake: async function (opts) {
        opts = opts || {};
        if (opts.verseId) verseId = opts.verseId;
        if (!verseId) throw new Error("no verse");
        var take = {
          verseId: verseId,
          wav: opts.wav,
          fileName: verseFileName(verseId),
          durationS: opts.durationS || 0,
          resampled: false,
          silent: !!opts.silent,
          retake: true
        };
        startRetake(take.verseId);
        setRam(take);
        setStatus("Saving…", "busy");
        await beginTake(take);
        var checkP = opts.check ? Promise.resolve(opts.check)
          : opts.skipCheck ? Promise.resolve({ status: opts.silent ? "flagged" : "ok", note: opts.silent ? "Silence, or no words heard" : "", issues: opts.silent ? ["Silence, or no words heard"] : [], flags: [], silence: !!opts.silent })
          : runCheck({ verseId: take.verseId, takeToken: take.token, wav: take.wav, text: verseText(take.verseId) });
        if (VBV.setSaveState) VBV.setSaveState([{ index: take.verseId, state: "saving" }]);
        var saved = await saveTake(take).catch(function (e) { return { error: e }; });
        var checked = await applyCheck(take, await checkP);
        if (checked) showOutcome(checked);
        return { saved: saved, checked: checked, stale: !checked, ram: window.__kjvRamTakes, next: verseId };
      }
    };
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
