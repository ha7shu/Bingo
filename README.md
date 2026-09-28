# BINGO Online — 2 Player

A real-time two-player 1–25 Bingo game.

## Why localhost cannot reach your friend

`localhost` means **the computer/browser you are currently using**. If you run the game at `http://localhost:10000`, your friend 1000 km away cannot open that address because it points to *their* computer when they type it.

To play over the internet, the Node.js server must have a **public HTTPS/WSS address**.

## Easiest deployment: Render

This project is ready for a Node Web Service.

1. Put this folder into a GitHub repository.
2. Create a Render Web Service from that repository.
3. Build command: `npm install`
4. Start command: `npm start`
5. Deploy.
6. Open the generated `https://...onrender.com` URL.

The browser automatically switches its WebSocket connection to `wss://` on HTTPS.

### After deployment

You:
1. Open the public URL.
2. Enter your name.
3. Click **Create Private Game**.
4. The game creates a 6-character room and a full invite URL.
5. **Copy Invite Link** copies the URL.
6. Send it to your friend on WhatsApp/Discord/etc.
7. Your friend opens it and joins.
8. You both play in real time.

## Game behavior

- Each player has a private shuffled 1–25 board.
- The opponent's board is hidden during the match.
- The active player chooses a number from their own board.
- The number is cut on both boards.
- The B/I/N/G/O progress row updates for each completed vertical column.
- Your opponent can see your **progress words** (for example B, I, N), but not your board.
- After someone reaches 5 total lines, both boards are revealed.
- A BINGO COMPLETE celebration and confetti animation appears.
- The server is authoritative for turns, called numbers and wins.

## Local development

Requires Node.js 18+:

```bash
npm install
npm start
```

Then open:

```text
http://localhost:10000
```

You can test two players with two browser windows.

## Important

The server stores rooms in memory. If the server restarts, active games disappear. For a small private friend game this keeps the project simple.
