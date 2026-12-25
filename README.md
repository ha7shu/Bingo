# BINGO

> *Two sheets. One pen. First to five lines.*

A private, two-player game of BINGO played across the internet — as if you
were sitting at the same table, each with a sheet of paper, taking turns
calling numbers and crossing them off in red ink.

Built with a warm, tactile aesthetic: cream paper sheets on a dark wooden
desk, pen strokes for every cut and completed line, and the soft scratch
of a pencil on every tap.

---

## What it is

BINGO is a race. Each player gets a **secret 1–25 board** — twenty-five
numbers scattered in a 5×5 grid. On your turn you call a number from your
own board. That number gets crossed off on **both** sheets, and the turn
passes to your friend.

The first player to complete **five lines** — a row, a column, or a
diagonal — wins the round.

There's no matchmaking, no accounts, no lobby list. You create a room, get a
6-character code, and share it with one person.

---

## How to play

1. **Enter your name** and click *Create a new sheet*.
2. **Share the invite link** — the 6-character code is pre-filled for your
   friend when they open it.
3. **Wait for them to join.** Your board is private; theirs stays hidden
   behind a kraft-paper cover until the game ends.
4. **Take turns.** On your turn, tap any uncut number on your own board.
   The cut lands on both sheets at the same time.
5. **Complete five lines** to win. The winner's sheet gets a red BINGO
   stamp (or a neutral DRAW stamp if both reach five on the same call);
   the loser's cover lifts so both boards are revealed.
6. **Play again** — when both players agree to a rematch, fresh boards
   are dealt and wins are tallied per room.

---

## Features

- **Private rooms** — a 6-character code, nothing public
- **Invite links** — one click to copy, opens the Join tab pre-filled
- **Hidden opponent board** — you can't peek until the game is over
- **Room chat** — text and quick emoji reactions with unread badge
- **Draws & mutual rematch** — simultaneous fifth lines tie the round;
  rematches start once both players accept
- **Reconnection** — refresh or drop off; the seat, the board, and the
  turn all come back (with heartbeat checks and duplicate-tab handling)
- **Per-room scoreboard** — rematches are cumulative, so the room knows
  who's up
- **Instant feedback** — taps mark the X on your sheet immediately, before
  the server confirms
- **Pencil scratch sound** — every cut, yours or theirs, has the texture
  of graphite on paper
- **Red pen ink** — cuts are drawn as two crossing strokes, completed lines
  as red pen strokes across the grid
- **Full keyboard play** — arrow keys move between cells, Enter calls

---

## Tech

| Layer      | Choice                          |
|------------|---------------------------------|
| Server     | Node.js + Express               |
| Realtime   | `ws` (WebSocket)                |
| State      | In-memory rooms, disk snapshot  |
| Client     | Vanilla JS, no build step       |
| Styling    | Handwritten CSS, no framework   |
| Fonts      | Fraunces, Caveat, Inter         |

No bundler, no framework, no runtime dependencies on the client beyond the
fonts. The whole thing is three files — `index.html`, `style.css`,
`script.js` — plus a WebSocket server.

---

## Run locally

```bash
git clone https://github.com/ha7shu/Bingo.git
cd bingo
npm install
npm start
```

Optional environment variables: `PORT` (default `10000`), `STATE_FILE`
(default `./rooms.json`), `ALLOWED_ORIGINS` (comma-separated origins),
and `PROXY_HOPS` (default `0`; set to `1` behind a single reverse proxy).
