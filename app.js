/* Teleprompter – Kamera, Sprechtempo-Steuerung, Sprachbefehle.
   Keine Abhängigkeiten, läuft als installierbare Web-App (PWA). */
'use strict';

const APP_VERSION = '16'; // bei jeder Änderung erhöhen (auch CACHE in sw.js)

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

/* ------------------------------------------------------------------ */
/* Einstellungen                                                       */
/* ------------------------------------------------------------------ */
const DEFAULTS = {
  fontSize: 44, lineWidth: 80, countdown: 3, mode: 'voice', wpm: 130,
  readPos: 33, dim: 55, camera: 'user', voiceCmd: true, mirror: false, textX: 50,
  lineWidthP: 80, textXP: 50, // eigene Werte fürs Handy im Hochformat
};
const isWide = () => window.innerWidth >= 760 || window.innerWidth > window.innerHeight; // Laptop oder Handy quer
/* Textbreite/-position werden für Hoch- und Querformat getrennt gemerkt */
const keyFor = k => (k === 'lineWidth' || k === 'textX') && !isWide() ? k + 'P' : k;
const SAMPLE = `Hallo und herzlich willkommen!

Das ist dein neuer Teleprompter. Füge hier einfach dein eigenes Skript ein. Der Text läuft automatisch mit, während du sprichst.

Sprichst du schneller, läuft auch der Text schneller. Machst du eine Pause, wartet der Text auf dich.

Mit dem Sprachbefehl „Aufnahme starten“ beginnt der Countdown, und mit „Aufnahme beenden“ stoppst du die Aufnahme wieder.

Viel Erfolg beim Dreh!`;

if (window.innerWidth < 600) DEFAULTS.fontSize = 34; // kleinere Startschrift auf dem Handy
let settings = { ...DEFAULTS, ...safeJSON(localStorage.getItem('tp.settings')) };
let scriptText = localStorage.getItem('tp.script') ?? SAMPLE;

function safeJSON(s) { try { return JSON.parse(s) || {}; } catch { return {}; } }
function saveSettings() { localStorage.setItem('tp.settings', JSON.stringify(settings)); }

const FORMAT = {
  fontSize: v => `${v} px`, lineWidth: v => `${v} %`, wpm: v => `${v} Wörter/Min.`,
  readPos: v => `${Math.round(v)} %`, dim: v => `${v} %`,
  textX: v => v <= 2 ? 'ganz links' : v >= 98 ? 'ganz rechts' : v === 50 ? 'Mitte' : v < 50 ? `${50 - v} % links` : `${v - 50} % rechts`,
};

/* Höhe der Leselinie in px: bei 0 % sitzt die aktuelle Zeile ganz oben am Rand,
   ohne angeschnitten zu werden */
function readLineY(h, fontPx) {
  return Math.max(h * settings.readPos / 100, fontPx * 1.35 * 0.55);
}

/* Textspalte: Breite + waagerechte Lage (0 = ganz links, 100 = ganz rechts) */
function placeColumn(el) {
  const w = settings[keyFor('lineWidth')];
  el.style.width = w + '%';
  el.style.maxWidth = '';
  el.style.marginLeft = ((100 - w) * settings[keyFor('textX')] / 100) + '%';
}

function setSetting(key, value) {
  settings[key] = value;
  saveSettings();
  syncSettingsUI();
  applySettings(key);
}

function syncSettingsUI() {
  $$('[data-setting]').forEach(el => {
    const k = el.dataset.setting;
    if (el.classList.contains('seg')) {
      $$('button', el).forEach(b => b.classList.toggle('on', String(settings[keyFor(k)]) === b.dataset.value));
    } else if (el.type === 'checkbox') {
      el.checked = !!settings[keyFor(k)];
    } else if (document.activeElement !== el) {
      el.value = settings[keyFor(k)];
    }
  });
  $$('[data-out]').forEach(o => { const k = o.dataset.out; o.textContent = FORMAT[k] ? FORMAT[k](settings[keyFor(k)]) : settings[keyFor(k)]; });
  updatePreview();
  $('#modeHint').textContent = {
    voice: 'Die Spracherkennung hört mit und hält genau das Wort an der Leselinie, das du gerade sprichst. Pausierst du, hält der Text an.',
    tempo: 'Misst über das Mikrofon dein Sprechtempo und läuft nur, während du sprichst. Hört die Spracherkennung mit, wartet der Text, sobald er dir voraus ist. Funktioniert auch ohne Internet.',
    manual: 'Text läuft mit dem eingestellten Grundtempo. Leertaste/Pause-Knopf hält an.',
  }[settings.mode];
}

function bindSettings() {
  $$('[data-setting]').forEach(el => {
    const k = el.dataset.setting;
    if (el.classList.contains('seg')) {
      el.addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b) return;
        const v = b.dataset.value;
        setSetting(keyFor(k), isNaN(+v) ? v : +v);
      });
    } else if (el.type === 'checkbox') {
      el.addEventListener('change', () => setSetting(keyFor(k), el.checked));
    } else {
      el.addEventListener('input', () => setSetting(keyFor(k), +el.value));
    }
  });
}

/* ------------------------------------------------------------------ */
/* Editor                                                              */
/* ------------------------------------------------------------------ */
const scriptEl = $('#script');
scriptEl.value = scriptText;
function updateWordCount() {
  const n = (scriptEl.value.match(/\S+/g) || []).length;
  const min = n / settings.wpm;
  $('#wordCount').textContent = `${n} Wörter · ca. ${Math.floor(min)}:${String(Math.round((min % 1) * 60)).padStart(2, '0')} Min.`;
}
function scriptChanged() {
  scriptText = scriptEl.value;
  localStorage.setItem('tp.script', scriptText);
  $('#btnClear').disabled = !scriptText;
  updateWordCount(); updatePreview();
}
$('#btnClear').disabled = !scriptText;

/* Einfügen / Löschen mit einem Tipp. Das Feld bekommt dabei bewusst keinen Fokus,
   damit am Handy nicht die Tastatur aufspringt. */
let undoText = null;      // Stand vor dem letzten Tipp auf Einfügen/Löschen
let cursorSet = false;    // hat der Nutzer schon selbst eine Stelle im Text angetippt?
function setUndo(text) { undoText = text; $('#btnUndo').classList.toggle('hidden', text === null); }
scriptEl.addEventListener('focus', () => { cursorSet = true; });
scriptEl.addEventListener('input', () => { setUndo(null); scriptChanged(); });

$('#btnPaste').addEventListener('click', async () => {
  let clip;
  try { clip = await navigator.clipboard.readText(); }
  catch { toast('Kein Zugriff auf die Zwischenablage. Bitte das Einfügen erlauben oder lange ins Textfeld tippen.', 5000); return; }
  if (!clip) { toast('In der Zwischenablage ist kein Text.'); return; }
  const before = scriptEl.value;
  if (before === SAMPLE || !before.trim()) scriptEl.value = clip; // Beispieltext ersetzen
  else if (cursorSet) scriptEl.setRangeText(clip, scriptEl.selectionStart, scriptEl.selectionEnd, 'end');
  else scriptEl.value = before.trimEnd() + '\n\n' + clip;        // sonst hinten anhängen
  setUndo(before);
  scriptChanged();
});
$('#btnClear').addEventListener('click', () => {
  const before = scriptEl.value;
  scriptEl.value = '';
  setUndo(before);
  scriptChanged();
});
$('#btnUndo').addEventListener('click', () => {
  scriptEl.value = undoText;
  setUndo(null);
  scriptChanged();
});

/* Live-Vorschau: zeigt Schriftgröße und Zeilenbreite sofort */
function updatePreview() {
  const el = $('#previewText'); if (!el) return;
  const words = scriptEl.value.trim().split(/\s+/).slice(0, 80).join(' ');
  if (el.textContent !== words) el.textContent = words;
  // Verkleinertes Abbild des Prompter-Bildschirms: gleiche Zeilenumbrüche wie im echten Prompter
  const box = $('#preview');
  box.style.aspectRatio = `${window.innerWidth} / ${window.innerHeight}`;
  const scale = box.clientWidth / window.innerWidth || 0.4;
  const fs = settings.fontSize * scale;
  el.style.fontSize = fs + 'px';
  el.style.padding = `0 ${18 * scale}px`;
  placeColumn(el);
  el.style.transform = settings.mirror ? 'scaleX(-1)' : '';
  const lineY = readLineY(box.clientHeight, fs);
  el.style.paddingTop = Math.max(0, lineY - fs * 1.35 / 2) + 'px';
  $('#previewLine').style.top = lineY + 'px';
}

/* ------------------------------------------------------------------ */
/* Text-Rendering & Positionen                                         */
/* ------------------------------------------------------------------ */
const textEl = $('#text');
const viewport = $('#viewport');
let wordEls = [];      // <span> pro Wort
let wordNorm = [];     // normalisierte Wörter
let wordY = [];        // y-Position (px) jedes Wortes, innerhalb der Zeile interpoliert
let comp = [];         // Indizes der "sprechbaren" Wörter (nicht leer nach Normalisierung)
let compOf = [];       // Wort-Index -> Index in comp (nächstes sprechbares)
let lineH = 60;
let syllablesPerWord = 2;
let stops = [];        // Wort-Indizes der Stopp-Marken („Markus Beispiel“)

