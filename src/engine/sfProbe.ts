import { Chess, type Move } from 'chess.js';
import type { MotifProfile } from '../types/chess';
import {
  computeHumanSalience,
  extractMoveBinprops,
  extractPositionContext,
  scoreMotifAffinity,
} from './binprop';
import type { SampledTestPosition } from './botTester';

export interface SfProbeSummary {
  probeCount: number;
  probeDepth: number;
  meanSfRank: number;
  sfTop1Pct: number;
  sfTop3Pct: number;
  estimatedSfBiasPct: number;
  estimatedCandidateFilterPct: number;
  estimatedRandomnessPct: number;
  probeMatchPct: number;
  baselineMatchPct: number;
}

interface ProbedMoveFeature {
  uci: string;
  sfRank: number;
  baseScore: number;
}

interface ProbedPositionData {
  actualUci: string;
  actualIdx: number;
  moves: ProbedMoveFeature[];
}

const FILTER_GRID = [0, 10, 20, 30, 40, 50, 56, 62, 68, 74, 80, 86, 90] as const;
const BIAS_GRID = [
  0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100,
] as const;
const RAND_GRID = [8, 12, 16, 20, 24, 30, 36, 44, 54, 66] as const;

/**
 * Estimates SF Rank Priority Bias %, SF Candidate Filter %, and Motif Randomness %
 * from sampled PGN positions ranked ordinally by Stockfish 19 (zero centipawn evals)
 * combined with the player's learned Binprop motif profile.
 */
