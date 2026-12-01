# Programmatic Model for Human Chess Decision-Making & Time Expenditure

## 1. Core Principles of Human Chess Cognition

Unlike chess engines that search and evaluate a game tree uniformly, human players operate using two distinct cognitive modes: **fast pattern recognition (System 1)** and **deliberate branch calculation (System 2)**.

* **Candidate Move Filtering ("Take-The-First" Heuristic):** Humans rarely consider all ~35 legal moves in a position. Instead, pattern recognition filters the board down to **2–4 candidate moves** (checks, captures, direct threats, and familiar structural plans). If one move is overwhelmingly natural (such as a direct recapture or forced escape), very little time is spent.
* **Danger & Tension Spikes (The "Panic" Multiplier):** Time expenditure spikes sharply when a player senses **danger or high tension**—such as an unprovoked check, a newly hanging piece, an unfamiliar pawn break, or an opponent taking a long think and playing an unexpected move. Once a position simplifies or enters a clear endgame, move pace accelerates.
* **Asymmetric Thinking (Pondering on Opponent's Time):** In live games, humans pre-calculate during the opponent's clock. If the opponent plays the anticipated reply, the human responds nearly instantaneously; if the opponent plays a surprise, the human must reset and expend time.
* **Clock Pressure Compression:** As remaining time drops below critical thresholds (e.g., under 20% of starting time or under 30 seconds), think-time compresses dramatically regardless of board complexity—shifting from deep calculation back to pure intuition.

---

## 2. Evaluation-Free Programmatic Pipeline

Using only the current board state, move history, and the list of legal moves (without peeking at Stockfish centipawn evaluations), human decision-making and clock usage can be realistically simulated via a **feature-based heuristic pipeline**.

### Step A: Extract Positional "Forcingness" & Tension Features

Compute lightweight structural features directly from the board geometry and legal move list:

1. **King Exposure / Check State:**
   * Is the side to move currently in check?
   * How many enemy pieces attack the $3 \times 3$ zone surrounding the friendly king?
2. **Tactical Volatility ($\text{ForcingCount}$):**
   * Total count of legal moves that are **checks, captures, or promotions**.
3. **Recapture State ($\text{IsRecaptureAvailable}$):**
   * Did the opponent's last move capture a piece on square $X$, and does the side to move have legal captures back onto square $X$?
4. **Board Tension ($\text{TensionCount}$):**
   * Number of pieces currently attacked by an enemy piece of equal or lesser value (hanging or contested pieces), plus the delta ($\Delta\text{Tension}$) compared to the previous ply.
5. **Game Phase:**
   * Total non-pawn material on the board, segmented into **Opening**, **Middlegame**, and **Endgame**.

---

### Step B: Mimic Human Move Selection (Salience Weighting)

Rather than sampling uniformly from legal moves, assign a **human salience score** ($S_i$) to each legal move to simulate candidate generation:

* **Tier 1 — High Salience (Instinctive / Forcing):**
  * Direct recaptures on the last-moved square.
  * Checks and check evasions.
  * Captures of undefended or higher-value pieces.
  * Castling.
* **Tier 2 — Medium Salience (Developing / Active):**
  * Developing minor pieces from their starting rank during the opening.
  * Advancing central pawns (`c`, `d`, and `e` files).
  * Retreating or defending a currently attacked piece.
* **Tier 3 — Low Salience (Quiet / Computer-like):**
  * Backward rook or queen retreats.
  * Quiet edge-pawn moves (`a3`, `h3`, `a6`, `h6`).
  * Leaving an attacked piece *en prise* without creating an immediate counter-threat.

#### Probability Distribution via Softmax
Convert the salience scores into selection probabilities using a temperature-scaled Softmax function:

$$P(\text{move}_i) = \frac{\exp(S_i / T)}{\sum_{j} \exp(S_j / T)}$$

* **Low Temperature ($T$):** Simulates a disciplined, focused player who strongly favors natural/forcing candidate moves.
* **High Temperature ($T$):** Simulates a speculative, distracted, or time-troubled player.

---

### Step C: Mimic Human Time Expenditure

Human move times follow a **right-skewed distribution** (predominantly quick 1–4 second moves, punctuated by occasional 15–60+ second "tanks"). Compute a target `thinkTime` (in seconds) using a baseline clock curve modified by positional multipliers.

#### 1. Base Time Curve (Phase & Clock)
* **Opening / Book Phase (Plies 1–12):** Fast baseline (`0.5s – 2.5s`), scaling slightly upward as ply increases and theory ends.
* **Middlegame Baseline:** Scaled to a fraction of remaining time:
  $$\text{Base} = \text{RemainingTime} \times 0.035$$
* **Time Trouble Compression:** If $\text{RemainingTime} < 30\text{s}$, clamp maximum think time to `0.5s – 2.0s`.

#### 2. Positional Multipliers
* **Single Legal Move ($M_{\text{forced}} = 0.15$):** Forced moves require virtually zero deliberation.
* **Obvious Recapture ($M_{\text{recapture}} = 0.25$):** Applied when the chosen move is a direct recapture and $\text{ForcingCount} < 2$.
* **High Candidate Ambiguity ($M_{\text{ambiguity}} \in [1.5, 2.5]$):** Triggered when $\text{ForcingCount} \ge 4$ or when multiple Tier-1/Tier-2 moves share closely clustered salience scores.
* **"Feeling the Danger" Spike ($M_{\text{danger}} \in [2.0, 4.0]$):** Triggered when:
  * Multiple friendly pieces become newly attacked ($\Delta\text{Tension} > 0$).
  * The friendly king zone newly comes under attack, or the player is in check with multiple legal king/blocking choices.
  * The opponent's previous move had low salience (an unexpected surprise) or followed a long opponent think.

#### 3. Natural Human Jitter (Log-Normal Noise)
Apply multiplicative log-normal noise so move pacing never feels mechanical:

$$\text{Noise} = \exp(\mathcal{N}(0, \sigma^2)), \quad \sigma \approx 0.35$$

---

## 3. Master Time Formula

$$\text{ThinkTime} = \text{Base}(\text{clock}, \text{ply}) \times M_{\text{forced}} \times M_{\text{recapture}} \times M_{\text{ambiguity}} \times M_{\text{danger}} \times \text{Noise}$$

### Summary of Required Inputs
| Input | Source | Purpose |
| :--- | :--- | :--- |
| `boardState` | Game state / FEN | King zone attacks, hanging pieces, material phase |
| `legalMoves` | Move generator | Salience scoring, forcing move count, recapture checks |
| `lastMove` | Move history | Recapture detection, opponent surprise factor |
| `clockRemaining` | Game timer | Base think allocation & time-trouble compression |