/* Stopp-Phrase: Steht „Markus Beispiel“ im Skript, hält der Text dort an.
   Weiter geht es, wenn du „Markus Beispiel Ende“ sagst (oder ❚❚ tippst). */
const STOP_LABEL = 'Markus Beispiel';
const STOP_WORDS = ['markus', 'beispiel'];
const RESUME_RE = /(mar[ck]us\s*)?beispiel\s*(ist\s*)?(zu\s*)?(ende|beendet|fertig)/;

function normalize(w) {
  return w.toLowerCase().replace(/ß/g, 'ss').replace(/[^\p{L}\p{N}]/gu, '');
}

function renderScript() {
  textEl.innerHTML = '';
  wordEls = []; wordNorm = [];
  const paras = scriptText.split(/\n+/).map(p => p.trim()).filter(Boolean);
  stops = [];
  for (const p of paras) {
    const pe = document.createElement('p');
    const ws = p.split(/\s+/);
    for (let k = 0; k < ws.length; k++) {
      const s = document.createElement('span');
      const n0 = normalize(ws[k]), n1 = normalize(ws[k + 1] || ''), n2 = normalize(ws[k + 2] || '');
      const pair = n0 === STOP_WORDS[0] && n1 === STOP_WORDS[1] && n2 !== 'ende';
      const joined = n0 === STOP_WORDS.join('') && n1 !== 'ende';
      if (pair || joined) {
        // Stopp-Marke: ein eigenes, nicht gesprochenes Element
        s.className = 'w stop'; s.textContent = '⏸ ' + STOP_LABEL;
        stops.push(wordEls.length);
        pe.append(s, ' ');
        wordEls.push(s); wordNorm.push('');
        if (pair) k++;
        continue;
      }
      s.className = 'w'; s.textContent = ws[k];
      pe.append(s, ' ');
      wordEls.push(s); wordNorm.push(n0);
    }
    textEl.append(pe);
  }
  comp = []; compOf = new Array(wordNorm.length);
  wordNorm.forEach((n, i) => { if (n) comp.push(i); });
  let c = comp.length;
  for (let i = wordNorm.length - 1; i >= 0; i--) { if (wordNorm[i]) c--; compOf[i] = c; }
  const syl = (scriptText.toLowerCase().match(/[aeiouyäöü]+/g) || []).length;
  syllablesPerWord = comp.length ? Math.max(1.2, Math.min(3.5, syl / comp.length)) : 2;
  applyTextStyle();
}

function applyTextStyle() {
  textEl.style.fontSize = settings.fontSize + 'px';
  placeColumn(textEl);
  textEl.classList.toggle('mirror', settings.mirror);
  $('#dim').style.opacity = settings.dim / 100;
  placeReadLine();
  measure();
}

function placeReadLine() {
  const h = viewport.clientHeight || window.innerHeight;
  const readY = readLineY(h, settings.fontSize);
  $('#readLine').style.top = readY + 'px';
  // obere Ausblendung endet immer über der aktuellen Zeile
  const fade = Math.max(0, Math.min(h * 0.14, readY - settings.fontSize * 1.35 * 0.7));
  viewport.style.setProperty('--fadeTop', fade + 'px');
  $('#prompter').classList.toggle('line-top', readY < 90);
}

function measure() {
  if (!wordEls.length) { wordY = []; return; }
  lineH = settings.fontSize * 1.35;
  // Wörter nach Zeilen gruppieren (gleicher offsetTop)
  const tops = wordEls.map(e => e.offsetTop);
  wordY = new Array(wordEls.length);
  let start = 0;
  for (let i = 1; i <= wordEls.length; i++) {
    if (i === wordEls.length || Math.abs(tops[i] - tops[start]) > 2) {
      const k = i - start;
      for (let j = start; j < i; j++) wordY[j] = tops[start] + lineH * ((j - start) / k);
      start = i;
    }
  }
}

function yAt(f) {
  if (!wordY.length) return 0;
  const n = wordY.length;
  if (f <= 0) return wordY[0];
  if (f >= n - 1) return wordY[n - 1];
  const i = Math.floor(f), t = f - i;
  return wordY[i] + (wordY[i + 1] - wordY[i]) * t;
}
function idxAtY(y) {
  const n = wordY.length; if (!n) return 0;
  if (y <= wordY[0]) return 0;
  if (y >= wordY[n - 1]) return n - 1;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (wordY[m] <= y) lo = m; else hi = m; }
  const span = wordY[hi] - wordY[lo];
  return lo + (span > 0 ? (y - wordY[lo]) / span : 0);
}

/* ------------------------------------------------------------------ */
/* Scroll-Engine                                                       */
/* ------------------------------------------------------------------ */
const eng = {
  pos: 0,           // aktuelle (geglättete) Wortposition an der Leselinie
  running: false,   // Text läuft (während Aufnahme)
  paused: false,
  // Stimme folgen
  spoken: 0,        // Wort-Index des nächsten zu sprechenden Wortes
  predicted: 0,
  lastAdvance: 0,
  wps: 2.2,         // geschätzte Wörter pro Sekunde
  history: [],      // [{t, idx}]
  // Sprechtempo
  tempoWps: 0,      // gemessenes Tempo während des Sprechens (Wörter/s)
  matches: 0,       // wie oft die Spracherkennung die Stelle im Skript gefunden hat
  matchTalk: 0,     // Sprechzeit-Uhr beim letzten Treffer
  heardTalk: -99,   // Sprechzeit-Uhr beim letzten Ergebnis der Erkennung (auch ohne Treffer)
  dragging: false,
  // Stopp-Marken
  holding: -1,      // Index der Marke, an der gerade gewartet wird (-1 = keine)
  passed: new Set(),// bereits erledigte Marken
};

function nextStop() {
  for (const s of stops) if (!eng.passed.has(s)) return s;
  return Infinity;
}
/* Nach manuellem Verschieben: Marken vor der Position gelten als erledigt,
   Marken dahinter sind wieder aktiv. */
function syncStops() {
  eng.holding = -1;
  eng.passed = new Set(stops.filter(s => s < eng.pos - 0.5));
  updateChips();
}
function startHold(s) {
  eng.holding = s;
  wordEls[s]?.classList.add('holding');
  updateChips();
}
function resumeFromStop() {
  const s = eng.holding; if (s < 0) return;
  wordEls[s]?.classList.remove('holding');
  eng.passed.add(s); eng.holding = -1;
  eng.spoken = Math.min(s + 1, wordEls.length - 1); eng.predicted = eng.spoken;
  eng.lastAdvance = performance.now(); eng.history = []; eng.matchTalk = audio.talk;
  speech.flush(); // erzählte Geschichte nicht mit dem Skript abgleichen
  updateChips();
}

function effectiveMode() {
  if (settings.mode === 'voice' && !speech.usable) return 'tempo';
  return settings.mode;
}

/* Sprechtempo: um wie viele Wörter rückt der Text in diesem Bild vor?
   Grundlage ist das gemessene Tempo, und zwar nur, solange wirklich gesprochen wird. Hört die
   Spracherkennung mit, gibt sie die Stelle im Skript vor: Der Text holt sanft auf, wartet, wenn er
   voraus ist, und läuft nie mehr als MAX_LEAD Wörter am zuletzt erkannten Wort vorbei. */
const MAX_LEAD = 5;
function tempoStep(now, dt) {
  const v = audio.talking(now) ? eng.tempoWps : 0;
  // Ohne Treffer oder wenn die Erkennung beim Sprechen verstummt ist: nur nach Mikrofon
  if (eng.matches < 2 || audio.talk - eng.heardTalk > 4) return v * dt;
  // Erkennung hängt etwas nach: seitdem Gesprochenes dazurechnen
  const est = eng.spoken + Math.min(MAX_LEAD - 1, (audio.talk - eng.matchTalk) * eng.tempoWps);
  const err = est - eng.pos;
  const speed = Math.max(0, Math.min(eng.tempoWps * 1.8, v + err * 0.9));
  return Math.max(0, Math.min(speed * dt, eng.spoken + MAX_LEAD - eng.pos));
}

