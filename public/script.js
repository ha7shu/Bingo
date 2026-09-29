(() => {
  "use strict";

  /* ============================== state ============================== */
  let ws = null;
  let myPlayer = null;
  let roomCode = "";
  let state = null;
  let rejoining = false;

  let muted = false;
  let ac = null;

  let firstState = true;
  let prevLineKeys = [new Set(), new Set()];
  let freshN = null, freshT = null;
  let lastTurnAnnounced = null;
  let pendingN = null;
  let reactCooldownUntil = 0;

  const $ = id => document.getElementById(id);
  const letters = ["B", "I", "N", "G", "O"];

  const NAME_KEY = "bingo-name";
  const MUTE_KEY = "bingo-muted";
  const SESSION_KEY = "bingo-session";

  /* ============================ persistence ========================== */
  const loadSession = () => {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); }
    catch { return null; }
  };
  const saveSession = s => {
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch {}
  };
  const clearSession = () => {
    try { localStorage.removeItem(SESSION_KEY); } catch {}
  };

  /* ============================== audio ============================== */
  try { muted = localStorage.getItem(MUTE_KEY) === "1"; } catch {}

  const audio = () => {
    if (!ac) {
      try { ac = new (window.AudioContext || window.webkitAudioContext)(); }
      catch { return null; }
    }
    if (ac.state === "suspended") ac.resume();
    return ac;
  };

  function tone(freq, delay = 0, dur = .25, type = "sine", vol = .1) {
    const a = audio(); if (!a || muted) return;
    const t = a.currentTime + delay;
    const o = a.createOscillator();
    const g = a.createGain();
    const filt = a.createBiquadFilter();
    filt.type = "lowpass";
    filt.frequency.setValueAtTime(Math.min(2400, freq * 3), t);
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + .025);
    g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    o.connect(filt); filt.connect(g); g.connect(a.destination);
    o.start(t); o.stop(t + dur + .08);
  }

  /* Pencil on paper — three layers:
     1. Friction: filtered white noise with a fibrous amplitude texture
     2. Drag: a triangle wave dropping ~280→110Hz in 50ms (graphite catching)
     3. Click: a 5ms transient for the tip touching down
     Result: a short, dry "tk-shh" that reads as graphite on paper. */
  function pencil() {
    const a = audio(); if (!a || muted) return;
    const t = a.currentTime;
    const dur = 0.12 + Math.random() * 0.04;
    const frames = Math.max(1, Math.floor(a.sampleRate * dur));

    /* --- Layer 1: friction --- */
    const buf = a.createBuffer(1, frames, a.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < frames; i++) {
      const white = Math.random() * 2 - 1;
      const p = i / frames;
      const decay = Math.pow(1 - p, 1.5);
      // Two overlapping sines give an irregular "paper fibre" texture.
      const texture =
        0.62
        + 0.24 * Math.sin(p * Math.PI * 19 + Math.random() * 0.3)
        + 0.14 * Math.sin(p * Math.PI * 41 + Math.random() * 0.5);
      d[i] = white * decay * texture;
    }
    const src = a.createBufferSource();
    src.buffer = buf;

    const bp = a.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 2600 + Math.random() * 500;
    bp.Q.value = 1.1;

    const hp = a.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 1200;

    const g = a.createGain();
    g.gain.value = 0.085;

    src.connect(bp); bp.connect(hp); hp.connect(g); g.connect(a.destination);
    src.start(t); src.stop(t + dur + 0.02);

    /* --- Layer 2: drag (the graphite pitch drop) --- */
    const drag = a.createOscillator();
    drag.type = "triangle";
    const f0 = 260 + Math.random() * 60;
    drag.frequency.setValueAtTime(f0, t);
    drag.frequency.exponentialRampToValueAtTime(f0 * 0.38, t + 0.05);

    const dragF = a.createBiquadFilter();
    dragF.type = "bandpass";
    dragF.frequency.value = 420;
    dragF.Q.value = 1.8;

    const dragG = a.createGain();
    dragG.gain.setValueAtTime(0.0001, t);
    dragG.gain.linearRampToValueAtTime(0.032, t + 0.006);
    dragG.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);

    drag.connect(dragF); dragF.connect(dragG); dragG.connect(a.destination);
    drag.start(t); drag.stop(t + 0.08);

    /* --- Layer 3: the tip touching down --- */
    const clickLen = Math.max(1, Math.floor(a.sampleRate * 0.005));
    const clickBuf = a.createBuffer(1, clickLen, a.sampleRate);
    const cd = clickBuf.getChannelData(0);
    for (let i = 0; i < clickLen; i++) {
      cd[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / clickLen, 5);
    }
    const click = a.createBufferSource();
    click.buffer = clickBuf;

    const clickF = a.createBiquadFilter();
    clickF.type = "highpass";
    clickF.frequency.value = 2500;

    const clickG = a.createGain();
    clickG.gain.value = 0.04;

    click.connect(clickF); clickF.connect(clickG); clickG.connect(a.destination);
    click.start(t);
  }

  const C4 = 261.63, D4 = 293.66, E4 = 329.63, G4 = 392, A4 = 440;
  const C5 = 523.25, E5 = 659.25, G5 = 783.99, A5 = 880, C6 = 1046.5;

  const sfx = {
    scratch: pencil,
    line(steps){
      const seq = [C5, E5, G5, A5, C6];
      seq.slice(0, Math.min(seq.length, 2 + steps)).forEach((f, i) =>
        tone(f, i * .08, .35, "sine", .09)
      );
    },
    oppLine(){ tone(G4, 0, .2, "sine", .07); tone(D4, .13, .28, "sine", .07); },
    turn(){ tone(E5, 0, .28, "sine", .09); tone(A4, .04, .34, "sine", .05); },
    receive(){ tone(1318.5, 0, .10, "sine", .06); tone(1760, .07, .14, "sine", .05); },
    send(){ tone(880, 0, .06, "triangle", .05); },
    win(){
      [C5, E5, G5, C6].forEach((f, i) => tone(f, i * .13, .55, "sine", .1));
      tone(A5, .55, 1.1, "sine", .09);
    },
    lose(){ [G4, E4, D4, C4].forEach((f, i) => tone(f, i * .16, .5, "sine", .09)); }
  };

  const buzz = p => { try { if (!muted && navigator.vibrate) navigator.vibrate(p); } catch {} };
  const syncMute = () => { $("mute").textContent = muted ? "🔇" : "🔊"; };

  /* =========================== line geometry ========================= */
  const LINE_SEQ = [0, 1, 2, 3, 4];

  function computeLines(board, cutSet) {
    const out = [];
    for (let r = 0; r < 5; r++) {
      const cells = LINE_SEQ.map(c => board[r * 5 + c]);
      if (cells.every(n => cutSet.has(n))) out.push({ key: "r" + r, cells });
    }
    for (let c = 0; c < 5; c++) {
      const cells = LINE_SEQ.map(r => board[r * 5 + c]);
      if (cells.every(n => cutSet.has(n))) out.push({ key: "c" + c, cells });
    }
    const d1 = LINE_SEQ.map(i => board[i * 5 + i]);
    if (d1.every(n => cutSet.has(n))) out.push({ key: "d1", cells: d1 });
    const d2 = LINE_SEQ.map(i => board[i * 5 + (4 - i)]);
    if (d2.every(n => cutSet.has(n))) out.push({ key: "d2", cells: d2 });
    return out;
  }

  /* ============================== feedback =========================== */
  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(t._h);
    t._h = setTimeout(() => t.classList.remove("show"), 2400);
  }
  const announce = msg => { $("live").textContent = msg; };

  function trackFresh(prev) {
    const ev = state.event;
    if (!prev || !ev || ev.seq === prev.event.seq || ev.n == null) return;
    if (ev.by === myPlayer && pendingN === ev.n) return;
    freshN = ev.n;
    clearTimeout(freshT);
    freshT = setTimeout(() => { freshN = null; }, 700);
  }

  function handleEvents(prev) {
    if (!state.event || !prev) return;
    const ev = state.event;
    if (ev.seq === prev.event.seq) return;

    const myDelta = state.lines[myPlayer] - prev.lines[myPlayer];
    const oppDelta = state.lines[1 - myPlayer] - prev.lines[1 - myPlayer];

    if (myDelta > 0) {
      toast(`You completed a line — ${state.lines[myPlayer]}/5`);
      sfx.line(myDelta);
      buzz([40, 30, 60]);
    } else if (oppDelta > 0) {
      toast(`${state.names[1 - myPlayer]} completed a line — ${state.lines[1 - myPlayer]}/5`);
      sfx.oppLine();
    } else if (ev.n != null && ev.by !== myPlayer) {
      sfx.scratch();
    }

    if (state.turn === myPlayer && prev.turn !== myPlayer && !state.finished) {
      setTimeout(() => sfx.turn(), 260);
    }
  }

  /* ============================ reactions ============================ */
  function sendReaction(text) {
    if (!state || !text) return;
    const now = Date.now();
    if (now < reactCooldownUntil) return;
    reactCooldownUntil = now + 800;
    send({ type: "react", text: String(text).slice(0, 40) });
    sfx.send();
  }

  function showReaction(from, text) {
    const mine = from === myPlayer;
    const stack = $(mine ? "reactStackR" : "reactStackL");
    if (!stack) return;

    const b = document.createElement("div");
    b.className = "react-bubble " + (mine ? "mine" : "theirs");
    if (text.length > 3) b.classList.add("custom");
    b.textContent = text;
    stack.appendChild(b);

    b.addEventListener("animationend", () => b.remove());
    // Safety net: if the animation is skipped (reduced motion), still clean up.
    setTimeout(() => { if (b.parentNode) b.remove(); }, 3200);
  }

  function wireReactBar() {
    const bar = $("reactBar");
    const input = $("reactInput");
    if (!bar || !input) return;

    bar.querySelectorAll(".react-emoji").forEach(btn => {
      btn.addEventListener("click", () => sendReaction(btn.dataset.text || btn.textContent));
    });

    input.addEventListener("keydown", e => {
      if (e.key === "Enter") {
        const v = input.value.trim();
        if (v) {
          sendReaction(v);
          input.value = "";
          input.blur();
        }
      } else if (e.key === "Escape") {
        input.value = "";
        input.blur();
      }
    });
  }

  /* ============================== socket ============================= */
  const socketURL = () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
  const inviteUrl = () => location.origin + location.pathname + "?room=" + roomCode;
  const send = m => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
    else toast("Not connected yet.");
  };

  function connect() {
    ws = new WebSocket(socketURL());

    ws.onopen = () => {
      const s = loadSession();
      if (s && s.code && s.token) {
        rejoining = true;
        send({
          type: "rejoin",
          code: s.code,
          token: s.token,
          name: $("name").value.trim() || s.name || ""
        });
      }
    };

    ws.onclose = () => {
      setTimeout(() => { if (ws.readyState === WebSocket.CLOSED) connect(); }, 2000);
    };
    ws.onerror = () => toast("Connection error.");

    ws.onmessage = e => {
      let m;
      try { m = JSON.parse(e.data); }
      catch { return; }

      if (m.type === "error") {
        if (pendingN != null) { pendingN = null; render(); }
        if (rejoining) {
          rejoining = false;
          clearSession();
          $("resumeChip").hidden = true;
          toast("That game is no longer available.");
        } else {
          toast(m.message);
        }
        return;
      }

      if (m.type === "reaction") {
        showReaction(m.from, m.text);
        if (m.from !== myPlayer) sfx.receive();
        return;
      }

      if (m.type === "joined") {
        rejoining = false;
        myPlayer = m.player;
        roomCode = m.code;
        $("resumeChip").hidden = true;
        $("roomTag").hidden = false;
        $("roomCode").textContent = roomCode;
        $("leave").hidden = false;
        history.replaceState(null, "", `?room=${roomCode}`);
        saveSession({
          code: roomCode, token: m.token,
          player: myPlayer, name: $("name").value.trim()
        });
        if (myPlayer === 0 && !m.resumed) showInvite();
        if (m.resumed) toast("Reconnected to your game.");
        return;
      }

      if (m.type === "state") {
        const prev = state;
        state = m;
        trackFresh(prev);
        render();
        handleEvents(prev);
      }
    };
  }

  function showInvite() {
    $("inviteCard").classList.add("show");
    $("inviteCode").textContent = roomCode;
    $("inviteLink").textContent = inviteUrl();
  }

  /* ============================== render ============================= */
  function render() {
    document.body.classList.add("game-active");
    $("lobby").hidden = true;
    $("game").hidden = false;

    if (pendingN != null && state.cut.includes(pendingN)) pendingN = null;

    const waiting = !(state.playersConnected[0] && state.playersConnected[1]);
    const finished = state.finished;
    const myTurn = !waiting && !finished && state.turn === myPlayer && pendingN == null;

    const note = $("turnNote");
    let noteState = "idle";
    let noteText = "";
    if (finished) {
      noteState = "ended";
      noteText = `${state.names[state.winner]} wins`;
    } else if (waiting && state.started) {
      noteState = "waiting";
      noteText = "Opponent disconnected — waiting to reconnect";
    } else if (waiting) {
      noteState = "waiting";
      noteText = "Waiting for your friend…";
    } else if (pendingN != null) {
      noteState = "theirs";
      noteText = `Calling ${pendingN}…`;
    } else if (myTurn) {
      noteState = "mine";
      noteText = "Your turn — tap a number";
    } else {
      noteState = "theirs";
      noteText = `${state.names[state.turn]} is choosing…`;
    }
    note.dataset.state = noteState;
    $("turnText").textContent = noteText;

    document.body.classList.toggle("turn-me", myTurn);
    document.body.classList.toggle("turn-them", !waiting && !finished && !myTurn);

    const board = $("scoreboard");
    if (!waiting && state.wins) {
      board.hidden = false;
      $("sbMeWins").textContent = state.wins[myPlayer];
      $("sbThemWins").textContent = state.wins[1 - myPlayer];
    } else {
      board.hidden = true;
    }

    $("n1").textContent = state.names[myPlayer];
    $("n2").textContent = state.names[1 - myPlayer];
    $("l1").textContent = state.lines[myPlayer];
    $("l2").textContent = state.lines[1 - myPlayer];
    $("w1").textContent = state.wins ? state.wins[myPlayer] : 0;
    $("w2").textContent = state.wins ? state.wins[1 - myPlayer] : 0;

    updateBingoTracker($("bingo1"), state.words[myPlayer]);
    updateBingoTracker($("bingo2"), state.words[1 - myPlayer]);

    $("obName").textContent = state.names[1 - myPlayer];
    $("obLines").textContent = state.lines[1 - myPlayer];
    updateBingoTracker($("obTrack"), state.words[1 - myPlayer]);

    const myBoard = state.boards[myPlayer];
    const oppBoard = state.boards[1 - myPlayer];
    const cutSet = new Set(state.cut);

    const myLines = computeLines(myBoard, cutSet);
    const oppLines = (finished && oppBoard) ? computeLines(oppBoard, cutSet) : [];

    const myPrev = firstState ? new Set(myLines.map(l => l.key)) : prevLineKeys[myPlayer];
    const oppPrev = firstState ? new Set(oppLines.map(l => l.key)) : prevLineKeys[1 - myPlayer];

    renderBoard($("board1"), myBoard, true);
    renderBoard($("board2"), oppBoard || Array(25).fill(""), false);
    renderStrikes($("strikes1"), myLines, myPrev);
    renderStrikes($("strikes2"), oppLines, oppPrev);

    prevLineKeys[myPlayer] = new Set(myLines.map(l => l.key));
    prevLineKeys[1 - myPlayer] = new Set(oppLines.map(l => l.key));
    firstState = false;

    $("sheet1").classList.toggle("winner", finished && state.winner === myPlayer);
    $("sheet2").classList.toggle("winner", finished && state.winner !== myPlayer);
    $("cover2").hidden = finished;

    $("game").classList.toggle("finished", finished);
    $("playAgain").hidden = !finished;

    if (myTurn && lastTurnAnnounced !== "me") { announce("Your turn"); lastTurnAnnounced = "me"; }
    else if (!myTurn && !waiting && !finished && lastTurnAnnounced !== "them") {
      announce(`${state.names[state.turn]}'s turn`);
      lastTurnAnnounced = "them";
    }
    document.title = (myTurn && document.hidden)
      ? "● Your turn — BINGO"
      : "BINGO — Two sheets, one game";

    scheduleBoardFit();
  }

  function updateBingoTracker(el, words) {
    if (!el) return;
    [...el.children].forEach((node, i) => {
      node.classList.toggle("done", words.includes(letters[i]));
    });
  }

  function renderBoard(el, board, isOwn) {
    const cut = new Set(state.cut);
    const waiting = !(state.playersConnected[0] && state.playersConnected[1]);
    const myTurn = isOwn && !waiting && myPlayer === state.turn && !state.finished && pendingN == null;

    if (el.children.length !== 25) {
      el.innerHTML = "";
      for (let i = 0; i < 25; i++) {
        const c = document.createElement("button");
        c.type = "button";
        c.className = "cell";
        c.setAttribute("role", "gridcell");
        c.tabIndex = i === 0 ? 0 : -1;
        const num = document.createElement("span");
        num.className = "num";
        c.appendChild(num);
        c.addEventListener("focus", () => {
          [...el.children].forEach(x => x.tabIndex = -1);
          c.tabIndex = 0;
        });
        el.appendChild(c);
      }
      el.addEventListener("keydown", e => handleArrowKeys(e, el));
    }

    board.forEach((n, i) => {
      const b = el.children[i];
      const num = b.firstChild;
      const isCut = cut.has(n);

      let cls = "cell";
      if (isCut) cls += " cut";
      if (isOwn && pendingN === n) cls += " pending";
      if (isOwn && !isCut && !myTurn) cls += " disabled";
      if (isCut && n === freshN) cls += " fresh";
      if (b.className !== cls) b.className = cls;

      const txt = String(n);
      if (num.textContent !== txt) num.textContent = txt;

      const label = `${n}, ${isCut ? "crossed off" : "uncut"}${isOwn && !isCut && myTurn ? ", press to call" : ""}`;
      if (b.getAttribute("aria-label") !== label) b.setAttribute("aria-label", label);

      b.disabled = !isOwn || !myTurn;
      b.onclick = () => {
        if (!myTurn || isCut || pendingN != null) return;
        sfx.scratch();
        pendingN = n;
        b.classList.add("pending");
        send({ type: "call", number: n });
      };
    });
  }

  function renderStrikes(el, lines, prevKeys) {
    const present = new Set();
    lines.forEach(l => {
      present.add(l.key);
      if (el.querySelector(`[data-line="${l.key}"]`)) return;

      const s = document.createElement("div");
      s.className = "strike";

      if (l.key[0] === "r") {
        s.classList.add("row");
        s.style.setProperty("--idx", l.key.slice(1));
      } else if (l.key[0] === "c") {
        s.classList.add("col");
        s.style.setProperty("--idx", l.key.slice(1));
      } else {
        s.classList.add("diag", l.key);
      }
      if (!prevKeys.has(l.key)) s.classList.add("new");

      s.dataset.line = l.key;
      el.appendChild(s);
    });

    [...el.children].forEach(c => {
      if (!present.has(c.dataset.line)) c.remove();
    });
  }

  function handleArrowKeys(e, el) {
    const cells = [...el.children];
    const idx = cells.indexOf(document.activeElement);
    if (idx < 0) return;
    const r = Math.floor(idx / 5), c = idx % 5;
    let next = -1;
    if (e.key === "ArrowUp" && r > 0) next = idx - 5;
    else if (e.key === "ArrowDown" && r < 4) next = idx + 5;
    else if (e.key === "ArrowLeft" && c > 0) next = idx - 1;
    else if (e.key === "ArrowRight" && c < 4) next = idx + 1;
    else if (e.key === "Home") next = idx - c;
    else if (e.key === "End") next = idx - c + 4;
    if (next >= 0) { e.preventDefault(); cells[next].focus(); }
  }

  /* ========================== board fitting ========================== */
  let fitScheduled = false;
  function scheduleBoardFit() {
    if (fitScheduled) return;
    fitScheduled = true;
    requestAnimationFrame(() => {
      fitScheduled = false;
      fitBoards();
    });
  }

  function fitBoards() {
    const game = $("game");
    if (!game || game.hidden) return;

    const sheets = [...game.querySelectorAll(".sheet")].filter(s => s.offsetParent !== null);
    if (!sheets.length) return;

    const gameRect = game.getBoundingClientRect();
    const cs = getComputedStyle(game);
    const isColumn = cs.flexDirection === "column";
    const gap = parseFloat(cs.gap) || 0;
    const n = sheets.length;

    const cellByW = isColumn
      ? gameRect.width
      : (gameRect.width - gap * (n - 1)) / n;
    const cellByH = isColumn
      ? (gameRect.height - gap * (n - 1)) / n
      : gameRect.height;

    sheets.forEach(sheet => {
      const wrap = sheet.querySelector(".board-wrap");
      if (!wrap) return;

      const scs = getComputedStyle(sheet);
      const pT = parseFloat(scs.paddingTop) || 0;
      const pB = parseFloat(scs.paddingBottom) || 0;
      const pL = parseFloat(scs.paddingLeft) || 0;
      const pR = parseFloat(scs.paddingRight) || 0;

      let chrome = 0;
      for (const sel of [".sheet-head", ".bingo-track", ".sheet-foot"]) {
        const el = sheet.querySelector(sel);
        if (!el || el.offsetParent === null) continue;
        const ecs = getComputedStyle(el);
        chrome += el.getBoundingClientRect().height;
        chrome += (parseFloat(ecs.marginTop) || 0);
        chrome += (parseFloat(ecs.marginBottom) || 0);
      }

      const availH = cellByH - pT - pB - chrome;
      const availW = cellByW - pL - pR;
      const size = Math.max(100, Math.floor(Math.min(availH, availW)));
      wrap.style.width = size + "px";
      wrap.style.height = size + "px";
    });
  }

  window.addEventListener("resize", scheduleBoardFit);
  window.addEventListener("orientationchange", scheduleBoardFit);

  /* ============================== win ================================ */
  function celebrate() {
    const me = state.winner === myPlayer;
    me ? sfx.win() : sfx.lose();
    buzz(me ? [80, 50, 80, 50, 200] : [200]);
    if (me) confetti();
  }

  function confetti() {
    document.querySelectorAll(".confetti").forEach(x => x.remove());
    const cols = ["#c4342a", "#2f5ba4", "#4e7a52", "#f2c94c"];
    for (let i = 0; i < 20; i++) {
      const x = document.createElement("div");
      x.className = "confetti";
      x.style.cssText =
        `position:fixed;width:8px;height:12px;top:-24px;pointer-events:none;z-index:35;` +
        `left:${20 + Math.random() * 60}vw;background:${cols[i % 4]};border-radius:1.5px;`;
      document.body.appendChild(x);
      x.animate(
        [
          { transform: "translateY(0) rotate(0deg)", opacity: .85 },
          { transform: `translate(${(Math.random() - .5) * 160}px, ${160 + Math.random() * 200}px) rotate(${(Math.random() - .5) * 220}deg)`, opacity: 0 }
        ],
        { duration: 850 + Math.random() * 450, easing: "ease-out", fill: "forwards" }
      ).onfinish = () => x.remove();
    }
  }

  /* ============================== tabs / url ========================= */
  function switchTab(tab) {
    $("tabs").dataset.active = tab;
    document.querySelectorAll(".tab").forEach(b =>
      b.classList.toggle("active", b.dataset.tab === tab)
    );
    $("pane-create").classList.toggle("active", tab === "create");
    $("pane-join").classList.toggle("active", tab === "join");
  }

  function initFromUrl() {
    const urlRoom = (new URLSearchParams(location.search).get("room") || "").toUpperCase();
    if (!urlRoom) return;
    $("code").value = urlRoom;
    const s = loadSession();
    if (!s || s.code !== urlRoom) {
      switchTab("join");
      setTimeout(() => $("code").focus(), 120);
    }
  }

  /* ============================== wiring ============================= */
  try { const s = localStorage.getItem(NAME_KEY); if (s) $("name").value = s; } catch {}
  $("name").addEventListener("input", e => {
    try { localStorage.setItem(NAME_KEY, e.target.value); } catch {}
  });

  $("tabs").addEventListener("click", e => {
    const btn = e.target.closest(".tab");
    if (!btn) return;
    switchTab(btn.dataset.tab);
    sfx.send();
    if (btn.dataset.tab === "join") setTimeout(() => $("code").focus(), 60);
  });

  $("create").onclick = () => {
    const name = $("name").value.trim();
    if (!name) return toast("Enter your name first.");
    send({ type: "create", name });
  };

  $("join").onclick = () => {
    const name = $("name").value.trim();
    const code = $("code").value.trim().toUpperCase();
    if (!name) return toast("Enter your name first.");
    if (code.length !== 6) return toast("Enter the 6-character game code.");
    send({ type: "join", code, name });
  };

  $("copyInviteLobby").onclick = async () => {
    try { await navigator.clipboard.writeText(`Join my BINGO game: ${inviteUrl()}`); toast("Invite link copied!"); }
    catch { toast(inviteUrl()); }
  };

  $("nativeShare").onclick = async () => {
    if (navigator.share) {
      try { await navigator.share({
        title: "Join my BINGO game",
        text: `Join my BINGO game — room ${roomCode}`,
        url: inviteUrl()
      }); } catch {}
    } else {
      try { await navigator.clipboard.writeText(inviteUrl()); toast("Invite copied!"); }
      catch { toast(inviteUrl()); }
    }
  };

  $("roomTag").onclick = async () => {
    if (!roomCode) return;
    try { await navigator.clipboard.writeText(`Join my BINGO game: ${inviteUrl()}`); toast("Invite copied!"); }
    catch { toast(inviteUrl()); }
  };

  $("playAgain").onclick = () => send({ type: "restart" });

  $("leave").onclick = () => {
    clearSession();
    try { ws && ws.close(); } catch {}
    location.href = location.pathname;
  };

  $("code").addEventListener("input", e => {
    e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
  });
  $("name").addEventListener("keydown", e => { if (e.key === "Enter") $("create").click(); });
  $("code").addEventListener("keydown", e => { if (e.key === "Enter") $("join").click(); });

  $("mute").onclick = () => {
    muted = !muted;
    try { localStorage.setItem(MUTE_KEY, muted ? "1" : "0"); } catch {}
    syncMute();
    if (!muted) { audio(); sfx.send(); }
  };

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    document.title = (state && state.turn === myPlayer && !state.finished)
      ? "● Your turn — BINGO"
      : "BINGO — Two sheets, one game";
  });

  document.addEventListener("pointerdown", audio, { once: true });

  /* Fire the win chime + confetti exactly once per finish. */
  let lastFinished = false;
  const _render = render;
  render = function () {
    const wasFinished = lastFinished;
    _render();
    lastFinished = !!(state && state.finished);
    if (lastFinished && !wasFinished) celebrate();
  };

  syncMute();
  initFromUrl();
  wireReactBar();
  connect();
})();