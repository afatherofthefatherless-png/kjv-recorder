/* Free Recorder verse-card prompter: timing and underline motion.
   Pacing and underline constants follow VideoBot's Follow the Word read-along specs
   (/workspace/read-along-videos/build_read_along.py and render_underline.py).
   Everything tunable lives in CONFIG so it can be changed in one place. */
(function () {
  "use strict";

  var CONFIG = {
    // pacing (calibrated to Robin's voice)
    wpmDefault: 150,
    wpmMin: 110,
    wpmMax: 190,
    wordBase: 0.1447,        // dur = max(wordMinRaw, wordBase + wordPerLetter * letters)
    wordPerLetter: 0.0460,
    wordMinRaw: 0.20,
    wordMinScaled: 0.19,     // clamp after chapter WPM scaling
    pauseComma: 0.36,
    pauseSemiColon: 0.48,
    pauseStop: 0.60,         // . ? !
    minRest: 0.18,           // shortest visible rest of the bar under a word
    // underline look
    color: "#ffe81f",
    thickness: 5,            // px
    gapBelowDescender: 3,    // px below the line's deepest descender
    // underline motion
    settle: 0.60,            // s after the verse appears before word 1 shows
    fadeIn: 0.10,
    glide: 0.16,             // same-line word-to-word
    glideMin: 0.05,
    lineChange: 0.14,        // fade out / fade in on a wrapped line change
    versePauseDefault: 2.0,  // s after the last word before the next verse
    versePauseMin: 0,
    versePauseMax: 10
  };

  function smoothstep(t) { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); }

  function rawWord(token, isLast) {
    var letters = String(token).replace(/[^A-Za-z]/g, "").length;
    var dur = Math.max(CONFIG.wordMinRaw, CONFIG.wordBase + CONFIG.wordPerLetter * letters);
    var pause = 0;
    if (!isLast) {
      if (/,$/.test(token)) pause = CONFIG.pauseComma;
      else if (/[;:]$/.test(token)) pause = CONFIG.pauseSemiColon;
      else if (/[.?!]$/.test(token)) pause = CONFIG.pauseStop;
    }
    return { dur: dur, pause: pause };
  }

  // verses: array of arrays of tokens. Returns verses of {dur, pause} scaled so the chapter's
  // speech time equals total words / wpm * 60.
  function chapterTiming(verses, wpm) {
    var raw = verses.map(function (toks) {
      return toks.map(function (t, i) { return rawWord(t, i === toks.length - 1); });
    });
    var words = 0, rawTotal = 0;
    raw.forEach(function (v) { v.forEach(function (w) { words++; rawTotal += w.dur + w.pause; }); });
    var scale = rawTotal > 0 ? ((words / wpm) * 60) / rawTotal : 1;
    return raw.map(function (v) {
      return v.map(function (w) {
        return { dur: Math.max(CONFIG.wordMinScaled, w.dur * scale), pause: w.pause * scale };
      });
    });
  }

  window.FreePrompterTiming = { CONFIG: CONFIG, smoothstep: smoothstep, rawWord: rawWord, chapterTiming: chapterTiming };
})();
