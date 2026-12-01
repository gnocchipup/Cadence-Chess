import { Chess, type Square } from 'chess.js';
import type {
  AutomatedGameRecord,
  BotPersonality,
  MoveRecord,
  PlayerColor,
  TimeControlConfig,
} from '../types/chess';
import { getBookBytes } from '../storage/botDatabase';
import { lookupPolyglotMoves, pickWeightedPolyglotMove } from './polyglot';
import { Stockfish19LiteEngine } from './stockfishWorker';
import { decideHumanBotMove } from './humanDecision';
import { applyMoveToClock, createInitialClockState } from './timeControl';
import { formatAutomatedGamePgn } from './elo';

export const STANDARD_START_FEN =
  'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export type AutomatedParticipant =
  | { kind: 'bot'; bot: BotPersonality }
  | { kind: 'stockfish'; name: string; sfDepth: number };

export function computeEffectiveSfDepth(baseDepth: number, remainingClockMs: number): number {
  if (remainingClockMs < 8_000) return Math.min(baseDepth, 2);
  if (remainingClockMs < 20_000) return Math.min(baseDepth, 4);
  if (remainingClockMs < 45_000) return Math.min(baseDepth, 6);
  if (remainingClockMs < 90_000) return Math.min(baseDepth, 8);
  if (remainingClockMs < 180_000) return Math.min(baseDepth, 10);
  return baseDepth;
}

export interface PlayAutomatedGameOptions {
  id: string;
  event: string;
  roundLabel?: string;
  white: AutomatedParticipant;
  black: AutomatedParticipant;
  sfEngine: Stockfish19LiteEngine;
  initialFen?: string;
  /** Optional prefix moves (e.g. from PGN opening variation) starting from STANDARD_START_FEN */
  prefixMoves?: MoveRecord[];
  timeControl: TimeControlConfig;
  maxPlies?: number;
  fastCapSfDepth?: number;
  shouldStop: () => boolean;
  onProgress?: (fen: string, moves: MoveRecord[]) => void;
}

