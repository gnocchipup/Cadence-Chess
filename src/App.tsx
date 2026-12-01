import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess, type PieceSymbol, type Square } from 'chess.js';
import {
  Activity,
  ArrowLeft,
  ArrowUpDown,
  BookOpen,
  Check,
  Copy,
  Download,
  Eye,
  Flag,
  Pause,
  Play,
  RotateCcw,
  Shuffle,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  ActiveStudySetup,
  BookRecord,
  BotMoveDecision,
  BotPersonality,
  ClockState,
  GameAnalysisResult,
  MoveAnalysis,
  MoveRecord,
  PlayerColor,
  TimeControlConfig,
  UserProfile,
} from './types/chess';
import {
  applyMoveToClock,
  createInitialClockState,
  deductTickFromClock,
  describeTimeControl,
  formatClockMs,
  formatPgnClock,
  TIME_CONTROL_PRESETS,
} from './engine/timeControl';
import { Stockfish19LiteEngine } from './engine/stockfishWorker';
import { decideHumanBotMove } from './engine/humanDecision';
import { lookupPolyglotMoves, pickWeightedPolyglotMove } from './engine/polyglot';
import { BINPROP_KEYS, BINPROP_LABELS, extractPositionContext } from './engine/binprop';
import { computeEffectiveSfDepth, STANDARD_START_FEN } from './engine/automatedMatch';
import {
  applyEloMatchResult,
  formatAutomatedGamePgn,
  pickRandomMatchOpponent,
  shouldRateHumanMatch,
} from './engine/elo';
import { formatEvalLabel, runPostGameStockfishAnalysis } from './engine/gameAnalysis';
import {
  DEFAULT_USER_PROFILE,
  deleteBot,
  getBookBytes,
  getUserProfile,
  initBotDatabase,
  listBooks,
  listBots,
  saveBot,
  saveUserProfile,
  SEED_BOTS,
  updateBotRatings,
} from './storage/botDatabase';
import { ChessBoard } from './components/ChessBoard';
import { ChessPieceSvg } from './components/ChessPieceSvg';
import { TimeControlEditor } from './components/TimeControlEditor';
import { BotSlidersPanel } from './components/BotSlidersPanel';
import { BotBuilder } from './components/BotBuilder';
import { BotLibrary } from './components/BotLibrary';
import { StudyLab } from './components/StudyLab';
import { TournamentArena } from './components/TournamentArena';
import { PostGameAnalysisPanel } from './components/PostGameAnalysisPanel';
import { playChessSound } from './utils/sound';

type GameScreenState = 'title' | 'playing' | 'paused' | 'gameover';
type WorkspaceTab = 'match' | 'study' | 'tournament' | 'builder' | 'library';

interface GameOutcome {
  title: string;
  detail: string;
  winner: PlayerColor | 'draw';
}

const PIECE_ORDER: PieceSymbol[] = ['q', 'r', 'b', 'n', 'p'];
const PIECE_VALUES: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

function computeCapturedPieces(fen: string): {
  capturedByWhite: PieceSymbol[];
  capturedByBlack: PieceSymbol[];
  whiteAdv: number;
} {
  const startCounts: Record<PieceSymbol, number> = { p: 8, n: 2, b: 2, r: 2, q: 1, k: 1 };
  const current: Record<PlayerColor, Record<PieceSymbol, number>> = {
    w: { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 },
    b: { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 },
  };
  const board = new Chess(fen).board();
  for (const row of board) {
    for (const sq of row) {
      if (sq) current[sq.color][sq.type]++;
    }
  }
  const capturedByWhite: PieceSymbol[] = [];
  const capturedByBlack: PieceSymbol[] = [];
  let wMat = 0;
  let bMat = 0;
  for (const p of PIECE_ORDER) {
    const missingBlack = Math.max(0, startCounts[p] - current.b[p]);
    const missingWhite = Math.max(0, startCounts[p] - current.w[p]);
    for (let i = 0; i < missingBlack; i++) capturedByWhite.push(p);
    for (let i = 0; i < missingWhite; i++) capturedByBlack.push(p);
    wMat += current.w[p] * PIECE_VALUES[p];
    bMat += current.b[p] * PIECE_VALUES[p];
  }
  return { capturedByWhite, capturedByBlack, whiteAdv: wMat - bMat };
}