let lastFrame = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  audio.tick(now);

  const mode = effectiveMode();
  const active = eng.running && !eng.paused && !eng.dragging;
  const end = wordEls.length - 1;

  if (active && mode === 'manual') {
    eng.pos = Math.min(end, eng.pos + (settings.wpm / 60) * dt);
  } else if (active && mode === 'tempo') {
    eng.pos = Math.min(end, eng.pos + tempoStep(now, dt));
  } else if (active && mode === 'voice') {
    const sinceAdv = (now - eng.lastAdvance) / 1000;
    const talking = audio.voicedRecently(now, 350);
    // zwischen zwei erkannten Wörtern flüssig weiterlaufen (Vorhersage), max. 3 Wörter voraus
    if (talking && sinceAdv < 2.5) {
      eng.predicted = Math.min(eng.spoken + 3, eng.predicted + eng.wps * dt);
    }
    eng.predicted = Math.max(eng.predicted, eng.spoken);
    const k = 1 - Math.exp(-dt * 4.5);
    eng.pos += (Math.min(end, eng.predicted) - eng.pos) * k;
  }

  // Stopp-Marke: Text bleibt an der Marke stehen, bis es weitergehen soll
  if (eng.running && !eng.dragging) {
    const ns = nextStop();
    if (ns !== Infinity) {
      if (eng.pos > ns) eng.pos = ns;
      if (eng.spoken > ns) eng.spoken = ns;
      if (eng.predicted > ns) eng.predicted = ns;
      if (eng.holding < 0 && eng.pos >= ns - 0.08) startHold(ns);
    }
  }

  render();
  requestAnimationFrame(frame);
}

let lastHighlight = -1;
function render() {
  if (!$('#prompter').classList.contains('active')) return;
  const readY = readLineY(viewport.clientHeight, settings.fontSize);
  const y = yAt(eng.pos);
  const ty = readY - y - lineH / 2;
  textEl.style.transform = `translateY(${ty}px)` + (settings.mirror ? ' scaleX(-1)' : '');

  const cur = Math.floor(eng.pos + 0.001);
  if (cur !== lastHighlight) highlight(cur);
}
function highlight(cur) {
  const showDone = effectiveMode() === 'voice' && eng.running;
  for (let i = 0; i < wordEls.length; i++) {
    const e = wordEls[i];
    const done = showDone && i < cur;
    if (e.classList.contains('done') !== done) e.classList.toggle('done', done);
    const next = showDone && i === cur;
    if (e.classList.contains('next') !== next) e.classList.toggle('next', next);
  }
  lastHighlight = cur;
}

function resetPosition() {
  eng.pos = 0; eng.spoken = 0; eng.predicted = 0; eng.history = []; eng.lastAdvance = 0;
  eng.wps = settings.wpm / 60; audio.resetPace();
  eng.holding = -1; eng.passed = new Set();
  wordEls.forEach(e => e.classList.remove('holding'));
  lastHighlight = -1;
}

/* Manuelles Verschieben per Wischen / Maus */
/* Fingerbedienung im Prompter:
   - hoch/runter wischen  -> Text scrollen
   - seitlich ziehen      -> Textspalte nach links/rechts verschieben
   - zwei Finger auf/zu   -> Text größer/kleiner (Schrift und Spalte zusammen)
   - gestrichelte Linie   -> anfassen (auf ganzer Breite) und hoch/runter ziehen: Leselinie verschieben */
const READ_MAX = 75; // tiefste Lage der Leselinie in % (wie die Regler in index.html)
(function bindDrag() {
  const pts = new Map();          // aktive Finger: id -> {x, y}
  let axis = null;                // null (noch offen) | 'y' | 'x' | 'pinch' | 'line'
  let onLine = false, lineGrab = 0; // Finger liegt auf der Leselinie; Abstand Finger -> Linie
  let startX = 0, startY = 0, lastY = 0, startLeft = 0, pinchDist = 0, pinchWidth = 0, pinchFont = 0, hinted = false;

  const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  const colPx = () => viewport.clientWidth * settings[keyFor('lineWidth')] / 100;
  const freePx = () => viewport.clientWidth - colPx();

  const lineY = () => readLineY(viewport.clientHeight, settings.fontSize);
  /* Liegt der Punkt auf der Leselinie? Mit Finger großzügiger als mit Maus. Ganz oben am Rand
     (Kamera-Aussparung, Statusleiste) reicht die Greiffläche weiter nach unten. */
  const hitsLine = e => {
    const y = lineY(), tol = e.pointerType === 'mouse' ? 10 : 26;
    const bottom = e.pointerType !== 'mouse' && y < 60 ? Math.max(y + tol, 100) : y + tol;
    return e.clientY >= y - tol && e.clientY <= bottom;
  };
  const markLine = on => $('#readLine').classList.toggle('grab', on);

  viewport.addEventListener('pointerdown', e => {
    if ($('#panel') && !$('#panel').classList.contains('hidden')) { togglePanel(false); return; }
    try { viewport.setPointerCapture(e.pointerId); } catch {}
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) {
      axis = null; startX = e.clientX; startY = lastY = e.clientY;
      onLine = hitsLine(e); markLine(onLine);
      eng.dragging = !onLine; // beim Verschieben der Linie läuft der Text weiter
    } else if (pts.size === 2) {
      if (axis === 'line') { pts.delete(e.pointerId); return; } // Linie wird gerade gezogen: zweiten Finger ignorieren
      onLine = false; markLine(false); eng.dragging = true;
      axis = 'pinch'; pinchDist = dist(); pinchWidth = settings[keyFor('lineWidth')]; pinchFont = settings.fontSize;
      textEl.classList.add('moving');
    }
  });

  viewport.addEventListener('pointermove', e => {
    const p = pts.get(e.pointerId);
    if (!p) { if (e.pointerType === 'mouse') viewport.style.cursor = hitsLine(e) ? 'ns-resize' : ''; return; }
    p.x = e.clientX; p.y = e.clientY;

    if (axis === 'pinch') {
      if (pts.size < 2 || pinchDist < 10) return;
      const f = dist() / pinchDist;
      const fs = Math.round(Math.max(18, Math.min(120, pinchFont * f)));
      const w = Math.round(Math.max(20, Math.min(100, pinchWidth * f)));
      if (fs === settings.fontSize) return;
      settings[keyFor('lineWidth')] = w;
      setSetting('fontSize', fs);
      return;
    }
    if (pts.size !== 1) return;

    if (!axis) {
      const dx = e.clientX - startX, dy = e.clientY - startY;
      if (Math.hypot(dx, dy) < 10) return;
      axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : onLine ? 'line' : 'y';
      if (axis === 'line') lineGrab = lineY() - e.clientY;
      else if (onLine) { onLine = false; markLine(false); eng.dragging = true; }
      if (axis === 'x') {
        startLeft = freePx() * settings[keyFor('textX')] / 100;
        textEl.classList.add('moving');
        if (settings[keyFor('lineWidth')] >= 100 && !hinted) {
          hinted = true;
          toast('Text ist volle Breite – erst mit zwei Fingern zusammenziehen, dann seitlich schieben.', 4000);
        }
      }
    }
    if (axis === 'line') {
      const pct = (e.clientY + lineGrab) / viewport.clientHeight * 100;
      settings.readPos = Math.round(Math.max(0, Math.min(READ_MAX, pct)) * 10) / 10;
      placeReadLine();
    } else if (axis === 'y') {
      const dy = e.clientY - lastY; lastY = e.clientY;
      eng.pos = Math.max(0, idxAtY(yAt(eng.pos) - dy));
    } else if (axis === 'x') {
      const free = freePx(); if (free < 1) return;
      const dx = (e.clientX - startX) * (settings.mirror ? -1 : 1);
      const x = Math.round(Math.max(0, Math.min(100, (startLeft + dx) / free * 100)));
      if (x !== settings[keyFor('textX')]) setSetting(keyFor('textX'), x);
    }
  });

  const up = e => {
    if (!pts.delete(e.pointerId)) return;
    if (axis === 'pinch' && pts.size === 1) { axis = 'done'; return; } // zweiter Finger noch drauf: nichts mehr tun
    if (pts.size) return;
    textEl.classList.remove('moving');
    markLine(false);
    if (onLine) { // nur die Linie angefasst: Stelle im Text bleibt, wie sie ist
      if (axis === 'line') setSetting('readPos', settings.readPos);
      onLine = false; axis = null; eng.dragging = false;
      return;
    }
    const wasY = axis === 'y';
    eng.dragging = false; axis = null;
    eng.spoken = Math.round(eng.pos); eng.predicted = eng.pos; eng.history = []; eng.matchTalk = audio.talk;
    if (wasY) { wordEls.forEach(e => e.classList.remove('holding')); syncStops(); }
  };
  viewport.addEventListener('pointerup', up);
  viewport.addEventListener('pointercancel', up);
  viewport.addEventListener('wheel', e => {
    e.preventDefault();
    eng.pos = Math.max(0, idxAtY(yAt(eng.pos) + e.deltaY * 0.6));
    eng.spoken = Math.round(eng.pos); eng.predicted = eng.pos;
    wordEls.forEach(el => el.classList.remove('holding')); syncStops();
  }, { passive: false });
})();

