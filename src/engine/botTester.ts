import { Chess, type Move, type Square } from 'chess.js';
import type { BotPersonality, PlayerColor } from '../types/chess';
import { parseMultiGamePgn } from './pgnUtils';
import { decideHumanBotMove } from './humanDecision';
import {
  evaluateMaterialFilter,
  type MaterialFilterResult,
} from './materialEngine';

export interface SampledTestPosition {
  id: string;
  gameIndex: number;
  moveNumber: number;
  ply: number;
  moverColor: PlayerColor;
  opponentName: string;
  fen: string;
  lastMoveTo: Square | null;
  actualSan: string;
  actualUci: string;
  legalMoveCount: number;
}

export interface TesterRowResult {
  position: SampledTestPosition;
  actualSan: string;
  sfTopSan: string;
  sfTopUci: string;
  botSan: string;
  botUci: string;
  botSource: string;
  botMatchesActual: boolean;
  sfMatchesActual: boolean;
  botMatchesSfTop: boolean;
  actualInFilteredPool: boolean;
  candidatesConsidered: number;
  matchedMotifs: string[];
}

export interface TesterSummary {
  rows: TesterRowResult[];
  total: number;
  botMatchCount: number;
  botMatchPct: number;
  sfMatchCount: number;
  sfMatchPct: number;
  actualInPoolCount: number;
  actualInPoolPct: number;
  botMatchesSfCount: number;
  botMatchesSfPct: number;
}

/**
 * Randomly samples up to `count` positions from `targetPlayer`'s games in the PGN
 * where `targetPlayer` is the side to move (and >1 legal move exists).
 */
export function sampleTargetPositionsFromPgn(
  pgnText: string,
  targetPlayer: string,
  count: number,
  rng: () => number = Math.random
): SampledTestPosition[] {
  const games = parseMultiGamePgn(pgnText);
  const needle = targetPlayer.trim().toLowerCase();

  const matchingGames: { index: number; side: PlayerColor; opponent: string }[] = [];
  for (let i = 0; i < games.length; i++) {
    const g = games[i];
    const variant = (g.headers.Variant || 'Standard').trim().toLowerCase();
    if (variant !== 'standard' && variant !== 'from position') continue;
    const wRaw = (g.headers.White || 'White').trim();
    const bRaw = (g.headers.Black || 'Black').trim();
    const w = wRaw.toLowerCase();
    const b = bRaw.toLowerCase();
    if (!needle) {
      matchingGames.push({ index: i, side: 'w', opponent: bRaw });
      matchingGames.push({ index: i, side: 'b', opponent: wRaw });
    } else {
      if (w === needle || w.includes(needle)) {
        matchingGames.push({ index: i, side: 'w', opponent: bRaw });
      }
      if (b === needle || b.includes(needle)) {
        matchingGames.push({ index: i, side: 'b', opponent: wRaw });
      }
    }
  }

  const pool: { gameIndex: number; ply: number; side: PlayerColor; opponent: string }[] = [];
  for (const mg of matchingGames) {
    const moves = games[mg.index].moves;
    for (let ply = 4; ply < moves.length; ply++) {
      const plySide: PlayerColor = ply % 2 === 0 ? 'w' : 'b';
      if (plySide === mg.side) {
        pool.push({ gameIndex: mg.index, ply, side: mg.side, opponent: mg.opponent });
      }
    }
  }

  if (pool.length === 0) {
    for (const mg of matchingGames) {
      const moves = games[mg.index].moves;
      for (let ply = 0; ply < moves.length; ply++) {
        const plySide: PlayerColor = ply % 2 === 0 ? 'w' : 'b';
        if (plySide === mg.side) {
          pool.push({ gameIndex: mg.index, ply, side: mg.side, opponent: mg.opponent });
        }
      }
    }
  }

  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }

  const sampled: SampledTestPosition[] = [];
  let cursor = 0;

  while (sampled.length < count && cursor < pool.length) {
    const needed = count - sampled.length;
    const batchEnd = Math.min(pool.length, cursor + needed);
    const chosenByGame = new Map<number, Map<number, string>>();

    for (let i = cursor; i < batchEnd; i++) {
      const item = pool[i];
      if (!chosenByGame.has(item.gameIndex)) {
        chosenByGame.set(item.gameIndex, new Map());
      }
      chosenByGame.get(item.gameIndex)!.set(item.ply, item.opponent);
    }
    cursor = batchEnd;

    for (const [gameIdx, plies] of chosenByGame.entries()) {
      const game = games[gameIdx];
      let chess: Chess;
      try {
        chess = game.headers.FEN ? new Chess(game.headers.FEN) : new Chess();
      } catch {
        continue;
      }
      let lastMoveTo: Square | null = null;

      for (let ply = 0; ply < game.moves.length; ply++) {
        const sanTarget = game.moves[ply];
        const opponentName = plies.get(ply);
        const fenBefore = chess.fen();
        const legalCount = opponentName !== undefined ? chess.moves().length : 0;

        let playedMove: Move | null = null;
        try {
          playedMove = chess.move(sanTarget);
        } catch {
          break;
        }
        if (!playedMove) break;

        if (opponentName !== undefined && legalCount > 1) {
          sampled.push({
            id: `g${gameIdx}-p${ply}`,
            gameIndex: gameIdx,
            moveNumber: Math.floor(ply / 2) + 1,
            ply: ply + 1,
            moverColor: playedMove.color,
            opponentName,
            fen: fenBefore,
            lastMoveTo,
            actualSan: playedMove.san,
            actualUci: `${playedMove.from}${playedMove.to}${playedMove.promotion ?? ''}`,
            legalMoveCount: legalCount,
          });
          if (sampled.length >= count) break;
        }
        lastMoveTo = playedMove.to;
      }
      if (sampled.length >= count) break;
    }
  }

  return sampled;
}

