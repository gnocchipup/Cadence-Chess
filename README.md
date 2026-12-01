# Cadence Chess

**Human-like chess bot studio & tournament arena — 100% in the browser.**

Cadence Chess is a front-end chess club where you don't play against *engines*. You play against
**personalities**: persistent, editable opponents that each carry their own learned move-preference
profile, opening book, clock rhythm, material risk appetite, and Elo rating.

[![Deploy to GitHub Pages](https://img.shields.io/badge/deploy-GitHub%20Pages-2ea44f?logo=github)](./.github/workflows/deploy-pages.yml)
[![Stockfish 19 WASM Lite](https://img.shields.io/badge/engine-Stockfish%2019%20WASM%20Lite-c99a49)](https://github.com/nmrugg/stockfish.js)

---

## The idea: variable persistent personalities, not clones

A common shortcut in chess bot projects is to take a famous player's games and try to *clone* them.
Cadence Chess deliberately does something different.

**Stockfish is not the opponent. Stockfish is the candidate generator.**

Per turn the pipeline is:

1. **Polyglot opening book** (optional) — if the position is in the bot's `.bin` book, play the
   book move immediately, with human-like pacing. No search at all.
2. **Stockfish 19 WASM Lite** ranks the available candidate moves and returns them
   **ordinal only**. Every centipawn/mate score is *thrown away* before it reaches the decision
   layer. The bot literally cannot "see" how good a move is.
3. **BinProp motif layer** scores each surviving candidate against the bot's 48-entry
   `motifProfile` — how much this personality likes checks, flank pawn storms, speculative
   sacrifices, defensive rescues, rook lifts, king walks, and so on.
4. **Salience + human decision layer** picks the move using tiered human salience
   (fast pattern recognition) with a softmax temperature, then simulates a plausible
   *human think time* for that position.
5. **Material engine** prunes outright blunders, with an "exempt top N" carve-out so a bot that
   likes sacrifices keeps its sacrifices.

So a bot's strength, style and rhythm are **three independent dials**, not one: a 2400-rated
defensive grinder and a 1500-rated attacking maniac can both exist, and neither is a re-skin of
Stockfish's opinion.

Crucially, personalities are **persistent**. They live in a SQLite database in your browser, they
gain and lose Elo across matches and tournaments, and their slider/motif state survives a reload.
Play a bot 30 times and it is still the same character — with a real rating.

> **Not attempted:** imitating a specific living person, or cloning Lichess/Stockfish output.
> `sourcePlayer` on the seed bots is a *label for the training corpus*, not a claim of likeness.

---

## Feature tour

The app is a five-workspace studio, reachable from the top nav.

### 1. Match Board
- Drag-and-drop board with legal-move highlighting, promotion picker, captured-piece tray and
  running material balance.
- Dual-stage tournament clocks (Stage 1 move count → Stage 2 rollover, FIDE-style), with
  increment applied per move and flag detection.
- **Club Wait Pace** vs **Real-Time Think** — the former stretches the bot's wall-clock budget so
  slow WASM CPU can never flag a bot that "thought" fast; the latter runs the clock honestly.
- **Random queue**: one click pairs you with a rating-appropriate opponent, alternating color and
  avoiding recent repeats.
- Full scoresheet with per-ply think time and remaining clock, and arrow-key review of any position.
- Rated results are Elo-committed to both your profile and the bot's profile exactly once.
- Copy or download the finished game as PGN (with `[%clk]` comments and analysis annotations).

### 2. PGN / FEN Study
- Paste **multi-game PGN** or any **FEN** to set up a position.
- Practice a line *from move 1* (the bot follows your line, then takes over), start *from the end
  of a line*, or free-play from a FEN.
- Study exercises are automatically **unrated**, and the PGN header reflects the study label.

### 3. Tournament
- **Round Robin** (single or double, Berger-circle pairing) and **Gauntlet** (one hero vs. a field,
  1× or 2×) for a field of bots.
- Fully automated bot-vs-bot play with throttled search budgets so long events complete.
- Live standings with points, wins/draws/losses and **Sonneborn-Berger** tiebreaks.
- On completion, every bot's Elo is written back to SQLite.

### 4. Bot Builder
- **PGN ingestion** — paste PGN, upload a file, harvest from Lichess, or load the bundled
  sample pack.
- **BinProp profiler** — derives the 48-motif profile from the target player's actual moves,
  grouped into Tactics, Pawn Structure, Piece Activity, King Safety/Defense and Dynamics.
- **Bot Tester** — samples real positions from the corpus and reports how often your bot's choice
  matches the human's choice, how often Stockfish's top choice matched, and whether the human's
  move even survived the candidate filter.
- **SF19 probe** — auto-fits `SF Bias %`, `Candidate Filter %` and `Randomness %` from ordinal
  Stockfish rankings across sampled positions.
- **Polyglot book builder** — generates a valid `.bin` book from PGN (correct 64-bit Zobrist keys,
  castling encoding, move weights), or loads an existing `.bin` file / a whole folder of books.
- Live tuning with 8 sliders, each independently meaningful (see [Sliders](#sliders)).

### 5. Bot Library
- Every personality with rating, games played, style tags, book binding and provenance.
- Edit, duplicate or delete; export/import the whole studio as a `.sqlite` file.
- **Local file autosave** via the File System Access API so your bot database survives outside
  the browser cache.

### Post-game analysis
Stockfish-only, *after* the game — never during it. A depth-20 sweep produces per-move centipawn
loss, win% swing (Lichess sigmoid), ACPL, accuracy %, and inaccuracy / mistake / blunder counts for
both sides, overlaid on the scoresheet.

---

## Sliders

| Slider | What it actually does |
| --- | --- |
| `speedMultiplier` | Scales simulated think time. `< 1` = fast mover, `> 1` = tanker. |
| `sfDepth` | Stockfish depth for candidate ranking (auto-throttled under time pressure). |
| `candidateFilterPct` | % of the *weakest* ranked candidates discarded before motif scoring. |
| `randomnessPct` | Softmax temperature around motif preference. `0` = deterministic, `100` = chaotic. |
| `materialFilterPly` | Pure material lookahead depth (plies) used to prune obvious blunders. `0` = off. |
| `materialTolerancePawns` | How much material a candidate may concede vs. the best material move. |
| `materialExemptTopN` | Top *N* Stockfish-ranked candidates exempt from pruning (keeps real sacrifices). |
| `sfBiasPct` | Bias toward higher-ranked Stockfish candidates — **rank index only, zero eval leakage**. |

---

## Tech stack

| Layer | Choice |
| --- | --- |
| UI | React 19 + TypeScript, Tailwind CSS v4 (`@tailwindcss/vite`) |
| Build | Vite |
| Moves / legality / PGN | `chess.js` |
| Engine | Stockfish 19 WASM **Lite, single-threaded** in a Web Worker (`public/engines`) |
| Persistence | `sql.js` (SQLite compiled to WASM) → binary blob in IndexedDB, optional `.sqlite` autosave |
| Icons / motion | `lucide-react`, `motion` |
| Audio | Web Audio API, synthesised (no audio asset files) |

Everything above the network boundary runs client-side. **There is no backend.**

---

## Getting started

Requires Node `^20.19` or `>=22.12` (that is Vite 8's floor).

```bash
npm install
npm run dev      # http://localhost:3000
```

> A `package-lock.json` is committed so CI can use `npm ci`. The repo also still carries the
> original `bun.lock` from its Bun-based AI Studio scaffold — it is one entry stale after the
> `esbuild` dev-dependency was dropped, so run `bun install` if you want to keep using Bun.

Other scripts:

```bash
npm run build    # production bundle -> dist/
npm run preview  # serve the built bundle
npm run lint     # tsc --noEmit
```

> `npm run clean` runs `rm -rf`, so on Windows use `Remove-Item -Recurse -Force dist` (or a POSIX
> shell) instead.

Handy URL flag: `?autostart=1` skips the title screen straight into a match.

### Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Enter` / `Space` | Start match (title screen) |
| `←` `→` | Step backward / forward through the scoresheet |
| `Home` / `End` | Jump to first position / live position |
| `P` / `Esc` | Pause / resume |
| `M` | Mute / unmute |
| `F` | Flip the board |

---

## Deploying to GitHub Pages

The build is a fully static bundle, so GitHub Pages works. Two things had to be true, and both are
already handled in this repo:

- **Base path** — `vite.config.ts` sets `base: './'` (override with `BASE_PATH`), and both
  runtime-loaded binaries resolve through `import.meta.env.BASE_URL`:
  - `src/engine/stockfishWorker.ts` — the Stockfish worker is created from
    `import.meta.env.BASE_URL + 'engines/stockfish-19-lite-single.js'`.
  - `src/storage/botDatabase.ts` — sql.js `locateFile` returns
    `import.meta.env.BASE_URL + 'wasm/sql-wasm.wasm'`.
- **`.nojekyll`** — shipped in `public/`, so Jekyll never touches the artifact.

### Option A — GitHub Actions (recommended, included)

`.github/workflows/deploy-pages.yml` typechecks, builds and publishes on every push to `main`.

1. Push this repo to GitHub.
2. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
3. Push to `main`. The site appears at `https://<user>.github.io/<repo>/`.

### Option B — manual

```bash
npm run build
npx gh-pages -d dist     # or commit dist/ to a gh-pages branch yourself
```

> Deploying to a **user/org page** (`https://<user>.github.io/`) instead of a project page needs no
> change — `base: './'` covers both.

### What still works on Pages
Engine, SQLite, book lookup, tournaments and analysis are all local. The only outbound requests are
the Google Fonts stylesheet in `index.html` and the **optional** Lichess harvest in the Bot Builder.

---

## Data & privacy

- Bots, books, your profile and ratings live in **your browser only**
  (SQLite WASM → IndexedDB). Nothing is uploaded.
- Clearing site data deletes your studio — use **Export `.sqlite`** to back it up.
- The optional Lichess harvest calls the public `https://lichess.org/api/games/user/<name>`
  endpoint directly from your browser, capped at 1000 games, with explicit HTTP 429 backoff.
- **No API keys, tokens or credentials are required or stored.** `.env.example` is an unused
  AI Studio leftover.

---

## Credits

Cadence Chess stands on a lot of other people's work:

- **Google AI Studio (Gemini "Hydrogen")** — the initial app was scaffolded and iterated in
  Google AI Studio. The `human_chess_decision_time_model` design note in
  `public/assets/aistudio/` is still the spec the time model implements.
- **Stockfish 19 WASM Lite** — engine and WASM build via
  [stockfish.js](https://github.com/nmrugg/stockfish.js), based on
  [official-stockfish/Stockfish](https://github.com/official-stockfish/Stockfish)
  (**GPLv3** — see the licence note below).
- **[github.com/oripress/BinProp](https://github.com/oripress/BinProp)** — the binary-property
  ("binprop") idea: encode a move as a sparse set of structural/tactical booleans and profile a
  player as a weight vector over them. This repo's 48-motif scheme is a chess-specific
  reimplementation of that concept.
- **[Lichess](https://lichess.org)** — the open public game API used for training corpora, the
  player and game data those corpora come from, and the win-probability sigmoid used in accuracy
  reporting. Please respect the [Lichess API etiquette](https://lichess.org/api) when harvesting.
- **Polyglot** — the standard opening-book format and its 781-entry Zobrist table
  (`src/engine/polyglotKeys.ts`).
- `chess.js`, `sql.js`, React, Vite, Tailwind CSS, lucide-react, motion.

### Licence note

There is **no `LICENSE` file in this repo yet** — add one before you publish it. Whatever you pick,
two things stay true:

- **Stockfish is GPLv3.** `public/engines/stockfish-19-lite-single.{js,wasm}` is a GPLv3 binary
  shipped here. If you redistribute this project, keep that licence and attribution intact, and be
  aware that shipping it alongside your own code in a single download is generally treated as
  aggregation — but any modification you make to Stockfish itself stays GPLv3.
- The third-party libraries above keep their own licences (`chess.js` MIT, `sql.js` MIT,
  React MIT, Vite MIT, Tailwind CSS MIT, Polyglot public domain).

---

## Known limitations

- Stockfish Lite is **single-threaded** — deep analysis is slower than a native build; the app
  throttles depth and MultiPV automatically under time pressure.
- Direct `.sqlite` autosave and whole-folder `.bin` importing need a Chromium browser
  (File System Access API). Other browsers fall back to a file download.
- Bot-vs-bot tournaments run in the foreground; a long event means leaving the tab open.