/* ------------------------------------------------------------------ */
/* Audio-Analyse: Lautstärke, Sprachaktivität, Silbenrate              */
/* ------------------------------------------------------------------ */
const PACE_WINDOW = 6;   // Sekunden Sprechzeit, über die das Tempo gemittelt wird
const SYLL_CAL = 1.14;   // Silben je erkannter Lautstärke-Spitze (an echten Aufnahmen geeicht)
const audio = {
  ctx: null, src: null, micId: '', analyser: null, buf: null,
  env: 0, floor: 0.004, lastVoiced: -1e6,
  peaks: [], lastPeak: 0, valley: 1, rising: false, peakVal: 0,
  talk: 0,      // Sprechzeit-Uhr in Sekunden: läuft nur, während gesprochen wird
  paceFrom: 0,  // Stand der Uhr, ab dem gemessen wird
  lastTick: 0,
  resetPace() {
    this.peaks = []; this.paceFrom = this.talk; eng.tempoWps = settings.wpm / 60;
    eng.matches = 0; eng.matchTalk = this.talk; eng.heardTalk = -99;
  },
  talking(now) { return now - this.lastVoiced < 220; },
  init(stream, fresh = false) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      // Anderes Mikrofon = oft andere Abtastrate: Mit dem alten AudioContext käme dann nur Stille an
      const t = stream.getAudioTracks()[0], id = t ? t.label + '|' + (t.getSettings?.().deviceId || '') : '';
      this.src?.disconnect(); this.src = null;
      if (this.ctx && (fresh || id !== this.micId)) { this.ctx.close().catch(() => {}); this.ctx = null; }
      this.micId = id;
      if (!this.ctx) this.ctx = new AC();
      this.ctx.resume?.()?.catch?.(() => {});
      const src = this.src = this.ctx.createMediaStreamSource(stream);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.buf = new Float32Array(this.analyser.fftSize);
      src.connect(this.analyser);
    } catch (e) { console.warn('Audio-Analyse nicht möglich', e); }
  },
  voicedRecently(now, ms) { return now - this.lastVoiced < ms; },
  tick(now) {
    if (!this.analyser) return;
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0; for (let i = 0; i < this.buf.length; i++) sum += this.buf[i] * this.buf[i];
    const rms = Math.sqrt(sum / this.buf.length);
    // unabhängig von der Bildrate des Geräts (60 oder 120 Hz)
    const dt = Math.min(0.1, Math.max(0, (now - this.lastTick) / 1000)), fr = dt * 60;
    this.lastTick = now;
    // Hüllkurve & adaptiver Rauschpegel
    this.env += (rms - this.env) * (1 - 0.6 ** fr);
    if (rms < this.floor) this.floor += (rms - this.floor) * (1 - 0.9 ** fr);
    else this.floor = Math.min(0.05, this.floor * 1.0015 ** fr);
    const thr = Math.max(0.008, this.floor * 2.8);
    const voiced = this.env > thr;
    if (voiced) this.lastVoiced = now;
    if (this.talking(now)) this.talk += dt;

    // Silben-Erkennung: Spitzen in der Hüllkurve
    if (this.env > this.peakVal) { this.peakVal = this.env; }
    if (this.rising && this.env < this.peakVal * 0.7 && this.peakVal > thr * 1.3) {
      if (now - this.lastPeak > 110) { this.peaks.push(this.talk); this.lastPeak = now; }
      this.rising = false; this.valley = this.env;
    }
    if (!this.rising) {
      this.valley = Math.min(this.valley, this.env);
      if (this.env > this.valley * 1.35 && this.env > thr) { this.rising = true; this.peakVal = this.env; }
    }
    while (this.peaks.length && this.talk - this.peaks[0] > PACE_WINDOW) this.peaks.shift();

    // Sprechtempo -> Wörter/Sekunde. Gezählt wird pro Sprechzeit, nicht pro Uhrzeit: Sonst gälten
    // nach einer Pause die Silben von vorher als eben gesprochen und der Text raste los.
    const base = settings.wpm / 60, span = Math.min(PACE_WINDOW, this.talk - this.paceFrom);
    const measured = span > 0 ? this.peaks.length / span * SYLL_CAL / syllablesPerWord : base;
    const trust = Math.min(1, span / PACE_WINDOW); // am Anfang zählt das Grundtempo
    const target = Math.max(70 / 60, Math.min(210 / 60, base + (measured - base) * trust));
    if (this.talking(now)) eng.tempoWps += (target - eng.tempoWps) * (1 - Math.exp(-dt * 1.5));

    $('#meter').style.width = Math.min(100, (rms / 0.12) * 100) + '%';
  },
};

/* ------------------------------------------------------------------ */
/* Spracherkennung: Stimme folgen + Sprachbefehle                      */
/* ------------------------------------------------------------------ */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const CMD_START = /auf\s?nahmen?\s*(jetzt\s*|bitte\s*)?(start|gestartet|beginn)/;
const CMD_STOP = /auf\s?nahmen?\s*(jetzt\s*|bitte\s*)?(beende|stop|ende)/;
const speech = {
  rec: null, want: false, usable: !!SR, cmdCooldown: 0,
  failures: 0,      // Fehler in Folge; das nächste Ergebnis setzt zurück
  blocked: false,   // Berechtigung verweigert: nicht weiter versuchen
  busy: false,      // Mikrofon wird gerade neu geöffnet
  timer: 0,
  useTrack: true,   // Chrome/Edge: dasselbe Mikrofon wie die Aufnahme statt des Standard-Mikrofons
  bornAt: 0, heardTalk: 0, deaf: 0, // Überwachung: hört die Erkennung wirklich zu?

  start() {
    if (!SR || this.blocked) return;
    this.want = true;
    if (this.rec || this.busy) return;
    clearTimeout(this.timer); this.timer = 0;
    const r = new SR();
    r.lang = 'de-DE'; r.continuous = true; r.interimResults = true; r.maxAlternatives = 3;
    // Ereignisse einer bereits ersetzten Sitzung ignorieren
    r.onresult = e => { if (this.rec === r) this.onResult(e); };
    r.onerror = e => { if (this.rec === r) this.onError(e.error); };
    r.onend = () => { if (this.rec === r) { this.rec = null; this.schedule(); } };
    this.rec = r; this.bornAt = performance.now(); this.heardTalk = audio.talk;
    // Safari kennt diese Angabe nicht und nimmt immer das aktive System-Mikrofon
    const track = !IS_IOS && this.useTrack ? stream?.getAudioTracks()[0] : null;
    try { track?.readyState === 'live' ? r.start(track) : r.start(); }
    catch (err) { console.warn(err); this.rec = null; this.useTrack = false; this.failures++; this.schedule(); }
  },
  onError(error) {
    console.warn('Spracherkennung:', error);
    if (error === 'no-speech' || error === 'aborted') return; // normal, onend startet neu
    if (error === 'not-allowed' || error === 'service-not-allowed') {
      this.usable = false; this.blocked = true; this.want = false;
      toast('Spracherkennung nicht erlaubt – nutze das Sprechtempo über das Mikrofon.');
      updateChips();
      return;
    }
    // Mikrofon gewechselt, kurz belegt oder kein Netz: Text läuft solange nach Sprechtempo,
    // die Erkennung wird aber weiter versucht und meldet sich von selbst zurück.
    this.failures++; this.useTrack = false;
    if (this.failures === 4) {
      this.usable = false;
      toast('Spracherkennung antwortet gerade nicht. Ich versuche es weiter.');
      updateChips();
    }
  },
  /* Neustart, nach mehreren Fehlern mit wachsendem Abstand (höchstens 5 s) */
  schedule() {
    clearTimeout(this.timer); this.timer = 0;
    if (!this.want || this.busy) return;
    this.timer = setTimeout(() => { this.timer = 0; if (this.want) this.start(); }, Math.min(5000, 200 * 2 ** this.failures));
  },
  /* Sitzung sofort fallen lassen, ohne auf onend zu warten (kommt beim iPhone nicht immer) */
  drop() { const r = this.rec; this.rec = null; clearTimeout(this.timer); this.timer = 0; try { r?.abort(); } catch {} },
  stop() { this.want = false; this.drop(); },
  flush() { this.drop(); this.schedule(); }, // neue Sitzung -> alter Text vergessen
  /* Neues Mikrofon oder Prompter neu geöffnet: alle Fehler vergessen */
  reset() { this.failures = 0; this.deaf = 0; this.blocked = false; this.useTrack = true; this.usable = !!SR; },

  /* Jede Sekunde: Es wird gesprochen, aber die Erkennung liefert nichts? Dann neu starten. */
  watch() {
    if (!this.want || this.busy || document.hidden) return;
    if (audio.ctx && audio.ctx.state !== 'running') audio.ctx.resume?.()?.catch?.(() => {});
    if (!this.rec) { if (!this.timer) this.schedule(); return; }
    const now = performance.now();
    const unheard = audio.talk - this.heardTalk > Math.min(40, 5 * 2 ** this.deaf);
    // auch ohne Pegel (sehr leises Mikrofon) gelegentlich auffrischen, aber nie mitten im Satz
    const stale = now - this.bornAt > 45000 && !audio.voicedRecently(now, 1500);
    if (!unheard && !stale) return;
    if (unheard) { this.deaf++; this.useTrack = !this.useTrack; }
    this.flush();
  },

  onResult(e) {
    this.failures = 0; this.deaf = 0; this.heardTalk = audio.talk; this.bornAt = performance.now();
    if (!this.usable) { this.usable = true; updateChips(); }
    let all = '';
    for (let i = 0; i < e.results.length; i++) all += ' ' + e.results[i][0].transcript;
    let latest = '';
    for (let i = e.resultIndex; i < e.results.length; i++) latest += ' ' + e.results[i][0].transcript;

    const now = performance.now();
    // --- Stopp-Marke: „Markus Beispiel Ende“ -> weiter ---
    if (eng.holding >= 0) {
      const t = latest.toLowerCase().replace(/[^\p{L}\s]/gu, ' ');
      if (RESUME_RE.test(t) && now > this.cmdCooldown) { this.cmdCooldown = now + 1500; resumeFromStop(); return; }
    }

    // --- Sprachbefehle ---
    if (settings.voiceCmd && now > this.cmdCooldown) {
      // Auch Zweit-Vorschläge der Erkennung prüfen und Befehle, die auf zwei Ergebnisse verteilt ankommen
      const heard = [latest, all.trim().split(/\s+/).slice(-6).join(' ')];
      for (let i = e.resultIndex; i < e.results.length; i++)
        for (let a = 1; a < e.results[i].length; a++) heard.push(e.results[i][a].transcript);
      const t = heard.join(' | ').toLowerCase().replace(/[^\p{L}\s|]/gu, ' ');
      if (state === 'idle' && CMD_START.test(t)) {
        this.cmdCooldown = now + 2500; startSequence(); return;
      }
      if (state === 'recording' && CMD_STOP.test(t)) {
        this.cmdCooldown = now + 2500; stopRecording(); return;
      }
    }

    // --- Stimme folgen ---
    if (state === 'recording' && !eng.paused && eng.holding < 0 && effectiveMode() !== 'manual') {
      eng.heardTalk = audio.talk;
      const spoken = all.split(/\s+/).map(normalize).filter(Boolean).slice(-6);
      matchSpoken(spoken);
    }
  },
};

