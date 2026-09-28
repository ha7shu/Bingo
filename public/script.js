(() => {
  "use strict";

  /* ============================== state ============================== */
  let ws = null;
  let myPlayer = null;
  let roomCode = "";
  let state = null;
  let rejoining = false;

  let pending = null;          // number awaiting mobile confirm
  let muted = false;
  let ac = null;

  let firstState = true;
  let prevLineKeys = [new Set(), new Set()];
  let freshN = null, freshT = null;
  let lastTurnAnnounced = null;

  const $ = id => document.getElementById(id);
  const letters = ["B", "I", "N", "G", "O"];
  const coarse = matchMedia("(pointer:coarse)").matches;
  const SVG_NS = "http://www.w3.org/2000/svg";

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

  const C4 = 261.63, D4 = 293.66, E4 = 329.63, G4 = 392, A4 = 440;
  const C5 = 523.25, E5 = 659.25, G5 = 783.99, A5 = 880, C6 = 1046.5;

  const sfx = {
    tap(){ tone(A5, 0, .06, "triangle", .05); },
    ink(){ tone(180, 0, .10, "triangle", .05); tone(140, .08, .14, "triangle", .045); },
    call(){ tone(E5, 0, .12, "sine", .08); tone(A5, .09, .22, "sine", .09); },
    line(steps){
      const seq = [C5, E5, G5, A5, C6];
      seq.slice(0, Math.min(seq.length, 2 + steps)).forEach((f, i) =>
        tone(f, i * .08, .35, "sine", .09)
      );
    },
    oppLine(){ tone(G4, 0, .2, "sine", .07); tone(D4, .13, .28, "sine", .07); },
    turn(){ tone(E5, 0, .28, "sine", .09); tone(A4, .04, .34, "sine", .05); },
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

  function lineEndpoints(key) {
    if (key[0] === "r") {
      const y = 10 + Number(key.slice(1)) * 20;
      return { x1: 5, y1: y, x2: 95, y2: y };
    }
    if (key[0] === "c") {
      const x = 10 + Number(key.slice(1)) * 20;
      return { x1: x, y1: 5, x2: x, y2: 95 };
    }
    if (key === "d1") return { x1: 5, y1: 5, x2: 95, y2: 95 };
    if (key === "d2") return { x1: 95, y1: 5, x2: 5, y2: 95 };
    return null;
  }

  /* ============================== picking ============================ */
  function callNumber(n) {
    pending = null;
    syncPick();
    send({ type: "call", number: n });
  }

  function pick(n) {
    pending = n;
    sfx.tap();
    renderBoard($("board1"), state.boards[myPlayer], true);
    syncPick();
  }

  function syncPick() {
    const bar = $("pickbar");
    if (pending == null) {
      bar.classList.remove("show");
      bar.innerHTML = "";
      return;
    }
    bar.innerHTML =
      `<button class="btn" type="button" id="pkCancel">Cancel</button>
       <button class="btn primary" type="button" id="pkGo">Call ${pending}</button>`;
    bar.classList.add("show");
    $("pkCancel").onclick = () => { pending = null; syncPick(); render(); };
    $("pkGo").onclick = () => callNumber(pending);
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
    } else if (ev.n != null) {
      sfx.ink();
      setTimeout(() => sfx.call(), 120);
    }

    if (state.turn === myPlayer && prev.turn !== myPlayer && !state.finished) {
      setTimeout(() => sfx.turn(), 260);
    }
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

      if (m.type === "joined") {
        rejoining = false;
        myPlayer = m.player;
        roomCode = m.code;
        $("resumeChip").hidden = true;
        $("roomTag").hidden = false;
        $("roomCode").textContent = roomCode;
        $("leave").hidden = false;
        history.replaceState(null, "", `?room=${roomCode}`);
        saveSession({ code: roomCode, token: m.token, player: myPlayer, name: $("name").value.trim() });
        if (myPlayer === 0 && !m.resumed) showInvite();
        if (m.resumed) toast("Reconnected to your game.");
        return;
      }

      if (m.type === "state") {
        const prev = state;
        if (pending != null && (m.cut.includes(pending) || m.turn !== myPlayer || m.finished)) pending = null;
        state = m;
        trackFresh(prev);
        render();
        handleEvents(prev);
        syncPick();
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

    const waiting = !(state.playersConnected[0] && state.playersConnected[1]);
    const finished = state.finished;
    const myTurn = !waiting && !finished && state.turn === myPlayer;

    /* turn note */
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

    /* names + scores */
    $("n1").textContent = state.names[myPlayer];
    $("n2").textContent = state.names[1 - myPlayer];
    $("l1").textContent = state.lines[myPlayer];
    $("l2").textContent = state.lines[1 - myPlayer];
    updateBingoTracker($("bingo1"), state.words[myPlayer]);
    updateBingoTracker($("bingo2"), state.words[1 - myPlayer]);

    /* boards */
    const myBoard = state.boards[myPlayer];
    const oppBoard = state.boards[1 - myPlayer];
    const cutSet = new Set(state.cut);

    const myLines = computeLines(myBoard, cutSet);
    const oppLines = (finished && oppBoard) ? computeLines(oppBoard, cutSet) : [];

    const myPrev = firstState ? new Set(myLines.map(l => l.key)) : prevLineKeys[myPlayer];
    const oppPrev = firstState ? new Set(oppLines.map(l => l.key)) : prevLineKeys[1 - myPlayer];

    renderBoard($("board1"), myBoard, true);
    renderBoard($("board2"), oppBoard || Array(25).fill(""), false);
    renderInk($("ink1"), myBoard, myLines, myPrev, state.cut);
    renderInk($("ink2"), oppBoard || Array(25).fill(""), oppLines, oppPrev, state.cut);

    prevLineKeys[myPlayer] = new Set(myLines.map(l => l.key));
    prevLineKeys[1 - myPlayer] = new Set(oppLines.map(l => l.key));
    firstState = false;

    /* winner stamp + opponent reveal */
    const sheet1 = $("sheet1");
    const sheet2 = $("sheet2");
    const cover2 = $("cover2");

    const iWon = finished && state.winner === myPlayer;
    const theyWon = finished && state.winner !== myPlayer;

    sheet1.classList.toggle("winner", iWon);
    sheet2.classList.toggle("winner", theyWon);
    cover2.hidden = finished;

    /* play again button */
    const btn = $("playAgain");
    btn.hidden = !finished;
    btn.classList.toggle("show", finished);

    /* a11y + tab title */
    if (myTurn && lastTurnAnnounced !== "me") { announce("Your turn"); lastTurnAnnounced = "me"; }
    else if (!myTurn && !waiting && !finished && lastTurnAnnounced !== "them") {
      announce(`${state.names[state.turn]}'s turn`);
      lastTurnAnnounced = "them";
    }
    document.title = (myTurn && document.hidden)
      ? "● Your turn — BINGO"
      : "BINGO — Two sheets, one game";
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
    const myTurn = isOwn && !waiting && myPlayer === state.turn && !state.finished;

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
      if (isOwn && !isCut && !myTurn) cls += " disabled";
      if (isOwn && pending === n) cls += " sel";
      if (b.className !== cls) b.className = cls;

      const txt = String(n);
      if (num.textContent !== txt) num.textContent = txt;

      const label = `${n}, ${isCut ? "crossed off" : "uncut"}${isOwn && !isCut && myTurn ? ", press to call" : ""}`;
      if (b.getAttribute("aria-label") !== label) b.setAttribute("aria-label", label);

      b.disabled = !isOwn || !myTurn;
      b.onclick = () => { if (!myTurn || isCut) return; coarse ? pick(n) : callNumber(n); };
    });
  }

  /* -------- SVG ink: X marks + line strikes -------- */
  function renderInk(svg, board, lines, prevKeys, cutArr) {
    const cutsG = svg.querySelector(".ink-cuts");
    const linesG = svg.querySelector(".ink-lines");
    const cutSet = new Set(cutArr);

    /* X marks */
    const present = new Set();
    board.forEach((n, i) => {
      if (!cutSet.has(n)) return;
      present.add(String(n));
      if (cutsG.querySelector(`[data-n="${n}"]`)) return;

      const cx = 10 + (i % 5) * 20;
      const cy = 10 + Math.floor(i / 5) * 20;
      const h = 4;   // half-width of the cross (a real pen mark, not a slab)

      const g = document.createElementNS(SVG_NS, "g");
      g.dataset.n = n;
      if (n === freshN) g.classList.add("animating");

      const l1 = document.createElementNS(SVG_NS, "line");
      l1.setAttribute("x1", cx - h); l1.setAttribute("y1", cy - h);
      l1.setAttribute("x2", cx + h); l1.setAttribute("y2", cy + h);

      const l2 = document.createElementNS(SVG_NS, "line");
      l2.setAttribute("x1", cx + h); l2.setAttribute("y1", cy - h);
      l2.setAttribute("x2", cx - h); l2.setAttribute("y2", cy + h);

      g.append(l1, l2);
      cutsG.appendChild(g);
    });
    [...cutsG.children].forEach(g => {
      if (!present.has(g.dataset.n)) g.remove();
    });

    /* strikes for completed lines */
    const lineKeys = new Set(lines.map(l => l.key));
    lines.forEach(l => {
      if (linesG.querySelector(`[data-line="${l.key}"]`)) return;
      const geom = lineEndpoints(l.key);
      if (!geom) return;
      const el = document.createElementNS(SVG_NS, "line");
      el.setAttribute("x1", geom.x1); el.setAttribute("y1", geom.y1);
      el.setAttribute("x2", geom.x2); el.setAttribute("y2", geom.y2);
      el.dataset.line = l.key;
      if (!prevKeys.has(l.key)) el.classList.add("new");
      linesG.appendChild(el);
    });
    [...linesG.children].forEach(el => {
      if (!lineKeys.has(el.dataset.line)) el.remove();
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

  /* Invite link handling: pre-fill the code and land on the Join tab
     unless we already have a session for this room (then we just resume). */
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
    sfx.tap();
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
    if (!muted) { audio(); sfx.tap(); }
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
  const origRender = render;
  render = function () {
    const wasFinished = lastFinished;
    origRender();
    lastFinished = !!(state && state.finished);
    if (lastFinished && !wasFinished) celebrate();
  };

  syncMute();
  initFromUrl();
  connect();
})();