export async function playAutomatedGame(
  opts: PlayAutomatedGameOptions
): Promise<AutomatedGameRecord | null> {
  const {
    id,
    event,
    roundLabel,
    white,
    black,
    sfEngine,
    timeControl,
    maxPlies = 220,
    fastCapSfDepth,
    shouldStop,
    onProgress,
  } = opts;

  const prefixMoves = opts.prefixMoves ?? [];
  const pgnInitialFen =
    prefixMoves.length > 0 ? STANDARD_START_FEN : opts.initialFen || STANDARD_START_FEN;

  const chess = new Chess(opts.initialFen || STANDARD_START_FEN);
  const moves: MoveRecord[] = [...prefixMoves];
  let clock = createInitialClockState(timeControl);

  // Cache book bytes per bot id for this game
  const bookBytesCache = new Map<string, Uint8Array | null>();
  const getCachedBook = async (bot: BotPersonality): Promise<Uint8Array | null> => {
    if (!bot.bookId) return null;
    if (bookBytesCache.has(bot.bookId)) return bookBytesCache.get(bot.bookId) ?? null;
    try {
      const bytes = await getBookBytes(bot.bookId);
      bookBytesCache.set(bot.bookId, bytes);
      return bytes;
    } catch {
      bookBytesCache.set(bot.bookId, null);
      return null;
    }
  };

  let prevTension: number | undefined;
  let lastOppThinkMs = 0;
  let result: AutomatedGameRecord['result'] | null = null;
  let termination = 'Normal';

  onProgress?.(chess.fen(), moves);

  while (!chess.isGameOver() && moves.length < prefixMoves.length + maxPlies) {
    if (shouldStop()) return null;

    const turn: PlayerColor = chess.turn();
    const active = turn === 'w' ? white : black;
    const remMs = turn === 'w' ? clock.whiteMs : clock.blackMs;
    const legalMoves = chess.moves({ verbose: true });
    if (legalMoves.length === 0) break;

    const currentFen = chess.fen();
    const lastMoveTo =
      moves.length > 0 ? (moves[moves.length - 1].uci.slice(2, 4) as Square) : null;

    let chosenUci: string;
    let thinkMs = 1500;
    let source: MoveRecord['source'] = 'forced';
    let round2 = false;

    if (active.kind === 'stockfish') {
      const effDepth = computeEffectiveSfDepth(active.sfDepth, remMs);
      const ranked =
        legalMoves.length === 1
          ? [`${legalMoves[0].from}${legalMoves[0].to}${legalMoves[0].promotion ?? ''}`]
          : await sfEngine.getRankedCandidates(currentFen, effDepth, 1);
      chosenUci =
        ranked[0] ?? `${legalMoves[0].from}${legalMoves[0].to}${legalMoves[0].promotion ?? ''}`;
      thinkMs = Math.min(Math.max(400, remMs * 0.03), 4500);
      source = 'forced';
    } else {
      const bot = active.bot;
      let bookMoveUci: string | null = null;
      const bookBytes = await getCachedBook(bot);
      if (bookBytes) {
        const bookMoves = lookupPolyglotMoves(bookBytes, currentFen);
        const picked = pickWeightedPolyglotMove(bookMoves);
        if (picked) bookMoveUci = picked.uci;
      }

      if (shouldStop()) return null;

      let rankedCandidates: string[] = [];
      if (!bookMoveUci && legalMoves.length > 1) {
        const baseDepth = fastCapSfDepth
          ? Math.min(bot.sliders.sfDepth, fastCapSfDepth)
          : bot.sliders.sfDepth;
        const effDepth = computeEffectiveSfDepth(baseDepth, remMs);
        const multiPv = remMs < 15_000 ? Math.min(12, legalMoves.length) : Math.min(36, legalMoves.length);
        rankedCandidates = await sfEngine.getRankedCandidates(currentFen, effDepth, multiPv);
      }

      if (shouldStop()) return null;

      const decision = decideHumanBotMove({
        fen: currentFen,
        lastMoveTo,
        opponentThinkMs: lastOppThinkMs,
        prevTensionCount: prevTension,
        remainingClockMs: remMs,
        ply: moves.length + 1,
        rankedCandidateUcis: rankedCandidates,
        bot,
        bookMoveUci,
      });

      chosenUci = decision.uci;
      thinkMs = decision.simulatedThinkMs;
      source = decision.source;
      round2 = decision.round2Triggered;
      prevTension = decision.features.tensionCount;
    }

    const from = chosenUci.slice(0, 2) as Square;
    const to = chosenUci.slice(2, 4) as Square;
    const promotion = chosenUci.length === 5 ? chosenUci[4] : undefined;

    const moveRes = chess.move({ from, to, promotion });
    if (!moveRes) {
      // Fallback to first legal move if UCI parse ever fails
      const fb = chess.move(legalMoves[0]);
      if (!fb) break;
      chosenUci = `${fb.from}${fb.to}${fb.promotion ?? ''}`;
    }

    const clockRes = applyMoveToClock(clock, turn, thinkMs, timeControl);
    clock = clockRes.nextState;
    lastOppThinkMs = thinkMs;

    const san = moveRes?.san ?? chess.history().slice(-1)[0] ?? chosenUci;
    moves.push({
      ply: moves.length + 1,
      moveNumber: Math.ceil((moves.length + 1) / 2),
      color: turn,
      san,
      uci: chosenUci,
      fen: chess.fen(),
      thinkMs,
      clockAfterMs: turn === 'w' ? clock.whiteMs : clock.blackMs,
      source,
      round2Triggered: round2,
    });

    onProgress?.(chess.fen(), [...moves]);

    if (clock.flagged) {
      result = clock.flagged === 'w' ? '0-1' : '1-0';
      termination = 'Time forfeit';
      break;
    }

    // Yield briefly so UI remains responsive
    await new Promise((r) => setTimeout(r, 0));
  }

  if (!result) {
    if (chess.isCheckmate()) {
      result = chess.turn() === 'w' ? '0-1' : '1-0';
      termination = 'Checkmate';
    } else if (chess.isStalemate()) {
      result = '1/2-1/2';
      termination = 'Stalemate';
    } else if (chess.isThreefoldRepetition()) {
      result = '1/2-1/2';
      termination = 'Repetition';
    } else if (chess.isInsufficientMaterial()) {
      result = '1/2-1/2';
      termination = 'Insufficient material';
    } else if (chess.isDraw()) {
      result = '1/2-1/2';
      termination = '50-move rule';
    } else {
      result = '1/2-1/2';
      termination = 'Move-limit adjudication';
    }
  }

  const whiteName = white.kind === 'bot' ? white.bot.name : white.name;
  const blackName = black.kind === 'bot' ? black.bot.name : black.name;
  const whiteId = white.kind === 'bot' ? white.bot.id : 'stockfish-19';
  const blackId = black.kind === 'bot' ? black.bot.id : 'stockfish-19';
  const whiteElo = white.kind === 'bot' ? white.bot.rating : undefined;
  const blackElo = black.kind === 'bot' ? black.bot.rating : undefined;

  const pgn = formatAutomatedGamePgn({
    event,
    roundLabel,
    whiteName,
    blackName,
    whiteElo,
    blackElo,
    result,
    termination,
    initialFen: pgnInitialFen,
    moves,
  });

  return {
    id,
    event,
    roundLabel,
    whiteId,
    whiteName,
    whiteElo,
    blackId,
    blackName,
    blackElo,
    initialFen: pgnInitialFen,
    result,
    termination,
    moves,
    pgn,
  };
}