/* Ähnlichkeit zweier Wörter (0..1) – toleriert kleine Erkennungsfehler */
function sim(a, b) {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const min = Math.min(a.length, b.length);
  if (min >= 4 && (a.startsWith(b) || b.startsWith(a))) return 0.85;
  if (Math.max(a.length, b.length) < 4) return 0;
  const d = lev(a, b);
  const r = 1 - d / Math.max(a.length, b.length);
  return r >= 0.7 ? r : 0;
}
function lev(a, b) {
  const m = a.length, n = b.length; let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

/* Gesprochene Wörter im Skript finden und Position vorrücken */
function matchSpoken(spoken) {
  const k = spoken.length; if (!k || !comp.length) return;
  const cp = compOf[Math.min(eng.spoken, compOf.length - 1)] ?? comp.length;
  const last = spoken[k - 1];
  let best = -1, bestScore = -1;
  const from = Math.max(0, cp - 2), to = Math.min(comp.length - 1, cp + 40);
  for (let j = from; j <= to; j++) {
    const s0 = sim(last, wordNorm[comp[j]]);
    if (s0 < 0.7) continue;
    let score = s0, ptr = j - 1;
    // vorherige gesprochene Wörter rückwärts im Skript suchen (Lücken erlaubt)
    for (let t = k - 2; t >= 0 && ptr >= 0; t--) {
      for (let q = ptr; q >= Math.max(0, ptr - 2); q--) {
        if (sim(spoken[t], wordNorm[comp[q]]) >= 0.7) { score += 1; ptr = q - 1; break; }
      }
    }
    const dist = j - cp;
    const need = dist <= 3 ? (last.length >= 3 ? 0.7 : 1.7) : dist <= 12 ? 1.7 : 2.7;
    if (score < need) continue;
    const val = score - Math.abs(dist) * 0.03;
    if (val > bestScore) { bestScore = val; best = j; }
  }
  if (best < 0) return;
  const nextIdx = comp[best] + 1;
  if (nextIdx > eng.spoken) advanceTo(nextIdx);
}

function advanceTo(idx) {
  const now = performance.now();
  eng.spoken = Math.min(idx, wordEls.length - 1);
  eng.lastAdvance = now;
  eng.matches++; eng.matchTalk = audio.talk;
  eng.history.push({ t: now, idx });
  while (eng.history.length && now - eng.history[0].t > 6000) eng.history.shift();
  if (eng.history.length >= 2) {
    const a = eng.history[0], b = eng.history[eng.history.length - 1];
    const dt = (b.t - a.t) / 1000;
    if (dt > 1) {
      const w = (b.idx - a.idx) / dt;
      eng.wps = Math.max(0.8, Math.min(5, eng.wps * 0.6 + w * 0.4));
    }
  }
  // Erkennung hängt immer etwas nach -> Vorhersage leicht nachziehen
  eng.predicted = Math.max(eng.predicted, eng.spoken);
}

/* ------------------------------------------------------------------ */
/* Kamera & Aufnahme                                                   */
/* ------------------------------------------------------------------ */
let stream = null, recorder = null, chunks = [], recStart = 0, recTimer = null, lastBlob = null, lastName = '', lastUrl = '', lastParts = [];
let discardId = 0; // Aufnahme, die laut Nachfrage überschrieben werden darf

/* Aufnahme-Speicher (IndexedDB): Alle paar Sekunden (sliceMs) wird das Video sofort auf den
   Speicher des Geräts geschrieben statt im Arbeitsspeicher gesammelt.
   So stürzt die App bei langen Aufnahmen nicht ab, und falls doch, ist das
   Video beim nächsten Öffnen noch da („Letzte Aufnahme“). Es wird immer nur
   die letzte Aufnahme aufgehoben. */
const recStore = {
  db: null, ok: false, id: 0, n: 0, kept: new Map(), queue: Promise.resolve(),
  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((res, rej) => {
      if (!window.indexedDB) return rej(new Error('kein IndexedDB'));
      const r = indexedDB.open('tp-recordings', 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('chunks');
        r.result.createObjectStore('meta', { keyPath: 'id' });
      };
      r.onsuccess = () => { this.db = r.result; res(this.db); };
      r.onerror = () => rej(r.error);
    });
  },
  tx(stores, mode, fn) {
    return this.open().then(db => new Promise((res, rej) => {
      const t = db.transaction(stores, mode);
      const out = fn(t);
      t.oncomplete = () => res(out && 'result' in out ? out.result : out);
      t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    }));
  },
  async begin(meta) {
    try {
      await this.tx(['chunks', 'meta'], 'readwrite', t => { t.objectStore('chunks').clear(); t.objectStore('meta').clear(); t.objectStore('meta').put(meta); });
      this.ok = true; this.id = meta.id; this.n = 0; this.kept.clear(); this.queue = Promise.resolve();
      navigator.storage?.persist?.().catch(() => {});
    } catch (e) { console.warn('Aufnahme-Speicher nicht verfügbar', e); this.ok = false; }
    return this.ok;
  },
  add(blob) {
    const i = this.n++, id = this.id;
    this.queue = this.queue.then(() => this.tx(['chunks'], 'readwrite', t => { t.objectStore('chunks').put(blob, id + ':' + String(i).padStart(6, '0')); }))
      .catch(e => {
        // Speicher voll o. Ä.: Stück im Arbeitsspeicher behalten, damit im Video keine Lücke entsteht
        console.warn('Chunk nicht gespeichert', e);
        if (!this.kept.size) toast('Der Gerätespeicher ist fast voll. Bitte Aufnahme bald beenden und sichern.', 8000);
        this.kept.set(id + ':' + String(i).padStart(6, '0'), blob);
      });
    return this.queue;
  },
  async finish(patch) {
    await this.queue;
    const m = await this.meta();
    if (m) await this.tx(['meta'], 'readwrite', t => { t.objectStore('meta').put({ ...m, ...patch }); });
  },
  meta() {
    return this.tx(['meta'], 'readonly', t => t.objectStore('meta').getAll()).then(a => a[0] || null).catch(() => null);
  },
  async blob() {
    const m = await this.meta(); if (!m) return null;
    const [keys, vals] = await Promise.all(['getAllKeys', 'getAll'].map(f => this.tx(['chunks'], 'readonly', t => t.objectStore('chunks')[f]())));
    const all = new Map(keys.map((k, i) => [k, vals[i]]));
    for (const [k, b] of this.kept) all.set(k, b);
    const parts = [...all.keys()].sort().map(k => all.get(k));
    if (!parts.length) return null;
    return { meta: m, blob: new Blob(parts, { type: m.type }) };
  },
  clear() { this.kept.clear(); return this.tx(['chunks', 'meta'], 'readwrite', t => { t.objectStore('chunks').clear(); t.objectStore('meta').clear(); }).catch(() => {}); },
};
let state = 'idle'; // idle | countdown | recording | done
let wakeLock = null;