export default function App() {
  const autostart =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('autostart') === '1';

  const [screenState, setScreenState] = useState<GameScreenState>(
    autostart ? 'playing' : 'title'
  );
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>('match');

  // Persistent Bot, Book & Player Profile storage (SQLite WASM + IndexedDB)
  const [bots, setBots] = useState<BotPersonality[]>(SEED_BOTS);
  const [books, setBooks] = useState<Omit<BookRecord, 'data'>[]>([]);
  const [userProfile, setUserProfile] = useState<UserProfile>(DEFAULT_USER_PROFILE);
  const [userNameInput, setUserNameInput] = useState<string>(DEFAULT_USER_PROFILE.name);
  const [selectedBotId, setSelectedBotId] = useState<string>(SEED_BOTS[0].id);
  const [editingBot, setEditingBot] = useState<BotPersonality | null>(null);
  const [builderSessionKey, setBuilderSessionKey] = useState(0);

  // Match setup
  const [humanColor, setHumanColor] = useState<PlayerColor>('w');
  const [boardOrientation, setBoardOrientation] = useState<PlayerColor>('w');
  const [timeControl, setTimeControl] = useState<TimeControlConfig>(TIME_CONTROL_PRESETS[0]);
  const [realTimeThink, setRealTimeThink] = useState(false);
  const [muted, setMuted] = useState(false);

  // Live game state
  const [initialFen, setInitialFen] = useState<string>(STANDARD_START_FEN);
  const [studyLabel, setStudyLabel] = useState<string | null>(null);
  const [activeStudySetup, setActiveStudySetup] = useState<ActiveStudySetup | null>(null);
  const [nextStudyBotId, setNextStudyBotId] = useState<string>(SEED_BOTS[0].id);
  const [fen, setFen] = useState<string>(() => new Chess().fen());
  const [moves, setMoves] = useState<MoveRecord[]>([]);
  const [reviewPly, setReviewPly] = useState<number | null>(null);
  const [clock, setClock] = useState<ClockState>(() =>
    createInitialClockState(TIME_CONTROL_PRESETS[0])
  );
  const [outcome, setOutcome] = useState<GameOutcome | null>(null);
  const [lastMatchRatingSummary, setLastMatchRatingSummary] = useState<{
    rated: boolean;
    reason?: string;
    userName: string;
    userBefore: number;
    userAfter: number;
    userDelta: number;
    botName: string;
    botBefore: number;
    botAfter: number;
    botDelta: number;
  } | null>(null);
  const [showGameOverModal, setShowGameOverModal] = useState(false);
  const [botThinkingState, setBotThinkingState] = useState<{
    active: boolean;
    phaseLabel: string;
  }>({ active: false, phaseLabel: '' });
  const [lastBotDecision, setLastBotDecision] = useState<BotMoveDecision | null>(null);
  const [pairingNotice, setPairingNotice] = useState<string | null>(null);
  const [showQuickSliders, setShowQuickSliders] = useState(false);
  const [copiedPgn, setCopiedPgn] = useState(false);
  const [gameAnalysis, setGameAnalysis] = useState<GameAnalysisResult | null>(null);
  const [analyzingGame, setAnalyzingGame] = useState(false);

  const chessRef = useRef<Chess>(new Chess());
  const forcedLineUcisRef = useRef<string[]>([]);
  const stockfishRef = useRef<Stockfish19LiteEngine | null>(null);
  const turnStartedAtRef = useRef<number>(Date.now());
  const pausedElapsedRef = useRef<number>(0);
  const turnStartClockRef = useRef<ClockState>(createInitialClockState(TIME_CONTROL_PRESETS[0]));
  const prevTensionRef = useRef<number | undefined>(undefined);
  const lastHumanLowSalienceRef = useRef<boolean>(false);
  const lastHumanThinkMsRef = useRef<number>(0);
  const botTimeoutRef = useRef<number | null>(null);
  const matchGenerationRef = useRef<number>(0);
  const ratedMatchCommittedRef = useRef<boolean>(false);
  const recentRandomBotIdsRef = useRef<string[]>([]);
  const analysisAbortRef = useRef<boolean>(false);

  const clockRef = useRef<ClockState>(clock);
  clockRef.current = clock;
  const movesRef = useRef<MoveRecord[]>(moves);
  movesRef.current = moves;
  const realTimeThinkRef = useRef<boolean>(realTimeThink);
  realTimeThinkRef.current = realTimeThink;
  const userProfileRef = useRef<UserProfile>(userProfile);
  userProfileRef.current = userProfile;
  const activeStudySetupRef = useRef<ActiveStudySetup | null>(activeStudySetup);
  activeStudySetupRef.current = activeStudySetup;
  const initialFenRef = useRef<string>(initialFen);
  initialFenRef.current = initialFen;

  const activeBot = useMemo(
    () => bots.find((b) => b.id === selectedBotId) ?? bots[0] ?? SEED_BOTS[0],
    [bots, selectedBotId]
  );

  const activeBotRef = useRef<BotPersonality>(activeBot);
  activeBotRef.current = activeBot;

  // Sync body[data-state] for clean state machine inspection
  useEffect(() => {
    document.body.dataset.state = screenState;
  }, [screenState]);

  const reloadStorage = useCallback(async () => {
    await initBotDatabase();
    const [loadedBots, loadedBooks, loadedUser] = await Promise.all([
      listBots(),
      listBooks(),
      getUserProfile(),
    ]);
    if (loadedBots.length > 0) {
      setBots(loadedBots);
      setSelectedBotId((prev) =>
        loadedBots.some((b) => b.id === prev) ? prev : loadedBots[0].id
      );
    }
    setBooks(loadedBooks);
    setUserProfile(loadedUser);
    setUserNameInput(loadedUser.name);
  }, []);

  useEffect(() => {
    reloadStorage().catch(() => {});
  }, [reloadStorage]);

  useEffect(() => {
    const sf = new Stockfish19LiteEngine();
    stockfishRef.current = sf;
    return () => {
      if (botTimeoutRef.current !== null) window.clearTimeout(botTimeoutRef.current);
      sf.terminate();
    };
  }, []);

  const clearPendingBotTurn = useCallback(() => {
    if (botTimeoutRef.current !== null) {
      window.clearTimeout(botTimeoutRef.current);
      botTimeoutRef.current = null;
    }
    analysisAbortRef.current = true;
    setAnalyzingGame(false);
    stockfishRef.current?.stop();
    setBotThinkingState({ active: false, phaseLabel: '' });
  }, []);

  const handleUpdateUserProfile = useCallback(
    async (updates: Partial<UserProfile>) => {
      await saveUserProfile(updates);
      await reloadStorage();
    },
    [reloadStorage]
  );

  const activeMoveBtnRef = useRef<HTMLButtonElement | null>(null);

  const finalizeMatchOutcome = useCallback(
    (gameEnd: GameOutcome, pliesPlayed: number) => {
      clearPendingBotTurn();
      setOutcome(gameEnd);
      setShowGameOverModal(true);
      setScreenState('gameover');
      playChessSound('gameover', muted);

      if (ratedMatchCommittedRef.current) return;
      ratedMatchCommittedRef.current = true;

      const currentUser = userProfileRef.current;
      const currentBot = activeBotRef.current;
      const isStudy = Boolean(activeStudySetupRef.current);
      const startFen = initialFenRef.current;

      if (
        !shouldRateHumanMatch({
          isStudyExercise: isStudy,
          initialFen: startFen,
          pliesPlayed,
        })
      ) {
        setLastMatchRatingSummary({
          rated: false,
          reason:
            isStudy || startFen !== STANDARD_START_FEN
              ? 'PGN / FEN study exercise (unrated)'
              : 'No moves played (unrated)',
          userName: currentUser.name,
          userBefore: Math.round(currentUser.rating),
          userAfter: Math.round(currentUser.rating),
          userDelta: 0,
          botName: currentBot.name,
          botBefore: Math.round(currentBot.rating),
          botAfter: Math.round(currentBot.rating),
          botDelta: 0,
        });
        return;
      }

      const scoreUser: 1 | 0.5 | 0 =
        gameEnd.winner === 'draw' ? 0.5 : gameEnd.winner === humanColor ? 1 : 0;
      const elo = applyEloMatchResult(
        currentUser.rating,
        currentUser.gamesPlayed,
        currentBot.rating,
        currentBot.gamesPlayed,
        scoreUser
      );

      setLastMatchRatingSummary({
        rated: true,
        userName: currentUser.name,
        userBefore: Math.round(currentUser.rating),
        userAfter: Math.round(elo.nextRatingA),
        userDelta: Math.round(elo.nextRatingA) - Math.round(currentUser.rating),
        botName: currentBot.name,
        botBefore: Math.round(currentBot.rating),
        botAfter: Math.round(elo.nextRatingB),
        botDelta: Math.round(elo.nextRatingB) - Math.round(currentBot.rating),
      });

      void (async () => {
        await saveUserProfile({
          rating: elo.nextRatingA,
          gamesPlayed: currentUser.gamesPlayed + 1,
          wins: currentUser.wins + (scoreUser === 1 ? 1 : 0),
          draws: currentUser.draws + (scoreUser === 0.5 ? 1 : 0),
          losses: currentUser.losses + (scoreUser === 0 ? 1 : 0),
        });
        await updateBotRatings([
          {
            id: currentBot.id,
            rating: elo.nextRatingB,
            gamesPlayed: currentBot.gamesPlayed + 1,
          },
        ]);
        await reloadStorage();
      })();
    },
    [clearPendingBotTurn, humanColor, muted, reloadStorage]
  );

  const finalizeMatchOutcomeRef = useRef(finalizeMatchOutcome);
  finalizeMatchOutcomeRef.current = finalizeMatchOutcome;

  const evaluateGameEnd = useCallback(
    (chess: Chess): GameOutcome | null => {
      if (chess.isCheckmate()) {
        const winner: PlayerColor = chess.turn() === 'w' ? 'b' : 'w';
        return {
          title:
            winner === humanColor
              ? `Checkmate — ${userProfileRef.current.name} Wins`
              : `Checkmate — ${activeBot.name} Wins`,
          detail: `${winner === 'w' ? 'White' : 'Black'} delivered checkmate on move ${chess.moveNumber()}.`,
          winner,
        };
      }
      if (chess.isStalemate()) {
        return {
          title: 'Draw by Stalemate',
          detail: 'The side to move has no legal moves and is not in check.',
          winner: 'draw',
        };
      }
      if (chess.isThreefoldRepetition()) {
        return {
          title: 'Draw by Repetition',
          detail: 'The same position occurred three times.',
          winner: 'draw',
        };
      }
      if (chess.isInsufficientMaterial()) {
        return {
          title: 'Draw — Insufficient Material',
          detail: 'Neither side has sufficient material to force checkmate.',
          winner: 'draw',
        };
      }
      if (chess.isDraw()) {
        return {
          title: 'Draw (50-Move Rule)',
          detail: 'Fifty consecutive moves completed without pawn push or capture.',
          winner: 'draw',
        };
      }
      return null;
    },
    [activeBot.name, humanColor]
  );

  const startNewMatch = useCallback(
    (
      overrideColor?: PlayerColor,
      overrideBotId?: string,
      preservePairingNotice = false
    ) => {
      clearPendingBotTurn();
      matchGenerationRef.current++;
      ratedMatchCommittedRef.current = false;
      const color = overrideColor ?? humanColor;
      if (overrideColor) setHumanColor(overrideColor);
      if (overrideBotId) setSelectedBotId(overrideBotId);

      const trimmedDraft = userNameInput.trim();
      if (trimmedDraft && trimmedDraft !== userProfileRef.current.name) {
        void handleUpdateUserProfile({ name: trimmedDraft });
      }

      forcedLineUcisRef.current = [];
      setInitialFen(STANDARD_START_FEN);
      setStudyLabel(null);
      setActiveStudySetup(null);
      setLastMatchRatingSummary(null);
      if (!preservePairingNotice) setPairingNotice(null);
      const fresh = new Chess();
      chessRef.current = fresh;
      setFen(fresh.fen());
      setMoves([]);
      setReviewPly(null);
      const initClock = createInitialClockState(timeControl);
      turnStartClockRef.current = initClock;
      clockRef.current = initClock;
      setClock(initClock);
      setOutcome(null);
      setGameAnalysis(null);
      setShowGameOverModal(false);
      setLastBotDecision(null);
      prevTensionRef.current = undefined;
      lastHumanLowSalienceRef.current = false;
      lastHumanThinkMsRef.current = 0;
      pausedElapsedRef.current = 0;
      turnStartedAtRef.current = Date.now();
      setBoardOrientation(color);
      setWorkspaceTab('match');
      setScreenState('playing');
    },
    [clearPendingBotTurn, handleUpdateUserProfile, humanColor, timeControl, userNameInput]
  );

  const startRandomMatch = useCallback(() => {
    const lastId =
      recentRandomBotIdsRef.current[0] ??
      (screenState !== 'title' ? activeBotRef.current.id : null);
    const pick = pickRandomMatchOpponent({
      bots,
      userRating: userProfileRef.current.rating,
      lastBotId: lastId,
      recentBotIds: recentRandomBotIdsRef.current,
    });
    if (!pick) return;

    recentRandomBotIdsRef.current = [
      pick.bot.id,
      ...recentRandomBotIdsRef.current.filter((id) => id !== pick.bot.id),
    ].slice(0, 12);
    setPairingNotice(
      `Queue match: ${pick.bot.name} (${Math.round(pick.bot.rating)} Elo, Δ${pick.ratingGap}) · You play ${pick.color === 'w' ? 'White' : 'Black'}`
    );
    startNewMatch(pick.color, pick.bot.id, true);
  }, [bots, screenState, startNewMatch]);

  const startStudyPracticeMatch = useCallback(
    (botId: string, setup: ActiveStudySetup) => {
      clearPendingBotTurn();
      matchGenerationRef.current++;
      ratedMatchCommittedRef.current = false;
      setSelectedBotId(botId);
      setNextStudyBotId(botId);
      setHumanColor(setup.humanColor);
      setBoardOrientation(setup.humanColor);

      const startFen = setup.mode === 'pgn-end' ? STANDARD_START_FEN : setup.initialFen;
      setInitialFen(startFen);
      setStudyLabel(setup.label);
      setActiveStudySetup(setup);
      setLastMatchRatingSummary(null);
      forcedLineUcisRef.current = setup.forcedLineUcis;

      const fresh = new Chess(setup.initialFen);
      chessRef.current = fresh;
      setFen(fresh.fen());
      setMoves(setup.prefillMoves);
      setReviewPly(null);
      const initClock = createInitialClockState(timeControl);
      turnStartClockRef.current = initClock;
      clockRef.current = initClock;
      setClock(initClock);
      setOutcome(null);
      setGameAnalysis(null);
      setShowGameOverModal(false);
      setLastBotDecision(null);
      prevTensionRef.current = undefined;
      lastHumanLowSalienceRef.current = false;
      lastHumanThinkMsRef.current = 0;
      pausedElapsedRef.current = 0;
      turnStartedAtRef.current = Date.now();
      setWorkspaceTab('match');
      setScreenState('playing');
    },
    [clearPendingBotTurn, timeControl]
  );

  // Title-screen Enter/Space + Playing Pause/Mute/Flip + Review Arrow shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isInput) return;

      if (screenState === 'title' && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        startNewMatch();
        return;
      }

      if (workspaceTab === 'match') {
        if (e.key === 'ArrowLeft') {
          if (movesRef.current.length > 0) {
            e.preventDefault();
            setReviewPly((prev) => {
              const current = prev ?? movesRef.current.length;
              return Math.max(0, current - 1);
            });
          }
        } else if (e.key === 'ArrowRight') {
          if (movesRef.current.length > 0) {
            e.preventDefault();
            setReviewPly((prev) => {
              if (prev === null) return null;
              const next = prev + 1;
              return next >= movesRef.current.length ? null : next;
            });
          }
        } else if (e.key === 'Home') {
          if (movesRef.current.length > 0) {
            e.preventDefault();
            setReviewPly(0);
          }
        } else if (e.key === 'End') {
          if (movesRef.current.length > 0) {
            e.preventDefault();
            setReviewPly(null);
          }
        } else if (e.key === 'Escape' && screenState === 'gameover' && showGameOverModal) {
          setShowGameOverModal(false);
        } else if (e.key === 'p' || e.key === 'P' || e.key === 'Escape') {
          if (screenState === 'playing') {
            pausedElapsedRef.current += Math.max(0, Date.now() - turnStartedAtRef.current);
            setScreenState('paused');
          } else if (screenState === 'paused') {
            turnStartedAtRef.current = Date.now();
            setScreenState('playing');
          }
        } else if (e.key === 'm' || e.key === 'M') {
          setMuted((v) => !v);
        } else if (e.key === 'f' || e.key === 'F') {
          setBoardOrientation((o) => (o === 'w' ? 'b' : 'w'));
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [screenState, showGameOverModal, startNewMatch, workspaceTab]);

  // Keep active scoresheet move visible when stepping with arrow keys
  useEffect(() => {
    if (workspaceTab === 'match' && activeMoveBtnRef.current) {
      activeMoveBtnRef.current.scrollIntoView({ block: 'nearest' });
    }
  }, [reviewPly, moves.length, workspaceTab]);

  // Live 100ms clock ticker during active play
  useEffect(() => {
    if (screenState !== 'playing' || workspaceTab !== 'match' || outcome) return;

    let lastTick = Date.now();
    const timer = window.setInterval(() => {
      const now = Date.now();
      const delta = now - lastTick;
      lastTick = now;

      const activeTurn = chessRef.current.turn();
      setClock((prev) => {
        if (prev.flagged) return prev;
        // In Club Wait Pace, prevent slow WASM CPU lag from falsely flagging the bot on wall clock
        if (activeTurn !== humanColor && !realTimeThinkRef.current) {
          const curBotMs = activeTurn === 'w' ? prev.whiteMs : prev.blackMs;
          const safeDelta = Math.min(delta, Math.max(0, curBotMs - 200));
          return deductTickFromClock(prev, activeTurn, safeDelta);
        }
        const next = deductTickFromClock(prev, activeTurn, delta);
        if (next.flagged) {
          const winner: PlayerColor = next.flagged === 'w' ? 'b' : 'w';
          finalizeMatchOutcomeRef.current(
            {
              title:
                winner === humanColor
                  ? `${userProfileRef.current.name} Wins on Time`
                  : `${activeBot.name} Wins on Time`,
              detail: `${next.flagged === 'w' ? 'White' : 'Black'} flagged in ${describeTimeControl(timeControl)}.`,
              winner,
            },
            movesRef.current.length
          );
        }
        return next;
      });
    }, 100);

    return () => window.clearInterval(timer);
  }, [activeBot.name, humanColor, outcome, screenState, timeControl, workspaceTab]);

  // Commit move helper (used by both human and bot)
  const commitMove = useCallback(
    (
      uciOrMove: { from: Square; to: Square; promotion?: PieceSymbol },
      thinkMs: number,
      source: MoveRecord['source'],
      round2Triggered?: boolean
    ) => {
      const chess = chessRef.current;
      const moverColor = chess.turn();
      const currentMoves = movesRef.current;
      const ctxBefore = extractPositionContext(
        chess,
        currentMoves.length > 0
          ? (currentMoves[currentMoves.length - 1].uci.slice(2, 4) as Square)
          : null,
        prevTensionRef.current
      );

      const moveNumberBefore = chess.moveNumber();
      let result;
      try {
        result = chess.move(uciOrMove);
      } catch {
        return false;
      }
      if (!result) return false;

      prevTensionRef.current = ctxBefore.features.tensionCount;

      if (moverColor === humanColor) {
        lastHumanThinkMsRef.current = thinkMs;
        lastHumanLowSalienceRef.current =
          !result.isCapture() && !result.san.includes('+') && result.piece !== 'p';
      }

      // Apply authoritative move time + increment + stage rollover cleanly from turnStartClockRef
      const nextClock = applyMoveToClock(
        turnStartClockRef.current,
        moverColor,
        thinkMs,
        timeControl
      ).nextState;
      turnStartClockRef.current = nextClock;
      clockRef.current = nextClock;
      setClock(nextClock);
      const clockAfterMs = moverColor === 'w' ? nextClock.whiteMs : nextClock.blackMs;

      const record: MoveRecord = {
        ply: currentMoves.length + 1,
        moveNumber: moveNumberBefore,
        color: moverColor,
        san: result.san,
        uci: `${result.from}${result.to}${result.promotion ?? ''}`,
        fen: chess.fen(),
        thinkMs,
        clockAfterMs,
        source,
        round2Triggered,
      };

      setMoves((prev) => [...prev, record]);
      setFen(chess.fen());
      setReviewPly(null);
      pausedElapsedRef.current = 0;
      turnStartedAtRef.current = Date.now();

      if (chess.inCheck()) {
        playChessSound('check', muted);
      } else if (result.isKingsideCastle() || result.isQueensideCastle()) {
        playChessSound('castle', muted);
      } else if (result.isCapture()) {
        playChessSound('capture', muted);
      } else {
        playChessSound('move', muted);
      }

      const gameEnd = evaluateGameEnd(chess);
      if (gameEnd) {
        finalizeMatchOutcomeRef.current(gameEnd, currentMoves.length + 1);
      }

      return true;
    },
    [evaluateGameEnd, humanColor, muted, timeControl]
  );

  const commitMoveRef = useRef(commitMove);
  commitMoveRef.current = commitMove;

  // Human board move handler
  const handleHumanMove = (from: Square, to: Square, promotion?: PieceSymbol) => {
    if (screenState !== 'playing' || outcome || reviewPly !== null) return;
    if (chessRef.current.turn() !== humanColor) return;

    const thinkMs = Math.max(
      150,
      pausedElapsedRef.current + Math.max(0, Date.now() - turnStartedAtRef.current)
    );
    commitMove({ from, to, promotion }, thinkMs, 'human');
  };

  // Trigger Bot Move when it's the bot's turn
  useEffect(() => {
    if (screenState !== 'playing' || workspaceTab !== 'match' || outcome) return;
    const chess = chessRef.current;
    const botColor: PlayerColor = humanColor === 'w' ? 'b' : 'w';
    if (chess.turn() !== botColor || chess.isGameOver()) return;

    const gen = matchGenerationRef.current;
    let cancelled = false;

    const runBotTurn = async () => {
      const currentFen = chess.fen();
      const legalMoves = chess.moves({ verbose: true });
      if (legalMoves.length === 0) return;

      const currentBot = activeBotRef.current;
      const currentMoves = movesRef.current;
      const currentClock = clockRef.current;
      const lastMoveTo =
        currentMoves.length > 0
          ? (currentMoves[currentMoves.length - 1].uci.slice(2, 4) as Square)
          : null;
      const botRemainingMs = botColor === 'w' ? currentClock.whiteMs : currentClock.blackMs;

      // 0. Check entered Study PGN forced opening line first
      let studyBookMoveUci: string | null = null;
      const forcedLine = forcedLineUcisRef.current;
      if (forcedLine.length > currentMoves.length) {
        const onLine = currentMoves.every((m, idx) => m.uci === forcedLine[idx]);
        if (onLine) {
          studyBookMoveUci = forcedLine[currentMoves.length];
        }
      }

      // 1. Check Polyglot Opening Book first for instant human book play
      let bookMoveUci: string | null = studyBookMoveUci;
      if (!bookMoveUci && currentBot.bookId) {
        try {
          const bookBytes = await getBookBytes(currentBot.bookId);
          if (bookBytes) {
            const bookMoves = lookupPolyglotMoves(bookBytes, currentFen);
            const picked = pickWeightedPolyglotMove(bookMoves);
            if (picked) bookMoveUci = picked.uci;
          }
        } catch {
          // Ignore book lookup errors and fall back to engine + binprop
        }
      }

      if (cancelled || matchGenerationRef.current !== gen) return;

      // 2. If not in book (and > 1 legal move), query Stockfish 19 WASM Lite for ranked candidates ONLY (no evals)
      // Automatically throttle depth, MultiPV, and wall-clock budget so bots never stall out or flag
      let rankedCandidates: string[] = [];
      if (!bookMoveUci && legalMoves.length > 1 && stockfishRef.current) {
        setBotThinkingState({
          active: true,
          phaseLabel: botRemainingMs < 30_000 ? 'Time scramble...' : 'Scanning candidate moves...',
        });
        try {
          const effDepth = computeEffectiveSfDepth(currentBot.sliders.sfDepth, botRemainingMs);
          const keepCount = Math.max(
            1,
            Math.round(legalMoves.length * (1 - currentBot.sliders.candidateFilterPct / 100))
          );
          const neededPv = Math.max(
            keepCount + 4,
            (currentBot.sliders.materialExemptTopN ?? 0) + 2
          );
          const timePvCap =
            botRemainingMs < 5_000
              ? 3
              : botRemainingMs < 15_000
                ? 6
                : botRemainingMs < 45_000
                  ? 12
                  : 24;
          const multiPv = Math.min(legalMoves.length, Math.min(neededPv, timePvCap));
          const maxSearchMs = Math.max(250, Math.min(3500, Math.round(botRemainingMs * 0.12)));
          rankedCandidates = await stockfishRef.current.getRankedCandidates(
            currentFen,
            effDepth,
            multiPv,
            maxSearchMs
          );
        } catch {
          rankedCandidates = [];
        }
      }

      if (cancelled || matchGenerationRef.current !== gen) return;

      // 3. Run evaluation-free Binprop Motif + Salience + Human Time Expenditure pipeline
      const decision = decideHumanBotMove({
        fen: currentFen,
        lastMoveTo,
        lastMoveWasLowSalience: lastHumanLowSalienceRef.current,
        opponentThinkMs: lastHumanThinkMsRef.current,
        prevTensionCount: prevTensionRef.current,
        remainingClockMs: botRemainingMs,
        ply: currentMoves.length + 1,
        rankedCandidateUcis: rankedCandidates,
        bot: currentBot,
        bookMoveUci,
        capUiDelayMs: realTimeThinkRef.current ? 120_000 : 5200,
      });

      if (studyBookMoveUci) {
        decision.matchedMotifs = ['Study PGN Line'];
      }

      const elapsedSoFar = Date.now() - turnStartedAtRef.current;
      const minWait = botRemainingMs < 15_000 ? 90 : decision.source === 'book' ? 180 : 320;
      const remainingWaitMs = Math.max(minWait, decision.uiDelayMs - elapsedSoFar);

      setBotThinkingState({
        active: true,
        phaseLabel: studyBookMoveUci
          ? 'PGN opening line'
          : decision.source === 'book'
            ? 'Opening book'
            : botRemainingMs < 30_000
              ? 'Time scramble...'
              : decision.round2Triggered
                ? 'Round 2 calculation...'
                : 'Evaluating motifs...',
      });

      botTimeoutRef.current = window.setTimeout(() => {
        if (cancelled || matchGenerationRef.current !== gen) return;
        setBotThinkingState({ active: false, phaseLabel: '' });
        setLastBotDecision(decision);
        const from = decision.uci.slice(0, 2) as Square;
        const to = decision.uci.slice(2, 4) as Square;
        const promo = decision.uci.length === 5 ? (decision.uci[4] as PieceSymbol) : undefined;
        commitMoveRef.current(
          { from, to, promotion: promo },
          decision.simulatedThinkMs,
          decision.source,
          decision.round2Triggered
        );
      }, remainingWaitMs);
    };

    runBotTurn();

    return () => {
      cancelled = true;
      if (botTimeoutRef.current !== null) {
        window.clearTimeout(botTimeoutRef.current);
        botTimeoutRef.current = null;
      }
    };
  }, [fen, humanColor, outcome, screenState, workspaceTab]);

  const displayedFen = useMemo(() => {
    if (reviewPly === null) return fen;
    if (reviewPly === 0) return initialFen;
    return moves[reviewPly - 1]?.fen ?? fen;
  }, [fen, initialFen, moves, reviewPly]);

  const displayedLastMove = useMemo(() => {
    const idx = reviewPly === null ? moves.length - 1 : reviewPly - 1;
    if (idx < 0 || !moves[idx]) return null;
    const uci = moves[idx].uci;
    return { from: uci.slice(0, 2) as Square, to: uci.slice(2, 4) as Square };
  }, [moves, reviewPly]);

  const capturedInfo = useMemo(() => computeCapturedPieces(displayedFen), [displayedFen]);

  const movePairs = useMemo(() => {
    const pairs: { moveNumber: number; white?: MoveRecord; black?: MoveRecord }[] = [];
    const startMoveNum = Math.max(1, Number(initialFen.split(' ')[5] || 1));
    let i = 0;
    if (moves.length > 0 && moves[0].color === 'b') {
      pairs.push({ moveNumber: startMoveNum, black: moves[0] });
      i = 1;
    }
    let moveNum = moves.length > 0 && moves[0].color === 'b' ? startMoveNum + 1 : startMoveNum;
    for (; i < moves.length; i += 2) {
      pairs.push({
        moveNumber: moveNum++,
        white: moves[i],
        black: moves[i + 1],
      });
    }
    return pairs;
  }, [initialFen, moves]);

  const analysisByPly = useMemo(() => {
    const map = new Map<number, MoveAnalysis>();
    if (gameAnalysis) {
      for (const m of gameAnalysis.moves) map.set(m.ply, m);
    }
    return map;
  }, [gameAnalysis]);

  const buildFullPgnText = useCallback(() => {
    const whiteName = humanColor === 'w' ? userProfile.name : activeBot.name;
    const blackName = humanColor === 'b' ? userProfile.name : activeBot.name;
    const whiteElo = humanColor === 'w' ? userProfile.rating : activeBot.rating;
    const blackElo = humanColor === 'b' ? userProfile.rating : activeBot.rating;
    const resultStr: '1-0' | '0-1' | '1/2-1/2' =
      outcome?.winner === 'w'
        ? '1-0'
        : outcome?.winner === 'b'
          ? '0-1'
          : '1/2-1/2';
    const raw = formatAutomatedGamePgn({
      event: studyLabel ? `Cadence Study: ${studyLabel}` : 'Cadence Chess Match',
      whiteName,
      blackName,
      whiteElo,
      blackElo,
      result: resultStr,
      initialFen,
      timeControl,
      moves,
      analysisByPly: analysisByPly.size > 0 ? analysisByPly : undefined,
    });
    return outcome
      ? raw
      : raw
          .replace(new RegExp(`${resultStr.replace('/', '\\/')}\\n$`), '*\n')
          .replace(/\[Result "[^"]+"\]/, '[Result "*"]');
  }, [
    activeBot.name,
    activeBot.rating,
    analysisByPly,
    humanColor,
    initialFen,
    moves,
    outcome,
    studyLabel,
    timeControl,
    userProfile.name,
    userProfile.rating,
  ]);

  const handleCopyPgn = () => {
    const text = buildFullPgnText();
    const copyFallback = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      } catch {
        // Ignore clipboard fallback errors
      }
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(copyFallback);
    } else {
      copyFallback();
    }
    setCopiedPgn(true);
    window.setTimeout(() => setCopiedPgn(false), 1800);
  };

  const handleDownloadPgn = () => {
    const pgnText = buildFullPgnText();
    const blob = new Blob([pgnText], { type: 'application/x-chess-pgn;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cadence-match-${new Date().toISOString().slice(0, 10)}.pgn`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleStartPostGameAnalysis = useCallback(async () => {
    if (movesRef.current.length === 0 || !stockfishRef.current || analyzingGame) return;
    setShowGameOverModal(false);
    analysisAbortRef.current = false;
    setAnalyzingGame(true);
    const gen = matchGenerationRef.current;

    try {
      const finalRes = await runPostGameStockfishAnalysis({
        initialFen: initialFenRef.current,
        moves: movesRef.current,
        sfEngine: stockfishRef.current,
        depth: 20,
        shouldStop: () => analysisAbortRef.current || matchGenerationRef.current !== gen,
        onProgress: (partial) => {
          if (matchGenerationRef.current === gen) {
            setGameAnalysis(partial);
          }
        },
      });
      if (matchGenerationRef.current === gen) {
        setGameAnalysis(finalRes);
      }
    } finally {
      if (matchGenerationRef.current === gen) {
        setAnalyzingGame(false);
      }
    }
  }, [analyzingGame]);

  const handleStopPostGameAnalysis = useCallback(() => {
    analysisAbortRef.current = true;
    stockfishRef.current?.stop();
    setAnalyzingGame(false);
  }, []);

  const handleResign = () => {
    if (screenState !== 'playing' || outcome) return;
    clearPendingBotTurn();
    const winner: PlayerColor = humanColor === 'w' ? 'b' : 'w';
    finalizeMatchOutcome(
      {
        title: `Resigned — ${activeBot.name} Wins`,
        detail: `${humanColor === 'w' ? 'White' : 'Black'} resigned on move ${Math.max(1, Math.ceil(moves.length / 2))}.`,
        winner,
      },
      movesRef.current.length
    );
  };

  const handleSaveBotFromBuilder = async (bot: BotPersonality) => {
    await saveBot(bot);
    await reloadStorage();
    setSelectedBotId(bot.id);
    setEditingBot(bot);
  };

  const handleDeleteBot = async (id: string) => {
    await deleteBot(id);
    await reloadStorage();
  };

  const handleLiveSlidersChange = async (nextSliders: BotPersonality['sliders']) => {
    const updated: BotPersonality = {
      ...activeBot,
      sliders: nextSliders,
      updatedAt: new Date().toISOString(),
    };
    setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
    await saveBot(updated);
  };

  const handleCommitTournamentRatings = async (
    updates: { id: string; rating: number; gamesPlayed: number }[]
  ) => {
    await updateBotRatings(updates);
    await reloadStorage();
  };

  const topIsBot = boardOrientation === humanColor;
  const topColor: PlayerColor = topIsBot ? (humanColor === 'w' ? 'b' : 'w') : humanColor;
  const bottomColor: PlayerColor = topColor === 'w' ? 'b' : 'w';

  const getPlayerClockMeta = (color: PlayerColor) => {
    const ms = color === 'w' ? clock.whiteMs : clock.blackMs;
    const stage = color === 'w' ? clock.whiteStage : clock.blackStage;
    const movesInStage = color === 'w' ? clock.whiteMovesInStage : clock.blackMovesInStage;
    const stageLabel =
      timeControl.stage1.moves === 'G'
        ? 'Sudden Death (G)'
        : stage === 1
          ? `Stage 1 · ${movesInStage}/${timeControl.stage1.moves} moves`
          : 'Stage 2 · Sudden Death (G)';
    const isTurn = chessRef.current.turn() === color && screenState === 'playing' && !outcome;
    const isLow = ms < 30_000;
    const captured = color === 'w' ? capturedInfo.capturedByWhite : capturedInfo.capturedByBlack;
    const adv =
      color === 'w'
        ? capturedInfo.whiteAdv > 0
          ? capturedInfo.whiteAdv
          : 0
        : capturedInfo.whiteAdv < 0
          ? -capturedInfo.whiteAdv
          : 0;
    return { ms, stageLabel, isTurn, isLow, captured, adv };
  };

  const topMeta = getPlayerClockMeta(topColor);
  const bottomMeta = getPlayerClockMeta(bottomColor);

  // ===========================================================================
  // TITLE SCREEN
  // ===========================================================================
  if (screenState === 'title' && workspaceTab === 'match') {
    const topMotifs = [...BINPROP_KEYS]
      .sort((a, b) => Math.abs(activeBot.motifProfile[b]) - Math.abs(activeBot.motifProfile[a]))
      .slice(0, 4);

    return (
      <div className="min-h-screen bg-[#161512] text-[#efe9de] flex flex-col justify-between px-6 py-8 md:px-12">
        <div className="max-w-6xl w-full mx-auto flex-1 flex items-center">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 w-full items-center">
            {/* Left: Title Lockup & Match Setup */}
            <div className="lg:col-span-6 space-y-6">
              <div className="flex items-center gap-3.5">
                <svg
                  viewBox="0 0 40 40"
                  className="w-10 h-10 shrink-0 text-[#C99A49]"
                  aria-hidden="true"
                >
                  <rect
                    x="2"
                    y="2"
                    width="36"
                    height="36"
                    rx="8"
                    fill="#211F1B"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  />
                  <path
                    d="M20 9v4M17.5 11h5M13 29h14l1.5-8.5-4.5 2.5-4-5.5-4 5.5-4.5-2.5L13 29z"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <h1
                  className="font-display text-4xl md:text-5xl font-semibold tracking-tight text-[#efe9de]"
                  style={{ textWrap: 'balance' }}
                >
                  Cadence Chess
                </h1>
              </div>

              <p className="text-base text-[#efe9de]/70 max-w-xl leading-relaxed">
                Play against evaluation-blind human personalities built from PGN binprop motifs, Polyglot opening books, Stockfish 19 WASM Lite candidates, and two-stage tournament clocks.
              </p>

              {/* Player Profile (Username & SQLite Elo) */}
              <div className="flex flex-wrap items-end gap-3 p-3.5 rounded-lg bg-[#211F1B] border border-[#efe9de]/10">
                <div className="flex-1 min-w-[180px]">
                  <label htmlFor="title-user-name" className="block text-xs font-medium text-[#efe9de]/70 mb-1">
                    Your Username
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="title-user-name"
                      type="text"
                      value={userNameInput}
                      onChange={(e) => setUserNameInput(e.target.value)}
                      onBlur={() => {
                        const trimmed = userNameInput.trim() || 'Player';
                        if (trimmed !== userProfile.name) {
                          void handleUpdateUserProfile({ name: trimmed });
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          const trimmed = userNameInput.trim() || 'Player';
                          void handleUpdateUserProfile({ name: trimmed });
                        }
                      }}
                      placeholder="Enter your username"
                      className="w-full px-3 py-1.5 rounded bg-[#161512] border border-[#efe9de]/15 text-sm text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                    />
                    {userNameInput.trim() && userNameInput.trim() !== userProfile.name && (
                      <button
                        type="button"
                        data-testid="title-save-username"
                        onClick={() => handleUpdateUserProfile({ name: userNameInput.trim() })}
                        className="px-3 py-1.5 rounded bg-[#C99A49] text-[#161512] text-xs font-semibold whitespace-nowrap cursor-pointer"
                      >
                        Save
                      </button>
                    )}
                  </div>
                </div>
                <div
                  data-testid="title-user-rating"
                  className="text-xs font-mono tabular-nums text-[#efe9de]/70 pb-1.5"
                >
                  <span className="font-semibold text-[#C99A49]">{Math.round(userProfile.rating)} Elo</span>
                  <span className="mx-1.5 text-[#efe9de]/35">·</span>
                  <span>
                    {userProfile.wins}W-{userProfile.draws}D-{userProfile.losses}L
                  </span>
                </div>
              </div>

              {/* Opponent & Side Selection */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-8">
                  <label htmlFor="title-bot-select" className="block text-xs font-medium text-[#efe9de]/70 mb-1.5">
                    Opponent Personality
                  </label>
                  <select
                    id="title-bot-select"
                    value={activeBot.id}
                    onChange={(e) => setSelectedBotId(e.target.value)}
                    className="w-full px-3 py-2 rounded-md bg-[#211F1B] border border-[#efe9de]/15 text-sm text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                  >
                    {bots.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} (Depth {b.sliders.sfDepth} · Filter {b.sliders.candidateFilterPct}%)
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-4">
                  <span className="block text-xs font-medium text-[#efe9de]/70 mb-1.5">
                    Play As
                  </span>
                  <div className="grid grid-cols-2 gap-1 p-1 rounded-md bg-[#211F1B] border border-[#efe9de]/15">
                    <button
                      type="button"
                      onClick={() => setHumanColor('w')}
                      className={`py-1.5 text-xs font-medium rounded cursor-pointer ${
                        humanColor === 'w'
                          ? 'bg-[#EFE9DE] text-[#161512]'
                          : 'text-[#efe9de]/70 hover:text-[#efe9de]'
                      }`}
                    >
                      White
                    </button>
                    <button
                      type="button"
                      onClick={() => setHumanColor('b')}
                      className={`py-1.5 text-xs font-medium rounded cursor-pointer ${
                        humanColor === 'b'
                          ? 'bg-[#353129] text-[#efe9de] border border-[#efe9de]/20'
                          : 'text-[#efe9de]/70 hover:text-[#efe9de]'
                      }`}
                    >
                      Black
                    </button>
                  </div>
                </div>
              </div>

              {/* Two-Stage Time Control Config */}
              <div className="p-4 rounded-lg bg-[#211F1B] border border-[#efe9de]/10">
                <TimeControlEditor value={timeControl} onChange={setTimeControl} compact />
              </div>

              {/* Primary & Secondary Actions */}
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  data-start="true"
                  onClick={() => startNewMatch()}
                  className="inline-flex items-center gap-2 px-5 py-3 rounded-md bg-[#C99A49] hover:bg-[#d7aa5c] text-sm font-semibold text-[#161512] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Play className="w-4 h-4 fill-current" />
                  Start Match
                </button>

                <button
                  type="button"
                  data-testid="title-random-match"
                  onClick={startRandomMatch}
                  title="Pair against a random bot closest to your Elo rating with a random color"
                  className="inline-flex items-center gap-2 px-4 py-3 rounded-md bg-[#2A2721] hover:bg-[#353129] border border-[#C99A49]/40 text-sm font-medium text-[#C99A49] whitespace-nowrap cursor-pointer"
                >
                  <Shuffle className="w-4 h-4" />
                  Random Match
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setEditingBot(null);
                    setBuilderSessionKey((k) => k + 1);
                    setWorkspaceTab('builder');
                  }}
                  className="px-4 py-3 rounded-md bg-[#211F1B] hover:bg-[#2C2923] border border-[#efe9de]/15 text-sm font-medium text-[#efe9de] whitespace-nowrap cursor-pointer"
                >
                  Open Bot Builder
                </button>

                <button
                  type="button"
                  onClick={() => setWorkspaceTab('library')}
                  className="px-4 py-3 rounded-md bg-transparent hover:bg-[#211F1B] text-sm font-medium text-[#efe9de]/75 hover:text-[#efe9de] whitespace-nowrap cursor-pointer"
                >
                  Bot Library &amp; SQLite
                </button>
              </div>
            </div>

            {/* Right: Board Showcase & Selected Bot Motif Profile */}
            <div className="lg:col-span-6 flex flex-col items-center space-y-4">
              <div className="w-full max-w-[460px]">
                <ChessBoard
                  fen={new Chess().fen()}
                  orientation={humanColor}
                  interactive={false}
                  onMove={() => {}}
                />
              </div>

              <div className="w-full max-w-[460px] flex items-center justify-between text-xs text-[#efe9de]/65 px-1">
                <span>
                  {activeBot.name} ·{' '}
                  {topMotifs
                    .slice(0, 2)
                    .map((k) => `${BINPROP_LABELS[k]} (${activeBot.motifProfile[k] >= 0 ? '+' : ''}${activeBot.motifProfile[k].toFixed(2)})`)
                    .join(' · ')}
                </span>
              </div>
            </div>
          </div>
        </div>

        <footer className="max-w-6xl w-full mx-auto pt-6 text-center text-xs text-[#efe9de]/45">
          Enter Start · Click or Drag Pieces · ←/→ Step Moves · P Pause · M Mute · F Flip Board
        </footer>
      </div>
    );
  }

  // ===========================================================================
  // MAIN GAME SHELL (MATCH / BOT BUILDER / BOT LIBRARY)
  // ===========================================================================
  return (
    <div
      className={`bg-[#161512] text-[#efe9de] flex flex-col ${
        workspaceTab === 'match' ? 'min-h-screen lg:h-screen lg:overflow-hidden' : 'min-h-screen'
      }`}
    >
      {/* Compact Game Shell Toolbar */}
      <div className="border-b border-[#efe9de]/10 bg-[#1B1915]">
        <div className="max-w-[1400px] mx-auto px-4 md:px-6 py-2 md:py-0 md:h-12 flex flex-wrap items-center justify-between gap-2.5 md:gap-4">
          <button
            type="button"
            onClick={() => {
              clearPendingBotTurn();
              setWorkspaceTab('match');
              setScreenState('title');
            }}
            className="font-display text-lg font-semibold text-[#efe9de] hover:text-[#C99A49] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Cadence Chess
          </button>

          <nav
            aria-label="Workspace views"
            className="order-3 md:order-2 w-full md:w-auto flex items-center justify-center gap-1 p-1 rounded-md bg-[#161512] border border-[#efe9de]/10"
          >
            {(
              [
                ['match', 'Match Board'],
                ['study', 'PGN / FEN Study'],
                ['tournament', 'Tournament'],
                ['builder', 'Bot Builder'],
                ['library', 'Bot Library'],
              ] as const
            ).map(([tabKey, label]) => (
              <button
                key={tabKey}
                type="button"
                onClick={() => {
                  if (tabKey === 'builder' && workspaceTab !== 'builder') {
                    setEditingBot(null);
                    setBuilderSessionKey((k) => k + 1);
                  }
                  setWorkspaceTab(tabKey);
                }}
                className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  workspaceTab === tabKey
                    ? 'bg-[#C99A49] text-[#161512] font-semibold'
                    : 'text-[#efe9de]/70 hover:text-[#efe9de]'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          <button
            type="button"
            onClick={() => startNewMatch()}
            className="order-2 md:order-3 inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/15 text-xs font-medium text-[#efe9de] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            New Match
          </button>
        </div>
      </div>

      {/* Main Content */}
      <main
        className={`flex-1 min-h-0 px-4 md:px-6 ${
          workspaceTab === 'match' ? 'py-2.5 lg:overflow-hidden' : 'py-6'
        }`}
      >
        <div className={workspaceTab === 'study' ? '' : 'hidden'}>
          <StudyLab
            bots={bots}
            defaultBotId={activeBot.id}
            onStartPracticeMatch={startStudyPracticeMatch}
          />
        </div>

        {workspaceTab === 'tournament' && (
          <TournamentArena
            bots={bots}
            onCommitRatings={handleCommitTournamentRatings}
          />
        )}

        {workspaceTab === 'builder' && (
          <BotBuilder
            key={builderSessionKey}
            initialBot={editingBot}
            existingBots={bots}
            books={books}
            onSaveBot={handleSaveBotFromBuilder}
            onBooksChanged={reloadStorage}
            onPlayBot={(botId) => startNewMatch(humanColor, botId)}
          />
        )}

        {workspaceTab === 'library' && (
          <BotLibrary
            bots={bots}
            books={books}
            activeBotId={activeBot.id}
            userProfile={userProfile}
            onUpdateUserProfile={handleUpdateUserProfile}
            onSelectBotToPlay={(botId) => startNewMatch(humanColor, botId)}
            onEditBot={(bot) => {
              setEditingBot(bot);
              setBuilderSessionKey((k) => k + 1);
              setWorkspaceTab('builder');
            }}
            onDeleteBot={handleDeleteBot}
            onDatabaseReloaded={reloadStorage}
          />
        )}

        {workspaceTab === 'match' && (
          <div className="max-w-[1400px] mx-auto flex flex-col lg:flex-row gap-5 items-stretch lg:h-full lg:min-h-0">
            {/* Left/Center: Top Player Strip + Chessboard + Bottom Player Strip */}
            <div className="w-full max-w-[620px] mx-auto lg:mx-0 lg:w-[min(620px,calc(100vh-192px))] shrink-0 flex flex-col justify-center items-center gap-1.5">
              {/* Top Player Bar */}
              <div className="w-full h-12 xl:h-14 flex items-center justify-between gap-3 px-3 rounded-md bg-[#1D1B17] border border-[#efe9de]/10 shrink-0">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 h-5 min-w-0 overflow-hidden">
                    <span className="text-sm font-semibold text-[#efe9de] truncate shrink-0">
                      {topIsBot ? activeBot.name : userProfile.name}
                    </span>
                    <span
                      data-testid={topIsBot ? 'match-bot-rating' : 'match-user-rating'}
                      className="font-mono tabular-nums text-[11px] text-[#C99A49] shrink-0"
                    >
                      {Math.round(topIsBot ? activeBot.rating : userProfile.rating)} Elo
                    </span>
                    <span className="text-xs text-[#efe9de]/50 shrink-0">
                      {topColor === 'w' ? 'White' : 'Black'}
                    </span>
                    {topIsBot && botThinkingState.active && (
                      <span className="text-xs font-medium text-[#C99A49] truncate">
                        · {botThinkingState.phaseLabel}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-[#efe9de]/55 mt-0.5 h-4 overflow-hidden whitespace-nowrap">
                    <span className="font-mono tabular-nums shrink-0">{topMeta.stageLabel}</span>
                    {topMeta.captured.length > 0 && (
                      <span className="inline-flex items-center gap-0.5 ml-1 shrink-0">
                        {topMeta.captured.slice(0, 8).map((p, idx) => (
                          <span key={idx} className="w-3.5 h-3.5 inline-block">
                            <ChessPieceSvg type={p} color={topColor === 'w' ? 'b' : 'w'} />
                          </span>
                        ))}
                        {topMeta.adv > 0 && (
                          <span className="font-mono text-[10px] text-[#efe9de]/70 ml-0.5">
                            +{topMeta.adv}
                          </span>
                        )}
                      </span>
                    )}
                  </div>
                </div>

                <div
                  data-testid="top-clock"
                  className={`min-w-[96px] text-center px-3 py-1 rounded font-mono tabular-nums text-base font-semibold shrink-0 transition-colors ${
                    topMeta.isLow && topMeta.isTurn
                      ? 'bg-[#D14949]/20 text-[#FCA5A5] border border-[#D14949]/50'
                      : topMeta.isTurn
                        ? 'bg-[#C99A49] text-[#161512]'
                        : 'bg-[#161512] text-[#efe9de]/70 border border-[#efe9de]/10'
                  }`}
                >
                  {formatClockMs(topMeta.ms)}
                </div>
              </div>

              {/* Board */}
              <ChessBoard
                fen={displayedFen}
                orientation={boardOrientation}
                maxWidthClass="max-w-full"
                interactive={
                  screenState === 'playing' &&
                  !outcome &&
                  reviewPly === null &&
                  chessRef.current.turn() === humanColor
                }
                lastMove={displayedLastMove}
                onMove={handleHumanMove}
              />

              {/* Bottom Player Bar */}
              <div className="w-full h-12 xl:h-14 flex items-center justify-between gap-3 px-3 rounded-md bg-[#1D1B17] border border-[#efe9de]/10 shrink-0">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 h-5 min-w-0 overflow-hidden">
                    <span className="text-sm font-semibold text-[#efe9de] truncate shrink-0">
                      {!topIsBot ? activeBot.name : userProfile.name}
                    </span>
                    <span
                      data-testid={!topIsBot ? 'match-bot-rating' : 'match-user-rating'}
                      className="font-mono tabular-nums text-[11px] text-[#C99A49] shrink-0"
                    >
                      {Math.round(!topIsBot ? activeBot.rating : userProfile.rating)} Elo
                    </span>
                    <span className="text-xs text-[#efe9de]/50 shrink-0">
                      {bottomColor === 'w' ? 'White' : 'Black'}
                    </span>
                    {!topIsBot && botThinkingState.active && (
                      <span className="text-xs font-medium text-[#C99A49] truncate">
                        · {botThinkingState.phaseLabel}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-[#efe9de]/55 mt-0.5 h-4 overflow-hidden whitespace-nowrap">
                    <span className="font-mono tabular-nums shrink-0">{bottomMeta.stageLabel}</span>
                    {bottomMeta.captured.length > 0 && (
                      <span className="inline-flex items-center gap-0.5 ml-1 shrink-0">
                        {bottomMeta.captured.slice(0, 8).map((p, idx) => (
                          <span key={idx} className="w-3.5 h-3.5 inline-block">
                            <ChessPieceSvg type={p} color={bottomColor === 'w' ? 'b' : 'w'} />
                          </span>
                        ))}
                        {bottomMeta.adv > 0 && (
                          <span className="font-mono text-[10px] text-[#efe9de]/70 ml-0.5">
                            +{bottomMeta.adv}
                          </span>
                        )}
                      </span>
                    )}
                  </div>
                </div>

                <div
                  data-testid="bottom-clock"
                  className={`min-w-[96px] text-center px-3 py-1 rounded font-mono tabular-nums text-base font-semibold shrink-0 transition-colors ${
                    bottomMeta.isLow && bottomMeta.isTurn
                      ? 'bg-[#D14949]/20 text-[#FCA5A5] border border-[#D14949]/50'
                      : bottomMeta.isTurn
                        ? 'bg-[#C99A49] text-[#161512]'
                        : 'bg-[#161512] text-[#efe9de]/70 border border-[#efe9de]/10'
                  }`}
                >
                  {formatClockMs(bottomMeta.ms)}
                </div>
              </div>
            </div>

            {/* Right Perimeter Dock: Controls + Post-Game Graphs + Flex-1 SAN Scoresheet */}
            <aside className="flex-1 min-w-0 min-h-0 flex flex-col gap-2 lg:h-full lg:overflow-y-auto pr-0.5">
              {activeStudySetup && (
                <div
                  data-testid="study-mode-strip"
                  className="px-3 py-1.5 rounded-lg bg-[#211F1B] border border-[#C99A49]/40 flex flex-wrap items-center justify-between gap-2 shrink-0"
                >
                  <div className="min-w-0">
                    <div className="text-[10px] uppercase tracking-wider text-[#C99A49] font-semibold">
                      Active Study Position
                    </div>
                    <div className="text-xs font-medium text-[#efe9de] truncate">
                      {activeStudySetup.label}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      data-testid="study-replay-pos"
                      onClick={() => startStudyPracticeMatch(activeBot.id, activeStudySetup)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#C99A49] hover:bg-[#d7aa5c] text-[11px] font-semibold text-[#161512] cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Replay Pos
                    </button>
                    <button
                      type="button"
                      data-testid="back-to-study-btn"
                      onClick={() => setWorkspaceTab('study')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/15 text-[11px] font-medium text-[#efe9de] cursor-pointer"
                    >
                      <ArrowLeft className="w-3 h-3" />
                      Back to Study
                    </button>
                    <button
                      type="button"
                      onClick={() => startNewMatch()}
                      className="px-2 py-1 rounded text-[11px] text-[#efe9de]/60 hover:text-[#efe9de] cursor-pointer"
                    >
                      Exit
                    </button>
                  </div>
                </div>
              )}

              {/* Opponent & Time Control Controls */}
              <div className="p-2.5 rounded-lg bg-[#1D1B17] border border-[#efe9de]/10 space-y-1.5 shrink-0">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <label htmlFor="match-bot-switch" className="sr-only">
                      Opponent Bot
                    </label>
                    <select
                      id="match-bot-switch"
                      value={activeBot.id}
                      onChange={(e) =>
                        activeStudySetup
                          ? startStudyPracticeMatch(e.target.value, activeStudySetup)
                          : startNewMatch(humanColor, e.target.value)
                      }
                      className="w-full px-2.5 py-1.5 rounded bg-[#161512] border border-[#efe9de]/15 text-sm font-medium text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                    >
                      {bots.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <button
                    type="button"
                    data-testid="match-random-pair"
                    onClick={startRandomMatch}
                    title="Pair against next random opponent closest to your rating (random color)"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#2A2721] hover:bg-[#353129] border border-[#C99A49]/35 text-xs font-medium text-[#C99A49] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Shuffle className="w-3.5 h-3.5" />
                    Random
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowQuickSliders((v) => !v)}
                    aria-expanded={showQuickSliders}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/15 text-xs font-medium text-[#efe9de] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    Sliders
                  </button>
                </div>

                {pairingNotice && (
                  <p
                    data-testid="match-pairing-notice"
                    className="text-[11px] font-mono tabular-nums text-[#C99A49]"
                  >
                    {pairingNotice}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2 text-xs text-[#efe9de]/60">
                  <span>{describeTimeControl(timeControl)}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {activeBot.bookName ? (
                      <span className="inline-flex items-center gap-1 text-[#C99A49]">
                        <BookOpen className="w-3 h-3" />
                        {activeBot.bookName}
                      </span>
                    ) : (
                      'No opening book'
                    )}
                  </span>
                </div>

                {lastBotDecision && !outcome && reviewPly === null && (
                  <div className="pt-2.5 border-t border-[#efe9de]/8 text-xs text-[#efe9de]/70 space-y-1">
                    <div className="flex items-center justify-between">
                      <span>Last Bot Move ({lastBotDecision.san})</span>
                      <span className="font-mono tabular-nums text-[#C99A49]">
                        {lastBotDecision.source === 'book'
                          ? 'Book Instant'
                          : lastBotDecision.round2Triggered
                            ? 'Round 2 Selection'
                            : 'Round 1 Selection'}{' '}
                        · {(lastBotDecision.simulatedThinkMs / 1000).toFixed(1)}s clock
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-[#efe9de]/55">
                      <span>
                        Motifs: {lastBotDecision.matchedMotifs.join(', ')}
                      </span>
                      <span className="font-mono tabular-nums">
                        {lastBotDecision.candidatesConsidered}/{lastBotDecision.totalLegalMoves} candidates
                      </span>
                    </div>
                  </div>
                )}

                {showQuickSliders && (
                  <div className="pt-2.5 border-t border-[#efe9de]/10 space-y-3 max-h-60 overflow-y-auto pr-1">
                    <BotSlidersPanel
                      sliders={activeBot.sliders}
                      onChange={handleLiveSlidersChange}
                    />
                    <div className="pt-2 border-t border-[#efe9de]/10">
                      <TimeControlEditor
                        value={timeControl}
                        onChange={(next) => {
                          setTimeControl(next);
                        }}
                        compact
                      />
                    </div>
                  </div>
                )}

                {/* Action Strip */}
                <div className="pt-1.5 border-t border-[#efe9de]/10 flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setBoardOrientation((o) => (o === 'w' ? 'b' : 'w'))}
                    aria-label="Flip board"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#2A2721] hover:bg-[#353129] text-xs font-medium text-[#efe9de] cursor-pointer"
                  >
                    <ArrowUpDown className="w-3.5 h-3.5" />
                    Flip
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (screenState === 'playing') {
                        pausedElapsedRef.current += Math.max(0, Date.now() - turnStartedAtRef.current);
                        setScreenState('paused');
                      } else if (screenState === 'paused') {
                        turnStartedAtRef.current = Date.now();
                        setScreenState('playing');
                      }
                    }}
                    disabled={screenState === 'gameover'}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#2A2721] hover:bg-[#353129] disabled:opacity-40 text-xs font-medium text-[#efe9de] cursor-pointer"
                  >
                    {screenState === 'paused' ? (
                      <>
                        <Play className="w-3.5 h-3.5" />
                        Resume
                      </>
                    ) : (
                      <>
                        <Pause className="w-3.5 h-3.5" />
                        Pause
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => setMuted((m) => !m)}
                    aria-label={muted ? 'Unmute sound' : 'Mute sound'}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#2A2721] hover:bg-[#353129] text-xs font-medium text-[#efe9de] cursor-pointer"
                  >
                    {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                    {muted ? 'Muted' : 'Sound'}
                  </button>

                  <button
                    type="button"
                    onClick={() => setRealTimeThink((r) => !r)}
                    title="Club Pace caps real-world waits at ~5s while deducting full simulated human time from the bot clock; Real-Time waits 1:1."
                    className={`px-2.5 py-1 rounded text-xs font-medium border cursor-pointer ${
                      realTimeThink
                        ? 'bg-[#C99A49]/20 border-[#C99A49]/50 text-[#C99A49]'
                        : 'bg-[#2A2721] border-transparent text-[#efe9de]/80 hover:text-[#efe9de]'
                    }`}
                  >
                    {realTimeThink ? '1:1 Real-Time Wait' : 'Club Wait Pace'}
                  </button>

                  <button
                    type="button"
                    onClick={handleResign}
                    disabled={screenState !== 'playing' || Boolean(outcome)}
                    className="ml-auto inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#3A2222] hover:bg-[#4D2929] disabled:opacity-40 text-xs font-medium text-[#FCA5A5] cursor-pointer"
                  >
                    <Flag className="w-3.5 h-3.5" />
                    Resign
                  </button>
                </div>
              </div>

              {/* Post-Game Review Banner (when Game Over modal is dismissed) */}
              {outcome && !showGameOverModal && (
                <div
                  data-testid="game-over-banner"
                  className="px-3 py-1.5 rounded-lg bg-[#211F1B] border border-[#C99A49]/40 flex flex-wrap items-center justify-between gap-2 shrink-0"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <h2 className="text-xs font-semibold text-[#efe9de]">{outcome.title}</h2>
                      <span className="text-[11px] text-[#efe9de]/60 truncate">{outcome.detail}</span>
                    </div>
                    {lastMatchRatingSummary && (
                      <p
                        data-testid="banner-rating-delta"
                        className="text-[11px] font-mono tabular-nums text-[#C99A49] mt-0.5"
                      >
                        {lastMatchRatingSummary.rated
                          ? `${lastMatchRatingSummary.userName}: ${lastMatchRatingSummary.userBefore} → ${lastMatchRatingSummary.userAfter} (${lastMatchRatingSummary.userDelta >= 0 ? `+${lastMatchRatingSummary.userDelta}` : lastMatchRatingSummary.userDelta}) · ${lastMatchRatingSummary.botName}: ${lastMatchRatingSummary.botBefore} → ${lastMatchRatingSummary.botAfter} (${lastMatchRatingSummary.botDelta >= 0 ? `+${lastMatchRatingSummary.botDelta}` : lastMatchRatingSummary.botDelta})`
                          : lastMatchRatingSummary.reason}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        activeStudySetup
                          ? startStudyPracticeMatch(activeBot.id, activeStudySetup)
                          : startNewMatch()
                      }
                      data-start="true"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#2A2721] hover:bg-[#353129] text-xs font-medium text-[#efe9de] cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      {activeStudySetup ? 'Replay' : 'Play Again'}
                    </button>
                    {!activeStudySetup && (
                      <button
                        type="button"
                        data-testid="banner-next-random"
                        onClick={startRandomMatch}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#2A2721] hover:bg-[#353129] border border-[#C99A49]/40 text-xs font-medium text-[#C99A49] cursor-pointer"
                      >
                        <Shuffle className="w-3 h-3" />
                        Next Opponent
                      </button>
                    )}
                    {activeStudySetup && (
                      <button
                        type="button"
                        onClick={() => setWorkspaceTab('study')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/15 text-xs font-medium text-[#efe9de] cursor-pointer"
                      >
                        <ArrowLeft className="w-3 h-3" />
                        Back to Study
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowGameOverModal(true)}
                      className="px-2 py-1 rounded bg-transparent hover:bg-[#2A2721] text-xs font-medium text-[#efe9de]/75 hover:text-[#efe9de] cursor-pointer"
                    >
                      Summary
                    </button>
                  </div>
                </div>
              )}

              {/* Post-Game Lichess-Style Analysis & Charts */}
              {outcome && moves.length > 0 && (
                <PostGameAnalysisPanel
                  whiteName={humanColor === 'w' ? userProfile.name : activeBot.name}
                  blackName={humanColor === 'b' ? userProfile.name : activeBot.name}
                  moves={moves}
                  activePly={reviewPly ?? moves.length}
                  onSelectPly={(ply) => setReviewPly(ply >= moves.length ? null : ply)}
                  analysis={gameAnalysis}
                  analyzing={analyzingGame}
                  onStartAnalysis={handleStartPostGameAnalysis}
                  onStopAnalysis={handleStopPostGameAnalysis}
                  onCopyPgn={handleCopyPgn}
                  onDownloadPgn={handleDownloadPgn}
                  copiedPgn={copiedPgn}
                />
              )}

              {/* Algebraic Notation Scoresheet */}
              <div className="flex-1 min-h-[108px] flex flex-col p-2.5 rounded-lg bg-[#1D1B17] border border-[#efe9de]/10 space-y-1.5 overflow-hidden">
                <div className="flex items-center justify-between gap-2 shrink-0">
                  <h2 className="text-xs font-semibold text-[#efe9de]">
                    Tournament Scoresheet
                  </h2>
                  <div className="flex items-center gap-3">
                    {reviewPly !== null && (
                      <button
                        type="button"
                        onClick={() => setReviewPly(null)}
                        className="text-xs font-medium text-[#C99A49] hover:underline cursor-pointer"
                      >
                        Return to Live
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="scoresheet-download-pgn"
                      onClick={handleDownloadPgn}
                      disabled={moves.length === 0 && !outcome}
                      className="inline-flex items-center gap-1 text-xs text-[#efe9de]/75 hover:text-[#efe9de] disabled:opacity-40 cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      Download PGN
                    </button>
                    <button
                      type="button"
                      data-testid="scoresheet-copy-pgn"
                      onClick={handleCopyPgn}
                      disabled={moves.length === 0 && !outcome}
                      className="inline-flex items-center gap-1 text-xs text-[#efe9de]/65 hover:text-[#efe9de] disabled:opacity-40 cursor-pointer"
                    >
                      {copiedPgn ? <Check className="w-3 h-3 text-[#84B37E]" /> : <Copy className="w-3 h-3" />}
                      {copiedPgn ? 'Copied' : 'Copy PGN'}
                    </button>
                  </div>
                </div>

                {moves.length > 0 && (() => {
                  const inspectPly = reviewPly ?? moves.length;
                  const inspected = moves[inspectPly - 1];
                  const ma = inspected ? analysisByPly.get(inspected.ply) : undefined;
                  if (!inspected) return null;
                  return (
                    <div
                      data-testid="scoresheet-move-inspector"
                      className="text-[11px] font-mono tabular-nums text-[#efe9de]/70 flex flex-wrap items-center gap-2 px-1 shrink-0"
                    >
                      <span className="text-[#efe9de]">
                        {inspected.moveNumber}
                        {inspected.color === 'w' ? '.' : '...'} {inspected.san}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{(inspected.thinkMs / 1000).toFixed(1)}s spent</span>
                      {inspected.clockAfterMs !== undefined && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{formatPgnClock(inspected.clockAfterMs)} left</span>
                        </>
                      )}
                      {ma && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-[#C99A49]">
                            Eval {formatEvalLabel(ma.evalAfter)}
                          </span>
                          {ma.bestSan && ma.judgment !== 'none' && (
                            <span
                              className={
                                ma.judgment === 'blunder'
                                  ? 'text-[#E05252]'
                                  : ma.judgment === 'mistake'
                                    ? 'text-[#E59F36]'
                                    : 'text-[#60A5FA]'
                              }
                            >
                              · {ma.judgment} (best {ma.bestSan})
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  );
                })()}

                <div
                  className="flex-1 min-h-0 overflow-y-auto rounded bg-[#161512] border border-[#efe9de]/8 p-2"
                  data-testid="move-history"
                >
                  {movePairs.length === 0 ? (
                    <p className="text-xs text-[#efe9de]/45 text-center py-8">
                      {humanColor === 'w'
                        ? 'Make your opening move on the board.'
                        : `${activeBot.name} is preparing the opening move...`}
                    </p>
                  ) : (
                    <div className="space-y-0.5 text-xs font-mono tabular-nums">
                      {movePairs.map((pair) => {
                        const renderCell = (move: MoveRecord) => {
                          const ma = analysisByPly.get(move.ply);
                          const glyph =
                            ma?.judgment === 'blunder'
                              ? '??'
                              : ma?.judgment === 'mistake'
                                ? '?'
                                : ma?.judgment === 'inaccuracy'
                                  ? '?!'
                                  : '';
                          const glyphColor =
                            ma?.judgment === 'blunder'
                              ? 'text-[#E05252]'
                              : ma?.judgment === 'mistake'
                                ? 'text-[#E59F36]'
                                : 'text-[#60A5FA]';
                          const isActive = (reviewPly ?? moves.length) === move.ply;
                          return (
                            <button
                              ref={isActive ? activeMoveBtnRef : undefined}
                              type="button"
                              onClick={() =>
                                setReviewPly(move.ply === moves.length ? null : move.ply)
                              }
                              className={`col-span-5 text-left px-2 py-1 rounded flex items-center justify-between gap-1 cursor-pointer ${
                                isActive
                                  ? 'bg-[#C99A49]/25 text-[#C99A49] font-semibold'
                                  : 'text-[#efe9de] hover:bg-[#2A2721]'
                              }`}
                            >
                              <span className="truncate">
                                {move.san}
                                {glyph && <span className={`ml-0.5 ${glyphColor}`}>{glyph}</span>}
                              </span>
                              {ma && (
                                <span className="text-[10px] text-[#efe9de]/45 shrink-0">
                                  {formatEvalLabel(ma.evalAfter)}
                                </span>
                              )}
                            </button>
                          );
                        };

                        return (
                          <div
                            key={pair.moveNumber}
                            className="grid grid-cols-12 items-center rounded hover:bg-[#211F1B]"
                          >
                            <span className="col-span-2 px-2 py-1 text-[#efe9de]/45">
                              {pair.moveNumber}.
                            </span>
                            {pair.white && renderCell(pair.white)}
                            {pair.black && renderCell(pair.black)}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </aside>
          </div>
        )}
      </main>

      {/* Pause Modal */}
      {screenState === 'paused' && workspaceTab === 'match' && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-label="Match paused"
        >
          <div className="w-full max-w-sm rounded-lg bg-[#211F1B] border border-[#efe9de]/15 p-6 shadow-2xl space-y-5 text-center">
            <h2 className="font-display text-2xl font-semibold text-[#efe9de]">
              Match Paused
            </h2>
            <p className="text-xs text-[#efe9de]/65">
              Clocks are frozen at move {Math.max(1, Math.ceil(moves.length / 2))}.
            </p>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => {
                  turnStartedAtRef.current = Date.now();
                  setScreenState('playing');
                }}
                className="w-full py-2.5 rounded-md bg-[#C99A49] hover:bg-[#d7aa5c] text-sm font-semibold text-[#161512] cursor-pointer"
              >
                Resume Match
              </button>
              <button
                type="button"
                onClick={() =>
                  activeStudySetup
                    ? startStudyPracticeMatch(activeBot.id, activeStudySetup)
                    : startNewMatch()
                }
                className="w-full py-2.5 rounded-md bg-[#2A2721] hover:bg-[#353129] text-sm font-medium text-[#efe9de] cursor-pointer"
              >
                {activeStudySetup ? 'Restart Study Position' : 'Restart Match'}
              </button>
              {activeStudySetup && (
                <button
                  type="button"
                  onClick={() => {
                    clearPendingBotTurn();
                    setWorkspaceTab('study');
                  }}
                  className="w-full py-2.5 rounded-md bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/15 text-sm font-medium text-[#efe9de] cursor-pointer"
                >
                  Back to PGN / FEN Study
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  clearPendingBotTurn();
                  setScreenState('title');
                }}
                className="w-full py-2 rounded-md text-xs font-medium text-[#efe9de]/65 hover:text-[#efe9de] cursor-pointer"
              >
                Return to Setup Screen
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Game Over Modal */}
      {screenState === 'gameover' && outcome && showGameOverModal && workspaceTab === 'match' && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-label="Game over"
        >
          <div className="w-full max-w-md rounded-lg bg-[#211F1B] border border-[#efe9de]/15 p-6 shadow-2xl space-y-5">
            <div className="text-center space-y-1.5">
              <h2 className="font-display text-2xl font-semibold text-[#efe9de]">
                {outcome.title}
              </h2>
              <p className="text-xs text-[#efe9de]/70">{outcome.detail}</p>
              {lastMatchRatingSummary && (
                <p
                  data-testid="gameover-rating-delta"
                  className="text-xs font-mono tabular-nums text-[#C99A49] pt-1"
                >
                  {lastMatchRatingSummary.rated
                    ? `${lastMatchRatingSummary.userName}: ${lastMatchRatingSummary.userBefore} → ${lastMatchRatingSummary.userAfter} (${lastMatchRatingSummary.userDelta >= 0 ? `+${lastMatchRatingSummary.userDelta}` : lastMatchRatingSummary.userDelta}) · ${lastMatchRatingSummary.botName}: ${lastMatchRatingSummary.botBefore} → ${lastMatchRatingSummary.botAfter} (${lastMatchRatingSummary.botDelta >= 0 ? `+${lastMatchRatingSummary.botDelta}` : lastMatchRatingSummary.botDelta})`
                    : lastMatchRatingSummary.reason}
                </p>
              )}
            </div>

            <div className="grid grid-cols-3 gap-3 pt-2 border-t border-[#efe9de]/10 text-center">
              <div>
                <p className="text-[11px] text-[#efe9de]/55">Plies Played</p>
                <p className="font-mono tabular-nums text-base font-semibold text-[#efe9de]">
                  {moves.length}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-[#efe9de]/55">White Clock</p>
                <p className="font-mono tabular-nums text-base font-semibold text-[#efe9de]">
                  {formatClockMs(clock.whiteMs)}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-[#efe9de]/55">Black Clock</p>
                <p className="font-mono tabular-nums text-base font-semibold text-[#efe9de]">
                  {formatClockMs(clock.blackMs)}
                </p>
              </div>
            </div>

            {moves.length > 0 && (
              <button
                type="button"
                data-testid="gameover-analyze-sf19"
                onClick={handleStartPostGameAnalysis}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-md bg-[#2A2721] hover:bg-[#353129] border border-[#C99A49]/40 text-xs font-semibold text-[#C99A49] cursor-pointer"
              >
                <Activity className="w-4 h-4" />
                Analyze Game (SF19 · d20) &amp; View Graphs
              </button>
            )}

            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                data-testid="gameover-download-pgn"
                onClick={handleDownloadPgn}
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 rounded-md bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/15 text-xs font-medium text-[#efe9de] cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-[#C99A49]" />
                Download PGN
              </button>
              <button
                type="button"
                data-testid="gameover-copy-pgn"
                onClick={handleCopyPgn}
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 rounded-md bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/15 text-xs font-medium text-[#efe9de] cursor-pointer"
              >
                {copiedPgn ? <Check className="w-3.5 h-3.5 text-[#84B37E]" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedPgn ? 'Copied PGN' : 'Copy PGN'}
              </button>
            </div>

            {activeStudySetup && (
              <div
                data-testid="gameover-study-next"
                className="p-3 rounded-md bg-[#161512] border border-[#C99A49]/35 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-[#C99A49]">
                    Study Position · {activeStudySetup.label}
                  </span>
                  <button
                    type="button"
                    data-testid="gameover-back-to-study"
                    onClick={() => {
                      setShowGameOverModal(false);
                      setWorkspaceTab('study');
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[#efe9de]/80 hover:text-[#efe9de] underline cursor-pointer"
                  >
                    <ArrowLeft className="w-3 h-3" />
                    Back to Study
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <select
                    aria-label="Choose next bot for this study position"
                    data-testid="gameover-next-bot-select"
                    value={nextStudyBotId}
                    onChange={(e) => setNextStudyBotId(e.target.value)}
                    className="flex-1 min-w-0 px-2.5 py-1.5 rounded bg-[#211F1B] border border-[#efe9de]/15 text-xs text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                  >
                    {bots.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    data-testid="gameover-play-study-bot"
                    onClick={() => startStudyPracticeMatch(nextStudyBotId, activeStudySetup)}
                    className="px-3 py-1.5 rounded bg-[#C99A49] hover:bg-[#d7aa5c] text-xs font-semibold text-[#161512] whitespace-nowrap cursor-pointer"
                  >
                    Play Same Position
                  </button>
                </div>
              </div>
            )}

            {!activeStudySetup && (
              <button
                type="button"
                data-testid="gameover-next-random"
                onClick={startRandomMatch}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-md bg-[#C99A49] hover:bg-[#d7aa5c] text-sm font-semibold text-[#161512] cursor-pointer"
              >
                <Shuffle className="w-4 h-4" />
                Next Random Opponent
              </button>
            )}

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                data-testid="gameover-review-board"
                onClick={() => setShowGameOverModal(false)}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-md bg-[#2A2721] hover:bg-[#353129] text-sm font-medium text-[#efe9de] cursor-pointer"
              >
                <Eye className="w-4 h-4" />
                Review Board
              </button>
              <button
                type="button"
                data-start="true"
                onClick={() =>
                  activeStudySetup
                    ? startStudyPracticeMatch(activeBot.id, activeStudySetup)
                    : startNewMatch()
                }
                className={`flex-1 py-2.5 rounded-md text-sm font-semibold cursor-pointer ${
                  activeStudySetup
                    ? 'bg-[#C99A49] hover:bg-[#d7aa5c] text-[#161512]'
                    : 'bg-[#2A2721] hover:bg-[#353129] text-[#efe9de]'
                }`}
              >
                {activeStudySetup ? 'Replay Position' : 'Play Again'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setOutcome(null);
                  setShowGameOverModal(false);
                  setScreenState('title');
                }}
                className="px-4 py-2.5 rounded-md bg-[#161512] hover:bg-[#2A2721] border border-[#efe9de]/10 text-sm font-medium text-[#efe9de]/80 cursor-pointer"
              >
                Setup
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
