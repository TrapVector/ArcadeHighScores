# High scores

Staff enter arcade high scores on a tablet; a signage screen scrolls them.

| Address | What it is |
| :- | :- |
| `/` | Staff entry app. Open it in Safari, then Share → Add to Home Screen. Asks for the staff passcode once per device. |
| `/board` | The board, for a signage web widget. Read-only, needs no passcode. Transparent unless `bg` is set. |

## Board options

Add these to the address, e.g. `/board?bg=0b0f3d&rows=8`.

| Option | Meaning | Default |
| :- | :- | :- |
| `bg` | Background colour (hex, no `#`) | transparent |
| `text` | Game name colour | `ffffff` |
| `accent` | Score and highlight colour | `ffe14d` |
| `rows` | Rows visible at once; fewer means bigger text | fits the widget's shape |
| `speed` | Rows scrolled per second | `0.6` |
| `hold` | Seconds to wait before scrolling | `5` |

The board checks for changes every 4 seconds. If the list fits, it stays still.

## Put it live (Cloudflare)

1. Cloudflare dashboard → Workers & Pages → Create → import this repository. The project name must be `arcadehighscores`, matching `wrangler.jsonc`. Use the deploy command `npx wrangler deploy`. The database is created on the first deploy and its tables on first use.
2. In the Worker: Settings → Variables and Secrets → add a **secret** called `STAFF_PASSCODE`, at least 8 characters. Scores can't be saved until it's set.
3. Every push to `main` then deploys itself.

To fix a game's name, tap the game, then **Edit name**. Its score and history stay with it.

Scores live only in the Cloudflare database, never in this repository. For a backup, use **Export list** in the entry app; the text pastes straight back in through **Paste a whole list**.

## Work on it

`cp .dev.vars.example .dev.vars`, set a passcode, then `npm install` and `npm run dev`. With that running, `STAFF_PASSCODE=<yours> npm test`.

- `src/worker.js`: the API. A score saves only if it beats the current one. Every score is kept, so undo restores the one before.
- `public/index.html`: entry app. `public/board.html`: board, written in older JavaScript so signage players can run it.

Poppins is used under the SIL Open Font License (`public/fonts/OFL.txt`).