let camRun = 0; // zählt mit, damit bei schnellem Wechsel nur der letzte Aufruf gilt
async function startCamera() {
  const run = ++camRun;
  // Erkennung vorher lösen: Sie hängt sonst am alten Mikrofon
  speech.busy = true; speech.drop();
  stopCamera();
  try { await openCamera(run); }
  finally { if (run === camRun) { speech.busy = false; speech.schedule(); } }
}
async function openCamera(run) {
  let s;
  try {
    s = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: settings.camera, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (e) {
    console.warn(e);
    if (run !== camRun) return;
    try { s = await navigator.mediaDevices.getUserMedia({ video: true, audio: true }); }
    catch (e2) { if (run === camRun) toast('Kein Zugriff auf Kamera/Mikrofon. Bitte Berechtigung erlauben (HTTPS nötig).', 6000); return; }
  }
  // App wurde inzwischen verlassen oder Kamera erneut gestartet: gleich wieder freigeben
  if (run !== camRun || document.hidden || !$('#prompter').classList.contains('active')) { s.getTracks().forEach(t => t.stop()); return; }
  stream = s;
  const cam = $('#cam');
  cam.srcObject = stream;
  cam.classList.toggle('mirror', settings.camera === 'user');
  cam.play().catch(() => {});
  audio.init(stream);
  watchMic(stream);
}
function stopCamera() {
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
  audio.analyser = null;
  const cam = $('#cam'); if (cam) cam.srcObject = null;
}

/* ---- Mikrofon-Wechsel: externes Mikrofon ein- oder ausgesteckt ---- */
let micSig = '', micTimer = 0, micName = '';
const BUILT_IN = /iphone|ipad|macbook|imac|built-?in|integriert|intern|^$|^default$|^standard$/i;
/* Kennung aller Mikrofone samt Reihenfolge (das aktive steht beim iPhone vorn) */
async function micSignature() {
  const d = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  return d.filter(x => x.kind === 'audioinput').map(x => x.deviceId + x.label).join('|');
}
async function watchMic(s) {
  const t = s.getAudioTracks()[0];
  if (t) {
    t.onended = () => { if (stream === s) micChanged(true); };
    t.onmute = () => setTimeout(() => { if (stream === s && t.muted && state === 'idle') micChanged(true); }, 2000);
    t.onunmute = () => { if (stream === s) { audio.init(s, true); speech.flush(); } };
    if (t.label !== micName && (micName || !BUILT_IN.test(t.label))) toast('🎙 Mikrofon: ' + (t.label || 'unbekannt'));
    micName = t.label;
  }
  const sig = await micSignature();
  if (stream === s) micSig = sig;
}
function micChanged(force = false) {
  clearTimeout(micTimer);
  // kurz warten: Beim Einstecken meldet das Gerät mehrere Änderungen hintereinander
  micTimer = setTimeout(async () => {
    const sig = await micSignature();
    if (!stream || (!force && sig === micSig)) return;
    micSig = sig;
    speech.reset();
    if (state === 'countdown') stopRecording(); // sonst startete die Aufnahme mit dem alten Mikrofon
    if (state === 'idle') { await startCamera(); updateChips(); return; }
    if (state !== 'recording') return;
    // Laufende Aufnahme nicht abbrechen, nur Tempo-Messung und Erkennung neu verbinden
    audio.init(stream, true); speech.flush(); updateChips();
    if (stream.getAudioTracks()[0]?.readyState !== 'live')
      toast('Das Mikrofon wurde getrennt. Die Aufnahme läuft ohne Ton weiter – bitte beenden und neu starten.', 8000);
  }, 700);
}
navigator.mediaDevices?.addEventListener?.('devicechange', () => micChanged());
setInterval(() => speech.watch(), 1000);

function pickMime() {
  const c = ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  if (!window.MediaRecorder) return null;
  return c.find(m => MediaRecorder.isTypeSupported?.(m)) || '';
}

function startSequence() {
  if (state !== 'idle') return;
  if (!stream) { toast('Kamera ist nicht bereit.'); return; }
  togglePanel(false);
  state = 'countdown';
  updateChips();
  speech.flush(); // "Aufnahme starten" nicht als Skripttext werten
  let n = settings.countdown;
  const box = $('#countdown'), span = $('span', box);
  box.classList.remove('hidden');
  const step = () => {
    if (state !== 'countdown') { box.classList.add('hidden'); return; }
    if (n <= 0) { box.classList.add('hidden'); beep(1320, 0.18); startRecording(); return; }
    span.textContent = n; span.style.animation = 'none'; void span.offsetWidth; span.style.animation = '';
    beep(n <= 3 ? 880 : 660, 0.07);
    n--; setTimeout(step, 1000);
  };
  step();
}

function recordingName(type, d = new Date()) {
  const ext = type.includes('mp4') ? 'mp4' : 'webm', p = n => String(n).padStart(2, '0');
  return `teleprompter-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}.${ext}`;
}

/* iPhone: An jeder Speichergrenze steht in der Aufnahme ein großes Schlüsselbild, oft mit falscher
   Bildzeit. Deshalb dort seltener speichern; bei einem Absturz fehlen höchstens die letzten 4 Sekunden. */
const sliceMs = () => IS_IOS ? 4000 : 1000;

/* Beim Teilen lädt das iPhone die ganze Datei mehrfach in den Arbeitsspeicher; ab einigen hundert MB
   beendet es die App. Größere Videos werden deshalb in Teilen (je ca. 4 Minuten) gesichert. */
const SHARE_MAX = 150e6;

/* iPhone-Aufnahme: ungleichmäßige Bildzeiten glätten und lange Videos teilen (mp4fix.js).
   Klappt das nicht, bleibt das Original. Ergebnis: { blob, parts } */
async function steady(blob) {
  if (!IS_IOS || !blob.type.includes('mp4')) return { blob, parts: [] };
  try { return await mp4fix.process(blob, SHARE_MAX); }
  catch (e) { console.warn('Aufnahme nicht aufbereitet', e); return { blob, parts: [] }; }
}

/* Vor dem Überschreiben fragen, falls die letzte Aufnahme noch nicht gesichert ist */
async function mayOverwrite() {
  const m = await recStore.meta();
  if (!m || m.saved || m.id === discardId) return true;
  const n = await recStore.tx(['chunks'], 'readonly', t => t.objectStore('chunks').count()).catch(() => 0);
  if (!n && !recStore.kept.size) return true;
  if (!confirm('Die letzte Aufnahme ist noch nicht gesichert. Eine neue Aufnahme überschreibt sie. Trotzdem weiter?')) return false;
  discardId = m.id;
  return true;
}

async function startRecording() {
  const mime = pickMime();
  if (mime === null) { toast('Aufnahme wird von diesem Browser nicht unterstützt.'); state = 'idle'; return; }
  chunks = [];
  // 5 Mbit/s: volle Qualität für Sprech-Videos, ~38 MB pro Minute
  try { recorder = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 5_000_000 } : undefined); }
  catch { recorder = new MediaRecorder(stream); }
  const type = recorder.mimeType || mime || 'video/webm';
  const now = new Date();
  await recStore.begin({ id: now.getTime(), name: recordingName(type, now), type, sliceMs: sliceMs(), started: now.getTime(), finished: false, saved: false });
  if (state !== 'countdown') return; // währenddessen abgebrochen
  recorder.ondataavailable = e => {
    if (!e.data.size) return;
    if (recStore.ok) recStore.add(e.data); else chunks.push(e.data);
  };
  recorder.onstop = onRecordingStopped;
  recorder.start(sliceMs());
  state = 'recording';
  recStart = Date.now();
  eng.running = true; eng.paused = false;
  eng.spoken = Math.round(eng.pos); eng.predicted = eng.pos; eng.lastAdvance = performance.now();
  eng.wps = settings.wpm / 60; eng.history = []; audio.resetPace();
  eng.holding = -1; eng.passed = new Set(stops.filter(s => s < eng.pos - 0.5));
  lastHighlight = -1;
  $('#btnRec').classList.add('recording');
  $('#recBadge').classList.remove('hidden');
  recTimer = setInterval(() => {
    const s = Math.floor((Date.now() - recStart) / 1000);
    $('#recTime').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }, 250);
  updateChips();
}

function stopRecording() {
  if (state === 'countdown') { state = 'idle'; $('#countdown').classList.add('hidden'); updateChips(); return; }
  if (state !== 'recording') return;
  state = 'done';
  eng.running = false;
  clearInterval(recTimer);
  $('#btnRec').classList.remove('recording');
  $('#recBadge').classList.add('hidden');
  beep(520, 0.15);
  try { recorder.stop(); } catch { onRecordingStopped(); }
  updateChips();
}

async function onRecordingStopped() {
  const type = recorder?.mimeType || chunks[0]?.type || 'video/webm';
  $('#result').classList.remove('hidden');
  // Kamera und Spracherkennung aus: Der Arbeitsspeicher wird jetzt für das Sichern gebraucht
  speech.stop(); stopCamera();
  clearPlayback();
  $$('#result .btn').forEach(b => b.classList.add('hidden'));
  $('#parts').replaceChildren();
  setSaveStatus('Video wird vorbereitet …');
  try {
    if (recStore.ok) {
      // Bei vollem Speicher scheitert evtl. nur dieser Vermerk – die Aufnahme selbst ist trotzdem da
      await recStore.finish({ finished: true, ended: Date.now() }).catch(e => console.warn(e));
      const r = await recStore.blob();
      if (r) { showResult(await steady(r.blob), r.meta, true); return; }
    }
    showResult(await steady(new Blob(chunks, { type })), { name: recordingName(type) }, true);
    chunks = [];
  } catch (e) {
    console.warn(e);
    $('#btnAgain').classList.remove('hidden');
    setSaveStatus('Das Video konnte gerade nicht geladen werden. Bitte die App schließen, neu öffnen und oben auf „Ansehen & sichern“ tippen.', 'warn');
  }
}