/**
 * Evaluates sampled PGN positions against cached SF19 D12 candidates and the bot's
 * current sliders/motif profile/book without running any eval comparison inside bot selection.
 */
export function evaluateTesterBatch(
  positions: SampledTestPosition[],
  sfRankedByPosId: Record<string, string[]>,
  bot: BotPersonality,
  bookMovesByPosId: Record<string, string | null> = {},
  rng: () => number = Math.random,
  precomputedMaterialByPosId?: Record<string, MaterialFilterResult>
): TesterSummary {
  const rows: TesterRowResult[] = [];
  let botMatchCount = 0;
  let sfMatchCount = 0;
  let actualInPoolCount = 0;
  let botMatchesSfCount = 0;

  const filterPct = Math.max(0, Math.min(100, bot.sliders.candidateFilterPct));
  const keepRatio = 1 - filterPct / 100;
  const matPly = bot.sliders.materialFilterPly ?? 0;
  const matTol = bot.sliders.materialTolerancePawns ?? -2;
  const matExemptTopN = Math.max(0, Math.min(10, Math.round(bot.sliders.materialExemptTopN ?? 0)));

  for (const pos of positions) {
    const chess = new Chess(pos.fen);
    const legalMoves = chess.moves({ verbose: true });
    const moveByUci = new Map<string, Move>();
    for (const m of legalMoves) {
      moveByUci.set(`${m.from}${m.to}${m.promotion ?? ''}`, m);
    }

    const sfRanked = sfRankedByPosId[pos.id] ?? [];

    let matResult: MaterialFilterResult | undefined;
    let materialSafeUcis: Set<string> | null = null;
    if (matPly > 0) {
      const exemptUcis = new Set<string>();
      if (matExemptTopN > 0) {
        for (const uci of sfRanked) {
          if (moveByUci.has(uci) && !exemptUcis.has(uci)) {
            exemptUcis.add(uci);
            if (exemptUcis.size >= matExemptTopN) break;
          }
        }
      }

      matResult =
        precomputedMaterialByPosId?.[pos.id] ??
        evaluateMaterialFilter(pos.fen, matPly, matTol, legalMoves);
      const tolThreshold = matTol - 0.01;
      const safe = new Set<string>(exemptUcis);
      for (const [uci, info] of Object.entries(matResult.evalsByUci)) {
        if (info.lossVsBestPawns >= tolThreshold) {
          safe.add(uci);
        }
      }
      materialSafeUcis = safe.size > 0 ? safe : matResult.keptUcis;
    }

    const seen = new Set<string>();
    const allOrderedUcis: string[] = [];
    const safeOrderedUcis: string[] = [];
    for (const uci of sfRanked) {
      if (moveByUci.has(uci) && !seen.has(uci)) {
        allOrderedUcis.push(uci);
        if (!materialSafeUcis || materialSafeUcis.has(uci)) {
          safeOrderedUcis.push(uci);
        }
        seen.add(uci);
      }
    }
    for (const m of legalMoves) {
      const uci = `${m.from}${m.to}${m.promotion ?? ''}`;
      if (!seen.has(uci)) {
        allOrderedUcis.push(uci);
        if (!materialSafeUcis || materialSafeUcis.has(uci)) {
          safeOrderedUcis.push(uci);
        }
        seen.add(uci);
      }
    }

    const sfTopUci = allOrderedUcis[0] ?? pos.actualUci;
    const sfTopSan = moveByUci.get(sfTopUci)?.san ?? sfTopUci;

    const keepCount = Math.max(1, Math.round(safeOrderedUcis.length * keepRatio));
    const filteredPool = safeOrderedUcis.slice(0, keepCount);
    const actualInFilteredPool = filteredPool.includes(pos.actualUci);

    const decision = decideHumanBotMove({
      fen: pos.fen,
      lastMoveTo: pos.lastMoveTo,
      remainingClockMs: 600_000,
      ply: pos.ply,
      rankedCandidateUcis: sfRanked,
      bot,
      bookMoveUci: bookMovesByPosId[pos.id] ?? null,
      precomputedMaterialResult: matResult,
      rng,
    });

    const botMatchesActual = decision.uci === pos.actualUci;
    const sfMatchesActual = sfTopUci === pos.actualUci;
    const botMatchesSfTop = decision.uci === sfTopUci;

    if (botMatchesActual) botMatchCount++;
    if (sfMatchesActual) sfMatchCount++;
    if (actualInFilteredPool) actualInPoolCount++;
    if (botMatchesSfTop) botMatchesSfCount++;

    rows.push({
      position: pos,
      actualSan: pos.actualSan,
      sfTopSan,
      sfTopUci,
      botSan: decision.san,
      botUci: decision.uci,
      botSource: decision.source,
      botMatchesActual,
      sfMatchesActual,
      botMatchesSfTop,
      actualInFilteredPool,
      candidatesConsidered: decision.candidatesConsidered,
      matchedMotifs: decision.matchedMotifs,
    });
  }

  const total = rows.length;
  const pct = (n: number) => (total > 0 ? Math.round((n / total) * 1000) / 10 : 0);

  return {
    rows,
    total,
    botMatchCount,
    botMatchPct: pct(botMatchCount),
    sfMatchCount,
    sfMatchPct: pct(sfMatchCount),
    actualInPoolCount,
    actualInPoolPct: pct(actualInPoolCount),
    botMatchesSfCount,
    botMatchesSfPct: pct(botMatchesSfCount),
  };
}
