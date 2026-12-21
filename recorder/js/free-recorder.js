/* Free Recorder: record anything under a typed file name.
   Same microphone pipeline as the verse recorder (KJVCapture: worklet, normalize, 48 kHz mono 16-bit WAV)
   and the same Drive save queue into 00 Inbox, through VBV.storage.savePassage(file, wav), the existing
   named-file save that is marked as "not a verse": it never reports a saved verse, so no verse or chapter
   progress is written locally or online. No word check, no Checks entry. Session list lives in memory only. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var recording = false;
  var micBusy = false;
  var capture = null;
  var lockedName = "";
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
  // Returns the exact .wav name that will be saved, or "" when nothing usable was typed.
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
  function updatePreview() {
    var input = $("freeName");
    var out = $("freePreview");
    if (!input || !out) return;
    var name = cleanName(input.value);
    var typed = input.value.replace(/\s+/g, " ").trim();
    if (!name) {
      out.textContent = typed ? "That name has no letters or numbers that can be used in a file name." : "Type a file name above.";
      return;
    }
    var changed = typed !== name && typed !== name.replace(/\.wav$/i, "");
    out.textContent = "Will be saved as: " + name + (changed ? " (characters that cannot be in a file name are left out)" : "");
  }
  function updateButton() {
    var b = $("freeRecBtn");
    if (!b) return;
    b.textContent = recording ? "Stop" : "Record";
    b.setAttribute("aria-pressed", recording ? "true" : "false");
    b.classList.toggle("is-stop", recording);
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
    wrap.hidden = session.length === 0;
    session.forEach(function (row, i) {
      var li = document.createElement("li");
      li.className = "free-row is-" + row.state;
      li.dataset.i = String(i);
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
  function listen(i, btn) {
    var row = session[i];
    if (!row || !row.url) return;
    if (listenBtn === btn) { stopListen(); return; }
    stopListen();
    listenAudio = new Audio(row.url);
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
      if (!recording) setStatus(row.note, "err");
      return;
    }
    // Signed out: the shared Drive queue keeps the file and uploads it after sign-in, but its promise never settles,
    // so say so straight away instead of leaving "Saving…" on screen.
    if (window.VBVDrive && (!VBVDrive.tokenOk() || !VBVDrive.inboxGranted())) {
      row.state = "waiting"; row.note = "Waiting for Google Drive sign-in";
      renderSession();
      if (!recording && !micBusy) setStatus(row.name + " is waiting: not signed in to Google Drive. Sign in and it will upload.", "err");
    }
    st.savePassage(row.name, wav).then(function () {
      row.state = "saved"; row.note = "Saved to Drive";
      renderSession();
      if (!recording && !micBusy && !/^Recording/.test($("freeStatus").textContent)) setStatus("Saved " + row.name, "ok");
    }, function (e) {
      row.state = "failed"; row.note = "Not saved: " + saveError(e);
      renderSession();
      if (!recording && !micBusy) setStatus(row.name + " — " + row.note, "err");
    });
  }

  /* ---------- Record / Stop ---------- */
  async function onRecordStop() {
    if (micBusy) return;
    if (recording) {
      micBusy = true;
      recording = false;
      updateButton();
      setStatus("Saving…", "busy");
      var result;
      try { result = await capture.stop(); }
      catch (e) {
        capture = null;
        micBusy = false;
        updateButton();
        setStatus((e && e.message) || "Recording failed.", "err");
        return;
      }
      capture = null;
      var name = lockedName;
      var row = { name: name, url: URL.createObjectURL(new Blob([result.wav], { type: "audio/wav" })), state: "saving", note: "Saving to Drive…" };
      session.unshift(row);
      renderSession();
      window.__freeLastWav = result.wav; // test hook: the WAV handed to Drive
      saveFree(row, result.wav);
      micBusy = false;
      updateButton();
      var input = $("freeName");
      if (input) { input.value = ""; updatePreview(); }
      if (row.state === "saving") setStatus("Saving " + name + "… Type the next file name.", "busy");
      else if (row.state === "waiting") setStatus(name + " is waiting: not signed in to Google Drive. Sign in and it will upload. Type the next file name.", "err");
      return;
    }

    var input = $("freeName");
    var name = cleanName(input ? input.value : "");
    if (!name) {
      setStatus("Type a file name first, then tap Record.", "warn");
      if (input) input.focus();
      return;
    }
    if (verseRecorderBusy()) { setStatus("The verse recorder is still recording.", "warn"); return; }
    stopListen();
    lockedName = name;
    micBusy = true;
    updateButton();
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
      updateButton();
      return;
    }
    recording = true;
    micBusy = false;
    updateButton();
    setStatus("Recording " + name + "…", "rec");
  }

  /* ---------- keyboard: Space = Record / Stop, unless typing in the file name box ---------- */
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
      var space = e.code === "Space" || e.key === " " || e.key === "Spacebar";
      if (!space || !viewShown()) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (inTextField(e.target) || inTextField(document.activeElement)) return; // a normal space in the file name box
      if (dialogOpen()) return;
      e.preventDefault();
      if (e.repeat) return;
      onRecordStop().catch(function (err) { setStatus((err && err.message) || String(err), "err"); });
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
    updatePreview();
    var input = $("freeName");
    // On a computer, put the cursor in the box straight away; on touch screens leave the keyboard closed until he taps the box.
    if (input && window.matchMedia && matchMedia("(pointer: fine)").matches) input.focus();
  }

  function bind() {
    var tab = $("tab-free");
    if (!tab) return;
    tab.addEventListener("click", function () {
      var b = $("recBtn");
      if (b && b.disabled) return;
      open();
    });
    $("freeRecBtn").addEventListener("click", function () {
      onRecordStop().catch(function (e) { setStatus((e && e.message) || String(e), "err"); });
    });
    var input = $("freeName");
    input.addEventListener("input", updatePreview);
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); input.blur(); }
    });
    $("freeList").addEventListener("click", function (e) {
      var b = e.target.closest && e.target.closest(".free-listen");
      if (!b) return;
      var li = b.closest(".free-row");
      listen(+li.dataset.i, b);
    });
    bindKeys();
    updatePreview();
    window.FreeRecorder = {
      cleanName: cleanName,
      busy: function () { return recording || micBusy; },
      session: function () { return session.map(function (r) { return { name: r.name, state: r.state, note: r.note }; }); }
    };
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();
})();
