import { Chess, type PieceSymbol, type Square } from 'chess.js';
import type {
  GameAnalysisResult,
  MoveAnalysis,
  MoveJudgment,
  MoveRecord,
  PositionEval,
  SideAnalysisSummary,
} from '../types/chess';
import type { Stockfish19LiteEngine } from './stockfishWorker';

/**
 * Lichess WinningChances sigmoid on [-1, +1] from White's perspective.
 */
export function cpToWinningChancesWhite(
  whiteCp: number,
  whiteMate: number | null = null
): number {
  if (whiteMate !== null) {
    if (whiteMate > 0) return 1;
    if (whiteMate < 0) return -1;
    return 0;
  }
  const clamped = Math.max(-2500, Math.min(2500, whiteCp));
  return 2 / (1 + Math.exp(-0.00368208 * clamped)) - 1;
}

/**
 * Lichess expected Win% on [0, 100] from White's perspective.
 */
export function cpToWinPercentWhite(
  whiteCp: number,
  whiteMate: number | null = null
): number {
  return 50 + 50 * cpToWinningChancesWhite(whiteCp, whiteMate);
}

/**
 * Lichess Advice.scala judgment classification based on drop in winning chances:
 * - Blunder (??):   >= 0.30 winningChances drop (>= 15% win% loss)
 * - Mistake (?):    >= 0.20 winningChances drop (>= 10% win% loss)
 * - Inaccuracy (?!): >= 0.10 winningChances drop (>= 5% win% loss)
 */
export function classifyWinPctDrop(
  winPctBeforeMover: number,
  winPctAfterMover: number
): MoveJudgment {
  const winLoss = Math.max(0, winPctBeforeMover - winPctAfterMover);
  const wcLoss = winLoss / 50; // winningChances lives on [-1, 1], span 2.0 vs [0, 100]
  if (wcLoss >= 0.3) return 'blunder';
  if (wcLoss >= 0.2) return 'mistake';
  if (wcLoss >= 0.1) return 'inaccuracy';
  return 'none';
}

/**
 * Lichess per-move accuracy formula from win% drop.
 */
export function computeMoveAccuracy(
  winPctBeforeMover: number,
  winPctAfterMover: number
): number {
  const winLoss = Math.max(0, winPctBeforeMover - winPctAfterMover);
  const raw = 103.1668 * Math.exp(-0.04354 * winLoss) - 3.1669;
  return Math.max(0, Math.min(100, raw));
}

export function formatEvalLabel(ev: PositionEval): string {
  if (ev.whiteMate !== null) {
    if (ev.whiteMate === 0) return '#';
    return `${ev.whiteMate > 0 ? '+' : '-'}M${Math.abs(ev.whiteMate)}`;
  }
  const pawns = ev.whiteCp / 100;
  return `${pawns > 0 ? '+' : ''}${pawns.toFixed(2)}`;
}

function uciToSan(fen: string, uci: string | null): string | null {
  if (!uci || uci.length < 4) return null;
  try {
    const chess = new Chess(fen);
    const from = uci.slice(0, 2) as Square;
    const to = uci.slice(2, 4) as Square;
    const promotion = uci.length === 5 ? (uci[4] as PieceSymbol) : undefined;
    const res = chess.move({ from, to, promotion });
    return res ? res.san : null;
  } catch {
    return null;
  }
}

function effectiveCpForCpl(ev: PositionEval): number {
  if (ev.whiteMate !== null) {
    return ev.whiteMate > 0 ? 1000 : -1000;
  }
  return Math.max(-1000, Math.min(1000, ev.whiteCp));
}

function buildSideSummary(
  items: { cpLoss: number; accuracy: number; judgment: MoveJudgment }[]
): SideAnalysisSummary {
  if (items.length === 0) {
    return { acpl: 0, accuracyPct: 100, inaccuracies: 0, mistakes: 0, blunders: 0 };
  }
  let cpSum = 0;
  let accSum = 0;
  let inaccuracies = 0;
  let mistakes = 0;
  let blunders = 0;
  for (const item of items) {
    cpSum += item.cpLoss;
    accSum += item.accuracy;
    if (item.judgment === 'inaccuracy') inaccuracies++;
    else if (item.judgment === 'mistake') mistakes++;
    else if (item.judgment === 'blunder') blunders++;
  }
  return {
    acpl: Math.round(cpSum / items.length),
    accuracyPct: Math.round((accSum / items.length) * 10) / 10,
    inaccuracies,
    mistakes,
    blunders,
  };
}

