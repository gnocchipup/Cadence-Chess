import { Chess, type Move, type Square } from 'chess.js';
import type {
  BotMoveDecision,
  BotPersonality,
  PositionFeatures,
} from '../types/chess';
import {
  computeHumanSalience,
  extractMoveBinprops,
  extractPositionContext,
  listActiveMotifLabels,
  scoreMotifAffinity,
} from './binprop';
import {
  evaluateMaterialFilter,
  type MaterialFilterResult,
} from './materialEngine';

export interface DecideBotMoveInput {
  fen: string;
  lastMoveTo: Square | null;
  lastMoveWasLowSalience?: boolean;
  opponentThinkMs?: number;
  prevTensionCount?: number;
  remainingClockMs: number;
  ply: number;
  /** Ranked UCI moves from Stockfish 19 WASM Lite MultiPV (best -> worst). NO eval numbers passed! */
  rankedCandidateUcis: string[];
  bot: BotPersonality;
  /** If current position is in the bot's Polyglot opening book, pass the chosen book UCI move */
  bookMoveUci?: string | null;
  /** Optional precomputed material engine results (e.g. cached during Bot Builder live slider tuning) */
  precomputedMaterialResult?: MaterialFilterResult;
  /** Optional real-time pacing cap for UI delay so 120-min classical clocks remain playable */
  capUiDelayMs?: number;
  rng?: () => number;
}

