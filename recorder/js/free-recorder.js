/* Free Recorder: record anything under a typed file name.
   Same microphone pipeline as the verse recorder (KJVCapture: worklet, normalize, 48 kHz mono 16-bit WAV)
   and the same Drive save queue into 00 Inbox, through VBV.storage.savePassage(file, wav), the existing
   named-file save that is marked as "not a verse": it never reports a saved verse, so no verse or chapter
   progress is written locally or online. No word check, no Checks entry. Session list lives in memory only.
   Rec -> Stop holds the finished WAV; Send uploads it. When the file name is a Bible chapter (e.g. "Gen 1"),
   the verse-card prompter shows that chapter one verse at a time with the Follow the Word underline. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var recording = false;
  var micBusy = false;
  var capture = null;
  var lockedName = "";
  var held = null; // finished take waiting for Send: { name, wav, url }
  var session = []; // { name, url, state, note }
  var listenAudio = null;
  var listenBtn = null;

  function viewShown() {
    var v = $("view-free");
    return !!(v && !v.hidden);
  }
  function verseRecorderBusy() {
    var b = $("recBtn");
    return !!(b && b.textContent === "Stop");
  }

  /* ---------- file name ---------- */
  function cleanName(raw) {
    var s = String(raw == null ? "" : raw);
    s = s.replace(/[\/\\:*?"<>|\u0000-\u001f\u007f]/g, "");
    s = s.replace(/\s+/g, " ").trim();
    s = s.replace(/\.wav$/i, "").trim();
    s = s.replace(/^[.\s]+|[.\s]+$/g, "");
    if (!s) return "";
    return s + ".wav";
  }

  function setStatus(text, kind) {
    var el = $("freeStatus");
    if (!el) return;
    el.textContent = text || "";
    el.className = "rec-status" + (kind ? " is-" + kind : "");
  }
  function updateButtons() {
    var b = $("freeRecBtn");
    if (b) {
      b.textContent = recording ? "Stop" : "Rec";
      b.setAttribute("aria-pressed", recording ? "true" : "false");
      b.classList.toggle("is-stop", recording);
    }
    var s = $("freeSendBtn");
    if (s) s.disabled = !held || recording || micBusy;
    var input = $("freeName");
    if (input) input.disabled = recording || micBusy;
  }

  /* ---------- session list ---------- */
  function stopListen() {
    if (listenAudio) { try { listenAudio.pause(); } catch (e) {} listenAudio = null; }
    if (listenBtn) { listenBtn.textContent = "Listen"; listenBtn = null; }
  }
  function renderSession() {
    var list = $("freeList");
    var wrap = $("freeSession");
    if (!list || !wrap) return;
    stopListen();
    list.textContent = "";
    var rows = [];
    if (held) rows.push({ held: true, name: held.name, url: held.url, state: "held", note: "Recorded, not sent yet" });
    rows = rows.concat(session);
    wrap.hidden = rows.length === 0;
    rows.forEach(function (row, i) {
      var li = document.createElement("li");
      li.className = "free-row is-" + row.state;
      li.dataset.i = String(i);
      li.dataset.url = row.url;
      var name = document.createElement("span");
      name.className = "free-row-name";
      name.textContent = row.name;
      var st = document.createElement("span");
      st.className = "free-row-state";
      st.textContent = row.note;
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "free-listen";
      btn.dataset.act = "listen";
      btn.textContent = "Listen";
      li.appendChild(name);
      li.appendChild(st);
      li.appendChild(btn);
      list.appendChild(li);
    });
  }
  function listen(li, btn) {
    var url = li && li.dataset.url;
    if (!url) return;
    if (listenBtn === btn) { stopListen(); return; }
    stopListen();
    listenAudio = new Audio(url);
    listenBtn = btn;
    btn.textContent = "Stop";
    listenAudio.addEventListener("ended", stopListen);
    var p = listenAudio.play();
    if (p && p.catch) p.catch(function () { stopListen(); });
  }

  /* ---------- Drive save (same queue and 00 Inbox as verse recordings) ---------- */
  function saveError(e) {
    var k = e && e.kind;
    if (k === "signin" || k === "auth" || k === "folder") return "Not signed in to Google Drive. Sign in, then record it again.";
    return (e && e.message) || "Not saved. Try again.";
  }
  function saveFree(row, wav) {
    var st = window.VBV && VBV.storage;
    if (!st || !st.savePassage) {
      row.state = "failed"; row.note = "Not saved: Drive is not ready";
      renderSession();
      setStatus(row.note, "err");
      return;
    }
    if (window.VBVDrive && (!VBVDrive.tokenOk() || !VBVDrive.inboxGranted())) {
      row.state = "waiting"; row.note = "Waiting for Google Drive sign-in";
      renderSession();
      setStatus(row.name + " is waiting: not signed in to Google Drive. Sign in and it will upload.", "err");
    }
    st.savePassage(row.name, wav).then(function () {
      row.state = "saved"; row.note = "Saved to Drive";
      renderSession();
      if (!recording) setStatus("Saved " + row.name, "ok");
    }, function (e) {
      row.state = "failed"; row.note = "Not saved: " + saveError(e);
      renderSession();
      if (!recording) setStatus(row.name + " — " + row.note, "err");
    });
  }

  function dropHeld() {
    if (held && held.url) { try { URL.revokeObjectURL(held.url); } catch (e) {} }
    held = null;
  }

  /* ---------- Rec / Stop / Send ---------- */
  async function onRecStop() {
    if (micBusy) return;
    if (recording) {
      micBusy = true;
      recording = false;
      updateButtons();
      var result;
      try { result = await capture.stop(); }
      catch (e) {
        capture = null;
        micBusy = false;
        updateButtons();
        setStatus((e && e.message) || "Recording failed.", "err");
        return;
      }
      capture = null;
      dropHeld();
      held = { name: lockedName, wav: result.wav, url: URL.createObjectURL(new Blob([result.wav], { type: "audio/wav" })) };
      window.__freeLastWav = result.wav; // test hook
      micBusy = false;
      updateButtons();
      renderSession();
      setStatus("Recorded " + held.name + ". Listen, tap Rec to record it again, or tap Send.", "ok");
      return;
    }

    var input = $("freeName");
    var name = cleanName(input ? input.value : "");
    if (!name) {
      setStatus("Type a file name first, then tap Rec.", "warn");
      if (input) input.focus();
      return;
    }
    if (verseRecorderBusy()) { setStatus("The verse recorder is still recording.", "warn"); return; }
    stopListen();
    lockedName = name;
    micBusy = true;
    updateButtons();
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
      updateButtons();
      return;
    }
    recording = true;
    micBusy = false;
    updateButtons();
    setStatus("Recording " + name + "…", "rec");
  }

  function onSend() {
    if (!held || recording || micBusy) return;
    var h = held;
    held = null; // the session list now owns this clip
    var row = { name: h.name, url: h.url, state: "saving", note: "Saving to Drive…" };
    session.unshift(row);
    updateButtons();
    renderSession();
    setStatus("Sending " + h.name + "…", "busy");
    saveFree(row, h.wav);
  }

  /* =====================================================================
     Verse-card prompter
     ===================================================================== */
  var T = window.FreePrompterTiming;
  var C = T.CONFIG;
  var GOSPELS = { MAT: 1, MRK: 1, LUK: 1, JHN: 1 };
  var redP = null;
  var red = {};
  var chapter = null; // { code, name, ch, verses: [text], tokens: [[..]] }
  var vi = 0;         // current verse index
  var timing = null;  // chapter timing at current wpm
  var wpm = C.wpmDefault;
  var versePause = C.versePauseDefault;
  var UL_KEY = "kjvrec.free.underline.v1";
  var underlineOn = (function () { try { return localStorage.getItem(UL_KEY) !== "0"; } catch (e) { return true; } })();
  var playing = false;
  var clock = 0;      // seconds since this verse appeared (prompter time, frozen while paused)
  var lastTs = 0;
  var raf = 0;
  var wordEls = [];   // spans of the current verse
  var geom = [];      // per word: {x, w, line, y}
  var lines = [];     // per line: rail y

  var ALIASES = {
    gen: "GEN", ge: "GEN", gn: "GEN", genesis: "GEN",
    ex: "EXO", exo: "EXO", exod: "EXO", exodus: "EXO",
    lev: "LEV", lv: "LEV", leviticus: "LEV",
    num: "NUM", nu: "NUM", nm: "NUM", numbers: "NUM",
    deut: "DEU", deu: "DEU", dt: "DEU", deuteronomy: "DEU",
    josh: "JOS", jos: "JOS", joshua: "JOS",
    judg: "JDG", jdg: "JDG", judges: "JDG",
    ruth: "RUT", rut: "RUT", ru: "RUT",
    "1sam": "1SA", "1samuel": "1SA", "1sa": "1SA", "isamuel": "1SA",
    "2sam": "2SA", "2samuel": "2SA", "2sa": "2SA", "iisamuel": "2SA",
    "1kings": "1KI", "1ki": "1KI", "1kgs": "1KI", "ikings": "1KI",
    "2kings": "2KI", "2ki": "2KI", "2kgs": "2KI", "iikings": "2KI",
    "1chron": "1CH", "1chronicles": "1CH", "1ch": "1CH", "ichronicles": "1CH",
    "2chron": "2CH", "2chronicles": "2CH", "2ch": "2CH", "iichronicles": "2CH",
    ezra: "EZR", ezr: "EZR", neh: "NEH", nehemiah: "NEH", esth: "EST", est: "EST", esther: "EST",
    job: "JOB", jb: "JOB",
    ps: "PSA", psa: "PSA", psalm: "PSA", psalms: "PSA", pss: "PSA",
    prov: "PRO", pro: "PRO", prv: "PRO", proverbs: "PRO",
    eccl: "ECC", ecc: "ECC", ecclesiastes: "ECC",
    song: "SNG", sng: "SNG", sos: "SNG", canticles: "SNG", "songofsolomon": "SNG", "songofsongs": "SNG",
    isa: "ISA", isaiah: "ISA", jer: "JER", jeremiah: "JER", lam: "LAM", lamentations: "LAM",
    ezek: "EZK", ezk: "EZK", eze: "EZK", ezekiel: "EZK", dan: "DAN", dn: "DAN", daniel: "DAN",
    hos: "HOS", hosea: "HOS", joel: "JOL", jol: "JOL", amos: "AMO", amo: "AMO", obad: "OBA", oba: "OBA", obadiah: "OBA",
    jonah: "JON", jon: "JON", mic: "MIC", micah: "MIC", nah: "NAM", nahum: "NAM", hab: "HAB", habakkuk: "HAB",
    zeph: "ZEP", zep: "ZEP", zephaniah: "ZEP", hag: "HAG", haggai: "HAG", zech: "ZEC", zec: "ZEC", zechariah: "ZEC", mal: "MAL", malachi: "MAL",
    matt: "MAT", mat: "MAT", mt: "MAT", matthew: "MAT", mark: "MRK", mrk: "MRK", mk: "MRK", mr: "MRK",
    luke: "LUK", luk: "LUK", lk: "LUK", john: "JHN", jhn: "JHN", jn: "JHN", joh: "JHN",
    acts: "ACT", act: "ACT", ac: "ACT", rom: "ROM", ro: "ROM", romans: "ROM",
    "1cor": "1CO", "1co": "1CO", "1corinthians": "1CO", "icorinthians": "1CO",
    "2cor": "2CO", "2co": "2CO", "2corinthians": "2CO", "iicorinthians": "2CO",
    gal: "GAL", galatians: "GAL", eph: "EPH", ephesians: "EPH", phil: "PHP", php: "PHP", philippians: "PHP",
    col: "COL", colossians: "COL",
    "1thess": "1TH", "1th": "1TH", "1thessalonians": "1TH", "2thess": "2TH", "2th": "2TH", "2thessalonians": "2TH",
    "1tim": "1TI", "1ti": "1TI", "1timothy": "1TI", "2tim": "2TI", "2ti": "2TI", "2timothy": "2TI",
    titus: "TIT", tit: "TIT", philem: "PHM", phm: "PHM", philemon: "PHM", heb: "HEB", hebrews: "HEB",
    jas: "JAS", james: "JAS", "1pet": "1PE", "1pe": "1PE", "1peter": "1PE", "2pet": "2PE", "2pe": "2PE", "2peter": "2PE",
    "1john": "1JN", "1jn": "1JN", "2john": "2JN", "2jn": "2JN", "3john": "3JN", "3jn": "3JN",
    jude: "JUD", jud: "JUD", rev: "REV", revelation: "REV", revelations: "REV"
  };

  // "Gen 1", "1 Cor 13", "Psalm 5", "Song of Solomon 2", "Jude", "Jude 1" -> {code, ch} or null
  function parseRef(raw) {
    var s = String(raw || "").toLowerCase().replace(/\.wav$/i, "");
    s = s.replace(/[._,:\-]+/g, " ").replace(/\s+/g, " ").trim();
    if (!s) return null;
    var m = /^((?:[1-3]|i{1,3})\s*)?([a-z]+(?:\s+(?:of\s+)?[a-z]+)*)\s*(\d+)?$/.exec(s);
    if (!m) return null;
    var num = m[1] ? m[1].trim() : "";
    if (num === "i") num = "1"; else if (num === "ii") num = "2"; else if (num === "iii") num = "3";
    var book = m[2].replace(/\s+/g, "");
    var code = ALIASES[num + book];
    if (!code) return null;
    var data = window.KJVData;
    if (!data) return null;
    var bi = -1;
    data.books.forEach(function (b, i) { if (b.code === code) bi = i; });
    if (bi < 0) return null;
    var chapters = data.books[bi].text.length;
    var ch = m[3] ? parseInt(m[3], 10) : (chapters === 1 ? 1 : 0);
    if (!ch || ch < 1 || ch > chapters) return null;
    var name = data.books[bi].name;
    if (code === "PSA") name = "Psalm";
    return { code: code, bi: bi, ch: ch, name: name };
  }

  function loadRed() {
    if (redP) return redP;
    var src = document.querySelector('script[src*="free-recorder.js"]');
    var url = new URL("../data/red-letter-gospels.json", (src && src.src) || location.href).href;
    redP = fetch(url).then(function (r) { return r.ok ? r.json() : {}; }).then(function (j) { red = j || {}; return red; }).catch(function () { red = {}; return red; });
    return redP;
  }

  function showPrompter(on) {
    ["freeCard", "freePrompterCtl", "freeSteps"].forEach(function (id) { var el = $(id); if (el) el.hidden = !on; });
  }

  function tokensOf(text) { return String(text).split(/\s+/).filter(Boolean); }

  function loadChapter(ref) {
    var verses = window.KJVData.books[ref.bi].text[ref.ch - 1] || [];
    chapter = { code: ref.code, name: ref.name, ch: ref.ch, verses: verses, tokens: verses.map(tokensOf) };
    timing = T.chapterTiming(chapter.tokens, wpm);
    vi = 0;
    showPrompter(true);
    showVerse(0);
  }
  function clearChapter() {
    pause();
    chapter = null;
    showPrompter(false);
  }

  function onNameInput() {
    var input = $("freeName");
    var ref = parseRef(input ? input.value : "");
    if (!ref) { if (chapter) clearChapter(); return; }
    if (chapter && chapter.code === ref.code && chapter.ch === ref.ch) return;
    loadChapter(ref);
  }

  function ensureData() {
    var p = window.KJVData ? Promise.resolve() : (window.TTBible ? TTBible.load().catch(function () {}) : Promise.resolve());
    return Promise.all([p, loadRed()]).then(function () { onNameInput(); });
  }

  /* ---------- verse rendering with red letters ---------- */
  function verseId(i) { return chapter.code + "." + chapter.ch + "." + (i + 1); }

  function showVerse(i) {
    if (!chapter) return;
    vi = Math.max(0, Math.min(chapter.verses.length - 1, i));
    var text = chapter.verses[vi];
    var box = $("freeVerseText");
    box.textContent = "";
    wordEls = [];
    var spans = (GOSPELS[chapter.code] && red[verseId(vi)]) || [];
    var re = /\S+/g, m, pos = 0;
    while ((m = re.exec(text))) {
      if (m.index > pos) box.appendChild(document.createTextNode(text.slice(pos, m.index)));
      var tok = m[0], a = m.index, b = a + tok.length;
      var sp = document.createElement("span");
      sp.className = "free-word";
      // colour runs inside the word, split at red-letter span edges (wording unchanged)
      var cuts = [a];
      spans.forEach(function (s) { if (s[0] > a && s[0] < b) cuts.push(s[0]); if (s[1] > a && s[1] < b) cuts.push(s[1]); });
      cuts.push(b);
      cuts.sort(function (x, y) { return x - y; });
      for (var k = 0; k < cuts.length - 1; k++) {
        var s0 = cuts[k], s1 = cuts[k + 1];
        if (s1 <= s0) continue;
        var mid = s0;
        var isRed = spans.some(function (s) { return mid >= s[0] && mid < s[1]; });
        var piece = text.slice(s0, s1);
        if (isRed) { var r = document.createElement("span"); r.className = "free-red"; r.textContent = piece; sp.appendChild(r); }
        else sp.appendChild(document.createTextNode(piece));
      }
      box.appendChild(sp);
      wordEls.push(sp);
      pos = b;
    }
    if (pos < text.length) box.appendChild(document.createTextNode(text.slice(pos)));
    $("freeVerseRef").textContent = chapter.name + " " + chapter.ch + ":" + (vi + 1) + " (" + (vi + 1) + " / " + chapter.verses.length + ")";
    clock = 0;
    measure();
    draw();
    updateSteps();
    keepCardInView();
  }
  // On a phone a long verse can push Back / Forward down; after stepping, keep the top of the verse card
  // (reference and first line) below the sticky header instead of leaving it scrolled out of sight.
  function keepCardInView() {
    var card = $("freeCard"), header = $("shell-top");
    if (!card || card.hidden || !viewShown()) return;
    var top = card.getBoundingClientRect().top;
    var hb = header ? header.getBoundingClientRect().bottom : 0;
    if (top < hb + 4) window.scrollBy(0, top - hb - 8);
  }

  function updateSteps() {
    var p = $("freePrev"), n = $("freeNext");
    if (p) p.disabled = !chapter;
    if (n) n.disabled = !chapter || vi >= chapter.verses.length - 1;
  }

  /* ---------- geometry: one straight rail per line ---------- */
  var mctx = null;
  function descenderDepth() {
    if (!mctx) mctx = document.createElement("canvas").getContext("2d");
    var cs = getComputedStyle($("freeVerseText"));
    mctx.font = cs.fontStyle + " " + cs.fontWeight + " " + cs.fontSize + " " + cs.fontFamily;
    var m = mctx.measureText("gjpqy,;");
    var d = m.actualBoundingBoxDescent;
    if (!isFinite(d)) d = parseFloat(cs.fontSize) * 0.25;
    return d;
  }
  function measure() {
    geom = []; lines = [];
    if (!wordEls.length) return;
    var card = $("freeCard");
    var base = card.getBoundingClientRect();
    var borderL = card.clientLeft, borderT = card.clientTop; // absolute children sit inside the border
    var depth = descenderDepth();
    wordEls.forEach(function (el) {
      var r = el.getBoundingClientRect();
      // baseline marker: a zero-size inline-block sits on the baseline
      var mk = document.createElement("span");
      mk.className = "free-bl";
      el.appendChild(mk);
      var baseline = mk.getBoundingClientRect().bottom;
      el.removeChild(mk);
      var lineIdx = -1;
      for (var j = 0; j < lines.length; j++) if (Math.abs(lines[j].baseline - baseline) < 3) lineIdx = j;
      if (lineIdx < 0) { lines.push({ baseline: baseline, y: baseline + depth + C.gapBelowDescender - base.top - borderT + card.scrollTop }); lineIdx = lines.length - 1; }
      geom.push({ x: r.left - base.left - borderL + card.scrollLeft, w: r.width, line: lineIdx });
    });
  }

  /* ---------- timeline of the current verse ---------- */
  // Word slots: word i occupies [s_i, s_i + dur_i + pause_i). Returns the bar state at prompter time t.
  function slots() {
    var ws = (timing && timing[vi]) || [];
    var out = [], t = C.settle;
    ws.forEach(function (w) {
      out.push({ start: t, end: t + w.dur + w.pause, durEnd: t + w.dur });
      t = t + w.dur + w.pause;
    });
    return out;
  }
  function verseSpeechEnd() {
    var s = slots();
    return s.length ? s[s.length - 1].durEnd : C.settle;
  }

  function place(x, w, line, opacity) {
    var bar = $("freeUnderline");
    if (!bar) return;
    if (line == null || !lines[line]) { bar.style.opacity = "0"; return; }
    bar.style.width = Math.max(0, w) + "px";
    bar.style.height = C.thickness + "px";
    bar.style.background = C.color;
    bar.style.transform = "translate(" + x + "px," + (lines[line].y) + "px)";
    bar.style.opacity = underlineOn ? String(opacity) : "0";
    bar.style.visibility = underlineOn ? "visible" : "hidden";
  }

  function draw() {
    if (!chapter || !geom.length) { place(0, 0, null, 0); return; }
    var s = slots();
    var t = clock;
    if (t < C.settle) { place(geom[0].x, geom[0].w, geom[0].line, 0); return; }
    var fadeInOp = Math.min(1, (t - C.settle) / C.fadeIn);
    var i = 0;
    while (i < s.length - 1 && t >= s[i].end) i++;
    var cur = geom[i];
    if (!cur) { place(0, 0, null, 0); return; }
    if (i >= s.length - 1 || t < s[i].start) { place(cur.x, cur.w, cur.line, fadeInOp); return; }
    // transition from word i to word i+1 begins at the end of word i's slot
    var next = geom[i + 1];
    var ts = s[i].end;
    if (cur.line === next.line) {
      var slotLen = s[i + 1].end - s[i + 1].start;
      var g = Math.max(C.glideMin, Math.min(C.glide, slotLen - C.minRest));
      var p = (t - ts) / g;
      if (p >= 1) { place(next.x, next.w, next.line, fadeInOp); return; }
      var e = T.smoothstep(p);
      place(cur.x + (next.x - cur.x) * e, cur.w + (next.w - cur.w) * e, cur.line, fadeInOp);
      return;
    }
    var lc = C.lineChange;
    var q = (t - ts) / lc;
    if (q >= 1) { place(next.x, next.w, next.line, fadeInOp); return; }
    if (q < 0.5) place(cur.x, cur.w, cur.line, fadeInOp * (1 - T.smoothstep(q * 2)));
    else place(next.x, next.w, next.line, fadeInOp * T.smoothstep((q - 0.5) * 2));
  }

  function tick(ts) {
    raf = 0;
    if (!playing || !chapter) return;
    if (lastTs) clock += Math.min(0.25, (ts - lastTs) / 1000);
    lastTs = ts;
    if (clock >= verseSpeechEnd() + versePause) {
      if (vi < chapter.verses.length - 1) { showVerse(vi + 1); }
      else { clock = verseSpeechEnd() + versePause; playing = false; updatePlay(); draw(); return; }
    } else draw();
    raf = requestAnimationFrame(tick);
  }
  function play() {
    if (!chapter || playing) return;
    if (vi >= chapter.verses.length - 1 && clock >= verseSpeechEnd() + versePause) showVerse(0);
    playing = true; lastTs = 0;
    updatePlay();
    raf = requestAnimationFrame(tick);
  }
  function pause() {
    playing = false; lastTs = 0;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    updatePlay();
  }
  function updatePlay() {
    var b = $("freePlayBtn");
    if (!b) return;
    b.textContent = playing ? "Pause" : "Play";
    b.setAttribute("aria-pressed", playing ? "true" : "false");
  }
  function restartVerse(i) {
    showVerse(i);
  }
  // Step back: to the start of this verse if mid-verse, else to the previous verse. Word 1 starts after the 0.6 s settle.
  function stepBack() {
    if (!chapter) return;
    var atStart = clock <= C.settle + 1e-6;
    if (!atStart || vi === 0) restartVerse(vi);
    else restartVerse(vi - 1);
  }
  function stepForward() {
    if (!chapter) return;
    if (vi < chapter.verses.length - 1) restartVerse(vi + 1);
  }

  function updateUnderlineToggle() {
    var b = $("freeUnderlineToggle");
    if (!b) return;
    b.textContent = underlineOn ? "Underline: On" : "Underline: Off";
    b.setAttribute("aria-pressed", underlineOn ? "true" : "false");
    b.classList.toggle("is-off", !underlineOn);
  }
  function setUnderline(on) {
    underlineOn = !!on;
    try { localStorage.setItem(UL_KEY, underlineOn ? "1" : "0"); } catch (e) {}
    updateUnderlineToggle();
    draw(); // takes effect straight away, even mid-verse
  }

  function setWpm(v) {
    v = Math.max(C.wpmMin, Math.min(C.wpmMax, Math.round(v)));
    wpm = v;
    var out = $("freeWpmOut"); if (out) out.textContent = v + " wpm";
    if (!chapter) return;
    // Live change: keep the current verse and where the underline is within it (same word, same fraction).
    var before = slots();
    var idx = 0; while (idx < before.length - 1 && clock >= before[idx].end) idx++;
    var frac = 0;
    if (before[idx] && clock > before[idx].start) frac = (clock - before[idx].start) / (before[idx].end - before[idx].start);
    var inSettle = clock < C.settle;
    var past = clock - verseSpeechEnd();
    timing = T.chapterTiming(chapter.tokens, wpm);
    var after = slots();
    if (inSettle) { /* keep settle clock */ }
    else if (past > 0) clock = verseSpeechEnd() + past;
    else if (after[idx]) clock = after[idx].start + Math.max(0, Math.min(1, frac)) * (after[idx].end - after[idx].start);
    draw();
  }

  /* ---------- keyboard ---------- */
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
  function bindKeys() {
    document.addEventListener("keydown", function (e) {
      if (!viewShown()) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      var space = e.code === "Space" || e.key === " " || e.key === "Spacebar";
      var arrow = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
      if (!space && !arrow) return;
      if (inTextField(e.target) || inTextField(document.activeElement)) return; // a normal space / caret move in the file name box
      if (dialogOpen()) return;
      if (arrow) {
        if (!chapter) return;
        e.preventDefault();
        if (e.repeat) return;
        if (arrow < 0) stepBack(); else stepForward();
        return;
      }
      e.preventDefault();
      if (e.repeat) return;
      onRecStop().catch(function (err) { setStatus((err && err.message) || String(err), "err"); });
    }, true);
    document.addEventListener("keyup", function (e) {
      var space = e.code === "Space" || e.key === " " || e.key === "Spacebar";
      if (!space || !viewShown()) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (inTextField(e.target) || inTextField(document.activeElement)) return;
      if (dialogOpen()) return;
      e.preventDefault();
    }, true);
  }

  function open() {
    if (window.VBV && VBV.showView) VBV.showView("free");
    ensureData();
    var input = $("freeName");
    if (input && window.matchMedia && matchMedia("(pointer: fine)").matches) input.focus();
  }

  function bind() {
    var tab = $("tab-free");
    if (!tab) return;
    tab.addEventListener("click", open);
    $("freeRecBtn").addEventListener("click", function () {
      onRecStop().catch(function (e) { setStatus((e && e.message) || String(e), "err"); });
    });
    $("freeSendBtn").addEventListener("click", onSend);
    var input = $("freeName");
    input.addEventListener("input", function () { ensureData(); });
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); input.blur(); }
    });
    $("freeList").addEventListener("click", function (e) {
      var b = e.target.closest && e.target.closest(".free-listen");
      if (!b) return;
      listen(b.closest(".free-row"), b);
    });
    $("freePlayBtn").addEventListener("click", function () { if (playing) pause(); else play(); });
    $("freePrev").addEventListener("click", stepBack);
    $("freeNext").addEventListener("click", stepForward);
    var ws = $("freeWpm");
    ws.min = C.wpmMin; ws.max = C.wpmMax; ws.value = wpm;
    ws.addEventListener("input", function () { setWpm(+ws.value); });
    var vp = $("freePause");
    vp.value = versePause.toFixed(1);
    vp.addEventListener("change", function () {
      var v = parseFloat(vp.value);
      if (!isFinite(v)) v = C.versePauseDefault;
      versePause = Math.max(C.versePauseMin, Math.min(C.versePauseMax, v));
      vp.value = versePause.toFixed(1);
    });
    $("freeWpmOut").textContent = wpm + " wpm";
    $("freeUnderlineToggle").addEventListener("click", function () { setUnderline(!underlineOn); });
    updateUnderlineToggle();
    window.addEventListener("resize", function () { if (chapter) { measure(); draw(); } });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { if (chapter) { measure(); draw(); } });
    bindKeys();
    updateButtons();
    window.FreeRecorder = {
      cleanName: cleanName,
      parseRef: parseRef,
      busy: function () { return recording || micBusy; },
      held: function () { return held ? held.name : null; },
      session: function () { return session.map(function (r) { return { name: r.name, state: r.state, note: r.note }; }); },
      prompter: function () {
        var s = chapter ? slots() : [];
        var i = 0; while (i < s.length - 1 && clock >= s[i].end) i++;
        var bar = $("freeUnderline");
        return { chapter: chapter ? chapter.name + " " + chapter.ch : null, verse: vi + 1, count: chapter ? chapter.verses.length : 0,
          playing: playing, clock: clock, word: i + 1, words: s.length, speechEnd: chapter ? verseSpeechEnd() : 0,
          wpm: wpm, versePause: versePause, underlineOn: underlineOn, barOpacity: bar ? +bar.style.opacity : 0, timing: timing ? timing[vi] : null };
      }
    };
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();
})();
