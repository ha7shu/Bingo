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
  let aliveTimer = null;
  let pingInterval = null;

  function clearNetTimers() {
    clearTimeout(wakeTimer);
    clearTimeout(callTimer);
    clearTimeout(aliveTimer);
    clearTimeout(reconnectTimer);
  }

  let muted = false;
  let chatMuted = false;
  let ac = null;

  let firstState = true;
  let prevLineKeys = [new Set(), new Set()];
  let freshN = null, freshT = null;
  let lastTurnAnnounced = null;
  let lastStatusAnnounced = null;
  let pendingN = null;

  // Number-roll intro: fire once per fresh board.
  let shouldRoll = false;
  let lastEventSeq = -1;
  let isRolling = false;
  const rollRafs = new WeakMap();
  let prevOppRematch = false;

  let chatOpen = false;
  let unread = 0;
  let chatInitialized = false;
  let lastChatTs = 0;
  let chatCooldownUntil = 0;
  let chatCooldownTimer = null;
  let typingActive = false;
  let lastTypingSent = 0;
  let oppTypingTimer = null;
  let joining = false;
  const EMOJI_ONLY_RE = /^(?:(?:\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})*(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})*)*)|[0-9#*]\uFE0F?\u20E3){1,3}$/u;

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
  const CHAT_MUTE_KEY = "bingo-chat-muted";
  const SESSION_KEY = "bingo-session";

  const CHAT_COOLDOWN = 650;
  const CHAT_SCROLL_SLACK = 60;
  const TYPING_THROTTLE = 1500;

  /* ============================ persistence ========================== */
  const loadSession = () => {
    try {
      const s = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
      return s && typeof s === "object" ? s : null;
    } catch { return null; }
  };
  const saveSession = s => {
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch { }
  };
  const clearSession = () => {
    try { localStorage.removeItem(SESSION_KEY); } catch { }
  };

  /* ============================== audio ============================== */
  try { muted = localStorage.getItem(MUTE_KEY) === "1"; } catch { }
  try { chatMuted = localStorage.getItem(CHAT_MUTE_KEY) === "1"; } catch { }

  const audio = () => {
    if (!ac) {
      try { ac = new (window.AudioContext || window.webkitAudioContext)(); }
      catch { return null; }
      loadPencilSample();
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

  /* ---------------- pencil on paper (embedded recording) ----------------
     The clip is your pencil.wav (single ~0.18 s stroke), embedded below as
     base64 so it can never 404, be cached stale, or be blocked by the CSP
     (connect-src would refuse a data: fetch, so we decode it by hand).
     The clip was time-stretched to 0.23 s (pitch kept). Each tap plays it once, with a tiny random pitch / volume change.
     A short lock stops the same stroke from being triggered twice.
     TUNING: PENCIL_VOL = loudness.
  ------------------------------------------------------------------------ */
  const PENCIL_B64 = "UklGRmJPAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YT5PAAAAAAEAAgAFAAkADQATABoAJQAsAC0ANQBBAEMARwBYAGgAbABuAHIAfACFAIMAggCVAKwAtAC9AMIAyQDhAOEAzQDnAPsA4wDqAP4AAAEFARMBHwEpAR8BHgETAf4A/gD0AOMA6ADVALwA2gD3ANEAnwC7APoAGQEaARsBIwE0ASUBLQEuAeEAowC3ALEAnAC2ANAAzgDVAPAA2wCsANYADAHCACcA2f8NAFQALgDM/5P/xf8ZABQA8v/g/8f/tP+C/zD/NP8m/+P+zf6C/vT9Hv7O/rD+EP4g/lr+cv7E/mv+7P1r/m/+dv0m/WT9ov3T/aj92v00/jD+nP7i/nb+Of7j/df9UP7s/V39/P29/gH/3/4J/wwAvABoAAQAwf8EAIoANgCH/27/0v8lAB0APgDeAH0B4gEUAvsB6gHiAdEB0QF9ARgBhgFPAooCeQKaAjEDRgSzBC0E0QOnA6cD0QP3AgwCkgJTA8ADPgQtBFcEbAWJBuYGCwb3BM0EqwQ2BFMDeQJLA3kELQTiA3kEuAXVBmgGWwWzBFcEaATAAz4CMgE6AU8CqwJPAo4DYASaBNEFPgRsAUcCvASaBOz9BvYB+bn/tf6t/CL9i/4+Ao4DowJwBJIE8wFPAGX95PnT+dv7xvxd+5j5PPsi/9UAcQDj/5z+Df61/ov8tvjb9xb4WfZA9DT10/k7/Qn9vvxE/fT95/6T/sr77Pf99Z32pfY09ZT0y/X19wH5bvkB++P7ufsv/Jj78Pid9s/2Bfit9q70RfW29gX4I/ld+Sf6tfrb+V35cvil9hb2OPbg9Djyb/G29OT30/de9yf4sfki+9f6xvid9g72x/ah9TTzd/Mw9mL4jPiY90j4Wfoz+xr72/mI9yv3Fvgr9031hPTL9Sf4g/hE98v3mPkS+5D7J/rk9yP37PdA+K32G/Xc9TT3mPfb90j46Pjs+S/6+fjC97H3J/gW+E337PWI9V73PPm2+OT3rfhE+df4lPiU+C/45PfT9wr3uvWp9c/2PPfg9hL3Xvex94z4pfh39632pfaD9hb2wvWy9aH1mPWy9Yj1wvXP9uj2/fWp9dz1DvZR9tP1rvQw9L70d/VN9QH1y/Vq9g72qfWY9an19fX99ZD1TfVe9Xf19fWD9kn2J/bP9l73f/eY96H3ofeY97H3J/hA+A74cvjo+AH5Vfn9+Zz63/qD+jj6+PpR/Mb8J/z0+638Zf2x/cr94/0F/nr+M/8i/8b+Cf9M/7n/aABxAN4AlgGGAcABLQIDAk8CeQIDAgMCRwKjAiED3gK0Av8CCAN9A9EDUwMpAxgD1QL/AhgDMQNkA0sDdQN9A0ID4gMcBGwDwANgBBwEDAQUBKcDZANLA2QDrwOWA44DDARPBHkEzQTmBPcEGAXEBDYE2QOnA68DwANCA/cCWwPRA08ETwTRAwMEmgRoBBwEAwS4A8AD0QO4A/IDFAQ+BMQEzQSaBAcFOgX3BM0EcAQcBBQEAwTAA1sDGAMxA3UD+wNwBFcEYASaBHAETwQMBIUDWwP/AnkCtAL/AjEDrwMDBE8EowRXBBQELQTiA58DfQMpAwgDOgN9A+oDJQRXBIEEowT/BPcEaARXBFcEDAQMBBQE8gMDBNED4gNPBEYEJQQlBOoD+wP7A9ED2QNsA94COgOFAzoDKQNTA9kDiQSSBHkEgQQ+BGgEvARoBC0EHATZA+oDAwTZAxwEeQRXBC0E6gOfA9ED6gNkA/8CGAMQA9UC1QLVAoECmgJkA9EDUwMhA3UDdQMxA+4CowJXAlcCtALNAjYCJQK8AuYCCAMhA2gCTwL3AooCAwKKAtUCzQLEArwCKQOOA3UDhQMxAykD4gO4A+YCEAM6A/cCEANCA3UDhQO4A3AEmgQMBEYEmgRoBHkEaAQ2BC0E0QOvAyUEcASrBPcE/wT3BJoENgSJBKMEDASvA44DhQOfA68DDAQ2BAMEPgSJBHkExATuBKMEswQHBfcE5gT3BCEFZAVbBUIFyAU1BtEFfQWvBcAFfQVkBZYFyAWOBTEFhQX7BdkFuAW4BWQFjgU1BhQGbAVCBWQFWwUYBe4E7gQHBQcF5gSSBE8EYATEBM0ENgTiA/IDpwN9A+IDJQTJA1MDMQMhA9UC3gIpA/8CqwKaAooCvAIIA80CcQJXAk8CTwJPAkcCPgJPArwC9wKKAmgCtAKBAgMCDAJgAmACJQJPAnECLQJXAqsCcQJgAoECcQKjAtUCvAKKAh0CJQKKAk8CLQJHAvsBLQKKAkcCqwIxA6sCkgI6AzoDCANLA68DjgPeApICEAOFA3UD9wLeAjoDMQNkAxQE8gOWA/sDLQTyA+oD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";
  const PENCIL_VOL = 0.45;
  const PENCIL_GAP = 70;            // ms: ignore re-triggers inside this window
  let pencilBuf = null, pencilPromise = null, pencilLastAt = 0;

  function b64ToArrayBuffer(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  function decodeBuf(a, data) {
    return new Promise((resolve, reject) => {
      const p = a.decodeAudioData(data, resolve, reject);
      if (p && typeof p.then === "function") p.then(resolve, reject);
    });
  }

  function loadPencilSample() {
    if (pencilBuf) return Promise.resolve();
    if (pencilPromise) return pencilPromise;
    if (!ac) return null;
    pencilPromise = decodeBuf(ac, b64ToArrayBuffer(PENCIL_B64))
      .then(buf => { pencilBuf = buf; })
      .catch(() => { pencilPromise = null; });   // allow a retry on the next tap
    return pencilPromise;
  }

  function playPencil(a) {
    const now = performance.now();
    if (now - pencilLastAt < PENCIL_GAP) return;   // one stroke per call
    pencilLastAt = now;
    const src = a.createBufferSource();
    src.buffer = pencilBuf;
    src.playbackRate.value = 0.95 + Math.random() * 0.1;
    const g = a.createGain();
    g.gain.value = PENCIL_VOL * (0.9 + Math.random() * 0.2);
    src.connect(g); g.connect(a.destination);
    src.start();
  }

  // If the clip is still decoding on the very first tap, play it once it is ready.
  function pencil() {
    const a = audio(); if (!a || muted) return;
    if (pencilBuf) return playPencil(a);
    const p = loadPencilSample();
    if (p) p.then(() => { if (!muted && pencilBuf) playPencil(a); });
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
  const syncMute = () => {
    const b = $("mute");
    b.textContent = muted ? "🔇" : "🔊";
    b.setAttribute("aria-pressed", muted ? "true" : "false");
  };
  const mobileMq = window.matchMedia("(max-width: 720px)");
  function syncOppBarAria() {
    const bar = $("oppBar");
    if (!bar || !state) return;
    const visible = mobileMq.matches && !bar.hidden && !state.finished;
    bar.setAttribute("aria-hidden", visible ? "false" : "true");
  }
  if (mobileMq.addEventListener) mobileMq.addEventListener("change", syncOppBarAria);
  const syncChatMute = () => {
    const b = $("chatMute");
    if (!b) return;
    b.textContent = chatMuted ? "🔕" : "🔔";
    b.setAttribute("aria-pressed", chatMuted ? "true" : "false");
  };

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
      const myWord = myDelta === 1 ? "a line" : `${myDelta} lines`;
      toast(oppDelta > 0
        ? (myDelta === 1 && oppDelta === 1 ? "Both sheets gained a line" : "Both sheets gained lines")
        : `You completed ${myWord} — ${capLines(state.lines[myPlayer])}/5`);
      sfx.line(myDelta, lag);
      if (oppDelta > 0) sfx.oppLine(lag + 0.55);
      buzz([40, 30, 60]);
    } else if (oppDelta > 0) {
      const oppWord = oppDelta === 1 ? "a line" : `${oppDelta} lines`;
      toast(`${state.names[1 - myPlayer]} completed ${oppWord} — ${capLines(state.lines[1 - myPlayer])}/5`);
      sfx.oppLine(lag);
    }
  }

  /* ============================== chat =============================== */
  const finePointer = () => window.matchMedia("(pointer: fine)").matches;

  function setTypingSent(active) {
    const now = Date.now();
    if (active) {
      if (state && (!state.playersConnected[0] || !state.playersConnected[1])) return;
      if (typingActive && now - lastTypingSent < TYPING_THROTTLE) return;
      typingActive = true;
      lastTypingSent = now;
      if (ws && ws.readyState === WebSocket.OPEN) {
        try { ws.send(JSON.stringify({ type: "typing", active: true })); } catch { }
      }
    } else if (typingActive) {
      typingActive = false;
      lastTypingSent = 0;
      if (ws && ws.readyState === WebSocket.OPEN) {
        try { ws.send(JSON.stringify({ type: "typing", active: false })); } catch { }
      }
    }
  }

  function showOppTyping(active) {
    const el = $("chatTyping");
    clearTimeout(oppTypingTimer);
    if (!el) return;
    if (!active) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    el.textContent = `${state?.names[1 - myPlayer] || "Them"} is typing…`;
    el.hidden = false;
    oppTypingTimer = setTimeout(() => {
      el.hidden = true;
      el.textContent = "";
    }, 3000);
  }

  function setChatOpen(open) {
    chatOpen = open;
    const panel = $("chatPanel");
    const toggle = $("chatToggle");
    if (!panel || !toggle) return;
    const hadFocus = panel.contains(document.activeElement);
    panel.hidden = !open;
    panel.classList.toggle("open", open);
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      unread = 0;
      renderBadge();
      if (finePointer()) setTimeout(() => $("chatInput")?.focus(), 80);
      scrollChatToBottom();
    } else {
      setTypingSent(false);
      if (hadFocus) toggle.focus();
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

  function formatTime(ts) {
    const d = new Date(Number(ts));
    if (!ts || Number.isNaN(d.getTime())) return null;
    return {
      short: d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      full: d.toLocaleString()
    };
  }

  function appendChatMessage(from, text, animate, ts = 0) {
    const log = $("chatLog");
    if (!log) return;

    const nearBottom =
      log.scrollHeight - log.scrollTop - log.clientHeight < CHAT_SCROLL_SLACK;

    const mine = from === myPlayer;
    const wrap = document.createElement("div");
    wrap.className = "chat-msg " + (mine ? "mine" : "theirs") + (animate ? " new" : "");

    const bubble = document.createElement("div");
    bubble.className = "chat-bubble";
    const isEmoji = EMOJI_ONLY_RE.test(text.trim());
    if (isEmoji) bubble.classList.add("emoji");
    bubble.textContent = text;

    if (!isEmoji) {
      const sender = document.createElement("span");
      sender.className = "chat-sender";
      sender.textContent = mine ? "You" : (state?.names[1 - myPlayer] || "Them");
      wrap.appendChild(sender);
    }
    wrap.appendChild(bubble);

    const t = formatTime(ts);
    if (t) {
      const time = document.createElement("time");
      time.className = "chat-time";
      time.textContent = t.short;
      time.title = t.full;
      wrap.appendChild(time);
      wrap.addEventListener("click", () => {
        if (window.getSelection?.().toString()) return;
        wrap.classList.toggle("show-time");
      });
    }
    log.appendChild(wrap);

    while (log.children.length > 200) log.removeChild(log.firstChild);

    if (animate && nearBottom) scrollChatToBottom();
  }

  function renderFullChat(chat) {
    const log = $("chatLog");
    if (!log) return;
    const list = Array.isArray(chat) ? chat : [];
    log.innerHTML = "";
    list.forEach(m => appendChatMessage(m.from, m.text, false, m.ts));
    scrollChatToBottom();

    const maxTs = list.reduce((mx, m) => Math.max(mx, Number(m.ts) || 0), 0);
    if (chatInitialized && !chatOpen) {
      const missed = list.filter(m => m.from !== myPlayer && (Number(m.ts) || 0) > lastChatTs).length;
      if (missed > 0) {
        unread += missed;
        renderBadge();
      }
    }
    chatInitialized = true;
    lastChatTs = Math.max(lastChatTs, maxTs);
  }

  function setChatCooling() {
    const quick = $("chatQuick");
    const sendBtn = document.querySelector(".chat-send");
    quick?.classList.add("cooling");
    sendBtn?.classList.add("cooling");
    clearTimeout(chatCooldownTimer);
    chatCooldownTimer = setTimeout(() => {
      quick?.classList.remove("cooling");
      sendBtn?.classList.remove("cooling");
    }, CHAT_COOLDOWN);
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
    setChatCooling();
    setTypingSent(false);
    send({ type: "chat", text: Array.from(v).slice(0, 80).join("") });
    if (!chatMuted) sfx.chatOut();
  }

  function wireChat() {
    const toggle = $("chatToggle");
    const close = $("chatClose");
    const chatMute = $("chatMute");
    const form = $("chatForm");
    const input = $("chatInput");
    const quick = $("chatQuick");

    toggle?.addEventListener("click", () => setChatOpen(!chatOpen));
    close?.addEventListener("click", () => setChatOpen(false));
    chatMute?.addEventListener("click", () => {
      chatMuted = !chatMuted;
      try { localStorage.setItem(CHAT_MUTE_KEY, chatMuted ? "1" : "0"); } catch { }
      syncChatMute();
    });

    input?.addEventListener("input", () => {
      setTypingSent(input.value.trim().length > 0);
    });
    input?.addEventListener("blur", () => setTypingSent(false));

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

  function handleReplaced() {
    if (leaving) return;
    leaving = true;
    clearNetTimers();
    clearInterval(pingInterval);
    clearTimeout(chatCooldownTimer);
    showOppTyping(false);
    typingActive = false;
    lastTypingSent = 0;
    if (pendingN != null) pendingN = null;
    if ($("turnBanner")) {
      $("turnBanner").dataset.state = "waiting";
      $("turnBannerText").textContent = "Opened in another tab — reload to take over";
    }
    toast("Game opened in another tab. Reload to take over.");
  }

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

    ws.onclose = e => {
      clearTimeout(wakeTimer);
      clearTimeout(callTimer);
      clearTimeout(aliveTimer);
      joining = false;
      typingActive = false;
      lastTypingSent = 0;
      showOppTyping(false);
      if (e && e.code === 4000) return handleReplaced();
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
      clearTimeout(aliveTimer);
      if (m.type === "pong") return;
      if (m.type === "replaced") {
        handleReplaced();
        try { ws && ws.close(); } catch { }
        return;
      }

      if (m.type === "error") {
        if (pendingN != null) {
          clearTimeout(callTimer);
          clearTimeout(freshT);
          pendingN = null;
          freshN = null;
          if (state) render();
        }
        if (joining) {
          joining = false;
          showJoinError(m.message);
          toast(m.message);
          return;
        }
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

      if (m.type === "typing") {
        if (m.from !== myPlayer) showOppTyping(!!m.active);
        return;
      }

      if (m.type === "chat") {
        if (m.from !== myPlayer) showOppTyping(false);
        appendChatMessage(m.from, m.text, true, m.ts);
        chatInitialized = true;
        lastChatTs = Math.max(lastChatTs, Number(m.ts) || 0);
        if (m.from !== myPlayer) {
          if (!chatOpen) { unread++; renderBadge(); }
          if (!chatMuted) sfx.chatIn();
        }
        return;
      }

      if (m.type === "joined") {
        rejoining = false;
        joining = false;
        clearJoinError();
        myPlayer = m.player;
        roomCode = m.code;
        $("resumeChip").hidden = true;
        $("roomTag").hidden = false;
        $("roomCode").textContent = roomCode;
        $("leave").hidden = false;
        history.replaceState(null, "", `?room=${roomCode}`);
        saveSession({
          code: roomCode, token: m.token,
          player: myPlayer, name: $("name").value.trim() || loadSession()?.name || ""
        });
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
          lastTurnAnnounced = null;
          if (!reduceMotion()) isRolling = true;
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
    clearNetTimers();
    if (pendingN != null) { pendingN = null; if (state) render(); }
    connect();
  }

  function checkAlive() {
    if (leaving || !ws) return;
    if (ws.readyState === WebSocket.CONNECTING) return;
    if (ws.readyState !== WebSocket.OPEN) return forceReconnect();
    const mark = lastMsgAt;
    clearTimeout(aliveTimer);
    try { ws.send(JSON.stringify({ type: "ping" })); } catch { return forceReconnect(); }
    aliveTimer = setTimeout(() => {
      aliveTimer = null;
      if (!leaving && ws && ws.readyState === WebSocket.OPEN && lastMsgAt === mark) forceReconnect();
    }, 6000);
  }

  pingInterval = setInterval(() => {
    if (leaving || !ws || ws.readyState !== WebSocket.OPEN) return;
    if (Date.now() - lastMsgAt > 25000) return forceReconnect();
    try { ws.send(JSON.stringify({ type: "ping" })); } catch { }
  }, 8000);

  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkAlive(); });
  window.addEventListener("online", checkAlive);
  window.addEventListener("pageshow", checkAlive);

  function updateTitle() {
    if (!state) { document.title = "BINGO — Two sheets, one game"; return; }
    const oppLeft = !!(state.left && state.left[1 - myPlayer]);
    const waiting = !!state.open || !(state.playersConnected[0] && state.playersConnected[1]);
    const myActiveTurn = !waiting && !state.finished && !oppLeft && state.turn === myPlayer;
    document.title = (myActiveTurn && document.hidden)
      ? "● Your turn — BINGO"
      : "BINGO — Two sheets, one game";
  }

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

    const oppLeft = !!(state.left && state.left[1 - myPlayer]);
    const open = !!state.open && !oppLeft;
    const waiting = open || !(state.playersConnected[0] && state.playersConnected[1]);
    const finished = state.finished;
    const hasWinner = state.winner === 0 || state.winner === 1;
    const myActiveTurn = !waiting && !finished && !oppLeft && state.turn === myPlayer;
    const myTurn = myActiveTurn && pendingN == null && !isRolling;

    let noteState = "idle";
    let noteText = "";
    if (oppLeft) {
      noteState = "ended";
      noteText = `${state.names[1 - myPlayer]} left the game`;
    } else if (finished) {
      noteState = "ended";
      noteText = hasWinner ? `${state.names[state.winner]} wins` : "It's a draw";
    } else if (open) {
      noteState = "waiting";
      noteText = "Waiting for your friend…";
    } else if (waiting) {
      noteState = "waiting";
      noteText = "Opponent disconnected — waiting to reconnect";
    } else if (pendingN != null) {
      noteState = "mine";
      noteText = `Calling ${pendingN}…`;
    } else if (myActiveTurn) {
      noteState = "mine";
      noteText = isRolling ? "Shuffling your sheet…" : "Your turn — tap a number";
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

    document.body.classList.toggle("turn-me", myActiveTurn);
    document.body.classList.toggle("turn-them", !waiting && !finished && !oppLeft && !myActiveTurn);

    $("game").classList.toggle("waiting", open);
    if (open) showInvite();
    else $("inviteCard").classList.remove("show");
    if (waiting || oppLeft) showOppTyping(false);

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
      rollBoardNumbers($("board1"), myBoard, true);
      if (state.boards[1 - myPlayer]) rollBoardNumbers($("board2"), oppBoard, false);
    }

    renderStrikes($("strikes1"), myLines, myPrev);
    renderStrikes($("strikes2"), oppLines, oppPrev);

    prevLineKeys[myPlayer] = new Set(myLines.map(l => l.key));
    prevLineKeys[1 - myPlayer] = new Set(oppLines.map(l => l.key));
    const wasFirst = firstState;
    firstState = false;

    // A draw gets no winner stamp on either sheet.
    $("sheet1").classList.toggle("winner", finished && hasWinner && state.winner === myPlayer);
    $("sheet2").classList.toggle("winner", finished && hasWinner && state.winner !== myPlayer);
    $("cover2").classList.toggle("lifted", finished);

    // A draw gets its own neutral stamp on both sheets.
    const isDraw = finished && !hasWinner;
    $("sheet1").classList.toggle("draw", isDraw);
    $("sheet2").classList.toggle("draw", isDraw);
    document.querySelectorAll(".stamp-win .stamp-main").forEach(t => {
      const want = isDraw ? "DRAW" : "BINGO";
      if (t.textContent !== want) t.textContent = want;
    });
    document.querySelectorAll(".stamp-win .stamp-sub").forEach(t => {
      const want = isDraw ? "ROUND TIED" : "WINNER";
      if (t.textContent !== want) t.textContent = want;
    });

    $("game").classList.toggle("finished", finished);
    $("oppBar").hidden = open;
    syncOppBarAria();
    $("board2").setAttribute("aria-hidden", finished ? "false" : "true");
    document.body.classList.toggle("round-over", finished);

    const rematch = Array.isArray(state.rematch) ? state.rematch : [false, false];
    const iReady = !!rematch[myPlayer];
    const themReady = !!rematch[1 - myPlayer];
    if (finished && themReady && !iReady && !prevOppRematch && !wasFirst && !oppLeft) {
      toast(`${state.names[1 - myPlayer]} wants a rematch`);
    }
    prevOppRematch = finished && themReady;

    const pa = $("playAgain");
    pa.hidden = !finished || oppLeft;
    pa.disabled = iReady;
    pa.classList.toggle("waiting", iReady);
    pa.classList.toggle("accept", themReady && !iReady);
    pa.textContent = iReady ? "Waiting for rematch…" : themReady ? "Accept rematch" : "Play again";

    const announcements = [];
    const statusKey = oppLeft ? "left" : open ? "open" : waiting ? "disconnected" : "connected";
    if (statusKey !== lastStatusAnnounced) {
      const prevStatus = lastStatusAnnounced;
      lastStatusAnnounced = statusKey;
      if (statusKey === "left") announcements.push(`${state.names[1 - myPlayer]} left the game`);
      else if (statusKey === "open") announcements.push("Waiting for your friend to join");
      else if (statusKey === "disconnected") announcements.push("Opponent disconnected — waiting to reconnect");
      else if (prevStatus === "disconnected") announcements.push(`${state.names[1 - myPlayer]} reconnected`);
    }

    if (myTurn && lastTurnAnnounced !== "me") { announcements.push("Your turn"); lastTurnAnnounced = "me"; }
    else if (!myTurn && !waiting && !finished && !oppLeft && lastTurnAnnounced !== "them") {
      announcements.push(`${state.names[state.turn]}'s turn`);
      lastTurnAnnounced = "them";
    }
    if (announcements.length) announce(announcements.join(". "));
    updateTitle();

    scheduleBoardFit();
  }

  let feedShown = [null, null];
  function renderFeed() {
    const appendPending = pendingN != null && !state.cut.includes(pendingN);
    const list = appendPending ? [...state.cut, pendingN] : state.cut;
    let lastBy = null;
    if (appendPending) {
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
    const oppLeft = !!(state.left && state.left[1 - myPlayer]);
    const waiting = !!state.open || !(state.playersConnected[0] && state.playersConnected[1]);
    const myActiveTurn = isOwn && !waiting && !oppLeft && myPlayer === state.turn && !state.finished;
    const canTap = myActiveTurn && pendingN == null && !isRolling;

    let cells = el._cells;
    if (!cells || cells.length !== 25) {
      el.innerHTML = "";
      cells = [];
      for (let r = 0; r < 5; r++) {
        const row = document.createElement("div");
        row.className = "board-row";
        row.setAttribute("role", "row");
        for (let cIdx = 0; cIdx < 5; cIdx++) {
          const i = r * 5 + cIdx;
          const c = document.createElement("button");
          c.type = "button";
          c.className = "cell";
          c.dataset.idx = String(i);
          c.setAttribute("role", "gridcell");
          c.tabIndex = i === 0 ? 0 : -1;
          const num = document.createElement("span");
          num.className = "num";
          c.appendChild(num);
          c.addEventListener("focus", () => {
            cells.forEach(x => x.tabIndex = -1);
            c.tabIndex = 0;
          });
          row.appendChild(c);
          cells.push(c);
        }
        el.appendChild(row);
      }
      el._cells = cells;
      el.addEventListener("keydown", e => handleArrowKeys(e, el));
      el.addEventListener("click", e => {
        const btn = e.target.closest(".cell");
        const st = el._boardState;
        if (!btn || !st) return;
        const n = st.board[Number(btn.dataset.idx)];
        if (!st.isOwn || !st.canTap || st.cutSet.has(n)) { rejectTap(btn); return; }
        if (!send({ type: "call", number: n })) { rejectTap(btn); return; }
        sfx.scratch();
        pendingN = n;
        clearTimeout(callTimer);
        callTimer = setTimeout(() => { if (pendingN === n) forceReconnect(); }, 4000);
        freshN = n;
        clearTimeout(freshT);
        freshT = setTimeout(() => { freshN = null; }, 700);
        render();
      });
    }
    el._boardState = { isOwn, canTap, cutSet, board };

    board.forEach((n, i) => {
      const b = cells[i];
      const num = b.firstChild;
      const isCut = cutSet.has(n);

      let cls = "cell";
      if (isCut) cls += " cut";
      if (isOwn && pendingN === n) cls += " pending";
      if (isOwn && !isCut && !myActiveTurn) cls += " disabled";
      if (isCut && n === freshN) cls += " fresh";
      const locked = !isOwn || !canTap || isCut;
      if (locked) cls += " locked";
      if (b.className !== cls) b.className = cls;

      // While the intro roll is running, leave the displayed text alone —
      // the true value is written by rollBoardNumbers() when settled.
      const txt = String(n);
      const cellRolling = num.classList.contains("rolling");
      if (!cellRolling && num.textContent !== txt) {
        num.textContent = txt;
      }

      const label = cellRolling
        ? "Shuffling"
        : `${n}, ${isCut ? "crossed off" : "uncut"}${isOwn && !isCut && canTap ? ", press to call" : ""}`;
      if (b.getAttribute("aria-label") !== label) b.setAttribute("aria-label", label);

      const disabledVal = locked ? "true" : "false";
      if (b.getAttribute("aria-disabled") !== disabledVal) b.setAttribute("aria-disabled", disabledVal);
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
    const cells = el._cells;
    if (!cells) return;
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

     Settle times run from roughly 0.48–0.57 s (top-left) up to
     ~0.92–1.01 s (bottom-right). Cells on your sheet stay locked until
     every cell settles so a tap can never call the wrong number.
     ================================================================== */
  function rollBoardNumbers(boardEl, board, isOwn) {
    if (!boardEl || !Array.isArray(board)) {
      if (isOwn && isRolling) { isRolling = false; if (state) render(); }
      return;
    }
    const prevRaf = rollRafs.get(boardEl);
    if (prevRaf) { cancelAnimationFrame(prevRaf); rollRafs.delete(boardEl); }

    const nums = boardEl._cells
      ? boardEl._cells.map(c => c.firstChild)
      : [...boardEl.querySelectorAll(".cell .num")];
    if (!nums.length) {
      if (isOwn && isRolling) { isRolling = false; if (state) render(); }
      return;
    }
    const finals = board.map(String);

    if (reduceMotion()) {
      nums.forEach((el, i) => {
        el.classList.remove("rolling");
        if (el.textContent !== finals[i]) el.textContent = finals[i];
      });
      if (isOwn && isRolling) { isRolling = false; if (state) render(); }
      return;
    }

    if (isOwn) isRolling = true;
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
      if (pending) {
        rollRafs.set(boardEl, requestAnimationFrame(step));
      } else {
        rollRafs.delete(boardEl);
        nums.forEach(n => n.classList.remove("rolling"));
        if (isOwn) {
          isRolling = false;
          if (state) render();
        }
      }
    }
    rollRafs.set(boardEl, requestAnimationFrame(step));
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
      const inv = $("inviteCard");
      if (inv && inv.offsetParent !== null) usableH -= inv.offsetHeight + gap;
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

  /* ============================== invite helpers ===================== */
  function showJoinError(message) {
    const box = $("joinError");
    const txt = $("joinErrorText");
    if (!box || !txt) return;
    txt.textContent = message;
    box.hidden = false;
    $("code")?.select();
  }
  function clearJoinError() {
    const box = $("joinError");
    if (box) box.hidden = true;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.cssText = "position:fixed;opacity:0;pointer-events:none;";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        ta.remove();
        return ok;
      } catch { return false; }
    }
  }

  function flashClass(el, cls = "copied", ms = 1400) {
    if (!el) return;
    el.classList.add(cls);
    clearTimeout(el._flashT);
    el._flashT = setTimeout(() => el.classList.remove(cls), ms);
  }

  function flashCopyBtn(btn, label) {
    if (!btn) return;
    if (!btn.dataset.origLabel) btn.dataset.origLabel = btn.textContent;
    btn.textContent = label;
    btn.classList.add("copied");
    clearTimeout(btn._copyT);
    btn._copyT = setTimeout(() => {
      btn.textContent = btn.dataset.origLabel;
      btn.classList.remove("copied");
    }, 1600);
  }

  /* ============================== tabs / url ========================= */
  function switchTab(tab) {
    $("tabs").dataset.active = tab;
    document.querySelectorAll(".tab").forEach(b => {
      const active = b.dataset.tab === tab;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", active ? "true" : "false");
      b.tabIndex = active ? 0 : -1;
    });
    $("pane-create").classList.toggle("active", tab === "create");
    $("pane-join").classList.toggle("active", tab === "join");
    if (tab !== "join") clearJoinError();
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

  $("tabs").addEventListener("keydown", e => {
    const tabs = [...document.querySelectorAll(".tab")];
    const idx = tabs.indexOf(document.activeElement);
    if (idx < 0) return;
    let next = -1;
    if (e.key === "ArrowRight") next = (idx + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    switchTab(tabs[next].dataset.tab);
    tabs[next].focus();
    sfx.chatOut();
  });

  $("create").onclick = () => {
    const name = $("name").value.trim();
    joining = false;
    clearJoinError();
    if (!name) return toast("Enter your name first.");
    send({ type: "create", name });
  };

  $("join").onclick = () => {
    const name = $("name").value.trim();
    const code = $("code").value.trim().toUpperCase();
    clearJoinError();
    if (!name) return toast("Enter your name first.");
    if (code.length !== 6) {
      showJoinError("Enter the 6-character game code.");
      return toast("Enter the 6-character game code.");
    }
    joining = true;
    if (!send({ type: "join", code, name })) joining = false;
  };

  $("joinCreateLink")?.addEventListener("click", () => {
    clearJoinError();
    switchTab("create");
    $("create").focus();
  });

  $("inviteCode").onclick = async () => {
    if (!roomCode) return;
    const ok = await copyText(roomCode);
    if (ok) {
      flashClass($("inviteCode"));
      toast("Code copied!");
    } else toast(roomCode);
  };

  $("copyInviteLobby").onclick = async () => {
    const ok = await copyText(`Join my BINGO game: ${inviteUrl()}`);
    if (ok) {
      flashCopyBtn($("copyInviteLobby"), "Copied!");
      toast("Invite link copied!");
    } else toast(inviteUrl());
  };

  $("nativeShare").hidden = typeof navigator.share !== "function";
  $("nativeShare").onclick = async () => {
    try {
      await navigator.share({
        title: "Join my BINGO game",
        text: `Join my BINGO game — room ${roomCode}`,
        url: inviteUrl()
      });
    } catch { }
  };

  $("roomTag").onclick = async () => {
    if (!roomCode) return;
    const ok = await copyText(`Join my BINGO game: ${inviteUrl()}`);
    if (ok) {
      flashClass($("roomTag"), "copied", 1200);
      toast("Invite copied!");
    } else toast(inviteUrl());
  };

  $("cover2").addEventListener("click", () => rejectTap($("cover2").querySelector(".cover-inner")));

  $("playAgain").onclick = () => {
    if ($("playAgain").disabled) return;
    send({ type: "restart" });
  };

  $("resumeChip").onclick = () => {
    const s = loadSession();
    if (s && s.code) location.href = location.pathname + "?room=" + s.code;
  };

  $("leave").onclick = () => {
    const oppLeft = !!(state && state.left && state.left[1 - myPlayer]);
    if (state && !state.finished && !state.open && !oppLeft) {
      if (!window.confirm("Leave this game? You won't be able to rejoin this room.")) return;
    }
    leaving = true;
    clearNetTimers();
    clearInterval(pingInterval);
    clearTimeout(chatCooldownTimer);
    showOppTyping(false);
    if (ws && ws.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify({ type: "leave" })); } catch { }
    }
    clearSession();
    try { ws && ws.close(); } catch { }
    location.href = location.pathname;
  };

  $("code").addEventListener("input", e => {
    e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
    clearJoinError();
  });
  $("name").addEventListener("keydown", e => {
    if (e.key !== "Enter") return;
    $($("tabs").dataset.active === "join" ? "join" : "create").click();
  });
  $("code").addEventListener("keydown", e => { if (e.key === "Enter") $("join").click(); });

  $("mute").onclick = () => {
    muted = !muted;
    try { localStorage.setItem(MUTE_KEY, muted ? "1" : "0"); } catch { }
    syncMute();
    if (!muted) { audio(); sfx.chatOut(); }
  };

  document.addEventListener("visibilitychange", updateTitle);

  document.addEventListener("pointerdown", audio, { once: true });

  syncMute();
  syncChatMute();
  initFromUrl();
  wireChat();
  connect();
})();