function clearPlayback() {
  const v = $('#playback');
  v.pause(); v.removeAttribute('src'); v.load();
}

/* Ergebnis anzeigen – nach einer Aufnahme oder für die wiederhergestellte letzte Aufnahme */
function showResult({ blob, parts }, meta, fresh) {
  lastBlob = blob; lastName = meta.name; lastParts = parts;
  if (lastUrl) URL.revokeObjectURL(lastUrl);
  const url = lastUrl = URL.createObjectURL(lastBlob);
  $('#playback').src = url;
  const dl = $('#btnDownload'); dl.href = url; dl.download = lastName;
  const file = new File([lastBlob], lastName, { type: lastBlob.type });
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [file] }));
  $('#result').classList.remove('hidden');
  $$('#result .btn').forEach(b => b.classList.remove('hidden'));
  renderParts(canShare ? meta.partsDone || [] : null);
  $('#btnAgain').textContent = $('#prompter').classList.contains('active') ? 'Neue Aufnahme' : 'Schließen';
  $('#result h2').textContent = fresh ? 'Aufnahme fertig' : 'Letzte Aufnahme';

  if (IS_MOBILE) {
    // Handy: Browser dürfen nicht still in die Fotos-App schreiben – ein Tipp auf
    // „In Fotos sichern“ öffnet das Teilen-Menü mit „Video sichern“.
    $('#btnShare').classList.toggle('hidden', !canShare || parts.length > 0 || (IS_IOS && blob.size > SHARE_MAX * 1.5));
    $('#btnDownload').textContent = canShare ? 'In Dateien laden' : 'Speichern';
    if (canShare && parts.length) $('#btnDownload').textContent = 'Ganzes Video in Dateien laden';
    setSaveStatus(canShare && parts.length
      ? `Langes Video: Tippe die ${parts.length} Teile nacheinander an und wähle jeweils „Video sichern“. Sie schließen lückenlos aneinander an.`
      : canShare && $('#btnShare').classList.contains('hidden')
      ? 'Das Video ist zu groß für die direkte Übergabe an Fotos. Lade es in Dateien und sichere es von dort über „Teilen“ in Fotos.'
      : canShare
      ? (IS_IOS ? 'Tippe auf „In Fotos sichern“ und dann auf „Video sichern“ – das Video landet in deiner Mediathek.'
                : 'Tippe auf „In Fotos sichern“ und wähle deine Galerie bzw. Google Fotos.')
      : 'Tippe auf „Speichern“ – das Video landet im Download-Ordner und erscheint in der Galerie.', '');
  } else {
    $('#btnShare').classList.add('hidden');
    $('#btnDownload').textContent = fresh ? 'Nochmals herunterladen' : 'Herunterladen';
    if (fresh) saveOnLaptop(); else setSaveStatus('Wiederhergestellte Aufnahme.', '');
  }
  if (!fresh && IS_MOBILE) setSaveStatus('Wiederhergestellt. ' + $('#saveStatus').textContent, '');
}

const IS_IOS = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const IS_MOBILE = IS_IOS || /Android|Mobile/i.test(navigator.userAgent);
const IS_LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

function setSaveStatus(text, cls) {
  const el = $('#saveStatus'); el.textContent = text; el.className = 'save-status ' + (cls || '');
}

async function saveOnLaptop() {
  if (IS_LOCAL) {
    setSaveStatus('Speichere im Ordner TELEPROMPTER …');
    try {
      const res = await fetch('api/save?name=' + encodeURIComponent(lastName), {
        method: 'POST', body: lastBlob, headers: { 'Content-Type': 'application/octet-stream' },
      });
      const data = await res.json();
      if (!data.ok) throw new Error('save failed');
      recStore.finish({ saved: true }).then(updateRecoveryBar).catch(e => console.warn(e));
      setSaveStatus(`✓ Gespeichert: TELEPROMPTER/Aufnahmen/${data.file}`, 'ok');
      return;
    } catch (e) { console.warn(e); }
  }
  // Fallback (App nicht über den lokalen Server gestartet): normaler Download
  $('#btnDownload').click();
  setSaveStatus('Lokaler Server nicht gefunden – das Video wurde in deinen Download-Ordner geladen. Starte die App mit „Teleprompter starten.command“, damit Aufnahmen direkt im Ordner TELEPROMPTER landen.', 'warn');
}

/* Teilen-Menü öffnen. Die Vorschau wird solange entladen, damit genug Arbeitsspeicher frei ist. */
let sharing = false;
async function shareFile(blob, name) {
  if (sharing) return false;
  sharing = true;
  clearPlayback();
  try { await navigator.share({ files: [new File([blob], name, { type: blob.type })] }); return true; }
  catch (e) {
    console.warn(e);
    if (e.name !== 'AbortError') setSaveStatus('Das Sichern hat nicht geklappt. Die Aufnahme ist weiter auf dem Gerät gespeichert – bitte noch einmal tippen.', 'warn');
    return false;
  } finally { sharing = false; $('#playback').src = lastUrl; }
}
$('#btnShare').addEventListener('click', async () => {
  if (!await shareFile(lastBlob, lastName)) return;
  setSaveStatus('✓ Geteilt / gesichert.', 'ok');
  recStore.finish({ saved: true }).then(updateRecoveryBar).catch(e => console.warn(e));
});

/* Lange Videos: eine Taste je Teil. Was schon gesichert ist, wird gemerkt – auch über einen Neustart hinweg. */
function renderParts(done) {
  const box = $('#parts'); box.replaceChildren();
  if (!done) return;
  const next = lastParts.findIndex((_, i) => !done.includes(i));
  const time = s => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;
  lastParts.forEach((p, i) => {
    const b = document.createElement('button');
    b.className = 'btn' + (i === next ? ' primary' : '');
    b.textContent = `${done.includes(i) ? '✓ ' : ''}Teil ${i + 1} in Fotos sichern · ${time(p.start)}–${time(p.end)}`;
    b.addEventListener('click', async () => {
      if (!await shareFile(p.blob, lastName.replace(/(\.\w+)$/, `_Teil-${i + 1}$1`))) return;
      if (!done.includes(i)) done.push(i);
      const all = done.length === lastParts.length;
      renderParts(done);
      setSaveStatus(all ? '✓ Alle Teile gesichert.' : `✓ Teil ${i + 1} gesichert. Noch ${lastParts.length - done.length} offen.`, 'ok');
      recStore.finish({ partsDone: done, ...(all ? { saved: true } : {}) }).then(updateRecoveryBar).catch(e => console.warn(e));
    });
    box.append(b);
  });
}
// iPhone: Ob der Download wirklich angekommen ist, erfährt die App nicht – daher dort nicht als gesichert vermerken
$('#btnDownload').addEventListener('click', () => { if (!IS_IOS) recStore.finish({ saved: true }).then(updateRecoveryBar).catch(e => console.warn(e)); });
$('#btnAgain').addEventListener('click', async () => {
  const again = $('#prompter').classList.contains('active');
  if (again && !await mayOverwrite()) return;
  $('#result').classList.add('hidden');
  clearPlayback();
  updateRecoveryBar();
  if (!again) return;
  state = 'idle';
  resetPosition();
  updateChips();
  resumeDevices();
});

/* Startbildschirm: Hinweis auf die gespeicherte letzte Aufnahme */
async function updateRecoveryBar() {
  const bar = $('#recovery'); if (!bar) return;
  const m = await recStore.meta();
  if (!m || !recStore.db) { bar.classList.add('hidden'); return; }
  const n = await recStore.tx(['chunks'], 'readonly', t => t.objectStore('chunks').count()).catch(() => 0);
  if (!n) { bar.classList.add('hidden'); return; }
  const d = new Date(m.started), p = x => String(x).padStart(2, '0');
  const sec = Math.round(n * (m.sliceMs || 1000) / 1000);
  const dur = sec < 60 ? `${sec} Sek.` : `${Math.round(sec / 60)} Min.`;
  $('#recoveryText').textContent = (m.saved ? '✓ ' : m.finished ? '' : '⚠︎ ') +
    `Letzte Aufnahme vom ${p(d.getDate())}.${p(d.getMonth() + 1)}. um ${p(d.getHours())}:${p(d.getMinutes())} Uhr (ca. ${dur})` +
    (m.saved ? ' – gesichert.' : m.finished ? ' – noch nicht gesichert.' : ' – wurde unterbrochen, ist aber gespeichert.');
  bar.classList.remove('hidden');
}
$('#btnRecover')?.addEventListener('click', async () => {
  const b = $('#btnRecover'); b.disabled = true; b.textContent = 'Lädt …';
  const r = await recStore.blob().catch(() => null);
  const v = r && await steady(r.blob);
  b.disabled = false; b.textContent = 'Ansehen & sichern';
  if (!r) { toast('Aufnahme nicht mehr vorhanden.'); updateRecoveryBar(); return; }
  showResult(v, r.meta, false);
});
$('#btnRecoverDel')?.addEventListener('click', async () => {
  if (!confirm('Letzte Aufnahme vom Gerät löschen? Das kann nicht rückgängig gemacht werden.')) return;
  await recStore.clear(); updateRecoveryBar();
});

