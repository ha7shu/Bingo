(() => {
  "use strict";

  /* ============================== state ============================== */
  let ws = null;
  let myPlayer = null;
  let roomCode = "";
  let state = null;
  let rejoining = false;
  let reconnectDelay = 1000;
  let leaving = false;
  let offlineShown = false;
  let lastNoteText = null;

  // Connection liveness
  let lastMsgAt = Date.now();
  let reconnectTimer = null;
  let callTimer = null;
  let wakeTimer = null;

  let muted = false;
  let ac = null;

  let firstState = true;
  let prevLineKeys = [new Set(), new Set()];
  let freshN = null, freshT = null;
  let lastTurnAnnounced = null;
  let pendingN = null;

  // Number-roll intro: fire once per fresh board.
  let shouldRoll = false;
  let lastEventSeq = -1;

  let chatOpen = false;
  let unread = 0;
  let renderedChatCount = 0;
  let chatCooldownUntil = 0;

  const $ = id => document.getElementById(id);
  const letters = ["B", "I", "N", "G", "O"];
  const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const retrigger = (el, cls) => {
    el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls);
  };
  function rejectTap(el) {
    if (el) retrigger(el, "shake");
    buzz([25, 35, 25, 35, 45]);
  }
  function setNum(el, v) {
    const s = String(v);
    if (el.textContent === s) return;
    el.textContent = s;
    if (!firstState) retrigger(el, "bump");
  }

  const NAME_KEY = "bingo-name";
  const MUTE_KEY = "bingo-muted";
  const SESSION_KEY = "bingo-session";

  const CHAT_COOLDOWN = 650;
  const CHAT_SCROLL_SLACK = 60;

  /* ============================ persistence ========================== */
  const loadSession = () => {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); }
    catch { return null; }
  };
  const saveSession = s => {
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch { }
  };
  const clearSession = () => {
    try { localStorage.removeItem(SESSION_KEY); } catch { }
  };

  /* ============================== audio ============================== */
  try { muted = localStorage.getItem(MUTE_KEY) === "1"; } catch { }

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

  /* ---------------- pencil on paper (fully synthesised) ----------------
     A real graphite stroke is not a smooth hiss. It is:
       1. gritty, band-limited noise (graphite grains catching paper fibres)
       2. "stick-slip": the tip grabs and releases ~50-90 times a second,
          which gives the rasping, ratchety texture
       3. a speed profile: the hand accelerates then slows, so loudness and
          brightness rise and fall across the stroke
       4. a soft, low "tap" when the tip lands, and a faint paper body
     Each cross-off is two strokes (the two diagonals of the X), every one
     randomised so no two taps sound identical. No audio file needed.
     TUNING: raise/lower PENCIL_VOL; make strokes longer/shorter by changing
     the dur values in pencil().
  ------------------------------------------------------------------------ */
  const PENCIL_VOL = 0.9;

  function pencilStroke(a, t, dur, reverse) {
    const sr = a.sampleRate;
    const n = Math.max(8, Math.floor(sr * dur));
    const buf = a.createBuffer(1, n, sr);
    const d = buf.getChannelData(0);

    const skew = 0.8 + Math.random() * 0.5;           // where the hand is fastest
    const slipRate = 48 + Math.random() * 40;         // stick-slip frequency (Hz)
    let slipPh = Math.random();
    let grain = 0.6, grainGoal = 0.6, grainLeft = 0;
    let prev = 0;
    const tapLen = Math.floor(sr * 0.009);

    for (let i = 0; i < n; i++) {
      const q = reverse ? 1 - i / n : i / n;
      const v = Math.pow(Math.max(0, Math.sin(Math.PI * Math.pow(q, skew))), 0.75);

      slipPh += (slipRate * (0.5 + v)) / sr;          // faster hand -> faster slips
      const slip = 0.4 + 0.6 * Math.pow(1 - (slipPh - Math.floor(slipPh)), 1.6);

      if (grainLeft-- <= 0) {                         // ~500-1100 Hz grit flutter
        grainGoal = 0.3 + Math.random() * 0.7;
        grainLeft = Math.floor(sr / (500 + Math.random() * 600));
      }
      grain += (grainGoal - grain) * 0.25;

      let w = Math.random() * 2 - 1;
      if (Math.random() < 0.015) w += (Math.random() * 2 - 1) * 2.2;  // crackle
      const bright = w - prev * 0.6; prev = w;        // tilt the noise bright
      let x = bright * v * slip * grain;
      if (i < tapLen) x += (Math.random() * 2 - 1) * 0.6 * (1 - i / tapLen);  // tip landing
      d[i] = Math.tanh(x * 1.3) * 0.75;
    }

    const rate = 0.94 + Math.random() * 0.14;
    const len = dur / rate;

    const src = a.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;

    const hp = a.createBiquadFilter();
    hp.type = "highpass"; hp.frequency.value = 1400; hp.Q.value = 0.7;
    const peak = a.createBiquadFilter();              // graphite "bite"
    peak.type = "peaking"; peak.frequency.value = 3300; peak.gain.value = 5; peak.Q.value = 0.9;
    const lp = a.createBiquadFilter();                // brightness follows hand speed
    lp.type = "lowpass"; lp.Q.value = 0.6;
    lp.frequency.setValueAtTime(5000, t);
    lp.frequency.linearRampToValueAtTime(7500, t + len * 0.45);
    lp.frequency.linearRampToValueAtTime(4000, t + len);

    const body = a.createBiquadFilter();              // paper body + tap thump
    body.type = "lowpass"; body.frequency.value = 850;
    const bodyG = a.createGain(); bodyG.gain.value = 0.3;

    const out = a.createGain();
    out.gain.value = PENCIL_VOL * (0.85 + Math.random() * 0.3);

    src.connect(hp); hp.connect(peak); peak.connect(lp); lp.connect(out);
    src.connect(body); body.connect(bodyG); bodyG.connect(out);
    out.connect(a.destination);
    src.start(t);
    src.stop(t + len + 0.02);
  }

  // One cross-off = two strokes, like drawing an X.
  function pencil() {
    const a = audio(); if (!a || muted) return;
    const t = a.currentTime + 0.004;
    pencilStroke(a, t, 0.115 + Math.random() * 0.04, false);
    pencilStroke(a, t + 0.14, 0.095 + Math.random() * 0.04, true);
  }

  const C4 = 261.63, D4 = 293.66, E4 = 329.63, G4 = 392, A4 = 440;
  const C5 = 523.25, E5 = 659.25, G5 = 783.99, A5 = 880, C6 = 1046.5;

  const sfx = {
    scratch: pencil,
    line(steps, off = 0) {
      const seq = [C5, E5, G5, A5, C6];
      seq.slice(0, Math.min(seq.length, 2 + steps)).forEach((f, i) =>
        tone(f, off + i * .08, .35, "sine", .09)
      );
    },
    oppLine(off = 0) { tone(G4, off, .2, "sine", .07); tone(D4, off + .13, .28, "sine", .07); },
    chatIn() { tone(1318.5, 0, .10, "sine", .05); tone(1760, .07, .14, "sine", .04); },
    chatOut() { tone(880, 0, .07, "triangle", .04); },
    win() {
      [C5, E5, G5, C6].forEach((f, i) => tone(f, i * .13, .55, "sine", .1));
      tone(A5, .55, 1.1, "sine", .09);
    },
    lose() { [G4, E4, D4, C4].forEach((f, i) => tone(f, i * .16, .5, "sine", .09)); },
    draw() { [E5, C5, A4].forEach((f, i) => tone(f, i * .14, .6, "sine", .08)); }
  };

  const buzz = p => { try { if (!muted && navigator.vibrate) navigator.vibrate(p); } catch { } };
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

  const capLines = n => Math.min(5, n);

  function handleEvents(prev) {
    if (!state.event || !prev) return;
    const ev = state.event;
    if (ev.seq === prev.event.seq) return;

    // The pencil always plays for the opponent's call.
    // (Your own taps play it instantly in the cell onclick.)
    const theirCall = ev.n != null && ev.by !== myPlayer;
    if (theirCall) sfx.scratch();

    // The call that ends the round: let the result speak. No line chimes or
    // "completed a line" toasts here, they used to clash with the win / lose /
    // draw jingle, and in a draw only your own line was ever announced.
    if (state.finished && !prev.finished) {
      if (state.winner === myPlayer) toast("Bingo, you win!");
      else if (state.winner === 1 - myPlayer) toast(`${state.names[state.winner]} wins`);
      else toast("It's a draw: both sheets reached five lines");
      return;
    }

    const myDelta = state.lines[myPlayer] - prev.lines[myPlayer];
    const oppDelta = state.lines[1 - myPlayer] - prev.lines[1 - myPlayer];
    const lag = theirCall ? 0.3 : 0.12;   // let the pencil be heard before the chime

    if (myDelta > 0) {
      toast(oppDelta > 0
        ? "Both sheets gained a line"
        : `You completed a line — ${capLines(state.lines[myPlayer])}/5`);
      sfx.line(myDelta, lag);
      if (oppDelta > 0) sfx.oppLine(lag + 0.55);
      buzz([40, 30, 60]);
    } else if (oppDelta > 0) {
      toast(`${state.names[1 - myPlayer]} completed a line — ${capLines(state.lines[1 - myPlayer])}/5`);
      sfx.oppLine(lag);
    }
  }

  /* ============================== chat =============================== */
  function setChatOpen(open) {
    chatOpen = open;
    const panel = $("chatPanel");
    const toggle = $("chatToggle");
    if (!panel || !toggle) return;
    panel.hidden = !open;
    panel.classList.toggle("open", open);
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      unread = 0;
      renderBadge();
      setTimeout(() => $("chatInput")?.focus(), 80);
      scrollChatToBottom();
    }
  }

  function renderBadge() {
    const b = $("chatBadge");
    if (!b) return;
    if (unread > 0 && !chatOpen) {
      b.textContent = unread > 9 ? "9+" : String(unread);
      b.hidden = false;
    } else {
      b.hidden = true;
    }
  }

  function scrollChatToBottom() {
    const log = $("chatLog");
    if (log) log.scrollTop = log.scrollHeight;
  }

  function appendChatMessage(from, text, animate) {
    const log = $("chatLog");
    if (!log) return;

    const nearBottom =
      log.scrollHeight - log.scrollTop - log.clientHeight < CHAT_SCROLL_SLACK;

    const mine = from === myPlayer;
    const wrap = document.createElement("div");
    wrap.className = "chat-msg " + (mine ? "mine" : "theirs") + (animate ? " new" : "");

    const bubble = document.createElement("div");
    bubble.className = "chat-bubble";
    const isEmoji = text.length <= 4 &&
      /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(text);
    if (isEmoji) bubble.classList.add("emoji");
    bubble.textContent = text;

    if (!isEmoji) {
      const sender = document.createElement("span");
      sender.className = "chat-sender";
      sender.textContent = mine ? "You" : (state?.names[1 - myPlayer] || "Them");
      wrap.appendChild(sender);
    }
    wrap.appendChild(bubble);
    log.appendChild(wrap);

    while (log.children.length > 200) log.removeChild(log.firstChild);

    if (animate && nearBottom) scrollChatToBottom();
  }

  function renderFullChat(chat) {
    const log = $("chatLog");
    if (!log) return;
    log.innerHTML = "";
    (chat || []).forEach(m => appendChatMessage(m.from, m.text, false));
    scrollChatToBottom();
    renderedChatCount = (chat || []).length;
  }

  function sendChat(text) {
    const v = String(text || "").trim();
    if (!v) return;
    if (Date.now() < chatCooldownUntil) return;
    if (state && (!state.playersConnected[0] || !state.playersConnected[1])) {
      toast("Waiting for your friend to connect.");
      return;
    }
    chatCooldownUntil = Date.now() + CHAT_COOLDOWN;
    send({ type: "chat", text: v.slice(0, 80) });
    sfx.chatOut();
  }

  function wireChat() {
    const toggle = $("chatToggle");
    const close = $("chatClose");
    const form = $("chatForm");
    const input = $("chatInput");
    const quick = $("chatQuick");

    toggle?.addEventListener("click", () => setChatOpen(!chatOpen));
    close?.addEventListener("click", () => setChatOpen(false));

    form?.addEventListener("submit", e => {
      e.preventDefault();
      const v = input.value.trim();
      if (!v) return;
      sendChat(v);
      input.value = "";
    });

    quick?.querySelectorAll("button").forEach(btn => {
      btn.addEventListener("click", () => sendChat(btn.dataset.text || btn.textContent));
    });

    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && chatOpen) setChatOpen(false);
    });

    document.addEventListener("pointerdown", e => {
      if (!chatOpen) return;
      const panel = $("chatPanel");
      const toggle = $("chatToggle");
      if (panel.contains(e.target) || toggle.contains(e.target)) return;
      setChatOpen(false);
    });
  }

  /* ============================== socket ============================= */
  const socketURL = () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
  const inviteUrl = () => location.origin + location.pathname + "?room=" + roomCode;
  const send = m => {
    if (ws && ws.readyState === WebSocket.OPEN) { ws.send(JSON.stringify(m)); return true; }
    toast("Not connected yet.");
    return false;
  };

  function connect() {
    ws = new WebSocket(socketURL());

    // Free hosting sleeps when idle; the first connection can hang for a while.
    clearTimeout(wakeTimer);
    wakeTimer = setTimeout(() => {
      if (ws && ws.readyState === WebSocket.CONNECTING) {
        toast("Waking the server up — this can take up to a minute…");
      }
    }, 3500);

    ws.onopen = () => {
      clearTimeout(wakeTimer);
      lastMsgAt = Date.now();
      reconnectDelay = 1000;
      offlineShown = false;
      const s = loadSession();
      const urlRoom = (new URLSearchParams(location.search).get("room") || "").toUpperCase();
      if (s && s.code && s.token && (!urlRoom || urlRoom === s.code)) {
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
      if (pendingN != null) { pendingN = null; if (state) render(); }
      if (leaving) return;
      if (!offlineShown) { offlineShown = true; toast("Connection lost — reconnecting…"); }
      const d = reconnectDelay;
      reconnectDelay = Math.min(15000, Math.round(reconnectDelay * 1.7));
      reconnectTimer = setTimeout(connect, d);
    };
    ws.onerror = () => { };

    ws.onmessage = e => {
      let m;
      try { m = JSON.parse(e.data); }
      catch { return; }

      lastMsgAt = Date.now();
      if (m.type === "pong") return;

      if (m.type === "error") {
        if (pendingN != null) { pendingN = null; render(); }
        if (rejoining) {
          rejoining = false;
          if (m.message === "Session expired.") {
            clearSession();
            $("resumeChip").hidden = true;
            toast("That game is no longer available.");
            if (state) { leaving = true; setTimeout(() => { location.href = location.pathname; }, 1400); }
          } else {
            toast(m.message);
          }
        } else {
          toast(m.message);
        }
        return;
      }

      if (m.type === "chat") {
        appendChatMessage(m.from, m.text, true);
        renderedChatCount++;
        if (m.from !== myPlayer) {
          if (!chatOpen) { unread++; renderBadge(); }
          sfx.chatIn();
        }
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

        // A fresh board ships with n === null: seq 0 on first state, or a
        // restart event. Any state carrying a real number is a call — no roll.
        if (state.event && state.event.n === null && state.event.seq !== lastEventSeq) {
          shouldRoll = true;
        }
        if (state.event) lastEventSeq = state.event.seq;

        trackFresh(prev);
        render();

        // The server only ships the chat history on join / rejoin. Live
        // messages arrive as their own "chat" frames.
        if (Array.isArray(m.chat)) renderFullChat(m.chat);

        handleEvents(prev);
      }
    };
  }

  /* ======================== connection liveness ======================= */
  // Drop the current socket (even a silently dead one) and open a fresh one.
  // The rejoin that follows brings back the authoritative game state.
  function forceReconnect() {
    if (leaving) return;
    const old = ws;
    if (old) {
      old.onopen = old.onmessage = old.onclose = old.onerror = null;
      try { old.close(); } catch { }
    }
    clearTimeout(callTimer);
    if (pendingN != null) { pendingN = null; if (state) render(); }
    clearTimeout(reconnectTimer);
    connect();
  }

  function checkAlive() {
    if (leaving || !ws) return;
    if (ws.readyState === WebSocket.CONNECTING) return;
    if (ws.readyState !== WebSocket.OPEN) return forceReconnect();
    const mark = lastMsgAt;
    try { ws.send(JSON.stringify({ type: "ping" })); } catch { }
    setTimeout(() => { if (lastMsgAt === mark) forceReconnect(); }, 2500);
  }

  setInterval(() => {
    if (leaving || !ws || ws.readyState !== WebSocket.OPEN) return;
    if (Date.now() - lastMsgAt > 25000) return forceReconnect();
    try { ws.send(JSON.stringify({ type: "ping" })); } catch { }
  }, 8000);

  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkAlive(); });
  window.addEventListener("online", checkAlive);
  window.addEventListener("pageshow", checkAlive);

  function showInvite() {
    $("inviteCard").classList.add("show");
    $("inviteCode").textContent = roomCode;
    $("inviteLink").textContent = inviteUrl();
  }

  /* ============================== render ============================= */
  function baseRender() {
    document.body.classList.add("game-active");
    $("lobby").hidden = true;
    $("game").hidden = false;

    if (pendingN != null && state.cut.includes(pendingN)) pendingN = null;

    const waiting = !(state.playersConnected[0] && state.playersConnected[1]);
    const finished = state.finished;
    const hasWinner = state.winner === 0 || state.winner === 1;
    const myTurn = !waiting && !finished && state.turn === myPlayer && pendingN == null;

    let noteState = "idle";
    let noteText = "";
    if (finished) {
      noteState = "ended";
      noteText = hasWinner ? `${state.names[state.winner]} wins` : "It's a draw";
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
    $("turnBanner").dataset.state = noteState;
    if (noteText !== lastNoteText) {
      lastNoteText = noteText;
      const bannerText = $("turnBannerText");
      bannerText.textContent = noteText;
      if (!firstState) retrigger(bannerText, "swap");
    }
    renderFeed();

    document.body.classList.toggle("turn-me", myTurn);
    document.body.classList.toggle("turn-them", !waiting && !finished && !myTurn);

    const scoreboard = $("scoreboard");
    if (!waiting && state.wins) {
      scoreboard.hidden = false;
      setNum($("sbMeWins"), state.wins[myPlayer]);
      setNum($("sbThemWins"), state.wins[1 - myPlayer]);
    } else {
      scoreboard.hidden = true;
    }

    $("n1").textContent = state.names[myPlayer];
    $("n2").textContent = state.names[1 - myPlayer];
    setNum($("l1"), capLines(state.lines[myPlayer]));
    setNum($("l2"), capLines(state.lines[1 - myPlayer]));
    setNum($("w1"), state.wins ? state.wins[myPlayer] : 0);
    setNum($("w2"), state.wins ? state.wins[1 - myPlayer] : 0);

    updateBingoTracker($("bingo1"), state.words[myPlayer]);
    updateBingoTracker($("bingo2"), state.words[1 - myPlayer]);

    $("obName").textContent = state.names[1 - myPlayer];
    setNum($("obLines"), capLines(state.lines[1 - myPlayer]));
    updateBingoTracker($("obTrack"), state.words[1 - myPlayer]);

    const myBoard = state.boards[myPlayer];
    const oppBoard = state.boards[1 - myPlayer];
    const serverCut = new Set(state.cut);

    const myCut = pendingN != null && !serverCut.has(pendingN)
      ? new Set([...state.cut, pendingN])
      : serverCut;

    const myLines = computeLines(myBoard, myCut);
    const oppLines = (finished && oppBoard) ? computeLines(oppBoard, serverCut) : [];

    const myPrev = firstState ? new Set(myLines.map(l => l.key)) : prevLineKeys[myPlayer];
    const oppPrev = firstState ? new Set(oppLines.map(l => l.key)) : prevLineKeys[1 - myPlayer];

    renderBoard($("board1"), myBoard, true, myCut);
    renderBoard($("board2"), oppBoard || Array(25).fill(""), false, serverCut);

    // Fresh board → roll the numbers in. Guarded so a mid-game re-render
    // (a call, a reconnect) never re-triggers it.
    if (shouldRoll) {
      shouldRoll = false;
      rollBoardNumbers($("board1"));
      if (state.boards[1 - myPlayer]) rollBoardNumbers($("board2"));
    }

    renderStrikes($("strikes1"), myLines, myPrev);
    renderStrikes($("strikes2"), oppLines, oppPrev);

    prevLineKeys[myPlayer] = new Set(myLines.map(l => l.key));
    prevLineKeys[1 - myPlayer] = new Set(oppLines.map(l => l.key));
    firstState = false;

    // A draw gets no winner stamp on either sheet.
    $("sheet1").classList.toggle("winner", finished && hasWinner && state.winner === myPlayer);
    $("sheet2").classList.toggle("winner", finished && hasWinner && state.winner !== myPlayer);
    $("cover2").classList.toggle("lifted", finished);

    // A draw gets its own neutral stamp on both sheets.
    const isDraw = finished && !hasWinner;
    $("sheet1").classList.toggle("draw", isDraw);
    $("sheet2").classList.toggle("draw", isDraw);
    document.querySelectorAll(".stamp-win text").forEach((t, i) => {
      const want = isDraw ? (i % 2 === 0 ? "DRAW" : "ROUND TIED") : (i % 2 === 0 ? "BINGO" : "WINNER");
      if (t.textContent !== want) t.textContent = want;
    });

    $("game").classList.toggle("finished", finished);
    $("oppBar").hidden = false;
    document.body.classList.toggle("round-over", finished);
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

  let feedShown = [null, null];
  function renderFeed() {
    const list = state.cut.slice();
    let lastBy = null;
    if (pendingN != null && !list.includes(pendingN)) {
      list.push(pendingN);
      lastBy = myPlayer;
    } else if (list.length) {
      const ev = state.event;
      lastBy = ev && ev.n === list[list.length - 1] ? ev.by : (state.finished ? state.turn : 1 - state.turn);
    }

    // Calls alternate strictly: newest belongs to lastBy, the one before to the other player.
    const lastNum = [null, null];
    if (list.length) {
      lastNum[lastBy] = list[list.length - 1];
      if (list.length > 1) lastNum[1 - lastBy] = list[list.length - 2];
    }

    // Slot 0 is always me, slot 1 is always the opponent.
    [[0, myPlayer], [1, 1 - myPlayer]].forEach(([slot, p]) => {
      const row = $("cf" + slot);
      const n = lastNum[p];
      row.querySelector(".cf-num").textContent = n != null ? n : "–";
      row.querySelector(".cf-by").textContent = p === myPlayer ? "You" : state.names[p];
      row.classList.toggle("latest", list.length > 0 && p === lastBy);
      if (n !== feedShown[slot]) {
        feedShown[slot] = n;
        if (n != null && !firstState) retrigger(row, "new");
      }
    });
  }

  let _wasFinished = false;
  function render() {
    const initial = firstState;
    baseRender();
    const isFinished = !!(state && state.finished);
    if (isFinished && !_wasFinished && !initial) celebrate();
    _wasFinished = isFinished;
  }

  function updateBingoTracker(el, words) {
    if (!el) return;
    [...el.children].forEach((node, i) => {
      const now = words.includes(letters[i]);
      const was = node.classList.contains("done");
      node.classList.toggle("done", now);
      if (now && !was && !firstState) retrigger(node, "pop");
    });
  }

  function renderBoard(el, board, isOwn, cutSet) {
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
      const isCut = cutSet.has(n);

      let cls = "cell";
      if (isCut) cls += " cut";
      if (isOwn && pendingN === n) cls += " pending";
      if (isOwn && !isCut && !myTurn) cls += " disabled";
      if (isCut && n === freshN) cls += " fresh";
      const locked = !isOwn || !myTurn || isCut;
      if (locked) cls += " locked";
      if (b.className !== cls) b.className = cls;

      // While the intro roll is running, leave the displayed text alone —
      // the true value is still written to the DOM by rollBoardNumbers()
      // when the animation finishes. Game state is unaffected.
      const txt = String(n);
      if (!num.classList.contains("rolling") && num.textContent !== txt) {
        num.textContent = txt;
      }

      const label = `${n}, ${isCut ? "crossed off" : "uncut"}${isOwn && !isCut && myTurn ? ", press to call" : ""}`;
      if (b.getAttribute("aria-label") !== label) b.setAttribute("aria-label", label);

      b.setAttribute("aria-disabled", locked ? "true" : "false");
      b.onclick = () => {
        if (!isOwn || !myTurn || isCut || pendingN != null) { rejectTap(b); return; }
        if (!send({ type: "call", number: n })) { rejectTap(b); return; }
        sfx.scratch();
        pendingN = n;
        clearTimeout(callTimer);
        callTimer = setTimeout(() => { if (pendingN === n) forceReconnect(); }, 4000);
        freshN = n;
        clearTimeout(freshT);
        freshT = setTimeout(() => { freshN = null; }, 700);
        render();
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

  /* ======================= number roll animation =====================
     When a fresh board appears (first join or a restart), each cell
     flickers through random numbers and then settles on its true value.
     A `.rolling` class on the .num span tells renderBoard() not to
     overwrite the text while the animation runs — the underlying number
     the game logic uses is never touched. Reduced-motion skips it.

     Settle times run from roughly 1.24 s (top-left) up to ~1.77 s
     (bottom-right), i.e. about one second longer than the earlier
     0.24–0.77 s schedule. The flicker interval is unchanged.
     ================================================================== */
  function rollBoardNumbers(boardEl) {
    if (!boardEl) return;
    if (reduceMotion()) return;
    const nums = [...boardEl.querySelectorAll(".cell .num")];
    if (!nums.length) return;

    const finals = nums.map(n => n.textContent);
    const start = performance.now();

    // Stagger settle times from the top-left corner so the board "fills in".
    const settleAt = nums.map((_, i) => {
      const col = i % 5, row = Math.floor(i / 5);
      return 480 + (col + row) * 55 + Math.random() * 90;
    });

    nums.forEach(n => n.classList.add("rolling"));

    let lastTick = -1;
    function step(now) {
      const t = now - start;
      const tick = t - lastTick >= 65;
      let pending = false;

      nums.forEach((el, i) => {
        if (t >= settleAt[i]) {
          if (el.textContent !== finals[i]) el.textContent = finals[i];
        } else {
          pending = true;
          if (tick) el.textContent = String(1 + Math.floor(Math.random() * 25));
        }
      });
      if (tick) lastTick = t;
      if (pending) requestAnimationFrame(step);
      else nums.forEach(n => n.classList.remove("rolling"));
    }
    requestAnimationFrame(step);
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

    const cs = getComputedStyle(game);
    const isColumn = cs.flexDirection === "column";
    const gap = parseFloat(cs.gap) || 0;
    const padV = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const n = sheets.length;

    let usableH = game.clientHeight - padV;
    if (isColumn) {
      const bar = $("oppBar");
      if (bar && bar.offsetParent !== null) usableH -= bar.offsetHeight + gap;
      const feed = $("callFeed");
      if (feed && feed.offsetParent !== null) usableH -= feed.offsetHeight + gap;
    }
    const fits = [];
    const cellByH = isColumn ? (usableH - gap * (n - 1)) / n : usableH;

    sheets.forEach(sheet => {
      const wrap = sheet.querySelector(".board-wrap");
      if (!wrap) return;

      const scs = getComputedStyle(sheet);
      const pT = parseFloat(scs.paddingTop) || 0;
      const pB = parseFloat(scs.paddingBottom) || 0;
      const pL = parseFloat(scs.paddingLeft) || 0;
      const pR = parseFloat(scs.paddingRight) || 0;

      let chrome = 0;
      for (const sel of [".sheet-head", ".turn-banner", ".bingo-track", ".sheet-foot"]) {
        const el = sheet.querySelector(sel);
        if (!el || el.offsetParent === null) continue;
        const ecs = getComputedStyle(el);
        chrome += el.getBoundingClientRect().height;
        chrome += (parseFloat(ecs.marginTop) || 0);
        chrome += (parseFloat(ecs.marginBottom) || 0);
      }

      const availH = cellByH - pT - pB - chrome;
      const availW = Math.max(0, sheet.clientWidth - pL - pR);
      const minSize = isColumn ? Math.min(availW, 230) : Math.min(availW, 100);
      const size = Math.floor(Math.min(availW, Math.max(availH, minSize)));

      fits.push([wrap, size]);
    });
    const common = isColumn ? null : Math.min(...fits.map(f => f[1]));
    fits.forEach(([wrap, s]) => {
      const px = (common ?? s) + "px";
      if (wrap.style.width !== px) {
        wrap.style.width = px;
        wrap.style.height = px;
      }
    });
  }

  let resizeTimer = null;
  function onResize() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(scheduleBoardFit, 80);
  }
  window.addEventListener("resize", onResize);
  window.addEventListener("orientationchange", onResize);
  if ("ResizeObserver" in window) new ResizeObserver(scheduleBoardFit).observe($("game"));

  /* ============================== win ================================ */
  function celebrate() {
    // Draw: no winner, no confetti, no defeat jingle — just a neutral tone.
    if (state.winner !== 0 && state.winner !== 1) {
      setTimeout(sfx.draw, 350);
      buzz([100, 60, 100]);
      return;
    }
    const me = state.winner === myPlayer;
    setTimeout(me ? sfx.win : sfx.lose, 350);
    buzz(me ? [80, 50, 80, 50, 200] : [200]);
    if (me) confetti();
  }

  function confetti() {
    if (reduceMotion()) return;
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
    const urlRoom = (new URLSearchParams(location.search).get("room") || "")
      .toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
    const s = loadSession();
    if (s && s.code && s.token && urlRoom && urlRoom !== s.code) {
      $("resumeCode").textContent = s.code;
      $("resumeChip").hidden = false;
    }
    if (!urlRoom) return;
    $("code").value = urlRoom;
    if (!s || s.code !== urlRoom) {
      switchTab("join");
      setTimeout(() => $("code").focus(), 120);
    }
  }

  /* ============================== wiring ============================= */
  try { const s = localStorage.getItem(NAME_KEY); if (s) $("name").value = s; } catch { }
  $("name").addEventListener("input", e => {
    try { localStorage.setItem(NAME_KEY, e.target.value); } catch { }
  });

  $("tabs").addEventListener("click", e => {
    const btn = e.target.closest(".tab");
    if (!btn) return;
    switchTab(btn.dataset.tab);
    sfx.chatOut();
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
      try {
        await navigator.share({
          title: "Join my BINGO game",
          text: `Join my BINGO game — room ${roomCode}`,
          url: inviteUrl()
        });
      } catch { }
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

  $("cover2").addEventListener("click", () => rejectTap($("cover2").querySelector(".cover-inner")));

  $("playAgain").onclick = () => send({ type: "restart" });

  $("resumeChip").onclick = () => {
    const s = loadSession();
    if (s && s.code) location.href = location.pathname + "?room=" + s.code;
  };

  $("leave").onclick = () => {
    leaving = true;
    clearSession();
    try { ws && ws.close(); } catch { }
    location.href = location.pathname;
  };

  $("code").addEventListener("input", e => {
    e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
  });
  $("name").addEventListener("keydown", e => { if (e.key === "Enter") $("create").click(); });
  $("code").addEventListener("keydown", e => { if (e.key === "Enter") $("join").click(); });

  $("mute").onclick = () => {
    muted = !muted;
    try { localStorage.setItem(MUTE_KEY, muted ? "1" : "0"); } catch { }
    syncMute();
    if (!muted) { audio(); sfx.chatOut(); }
  };

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    document.title = (state && state.turn === myPlayer && !state.finished)
      ? "● Your turn — BINGO"
      : "BINGO — Two sheets, one game";
  });

  document.addEventListener("pointerdown", audio, { once: true });

  syncMute();
  initFromUrl();
  wireChat();
  connect();
})();
