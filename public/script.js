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
     Each tap plays it once, with a tiny random pitch / volume change.
     A short lock stops the same stroke from being triggered twice.
     TUNING: PENCIL_VOL = loudness.
  ------------------------------------------------------------------------ */
  const PENCIL_B64 = "UklGRv5TAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YVQ9AAAAAAEAAgAFAAkADQATABoAJQAsAC0ANQBBAEMARwBYAGgAbABuAHIAfACFAIMAggCVAKwAtAC9AMIAyQDhAOEAzQDnAPsA4wDqAP4AAAEFARMBHwEpAR8BHgETAf4A/gD0AOMA6ADVALwA2gD3ANEAnwC7APoAGQEaARsBIwE0ASUBLQEuAeEAowC3ALEAnAC2ANAAzgDVAPAA2wCsANYADAHCACcA2f8NAFQALgDM/5P/xf8ZABQA8v/g/8f/tP+C/zD/NP8m/+P+zf6C/vT9Hv7O/rD+EP4g/lr+cv7E/mv+7P1r/m/+dv0m/WT9ov3T/aj92v00/jD+nP7i/nb+Of7j/df9UP7s/V39/P29/gH/3/4J/wwAvABoAAQAwf8EAIoANgCH/27/0v8lAB0APgDeAH0B4gEUAvsB6gHiAdEB0QF9ARgBhgFPAooCeQKaAjEDRgSzBC0E0QOnA6cD0QP3AgwCkgJTA8ADPgQtBFcEbAWJBuYGCwb3BM0EqwQ2BFMDeQJLA3kELQTiA3kEuAXVBmgGWwWzBFcEaATAAz4CMgE6AU8CqwJPAo4DYASaBNEFPgRsAUcCvASaBOz9BvYB+bn/tf6t/CL9i/4+Ao4DowJwBJIE8wFPAGX95PnT+dv7xvxd+5j5PPsi/9UAcQDj/5z+Df61/ov8tvjb9xb4WfZA9DT10/k7/Qn9vvxE/fT95/6T/sr77Pf99Z32pfY09ZT0y/X19wH5bvkB++P7ufsv/Jj78Pid9s/2Bfit9q70RfW29gX4I/ld+Sf6tfrb+V35cvil9hb2OPbg9Djyb/G29OT30/de9yf4sfki+9f6xvid9g72x/ah9TTzd/Mw9mL4jPiY90j4Wfoz+xr72/mI9yv3Fvgr9031hPTL9Sf4g/hE98v3mPkS+5D7J/rk9yP37PdA+K32G/Xc9TT3mPfb90j46Pjs+S/6+fjC97H3J/gW+E337PWI9V73PPm2+OT3rfhE+df4lPiU+C/45PfT9wr3uvWp9c/2PPfg9hL3Xvex94z4pfh39632pfaD9hb2wvWy9aH1mPWy9Yj1wvXP9uj2/fWp9dz1DvZR9tP1rvQw9L70d/VN9QH1y/Vq9g72qfWY9an19fX99ZD1TfVe9Xf19fWD9kn2J/bP9l73f/eY96H3ofeY97H3J/hA+A74cvjo+AH5Vfn9+Zz63/qD+jj6+PpR/Mb8J/z0+638Zf2x/cr94/0F/nr+M/8i/8b+Cf9M/7n/aABxAN4AlgGGAcABLQIDAk8CeQIDAgMCRwKjAiED3gK0Av8CCAN9A9EDUwMpAxgD1QL/AhgDMQNkA0sDdQN9A0ID4gMcBGwDwANgBBwEDAQUBKcDZANLA2QDrwOWA44DDARPBHkEzQTmBPcEGAXEBDYE2QOnA68DwANCA/cCWwPRA08ETwTRAwMEmgRoBBwEAwS4A8AD0QO4A/IDFAQ+BMQEzQSaBAcFOgX3BM0EcAQcBBQEAwTAA1sDGAMxA3UD+wNwBFcEYASaBHAETwQMBIUDWwP/AnkCtAL/AjEDrwMDBE8EowRXBBQELQTiA58DfQMpAwgDOgN9A+oDJQRXBIEEowT/BPcEaARXBFcEDAQMBBQE8gMDBNED4gNPBEYEJQQlBOoD+wP7A9ED2QNsA94COgOFAzoDKQNTA9kDiQSSBHkEgQQ+BGgEvARoBC0EHATZA+oDAwTZAxwEeQRXBC0E6gOfA9ED6gNkA/8CGAMQA9UC1QLVAoECmgJkA9EDUwMhA3UDdQMxA+4CowJXAlcCtALNAjYCJQK8AuYCCAMhA2gCTwL3AooCAwKKAtUCzQLEArwCKQOOA3UDhQMxAykD4gO4A+YCEAM6A/cCEANCA3UDhQO4A3AEmgQMBEYEmgRoBHkEaAQ2BC0E0QOvAyUEcASrBPcE/wT3BJoENgSJBKMEDASvA44DhQOfA68DDAQ2BAMEPgSJBHkExATuBKMEswQHBfcE5gT3BCEFZAVbBUIFyAU1BtEFfQWvBcAFfQVkBZYFyAWOBTEFhQX7BdkFuAW4BWQFjgU1BhQGbAVCBWQFWwUYBe4E7gQHBQcF5gSSBE8EYATEBM0ENgTiA/IDpwN9A+IDJQTJA1MDMQMhA9UC3gIpA/8CqwKaAooCvAIIA80CcQJXAk8CTwJPAkcCPgJPArwC9wKKAmgCtAKBAgMCDAJgAmACJQJPAnECLQJXAqsCcQJgAoECcQKjAtUCvAKKAh0CJQKKAk8CLQJHAvsBLQKKAkcCqwIxA6sCkgI6AzoDCANLA68DjgPeApICEAOFA3UD9wLeAjoDMQNkAxQE8gOWA/sDLQTyA+oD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bmtjMnBhLm9wZW5lZGpwYXJhbWV0ZXJzoWtpbmdyZWRpZW50c4GiY3VybHgtc2VsZiNqdW1iZj1jMnBhLmFzc2VydGlvbnMvYzJwYS5pbmdyZWRpZW50LnYzZGhhc2hYIDXzMnFAVJN3vKiWOfRPEfrIQkM7Aoq6srBDBZUzInJapGZhY3Rpb254HWNvbS5hbnRocm9waWMuY2xhdWRlLnByb3ZpZGVkanBhcmFtZXRlcnOheB9jb20uYW50aHJvcGljLm9yaWdpbi1jb25maWRlbmNlZ3Vua25vd25rZGVzY3JpcHRpb254ZkNsYXVkZSBwcm92aWRlZCB0aGlzIGZpbGUgYXQgdGhlIHJlcXVlc3Qgb2YgYSB1c2VyIGFuZCBtYXkgaGF2ZSBjcmVhdGVkIG9yIG1vZGlmaWVkIHRoZSBmaWxlIGNvbnRlbnRzLm1zb2Z0d2FyZUFnZW50oWRuYW1lZkNsYXVkZXJhbGxBY3Rpb25zSW5jbHVkZWT1AAAAyGp1bWIAAABAanVtZGNib3IAEQAQgAAAqgA4m3ETYzJwYS5oYXNoLmRhdGEAAAAAGGMyc2hMAts2Qu6qv267+Zb6t0fCAAAAgGNib3KlY2FsZ2ZzaGEyNTZjcGFkTAAAAAAAAAAAAAAAAGRoYXNoWCDc9U8qTM9EpbFocsVg1dc0+dAvJbQ183oAUDEpzFsN5WRuYW1lbmp1bWJmIG1hbmlmZXN0amV4Y2x1c2lvbnOBomVzdGFydBk9gGZsZW5ndGgZFoYAAAI+anVtYgAAACdqdW1kYzJjbAARABCAAACqADibcQNjMnBhLmNsYWltLnYyAAAAAg9jYm9ypWNhbGdmc2hhMjU2aXNpZ25hdHVyZXhNc2VsZiNqdW1iZj0vYzJwYS91cm46YzJwYTpiNmEzOTEwMC1iYTBlLTQyN2ItYWQyMS0zOGNiYTM1ZTNmNDEvYzJwYS5zaWduYXR1cmVqaW5zdGFuY2VJRHgseG1wOmlpZDplNjUwZjg4Ni03MDc1LTQ4OTctOGRjOC0zYzFiMDU5NTM3ODFyY3JlYXRlZF9hc3NlcnRpb25zg6JjdXJseC1zZWxmI2p1bWJmPWMycGEuYXNzZXJ0aW9ucy9jMnBhLmluZ3JlZGllbnQudjNkaGFzaFggNfMycUBUk3e8qJY59E8R+shCQzsCirqysEMFlTMiclqiY3VybHgqc2VsZiNqdW1iZj1jMnBhLmFzc2VydGlvbnMvYzJwYS5hY3Rpb25zLnYyZGhhc2hYIJjCx+YoPhe0KlQ2BKrmlDhqgUVDJgcDCX2meDLFyt9fomN1cmx4KXNlbGYjanVtYmY9YzJwYS5hc3NlcnRpb25zL2MycGEuaGFzaC5kYXRhZGhhc2hYIJGtwnnIpxiq1Ho3cQMPhF7HhGqyDVOJy7dTZQuW9FX3dGNsYWltX2dlbmVyYXRvcl9pbmZvo2RuYW1lb0FudGhyb3BpYyBGaWxlc2d2ZXJzaW9uZTEuMC4wa3NwZWNWZXJzaW9uZTIuNC4wAAAQOGp1bWIAAAAoanVtZGMyY3MAEQAQgAAAqgA4m3EDYzJwYS5zaWduYXR1cmUAAAAQCGNib3LShFkCEqIBJhghWQIKMIICBjCCAY2gAwIBAgIUQOWgCu7COdC+uIP6BkIFPWdVEwAwCgYIKoZIzj0EAwMwSTEXMBUGA1UEChMOQW50aHJvcGljLCBQQkMxLjAsBgNVBAMTJUFudGhyb3BpYyBDb250ZW50IENyZWRlbnRpYWxzIFJvb3QgQ0EwHhcNMjYwODA3MTg0MzU2WhcNMjgwODA2MTk0MzU2WjBEMRcwFQYDVQQKEw5BbnRocm9waWMsIFBCQzEpMCcGA1UEAxMgQW50aHJvcGljIENsYXVkZSBDb250ZW50IFNpZ25pbmcwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAASYegpry1AYBRTVNL1CpTlbROnY3dey+UrsF9C3phYrATN3ZHf93Mo8RQN0KOUuOn19P4oWNFWe5n2/She9N7eTo1gwVjAOBgNVHQ8BAf8EBAMCB4AwFQYDVR0lBA4wDAYKKwYBBAGD6F4CATAMBgNVHRMBAf8EAjAAMB8GA1UdIwQYMBaAFM5R4gSBTmRbI/jjxM+aPpzB11zCMAoGCCqGSM49BAMDA2cAMGQCMDFzHRSeAXrSy1WOzkbhPZ6Km2wGTmZ/2gK18k8BQGXyqz88Rdrz6CTX9flAnYNVxgIwcF9c3fVhqmJKpi+UhasNUMko69cyX6STPfta3Q8EjyzDjzoyrol46FP6VFHhvUcJoWNwYWRZDZ4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2WED9bVJUL79c1a51NXHSfsod96/njRd/kTWjziF/42EpxLiG9xqXLGPYzZllS9vDEbWAGmXd8FmVTwnIlzG5Tcj9";
  const PENCIL_VOL = 0.9;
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