/* ------------------------------------------------------------------ */
/* UI-Steuerung                                                        */
/* ------------------------------------------------------------------ */
function show(id) {
  $$('.screen').forEach(s => s.classList.toggle('active', s.id === id));
}

async function openPrompter() {
  scriptText = scriptEl.value;
  if (!scriptText.trim()) { scriptEl.focus(); return; }
  if (!await mayOverwrite()) return;
  show('prompter');
  renderScript();
  resetPosition();
  state = 'idle';
  updateChips();
  speech.reset();
  await startCamera();
  if (!$('#prompter').classList.contains('active') || document.hidden) return; // inzwischen verlassen
  audio.ctx?.resume?.();
  if (wantsSpeech()) speech.start();
  updateChips();
  requestWakeLock();
}

function wantsSpeech() { return settings.voiceCmd || settings.mode !== 'manual' || stops.length > 0; }

function closePrompter() {
  if (state === 'recording') stopRecording();
  state = 'idle';
  eng.running = false;
  speech.stop();
  stopCamera();
  $('#result').classList.add('hidden');
  togglePanel(false);
  wakeLock?.release?.().catch(() => {}); wakeLock = null;
  show('setup');
}

function updateChips() {
  const mode = effectiveMode();
  const label = { voice: '🎙 Stimme folgen', tempo: '〰 Sprechtempo', manual: '▶ Manuell' }[mode];
  $('#modeChip').textContent = eng.holding >= 0 ? '⏸ ' + STOP_LABEL : eng.paused ? '⏸ Pausiert' : label;
  const hint = $('#hintCmd');
  hint.classList.toggle('hold', eng.holding >= 0);
  if (eng.holding >= 0) hint.textContent = speech.usable
    ? `Erzähl dein Beispiel – dann „${STOP_LABEL} Ende“ sagen (oder ❚❚)`
    : 'Erzähl dein Beispiel – dann ❚❚ tippen';
  else if (state === 'idle' && settings.voiceCmd && speech.usable) hint.textContent = 'Sag „Aufnahme starten“';
  else if (state === 'recording' && settings.voiceCmd && speech.usable) hint.textContent = '';
  else hint.textContent = '';
  $('#btnPause').classList.toggle('on', eng.paused);
}

function togglePanel(force) {
  const p = $('#panel');
  const open = force ?? p.classList.contains('hidden');
  p.classList.toggle('hidden', !open);
  $('#btnPanel').classList.toggle('on', open);
}

function applySettings(key) {
  if (['fontSize', 'lineWidth', 'textX', 'lineWidthP', 'textXP', 'mirror', 'dim', 'readPos'].includes(key)) {
    const keep = eng.pos; applyTextStyle(); eng.pos = keep;
  }
  if (key === 'mode' || key === 'voiceCmd') {
    if ($('#prompter').classList.contains('active')) {
      if (wantsSpeech()) speech.start(); else speech.stop();
    }
    lastHighlight = -1;
    updateChips();
  }
  if (key === 'camera' && $('#prompter').classList.contains('active') && state === 'idle') startCamera();
  if (key === 'wpm') updateWordCount();
}

function togglePause() {
  if (eng.holding >= 0) { resumeFromStop(); return; } // an der Marke: ❚❚ = weiter
  eng.paused = !eng.paused;
  if (!eng.paused) { eng.spoken = Math.max(eng.spoken, Math.round(eng.pos)); eng.predicted = eng.pos; eng.lastAdvance = performance.now(); eng.matchTalk = audio.talk; }
  updateChips();
}

$('#btnStart').addEventListener('click', openPrompter);
$('#btnBack').addEventListener('click', closePrompter);
$('#btnPanel').addEventListener('click', () => togglePanel());
$('#btnPause').addEventListener('click', togglePause);
$('#btnTop').addEventListener('click', () => { resetPosition(); eng.lastAdvance = performance.now(); });
$('#btnRec').addEventListener('click', () => {
  audio.ctx?.resume?.();
  if (state === 'idle') startSequence();
  else stopRecording();
});

document.addEventListener('keydown', e => {
  if (!$('#prompter').classList.contains('active') || e.target.matches('input, textarea')) return;
  if (e.code === 'Space') { e.preventDefault(); togglePause(); }
  else if (e.key === 'r' || e.key === 'R') { state === 'idle' ? startSequence() : stopRecording(); }
  else if (e.key === 'Escape') { $('#panel').classList.contains('hidden') ? closePrompter() : togglePanel(false); }
  else if (e.key === 'ArrowUp') { eng.pos = Math.max(0, eng.pos - 3); eng.spoken = Math.round(eng.pos); eng.predicted = eng.pos; syncStops(); }
  else if (e.key === 'ArrowDown') { eng.pos += 3; eng.spoken = Math.round(eng.pos); eng.predicted = eng.pos; syncStops(); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); setSetting(keyFor('textX'), Math.max(0, settings[keyFor('textX')] - 5)); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); setSetting(keyFor('textX'), Math.min(100, settings[keyFor('textX')] + 5)); }
  else if (e.key === '+' || e.key === '=') setSetting('fontSize', Math.min(120, settings.fontSize + 2));
  else if (e.key === '-') setSetting('fontSize', Math.max(18, settings.fontSize - 2));
});

window.addEventListener('resize', () => { const keep = eng.pos; applyTextStyle(); eng.pos = keep; syncSettingsUI(); });

async function requestWakeLock() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {}
}
/* App verlassen (Home-Bildschirm, andere App, Bildschirm aus): Kamera und
   Mikrofon sofort freigeben – sonst zeigt das iPhone weiter die orange
   Mikrofon-Anzeige. Beim Zurückkehren wird alles wieder eingeschaltet. */
function releaseDevices() {
  if (!$('#prompter').classList.contains('active')) return;
  if (state === 'recording' || state === 'countdown') stopRecording();
  speech.stop();
  stopCamera();
  audio.ctx?.suspend?.().catch?.(() => {});
  wakeLock?.release?.().catch(() => {}); wakeLock = null;
}
async function resumeDevices() {
  if (!$('#prompter').classList.contains('active') || stream || state === 'done') return; // nach der Aufnahme bleibt die Kamera aus
  speech.reset();
  await startCamera();
  if (!$('#prompter').classList.contains('active') || document.hidden) return; // inzwischen verlassen
  audio.ctx?.resume?.();
  if (wantsSpeech()) speech.start();
  updateChips();
  requestWakeLock();
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') releaseDevices(); else resumeDevices();
});
window.addEventListener('pagehide', releaseDevices);
window.addEventListener('pageshow', e => { if (e.persisted) resumeDevices(); });

let toastTimer;
function toast(msg, ms = 3500) {
  const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

function beep(freq, dur) {
  try {
    const ctx = audio.ctx; if (!ctx) return;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = freq; g.gain.value = 0.0001;
    o.connect(g); g.connect(ctx.destination);
    const t = ctx.currentTime;
    g.gain.exponentialRampToValueAtTime(0.25, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.start(t); o.stop(t + dur + 0.02);
  } catch {}
}

function supportNote() {
  const notes = [];
  if (!SR) notes.push('Dieser Browser hat keine Spracherkennung: „Stimme folgen“ und Sprachbefehle fallen auf das Sprechtempo über das Mikrofon zurück. Am besten funktionieren Chrome, Edge oder Safari.');
  if (!window.MediaRecorder) notes.push('Videoaufnahme wird hier nicht unterstützt.');
  if (!window.isSecureContext) notes.push('Kamera und Mikrofon brauchen eine HTTPS-Adresse.');
  notes.push('Tipp: Über „Teilen → Zum Home-Bildschirm“ (iPhone) bzw. „App installieren“ (Android/Chrome) legst du die App aufs Handy.');
  $('#support').textContent = notes.join(' ');
}

/* ------------------------------------------------------------------ */
bindSettings();
syncSettingsUI();
updateWordCount();
supportNote();
recStore.open().then(updateRecoveryBar).catch(() => {});
$('#appVersion').textContent = 'v' + APP_VERSION;
requestAnimationFrame(frame);

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

/* Laptop: Lebenszeichen an den lokalen Server. Wird der Tab geschlossen,
   beendet sich der Server (und die Dock-App) von selbst. */
if (IS_LOCAL) {
  const beat = () => fetch('api/ping', { cache: 'no-store' }).catch(() => {});
  setInterval(beat, 4000);
  window.addEventListener('pagehide', () => { try { navigator.sendBeacon('api/bye'); } catch {} });
  window.addEventListener('pageshow', beat);
}