export function summarizeGameAnalysis(
  initialFen: string,
  moves: MoveRecord[],
  positions: PositionEval[],
  depth: number
): GameAnalysisResult {
  const moveAnalyses: MoveAnalysis[] = [];
  const whiteStats: { cpLoss: number; accuracy: number; judgment: MoveJudgment }[] = [];
  const blackStats: { cpLoss: number; accuracy: number; judgment: MoveJudgment }[] = [];

  for (let i = 0; i < moves.length; i++) {
    const evBefore = positions[i];
    const evAfter = positions[i + 1];
    if (!evBefore || !evAfter) break;

    const m = moves[i];
    const moverIsWhite = m.color === 'w';
    const fenBefore = i === 0 ? initialFen : moves[i - 1].fen;

    const winBeforeMover = moverIsWhite ? evBefore.winPctWhite : 100 - evBefore.winPctWhite;
    const winAfterMover = moverIsWhite ? evAfter.winPctWhite : 100 - evAfter.winPctWhite;
    const winPctLoss = Math.max(0, Math.round((winBeforeMover - winAfterMover) * 10) / 10);

    const cpBeforeMover = moverIsWhite
      ? effectiveCpForCpl(evBefore)
      : -effectiveCpForCpl(evBefore);
    const cpAfterMover = moverIsWhite
      ? effectiveCpForCpl(evAfter)
      : -effectiveCpForCpl(evAfter);
    const cpLoss = Math.max(0, Math.min(1000, Math.round(cpBeforeMover - cpAfterMover)));

    // If the played move WAS the engine's top move, never flag an error
    const playedBest = evBefore.bestUci !== null && evBefore.bestUci === m.uci;
    const judgment: MoveJudgment = playedBest
      ? 'none'
      : classifyWinPctDrop(winBeforeMover, winAfterMover);
    const accuracy = playedBest
      ? 100
      : computeMoveAccuracy(winBeforeMover, winAfterMover);
    const bestSan = uciToSan(fenBefore, evBefore.bestUci);

    moveAnalyses.push({
      ply: m.ply,
      evalBefore: evBefore,
      evalAfter: evAfter,
      winPctLoss,
      cpLoss,
      judgment,
      bestSan,
    });

    const stat = { cpLoss, accuracy, judgment };
    if (moverIsWhite) whiteStats.push(stat);
    else blackStats.push(stat);
  }

  return {
    depth,
    positions,
    moves: moveAnalyses,
    white: buildSideSummary(whiteStats),
    black: buildSideSummary(blackStats),
    completedPlies: moveAnalyses.length,
    totalPlies: moves.length,
  };
}

function evaluateTerminalPosition(fen: string, depth: number): PositionEval | null {
  try {
    const chess = new Chess(fen);
    if (chess.isCheckmate()) {
      // Side to move is checkmated
      const loser = chess.turn();
      const whiteMate = loser === 'w' ? -1 : 1;
      const whiteCp = whiteMate > 0 ? 10000 : -10000;
      return {
        whiteCp,
        whiteMate,
        winPctWhite: cpToWinPercentWhite(whiteCp, whiteMate),
        bestUci: null,
        depth,
      };
    }
    if (chess.isDraw() || chess.isStalemate()) {
      return {
        whiteCp: 0,
        whiteMate: null,
        winPctWhite: 50,
        bestUci: null,
        depth,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export interface RunPostGameAnalysisOptions {
  initialFen: string;
  moves: MoveRecord[];
  sfEngine: Stockfish19LiteEngine;
  depth?: number;
  shouldStop: () => boolean;
  onProgress?: (partial: GameAnalysisResult) => void;
}

export async function runPostGameStockfishAnalysis(
  opts: RunPostGameAnalysisOptions
): Promise<GameAnalysisResult> {
  const { initialFen, moves, sfEngine, depth = 20, shouldStop, onProgress } = opts;
  const fens = [initialFen, ...moves.map((m) => m.fen)];
  const positions: PositionEval[] = [];
  const cache = new Map<string, PositionEval>();

  for (let i = 0; i < fens.length; i++) {
    if (shouldStop()) break;
    const targetFen = fens[i];

    let posEval = cache.get(targetFen) ?? evaluateTerminalPosition(targetFen, depth);
    if (!posEval) {
      const res = await sfEngine.analyzePositionEval(targetFen, depth);
      if (shouldStop() && res.depth === 0 && !res.bestUci) break;
      posEval = {
        whiteCp: res.whiteCp,
        whiteMate: res.whiteMate,
        winPctWhite: cpToWinPercentWhite(res.whiteCp, res.whiteMate),
        bestUci: res.bestUci,
        depth: res.depth || depth,
      };
      cache.set(targetFen, posEval);
    }

    positions.push(posEval);
    if (positions.length >= 2) {
      onProgress?.(summarizeGameAnalysis(initialFen, moves, [...positions], depth));
    }
  }

  return summarizeGameAnalysis(initialFen, moves, positions, depth);
}