function boxMullerNormal(rng: () => number): number {
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/**
 * Step C from Human Cognition Model:
 * ThinkTime = Base(clock, ply) * M_forced * M_recapture * M_ambiguity * M_danger * Noise * speedMultiplier
 */
export function computeHumanThinkTimeMs(params: {
  remainingClockMs: number;
  ply: number;
  features: PositionFeatures;
  chosenIsRecapture: boolean;
  topScoreGap: number;
  lastMoveWasLowSalience?: boolean;
  opponentThinkMs?: number;
  speedMultiplier: number;
  rng: () => number;
}): number {
  const {
    remainingClockMs,
    ply,
    features,
    chosenIsRecapture,
    topScoreGap,
    lastMoveWasLowSalience,
    opponentThinkMs,
    speedMultiplier,
    rng,
  } = params;

  const remSec = Math.max(0.2, remainingClockMs / 1000);

  // 1. Base Time Curve (Phase & Clock)
  let baseSec: number;
  if (ply <= 12) {
    baseSec = 0.6 + (ply / 12) * 1.9; // 0.6s .. 2.5s
  } else {
    baseSec = remSec * 0.032;
    baseSec = Math.min(baseSec, Math.max(3.5, remSec * 0.055));
  }

  // Smooth early time-pressure taper (< 90s remaining)
  if (remSec < 90) {
    const pressureFactor = Math.max(0.16, remSec / 90);
    baseSec = Math.min(baseSec, Math.max(0.2, remSec * 0.036 * (0.35 + 0.65 * pressureFactor)));
  }

  // 2. Positional Multipliers (progressively damped during time trouble so slow movers accelerate)
  const damp = remSec >= 75 ? 1.0 : Math.max(0.06, remSec / 75);
  const mForced = features.totalLegalMoves <= 1 ? 0.15 : 1.0;
  const mRecapture =
    chosenIsRecapture && features.forcingCount < 2 ? 0.25 : 1.0;

  let mAmbiguity = 1.0;
  if (features.forcingCount >= 4 || topScoreGap < 0.55) {
    const rawAmb = 1.5 + Math.min(1.0, (4 - Math.min(4, topScoreGap)) * 0.25);
    mAmbiguity = 1 + (rawAmb - 1) * damp;
  }

  let mDanger = 1.0;
  const dangerSignals =
    (features.deltaTension > 0 ? 1 : 0) +
    (features.kingZoneAttackers >= 2 ? 1 : 0) +
    (features.inCheck && features.totalLegalMoves > 2 ? 1 : 0) +
    (lastMoveWasLowSalience ? 0.7 : 0) +
    (opponentThinkMs && opponentThinkMs > 12_000 ? 0.5 : 0);

  if (dangerSignals >= 1) {
    const rawDanger = Math.min(4.0, 2.0 + (dangerSignals - 1) * 0.65);
    mDanger = 1 + (rawDanger - 1) * damp;
  }

  // In time trouble, slow-mover multipliers (> 1) fade toward 1.0
  const clampedSpeed = Math.max(0.25, Math.min(3.0, speedMultiplier));
  const effectiveSpeed =
    remSec < 60 && clampedSpeed > 1
      ? 1 + (clampedSpeed - 1) * Math.max(0, remSec / 60)
      : clampedSpeed;

  // 3. Natural Human Jitter (Log-Normal Noise, tighter during time scramble)
  const sigma = remSec < 30 ? 0.15 : 0.35;
  const noise = Math.exp(boxMullerNormal(rng) * sigma);

  const rawSec =
    baseSec *
    mForced *
    mRecapture *
    mAmbiguity *
    mDanger *
    noise *
    effectiveSpeed;

  // Hard Time Scramble Ceiling: keeps sudden-death (e.g. 10+0, 3+0) reserve intact for endgames
  let maxMoveSec = Math.min(remSec * 0.24, 48);
  if (remSec < 90) maxMoveSec = Math.min(maxMoveSec, 2.0 + (remSec / 90) * 5.0);
  if (remSec < 45) maxMoveSec = Math.min(maxMoveSec, 0.8 + (remSec / 45) * 1.8);
  if (remSec < 20) maxMoveSec = Math.min(maxMoveSec, 0.3 + (remSec / 20) * 0.8);
  if (remSec < 8) maxMoveSec = Math.min(maxMoveSec, Math.max(0.08, remSec * 0.065));
  if (remSec < 2) maxMoveSec = Math.min(maxMoveSec, Math.max(0.05, remSec * 0.05));

  const minSec =
    remSec < 2 ? Math.max(0.04, remSec * 0.04) : remSec < 10 ? 0.08 : 0.25;
  const clampedSec = Math.max(minSec, Math.min(maxMoveSec, rawSec));
  return Math.round(clampedSec * 1000);
}

/**
 * Pure evaluation-free bot move selection pipeline:
 * 1. Opening book instant play if matched.
 * 2. Pure Material-Only Blunder Guard (filters out moves losing > tolerance vs best material).
 * 3. Candidate Filter (0% keeps all material-safe moves; 100% keeps top 1).
 * 4. Extract Binprop Motifs + Human Salience (zero engine eval visibility).
 * 5. Softmax selection scaled by Bot Randomness slider.
 * 6. Compute realistic human think time; if high ambiguity/danger -> Round-2 tie-breaker!
 */
export function decideHumanBotMove(input: DecideBotMoveInput): BotMoveDecision {
  const rng = input.rng ?? Math.random;
  const chess = new Chess(input.fen);
  const legalMoves = chess.moves({ verbose: true });

  if (legalMoves.length === 0) {
    throw new Error('No legal moves available for bot decision.');
  }

  const ctx = extractPositionContext(
    chess,
    input.lastMoveTo,
    input.prevTensionCount
  );

  const moveByUci = new Map<string, Move>();
  for (const m of legalMoves) {
    moveByUci.set(`${m.from}${m.to}${m.promotion ?? ''}`, m);
  }

  // 1. Opening Book Instant Play
  if (input.bookMoveUci && moveByUci.has(input.bookMoveUci)) {
    const bookMove = moveByUci.get(input.bookMoveUci)!;
    const instantMs = Math.round((220 + rng() * 340) * Math.min(1.2, Math.max(0.4, input.bot.sliders.speedMultiplier)));
    return {
      uci: input.bookMoveUci,
      san: bookMove.san,
      source: 'book',
      simulatedThinkMs: instantMs,
      uiDelayMs: instantMs,
      round2Triggered: false,
      candidatesConsidered: 1,
      totalLegalMoves: legalMoves.length,
      matchedMotifs: ['Opening Book Tree'],
      features: ctx.features,
    };
  }

  // 2. Single legal forced move
  if (legalMoves.length === 1) {
    const only = legalMoves[0];
    const uci = `${only.from}${only.to}${only.promotion ?? ''}`;
    const simMs = computeHumanThinkTimeMs({
      remainingClockMs: input.remainingClockMs,
      ply: input.ply,
      features: ctx.features,
      chosenIsRecapture: Boolean(ctx.lastMoveTo && only.isCapture() && only.to === ctx.lastMoveTo),
      topScoreGap: 5,
      speedMultiplier: input.bot.sliders.speedMultiplier,
      rng,
    });
    return {
      uci,
      san: only.san,
      source: 'forced',
      simulatedThinkMs: simMs,
      uiDelayMs: Math.min(simMs, input.capUiDelayMs ?? 1200),
      round2Triggered: false,
      candidatesConsidered: 1,
      totalLegalMoves: 1,
      matchedMotifs: ['Only Legal Move'],
      features: ctx.features,
    };
  }

  // 3a. Pure Material-Only Blunder Filter (zero positional advice),
  // exempting Top N SF19 candidates so sound sacrifices aren't pruned by shallow material depth
  const matPly = input.bot.sliders.materialFilterPly ?? 0;
  const matTol = input.bot.sliders.materialTolerancePawns ?? -2;
  const matExemptTopN = Math.max(0, Math.min(10, Math.round(input.bot.sliders.materialExemptTopN ?? 0)));
  let materialSafeUcis: Set<string> | null = null;
  if (matPly > 0) {
    const exemptUcis = new Set<string>();
    if (matExemptTopN > 0) {
      for (const uci of input.rankedCandidateUcis) {
        if (moveByUci.has(uci) && !exemptUcis.has(uci)) {
          exemptUcis.add(uci);
          if (exemptUcis.size >= matExemptTopN) break;
        }
      }
    }

    const matResult =
      input.precomputedMaterialResult ??
      evaluateMaterialFilter(input.fen, matPly, matTol, legalMoves);
    const tolThreshold = matTol - 0.01;
    const safe = new Set<string>(exemptUcis);
    for (const [uci, info] of Object.entries(matResult.evalsByUci)) {
      if (info.lossVsBestPawns >= tolThreshold) {
        safe.add(uci);
      }
    }
    if (safe.size > 0) {
      materialSafeUcis = safe;
    } else if (matResult.keptUcis.size > 0) {
      materialSafeUcis = matResult.keptUcis;
    }
  }

  // 3b. Build ranked pool (Stockfish order, zero eval numbers), restricted to material-safe moves,
  // and apply Candidate Filter
  const seen = new Set<string>();
  const orderedLegal: Move[] = [];
  for (const uci of input.rankedCandidateUcis) {
    const m = moveByUci.get(uci);
    if (m && !seen.has(uci) && (!materialSafeUcis || materialSafeUcis.has(uci))) {
      orderedLegal.push(m);
      seen.add(uci);
    }
  }
  for (const m of legalMoves) {
    const uci = `${m.from}${m.to}${m.promotion ?? ''}`;
    if (!seen.has(uci) && (!materialSafeUcis || materialSafeUcis.has(uci))) {
      orderedLegal.push(m);
      seen.add(uci);
    }
  }

  const filterPct = Math.max(0, Math.min(100, input.bot.sliders.candidateFilterPct));
  const keepRatio = 1 - filterPct / 100;
  const keepCount = Math.max(1, Math.round(orderedLegal.length * keepRatio));
  const candidatePool = orderedLegal.slice(0, keepCount);

  // Build SF rank index lookup (strictly ordinal rank 0, 1, 2..., zero centipawn evals)
  const sfRankByUci = new Map<string, number>();
  input.rankedCandidateUcis.forEach((uci, idx) => {
    if (!sfRankByUci.has(uci)) sfRankByUci.set(uci, idx);
  });
  const sfBiasNorm = Math.max(0, Math.min(100, input.bot.sliders.sfBiasPct ?? 0)) / 100;
  const sfBiasWeight = sfBiasNorm * 6.0;

  // 4. Score candidates via Human Salience + Binprop Motif Affinity + ordinal SF Rank Bias
  const scored = candidatePool.map((move) => {
    const uci = `${move.from}${move.to}${move.promotion ?? ''}`;
    const vec = extractMoveBinprops(chess, move, ctx);
    const salience = computeHumanSalience(chess, move, ctx, vec);
    const motifAffinity = scoreMotifAffinity(vec, input.bot.motifProfile);
    const sfRank = sfRankByUci.get(uci);
    const sfPriorityBonus =
      sfRank !== undefined && sfBiasWeight > 0 ? Math.exp(-sfRank * 0.38) * sfBiasWeight : 0;
    const totalScore = salience * 0.72 + motifAffinity * 1.45 + sfPriorityBonus;
    return {
      move,
      uci,
      vec,
      totalScore,
    };
  });

  scored.sort((a, b) => b.totalScore - a.totalScore);
  const bestScore = scored[0].totalScore;
  const topScoreGap = scored.length > 1 ? bestScore - scored[1].totalScore : 5;

  // Map randomnessPct (0..100) to Softmax Temperature T (0.08 .. 3.2)
  const randNorm = Math.max(0, Math.min(100, input.bot.sliders.randomnessPct)) / 100;
  const temperature = 0.08 + Math.pow(randNorm, 1.35) * 3.12;

  const pickSoftmax = (items: typeof scored, temp: number) => {
    const maxS = items[0].totalScore;
    const weights = items.map((item) => Math.exp((item.totalScore - maxS) / temp));
    const sum = weights.reduce((a, b) => a + b, 0);
    let r = rng() * sum;
    for (let i = 0; i < items.length; i++) {
      r -= weights[i];
      if (r <= 0) return items[i];
    }
    return items[0];
  };

  let chosen = pickSoftmax(scored, temperature);

  // 5. Compute Human Time Expenditure
  const simulatedThinkMs = computeHumanThinkTimeMs({
    remainingClockMs: input.remainingClockMs,
    ply: input.ply,
    features: ctx.features,
    chosenIsRecapture: chosen.vec.isRecapture,
    topScoreGap,
    lastMoveWasLowSalience: input.lastMoveWasLowSalience,
    opponentThinkMs: input.opponentThinkMs,
    speedMultiplier: input.bot.sliders.speedMultiplier,
    rng,
  });

  // 6. Round-2 Move Selection:
  // If bot decides to spend significant thought (> 3.5s) AND not in time trouble AND candidates are close,
  // run a Round-2 narrow shortlist comparison with controlled tie-breaking randomness.
  let round2Triggered = false;
  const closeContenders = scored.filter((item) => bestScore - item.totalScore <= 0.85);

  if (input.remainingClockMs >= 35_000 && simulatedThinkMs >= 3500 && closeContenders.length >= 2) {
    round2Triggered = true;
    const round2Temp = Math.max(0.18, temperature * 0.75);
    chosen = pickSoftmax(closeContenders.slice(0, 4), round2Temp);
  }

  const matchedMotifs = listActiveMotifLabels(chosen.vec, input.bot.motifProfile);
  if (matchedMotifs.length === 0) {
    if (chosen.vec.isCheck) matchedMotifs.push('Check');
    else if (chosen.vec.isCapture) matchedMotifs.push('Capture');
    else if (chosen.vec.isPieceDevelopment) matchedMotifs.push('Development');
    else matchedMotifs.push('Positional');
  }

  // Cap live browser waiting while keeping simulated clock realistic and never flagging on UI delay
  const uiCap = input.capUiDelayMs ?? 6500;
  const clockSafeCap = Math.max(140, input.remainingClockMs * 0.25);
  const uiDelayMs = Math.max(140, Math.min(uiCap, clockSafeCap, simulatedThinkMs));

  return {
    uci: chosen.uci,
    san: chosen.move.san,
    source: round2Triggered ? 'motif-round2' : 'motif-round1',
    simulatedThinkMs,
    uiDelayMs,
    round2Triggered,
    candidatesConsidered: candidatePool.length,
    totalLegalMoves: legalMoves.length,
    matchedMotifs,
    features: ctx.features,
  };
}
