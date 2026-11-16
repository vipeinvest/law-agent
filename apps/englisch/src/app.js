/* English Explorer – Englisch-Wortschatz für die Volksschule (pre-A1 bis A1).
 * Lernlogik: erst hören, dann lesen, zuletzt schreiben; Abrufen statt Zeigen; höchstens sechs neue Wörter
 * pro Mission; Wiederholung mit wachsendem Abstand (Leitner mit echten Tagen); Fehler kosten nichts.
 * Kein Mikrofon, kein Tracking, keine fremden Server. Ton: aufgenommene Dateien, wenn vorhanden, sonst Geräte-Stimme.
 */
(() => {
  'use strict';
  const VERSION = '__BUILD_VERSION__';
  const SAVE_KEY = 'english-explorer-v1';
  const C = window.EN_CONTENT;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const shuffle = (arr) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };

  // ------------------------------------------------------------------ words
  const WORDS = [];
  for (const u of C.UNITS) {
    for (const [en, de, pic, form] of u.words) {
      const w = { id: `${u.id}:${en}`, unit: u, en, de, pic, sentence: u.tpl.replace('{w}', form || en), deSentence: u.deTpl.replace('{d}', de) };
      WORDS.push(w);
    }
  }
  const byId = Object.fromEntries(WORDS.map((w) => [w.id, w]));
  const DAY = 86400000;
  const GAPS = [0, 2 * 60000, DAY, 3 * DAY, 7 * DAY, 21 * DAY];
  const MAX_NEW = 6;
  const ROUNDS = 14;

  // ------------------------------------------------------------------ state
  const state = { level: 2, words: {}, missions: 0 }; // words: id -> [box, due timestamp]
  let clockOffset = 0; // only moved by the test hook
  const now = () => Date.now() + clockOffset;
  function save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ v: 1, level: state.level, words: state.words, missions: state.missions })); } catch (e) { /* progress then lasts for this visit */ }
  }
  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null');
      if (!d || d.v !== 1) return;
      state.level = [1, 2, 3].includes(d.level) ? d.level : 2;
      state.missions = Number(d.missions) || 0;
      for (const id in d.words || {}) if (byId[id] && Array.isArray(d.words[id])) state.words[id] = [Math.max(0, Math.min(5, d.words[id][0] | 0)), Number(d.words[id][1]) || 0];
    } catch (e) { /* start fresh */ }
  }
  const seen = (w) => !!state.words[w.id];
  const box = (w) => (state.words[w.id] ? state.words[w.id][0] : -1);
  const known = () => WORDS.filter((w) => box(w) >= 2).length;

  // ------------------------------------------------------------------ sound: recordings if present, else the device voice
  const Speaker = (() => {
    const synth = window.speechSynthesis;
    const U = window.SpeechSynthesisUtterance;
    const player = typeof Audio === 'function' ? new Audio() : null;
    let voice = null;
    let recorded = null; // { base, keys: Set }
    const log = [];
    function key(text) { // FNV-1a, also used by the recording tool to name the files
      let h = 0x811c9dc5;
      for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
      }
      return (h >>> 0).toString(16).padStart(8, '0');
    }
    function pick() {
      if (!synth || !U) return;
      const en = synth.getVoices().filter((v) => /^en([-_]|$)/i.test(v.lang));
      const score = (v) => (/^en[-_]GB/i.test(v.lang) ? 4 : 0) + (v.localService !== false ? 2 : 0) + (/enhanced|premium|natural/i.test(v.name || '') ? 1 : 0);
      voice = en.sort((a, b) => score(b) - score(a))[0] || null;
      available();
    }
    function available() {
      const ok = !!voice || !!(recorded && recorded.keys.size);
      $('noVoice').hidden = ok;
      document.documentElement.classList.toggle('no-voice', !ok);
      return ok;
    }
    function init() {
      if (synth && U) {
        pick();
        if (synth.addEventListener) synth.addEventListener('voiceschanged', pick);
      } else available();
      if (player && window.fetch && location.protocol !== 'file:') {
        fetch('audio/index.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).then((idx) => {
          const set = idx && String(idx.set || '').replace(/[^\w.-]/g, '');
          if (!set || !Array.isArray(idx.keys)) return;
          recorded = { base: `audio/${set}/`, keys: new Set(idx.keys) };
          available();
        }).catch(() => {});
      }
    }
    function say(text, slow) {
      log.push(text);
      if (synth) synth.cancel();
      if (player) player.pause();
      const k = key(text);
      if (recorded && recorded.keys.has(k)) {
        player.src = `${recorded.base}${k}.mp3`;
        player.playbackRate = slow ? 0.8 : 1;
        player.play().catch(() => {});
        return;
      }
      if (!voice) return;
      const u = new U(text);
      u.voice = voice;
      u.lang = voice.lang;
      u.rate = slow ? 0.6 : 0.9;
      synth.speak(u);
    }
    return { init, say, key, log, get ok() { return available(); } };
  })();

  // ------------------------------------------------------------------ pictures
  function picture(w, size) {
    const p = el('span', `pic${size ? ' ' + size : ''}`);
    p.setAttribute('aria-hidden', 'true');
    if (w.pic[0] === '#') {
      const s = el('span', 'swatch');
      s.style.background = w.pic;
      p.appendChild(s);
    } else if (w.pic.startsWith('n:')) p.appendChild(el('span', 'num', w.pic.slice(2)));
    else p.textContent = w.pic;
    return p;
  }

  // ------------------------------------------------------------------ views
  const VIEWS = ['home', 'unit', 'play', 'done', 'info'];
  let view = 'home';
  function show(v) {
    view = v;
    for (const id of VIEWS) $(id).hidden = id !== v;
    $('wordCount').textContent = `${known()} words`;
    window.scrollTo(0, 0);
  }
  function nextUnit() {
    return C.UNITS.find((u) => u.words.some(([en]) => !state.words[`${u.id}:${en}`])) || null;
  }
  function renderHome() {
    const list = $('units');
    list.textContent = '';
    const nu = nextUnit();
    for (const u of C.UNITS) {
      const words = WORDS.filter((w) => w.unit === u);
      const n = words.filter(seen).length;
      const b = el('button', `unit${u === nu ? ' next' : ''}`);
      b.type = 'button';
      b.dataset.unit = u.id;
      b.append(el('span', 'e', u.icon), el('b', '', u.en), el('small', '', `${u.de} · ${n}/${words.length}`));
      const m = el('span', 'meter');
      const i = el('i');
      i.style.width = `${Math.round((n / words.length) * 100)}%`;
      m.appendChild(i);
      b.appendChild(m);
      b.addEventListener('click', () => openUnit(u));
      list.appendChild(b);
    }
    const due = WORDS.filter((w) => seen(w) && state.words[w.id][1] <= now()).length;
    $('heroText').textContent = !Object.keys(state.words).length
      ? 'Höre zu, tippe das richtige Bild an und sammle neue Wörter.'
      : due ? `${due} ${due === 1 ? 'Wort wartet' : 'Wörter warten'} auf eine Wiederholung${nu ? ', dazu kommen neue Wörter' : ''}.` : nu ? `Weiter geht es mit neuen Wörtern: ${nu.en}.` : 'Heute ist alles wiederholt. Du kannst trotzdem üben.';
    document.querySelectorAll('.seg').forEach((s) => s.setAttribute('aria-checked', String(Number(s.dataset.level) === state.level)));
    show('home');
  }
  let currentUnit = null;
  function openUnit(u) {
    currentUnit = u;
    $('unitIcon').textContent = u.icon;
    $('unitTitle').textContent = u.en;
    $('unitSub').textContent = `${u.de} · „${u.ask}“`;
    $('chant').hidden = true;
    const list = $('unitWords');
    list.textContent = '';
    for (const w of WORDS.filter((x) => x.unit === u)) {
      const b = el('button', `word${seen(w) ? '' : ' new'}`);
      b.type = 'button';
      b.append(picture(w, 'small'), el('b', '', w.en), el('small', '', w.de));
      b.addEventListener('click', () => Speaker.say(w.en));
      list.appendChild(b);
    }
    show('unit');
  }

  // ------------------------------------------------------------------ missions
  let mission = null; // { queue, i, total, fresh, right, tries, solved, round }
  function roundFor(w) {
    const b = box(w);
    const multi = w.en.includes(' ');
    if (b <= 1) return 'listen';
    if (b === 2) return ['read', 'name', 'hear'][Math.floor(Math.random() * 3)];
    if (state.level === 1) return ['name', 'hear'][Math.floor(Math.random() * 2)];
    if (multi) return 'build';
    return Math.random() < (state.level === 3 ? 0.5 : 0.3) ? 'build' : 'spell';
  }
  function startMission(unit) {
    const src = unit || nextUnit();
    const fresh = src ? WORDS.filter((w) => w.unit === src && !seen(w)).slice(0, MAX_NEW) : [];
    const queue = [];
    for (let i = 0; i < fresh.length; i += 2) {
      const pair = fresh.slice(i, i + 2);
      for (const w of pair) queue.push({ type: 'intro', w });
      for (const w of shuffle(pair)) queue.push({ type: 'listen', w });
    }
    const due = WORDS.filter((w) => seen(w) && state.words[w.id][1] <= now() && !fresh.includes(w)).sort((a, b) => state.words[a.id][1] - state.words[b.id][1]);
    const extra = shuffle(WORDS.filter((w) => seen(w) && !due.includes(w) && !fresh.includes(w) && (!unit || w.unit === unit)));
    const pool = [...due, ...extra];
    // second look at the new words, then spaced reviews until the mission is full
    const tail = [...shuffle(fresh).map((w) => ({ type: 'read', w })), ...pool.map((w) => ({ type: null, w }))];
    while (queue.length < ROUNDS + fresh.length && tail.length) queue.push(tail.shift());
    if (!queue.length) {
      for (const w of shuffle(WORDS.filter((x) => !unit || x.unit === unit)).slice(0, 8)) queue.push({ type: null, w });
    }
    mission = { queue, i: -1, fresh: fresh.length, right: 0, asked: 0, redo: new Set() };
    show('play');
    nextRound();
  }
  function others(w, n) {
    return shuffle(WORDS.filter((x) => x.unit === w.unit && x !== w)).slice(0, n);
  }
  let round = null;
  function nextRound() {
    mission.i++;
    $('bar').style.width = `${Math.round((mission.i / mission.queue.length) * 100)}%`;
    if (mission.i >= mission.queue.length) return finish();
    const item = mission.queue[mission.i];
    const w = item.w;
    const type = item.type || roundFor(w);
    round = { w, type, tries: 0, solved: false };
    const stage = $('stage');
    stage.textContent = '';
    $('fb').hidden = true;
    $('btnNext').hidden = true;
    $('btnHelp').hidden = type === 'intro';
    const sayBtn = (text, label, slow) => {
      const b = el('button', `say${slow ? ' slow' : ''}`, label);
      b.type = 'button';
      b.addEventListener('click', () => Speaker.say(text, slow));
      return b;
    };
    const says = (text) => {
      const d = el('div', 'says');
      d.append(sayBtn(text, 'Listen'), sayBtn(text, 'Slowly', true));
      return d;
    };
    const choices = (list, render, isText) => {
      const g = el('div', `grid${isText ? ' text' : ''}`);
      for (const o of shuffle(list)) {
        const b = el('button', `choice${isText ? ' text' : ''}`);
        b.type = 'button';
        b.dataset.id = o.id;
        b.setAttribute('aria-label', isText ? o.en : `Bild ${o.de}`);
        render(b, o);
        b.addEventListener('click', () => answer(o === w, b));
        g.appendChild(b);
      }
      return g;
    };
    if (type === 'intro') {
      $('task').textContent = 'New word! Listen and say it out loud.';
      stage.append(picture(w, 'huge'), el('p', 'bigword', w.en), el('p', 'meaning', w.de), says(w.en), el('p', 'meaning', `${w.sentence} – ${w.deSentence}`), sayBtn(w.sentence, 'Listen to the sentence'));
      Speaker.say(w.en);
      round.solved = true;
      $('btnNext').hidden = false;
    } else if (type === 'listen') {
      $('task').textContent = 'Listen. Which picture is it?';
      stage.append(says(w.en));
      if (!Speaker.ok) stage.append(el('p', 'bigword', w.en));
      stage.append(choices([w, ...others(w, 3)], (b, o) => b.appendChild(picture(o))));
      Speaker.say(w.en);
    } else if (type === 'hear') {
      $('task').textContent = 'Listen to the sentence. Which picture fits?';
      stage.append(says(w.sentence));
      if (!Speaker.ok) stage.append(el('p', 'bigword', w.sentence));
      stage.append(choices([w, ...others(w, 3)], (b, o) => b.appendChild(picture(o))));
      Speaker.say(w.sentence);
    } else if (type === 'read') {
      $('task').textContent = 'Read. Which picture is it?';
      stage.append(el('p', 'bigword', w.en), choices([w, ...others(w, 3)], (b, o) => b.appendChild(picture(o))));
    } else if (type === 'name') {
      $('task').textContent = 'Look. What is it in English?';
      stage.append(picture(w, 'huge'), choices([w, ...others(w, 3)], (b, o) => { b.textContent = o.en; }, true));
    } else {
      const spell = type === 'spell';
      const target = spell ? w.en : w.sentence;
      const parts = spell ? [...target].filter((ch) => /[a-z]/i.test(ch)) : target.split(' ');
      let tiles = shuffle(parts);
      if (spell && state.level === 3) tiles = shuffle([...parts, ...shuffle([...'aeioutnsrl'].filter((ch) => !parts.includes(ch))).slice(0, 2)]);
      for (let k = 0; k < 6 && tiles.join('|') === parts.join('|') && parts.length > 1; k++) tiles = shuffle(tiles);
      $('task').textContent = spell ? 'Listen and spell the word.' : 'Listen and build the sentence.';
      const slots = el('div', 'slots');
      const tray = el('div', 'tiles');
      const placed = [];
      const draw = () => {
        slots.textContent = '';
        let k = 0;
        if (spell) {
          for (const ch of target) {
            if (/[a-z]/i.test(ch)) {
              const p = placed[k++];
              if (p) {
                const t = el('button', 'tile', p.text);
                t.type = 'button';
                t.addEventListener('click', () => { if (!round.solved) { p.btn.classList.remove('used'); placed.splice(placed.indexOf(p), 1); draw(); } });
                slots.appendChild(t);
              } else slots.appendChild(el('span', 'fixed', '_'));
            } else slots.appendChild(el('span', ch === ' ' ? 'gap' : 'fixed', ch === ' ' ? '' : ch));
          }
        } else {
          for (const p of placed) {
            const t = el('button', 'tile', p.text);
            t.type = 'button';
            t.addEventListener('click', () => { if (!round.solved) { p.btn.classList.remove('used'); placed.splice(placed.indexOf(p), 1); draw(); } });
            slots.appendChild(t);
          }
        }
      };
      for (const text of tiles) {
        const b = el('button', 'tile', text);
        b.type = 'button';
        b.addEventListener('click', () => {
          if (round.solved || placed.length >= parts.length) return;
          b.classList.add('used');
          placed.push({ text, btn: b });
          draw();
          if (placed.length === parts.length) {
            const ok = placed.map((p) => p.text).join(spell ? '' : ' ') === parts.join(spell ? '' : ' ');
            if (!ok && round.tries === 0) {
              // second try: clear the tray again
              for (const p of placed) p.btn.classList.remove('used');
              placed.length = 0;
              draw();
            }
            answer(ok, null);
            if (round.solved && !ok) {
              slots.textContent = '';
              slots.appendChild(el('span', 'fixed', target));
            }
          }
        });
        tray.appendChild(b);
      }
      draw();
      stage.append(picture(w), says(target), slots, tray);
      Speaker.say(target);
    }
  }
  function grade(w, right) {
    const b = Math.max(0, box(w));
    const nb = right ? Math.min(GAPS.length - 1, b + 1) : 0;
    state.words[w.id] = [nb, now() + GAPS[nb]];
    save();
  }
  function answer(right, button) {
    if (round.solved) return;
    const w = round.w;
    const fb = $('fb');
    round.tries++;
    if (!right && round.tries === 1) {
      if (button) {
        button.classList.add('wrong');
        button.disabled = true;
      }
      fb.className = 'fb retry';
      fb.textContent = 'Not quite. Listen again and try once more.';
      fb.hidden = false;
      if (round.type === 'listen' || round.type === 'spell') Speaker.say(w.en, true);
      else if (round.type === 'hear' || round.type === 'build') Speaker.say(w.sentence, true);
      return;
    }
    round.solved = true;
    mission.asked++;
    const first = right && round.tries === 1;
    if (first) mission.right++;
    grade(w, first);
    if (!first && !mission.redo.has(w.id)) {
      // the word comes back a little later in the same mission
      mission.redo.add(w.id);
      mission.queue.splice(Math.min(mission.queue.length, mission.i + 3), 0, { type: 'listen', w });
    }
    for (const b of document.querySelectorAll('#stage .choice')) {
      b.disabled = true;
      if (b.dataset.id === w.id) b.classList.add('right');
    }
    if (button && !right) button.classList.add('wrong');
    fb.className = right ? 'fb' : 'fb retry';
    const full = round.type === 'hear' || round.type === 'build';
    fb.textContent = `${right ? (first ? 'Yes!' : 'Now it’s right!') : 'It is:'} ${full ? w.sentence : w.en} – ${full ? w.deSentence : w.de}${right ? '' : '. Dieses Wort kommt gleich noch einmal.'}`;
    fb.hidden = false;
    Speaker.say(full ? w.sentence : w.en);
    $('btnNext').hidden = false;
    $('btnNext').focus({ preventScroll: true });
  }
  function finish() {
    state.missions++;
    save();
    $('statNew').textContent = String(mission.fresh);
    $('statRight').textContent = `${mission.right}/${mission.asked}`;
    $('statKnown').textContent = String(known());
    const soon = WORDS.filter((w) => seen(w) && state.words[w.id][1] <= now() + DAY).length;
    $('doneText').textContent = `${soon} ${soon === 1 ? 'Wort kommt' : 'Wörter kommen'} morgen wieder. Zehn Minuten am Tag reichen!`;
    mission = null;
    show('done');
  }

  // ------------------------------------------------------------------ wiring
  const on = (id, fn) => $(id).addEventListener('click', fn);
  on('btnHome', renderHome);
  on('btnMission', () => startMission(null));
  on('btnUnitGo', () => startMission(currentUnit));
  on('btnAgain', () => startMission(null));
  on('btnDoneHome', renderHome);
  on('btnNext', () => { if (round && round.solved) nextRound(); });
  on('btnHelp', () => {
    if (!round) return;
    const fb = $('fb');
    if (!round.solved) {
      fb.className = 'fb retry';
      fb.textContent = round.type === 'hear' || round.type === 'build' ? `Auf Deutsch: ${round.w.deSentence}` : round.type === 'name' ? 'Tipp: Hör dir die Wörter im Thema noch einmal an.' : `Auf Deutsch: ${round.w.de}`;
      fb.hidden = false;
    }
  });
  on('btnChant', () => {
    const lines = C.CHANTS[currentUnit.id];
    $('chant').textContent = lines.join('\n');
    $('chant').hidden = false;
    Speaker.say(lines.join(' '), false);
  });
  on('btnInfo', () => { $('resetAsk').hidden = true; show('info'); });
  on('btnInfoBack', renderHome);
  on('btnReset', () => { $('resetAsk').hidden = false; });
  on('btnResetNo', () => { $('resetAsk').hidden = true; });
  on('btnResetYes', () => {
    state.words = {};
    state.missions = 0;
    try { localStorage.removeItem(SAVE_KEY); } catch (e) { /* ignore */ }
    renderHome();
  });
  document.querySelectorAll('.seg').forEach((s) => s.addEventListener('click', () => {
    state.level = Number(s.dataset.level);
    save();
    renderHome();
  }));

  load();
  Speaker.init();
  renderHome();

  // Hook for the automated test and for the recording tool (no personal data).
  window.__en = {
    version: VERSION,
    get view() { return view; },
    get round() { return round ? { type: round.type, id: round.w.id, en: round.w.en, sentence: round.w.sentence, solved: round.solved, tries: round.tries } : null; },
    get mission() { return mission ? { i: mission.i, n: mission.queue.length, fresh: mission.fresh } : null; },
    get words() { return JSON.parse(JSON.stringify(state.words)); },
    get level() { return state.level; },
    spoken: Speaker.log,
    all: WORDS.map((w) => ({ id: w.id, en: w.en, de: w.de, pic: w.pic, sentence: w.sentence, unit: w.unit.id })),
    texts: () => [...new Set([...WORDS.flatMap((w) => [w.en, w.sentence]), ...Object.values(C.CHANTS).map((l) => l.join(' '))])].map((t) => ({ key: Speaker.key(t), text: t })),
    advance(ms) { clockOffset += ms; },
  };
})();