export function estimateSlidersFromSfProbe(
  positions: SampledTestPosition[],
  sfRankedByPosId: Record<string, string[]>,
  motifProfile: MotifProfile,
  probeDepth = 8
): SfProbeSummary | null {
  const entries: ProbedPositionData[] = [];

  for (const pos of positions) {
    const sfRanked = sfRankedByPosId[pos.id];
    if (!sfRanked || sfRanked.length === 0) continue;

    const chess = new Chess(pos.fen);
    const legalMoves = chess.moves({ verbose: true });
    if (legalMoves.length <= 1) continue;

    const moveByUci = new Map<string, Move>();
    for (const m of legalMoves) {
      moveByUci.set(`${m.from}${m.to}${m.promotion ?? ''}`, m);
    }

    const seen = new Set<string>();
    const orderedMoves: Move[] = [];
    const sfRankByUci = new Map<string, number>();

    sfRanked.forEach((uci, idx) => {
      const m = moveByUci.get(uci);
      if (m && !seen.has(uci)) {
        orderedMoves.push(m);
        sfRankByUci.set(uci, idx);
        seen.add(uci);
      }
    });

    for (const m of legalMoves) {
      const uci = `${m.from}${m.to}${m.promotion ?? ''}`;
      if (!seen.has(uci)) {
        sfRankByUci.set(uci, orderedMoves.length);
        orderedMoves.push(m);
        seen.add(uci);
      }
    }

    const actualIdx = orderedMoves.findIndex(
      (m) => `${m.from}${m.to}${m.promotion ?? ''}` === pos.actualUci
    );
    if (actualIdx === -1) continue;

    const ctx = extractPositionContext(chess, pos.lastMoveTo);
    const moves: ProbedMoveFeature[] = orderedMoves.map((move, idx) => {
      const uci = `${move.from}${move.to}${move.promotion ?? ''}`;
      const vec = extractMoveBinprops(chess, move, ctx);
      const salience = computeHumanSalience(chess, move, ctx, vec);
      const motifAffinity = scoreMotifAffinity(vec, motifProfile);
      return {
        uci,
        sfRank: sfRankByUci.get(uci) ?? idx,
        baseScore: salience * 0.72 + motifAffinity * 1.45,
      };
    });

    entries.push({
      actualUci: pos.actualUci,
      actualIdx,
      moves,
    });
  }

  const probeCount = entries.length;
  if (probeCount === 0) return null;

  let rankSum = 0;
  let top1Count = 0;
  let top3Count = 0;
  for (const e of entries) {
    rankSum += e.actualIdx + 1;
    if (e.actualIdx === 0) top1Count++;
    if (e.actualIdx <= 2) top3Count++;
  }

  // 1. Estimate Candidate Filter % as the tightest pruning cutoff preserving >= 88% of actual moves
  let estimatedCandidateFilterPct = 0;
  for (let i = FILTER_GRID.length - 1; i >= 0; i--) {
    const f = FILTER_GRID[i];
    const keepRatio = 1 - f / 100;
    let covered = 0;
    for (const e of entries) {
      const keepCount = Math.max(1, Math.round(e.moves.length * keepRatio));
      if (e.actualIdx < keepCount) covered++;
    }
    if (covered / probeCount >= 0.88) {
      estimatedCandidateFilterPct = f;
      break;
    }
  }

  // 2. Joint Softmax Maximum-Likelihood Estimation over (sfBiasPct, randomnessPct)
  const keepRatio = 1 - estimatedCandidateFilterPct / 100;
  let bestObjective = -Infinity;
  let estimatedSfBiasPct = 25;
  let estimatedRandomnessPct = 20;

  for (const bias of BIAS_GRID) {
    const sfBiasWeight = (bias / 100) * 6.0;
    for (const rand of RAND_GRID) {
      const randNorm = rand / 100;
      const temperature = 0.08 + Math.pow(randNorm, 1.35) * 3.12;

      let logLikelihood = 0;
      for (const e of entries) {
        const keepCount = Math.max(1, Math.round(e.moves.length * keepRatio));
        if (e.actualIdx >= keepCount) {
          logLikelihood += Math.log(1e-4);
          continue;
        }
        const pool = e.moves.slice(0, keepCount);
        let maxScore = -Infinity;
        const scores = new Array<number>(pool.length);
        for (let j = 0; j < pool.length; j++) {
          const s = pool[j].baseScore + Math.exp(-pool[j].sfRank * 0.38) * sfBiasWeight;
          scores[j] = s;
          if (s > maxScore) maxScore = s;
        }

        let expSum = 0;
        for (let j = 0; j < pool.length; j++) {
          expSum += Math.exp((scores[j] - maxScore) / temperature);
        }
        const pSoftmax = Math.exp((scores[e.actualIdx] - maxScore) / temperature) / expSum;
        const pMixed = 0.98 * pSoftmax + 0.02 / pool.length;
        logLikelihood += Math.log(Math.max(1e-9, pMixed));
      }

      // Gentle tie-break prior centered near default balanced parameters
      const prior =
        -0.025 * Math.pow((bias - 25) / 100, 2) -
        0.025 * Math.pow((rand - 20) / 100, 2);
      const objective = logLikelihood + prior;

      if (objective > bestObjective) {
        bestObjective = objective;
        estimatedSfBiasPct = bias;
        estimatedRandomnessPct = rand;
      }
    }
  }

  // 3. Measure deterministic argmax match rate under fitted parameters vs. pure unfiltered motifs
  let fittedMatches = 0;
  let baselineMatches = 0;
  const fittedBiasWeight = (estimatedSfBiasPct / 100) * 6.0;

  for (const e of entries) {
    // Baseline (0% filter, 0% SF bias)
    let baseBestIdx = 0;
    let baseBestScore = -Infinity;
    for (let j = 0; j < e.moves.length; j++) {
      if (e.moves[j].baseScore > baseBestScore) {
        baseBestScore = e.moves[j].baseScore;
        baseBestIdx = j;
      }
    }
    if (baseBestIdx === e.actualIdx) baselineMatches++;

    // Fitted (candidateFilterPct + sfBiasPct)
    const keepCount = Math.max(1, Math.round(e.moves.length * keepRatio));
    let fitBestIdx = 0;
    let fitBestScore = -Infinity;
    for (let j = 0; j < keepCount; j++) {
      const m = e.moves[j];
      const score = m.baseScore + Math.exp(-m.sfRank * 0.38) * fittedBiasWeight;
      if (score > fitBestScore) {
        fitBestScore = score;
        fitBestIdx = j;
      }
    }
    if (fitBestIdx === e.actualIdx) fittedMatches++;
  }

  const pct = (n: number) => Math.round((n / probeCount) * 1000) / 10;

  return {
    probeCount,
    probeDepth,
    meanSfRank: Math.round((rankSum / probeCount) * 10) / 10,
    sfTop1Pct: pct(top1Count),
    sfTop3Pct: pct(top3Count),
    estimatedSfBiasPct,
    estimatedCandidateFilterPct,
    estimatedRandomnessPct,
    probeMatchPct: pct(fittedMatches),
    baselineMatchPct: pct(baselineMatches),
  };
}
