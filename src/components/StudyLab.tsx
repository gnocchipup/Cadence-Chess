import { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Copy,
  Check,
  Download,
  Play,
  Square as StopIcon,
} from 'lucide-react';
import type {
  ActiveStudySetup,
  AutomatedGameRecord,
  BotPersonality,
  MoveRecord,
  PlayerColor,
} from '../types/chess';
import { tokenizeSanMoves } from '../engine/pgnUtils';
import { TIME_CONTROL_PRESETS } from '../engine/timeControl';
import { Stockfish19LiteEngine } from '../engine/stockfishWorker';
import { playAutomatedGame, STANDARD_START_FEN } from '../engine/automatedMatch';
import { ChessBoard } from './ChessBoard';

interface StudyLabProps {
  bots: BotPersonality[];
  defaultBotId: string;
  onStartPracticeMatch: (botId: string, setup: ActiveStudySetup) => void;
}

const SAMPLE_PGN_PRESETS = [
  {
    label: 'Sicilian Najdorf (Ends Black)',
    pgn: '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6',
  },
  {
    label: 'Ruy Lopez Morphy (Ends Black)',
    pgn: '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7',
  },
  {
    label: 'Queen’s Gambit (Ends White)',
    pgn: '1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5',
  },
];

const SAMPLE_FEN_PRESETS = [
  {
    label: 'Najdorf 6.Bg5 (Black to move)',
    fen: 'rnbqkb1r/1p2pppp/p2p1n2/6B1/3NP3/2N5/PPP2PPP/R2QKB1R b KQkq - 1 6',
  },
  {
    label: 'IQP Middlegame (White to move)',
    fen: 'r2q1rk1/pp1nbppp/2p1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 w - - 2 9',
  },
  {
    label: 'Lucena Endgame (White to move)',
    fen: '1K1k4/1P6/8/8/8/8/r7/4R3 w - - 0 1',
  },
];

export function StudyLab({
  bots,
  defaultBotId,
  onStartPracticeMatch,
}: StudyLabProps) {
  const [entryMode, setEntryMode] = useState<'pgn' | 'fen'>('pgn');
  const [pgnInput, setPgnInput] = useState(SAMPLE_PGN_PRESETS[0].pgn);
  const [pgnPracticeMode, setPgnPracticeMode] = useState<'pgn-follow' | 'pgn-end'>('pgn-follow');
  const [pgnHumanColor, setPgnHumanColor] = useState<PlayerColor>('b');

  const [fenInput, setFenInput] = useState(SAMPLE_FEN_PRESETS[0].fen);

  const [practiceBotId, setPracticeBotId] = useState(defaultBotId);
  const [selectedBotIds, setSelectedBotIds] = useState<string[]>(() =>
    bots.slice(0, Math.min(3, bots.length)).map((b) => b.id)
  );
  const [sfDepth, setSfDepth] = useState<number>(12);
  const [sfSideOverride, setSfSideOverride] = useState<PlayerColor | null>(null);

  const [running, setRunning] = useState(false);
  const [progressLabel, setProgressLabel] = useState('');
  const [liveBoardFen, setLiveBoardFen] = useState<string | null>(null);
  const [games, setGames] = useState<AutomatedGameRecord[]>([]);
  const [selectedGameId, setSelectedGameId] = useState<string | null>(null);
  const [reviewMoveIdx, setReviewMoveIdx] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);

  const stopFlagRef = useRef(false);
  const sfEngineRef = useRef<Stockfish19LiteEngine | null>(null);

  useEffect(() => {
    return () => {
      stopFlagRef.current = true;
      sfEngineRef.current?.terminate();
      sfEngineRef.current = null;
    };
  }, []);

  useEffect(() => {
    setSfSideOverride(null);
  }, [entryMode, pgnInput, fenInput]);

  // Parse PGN input
  const parsedPgn = useMemo(() => {
    const tokens = tokenizeSanMoves(pgnInput);
    const chess = new Chess();
    const moves: MoveRecord[] = [];
    const ucis: string[] = [];

    for (let i = 0; i < tokens.length; i++) {
      try {
        const res = chess.move(tokens[i]);
        if (!res) {
          return {
            valid: false,
            error: `Illegal or unrecognized move "${tokens[i]}" at move ${Math.ceil((i + 1) / 2)}.`,
            endFen: STANDARD_START_FEN,
            moves: [] as MoveRecord[],
            ucis: [] as string[],
            nextTurn: 'w' as PlayerColor,
            lastMoveSide: null as PlayerColor | null,
          };
        }
        const uci = `${res.from}${res.to}${res.promotion ?? ''}`;
        ucis.push(uci);
        moves.push({
          ply: i + 1,
          moveNumber: Math.ceil((i + 1) / 2),
          color: res.color as PlayerColor,
          san: res.san,
          uci,
          fen: chess.fen(),
          thinkMs: 0,
          source: 'book',
        });
      } catch {
        return {
          valid: false,
          error: `Illegal or unrecognized move "${tokens[i]}" at ply ${i + 1}.`,
          endFen: STANDARD_START_FEN,
          moves: [] as MoveRecord[],
          ucis: [] as string[],
          nextTurn: 'w' as PlayerColor,
          lastMoveSide: null as PlayerColor | null,
        };
      }
    }

    if (moves.length === 0) {
      return {
        valid: false,
        error: 'Enter at least 1 valid chess move in PGN notation.',
        endFen: STANDARD_START_FEN,
        moves: [] as MoveRecord[],
        ucis: [] as string[],
        nextTurn: 'w' as PlayerColor,
        lastMoveSide: null as PlayerColor | null,
      };
    }

    const lastMoveSide = moves[moves.length - 1].color;
    return {
      valid: true,
      error: '',
      endFen: chess.fen(),
      moves,
      ucis,
      nextTurn: chess.turn() as PlayerColor,
      lastMoveSide,
    };
  }, [pgnInput]);

  // Parse FEN input
  const parsedFen = useMemo(() => {
    const trimmed = fenInput.trim();
    if (!trimmed) {
      return { valid: false, error: 'Enter a FEN string.', fen: STANDARD_START_FEN, turn: 'w' as PlayerColor };
    }
    try {
      const c = new Chess(trimmed);
      return { valid: true, error: '', fen: c.fen(), turn: c.turn() as PlayerColor };
    } catch {
      return { valid: false, error: 'Invalid FEN string.', fen: STANDARD_START_FEN, turn: 'w' as PlayerColor };
    }
  }, [fenInput]);

  // Smart default SF color matching user workflow:
  // - PGN ending in Black -> user is studying Black -> SF plays Black, bots play White
  // - PGN ending in White -> user is studying White -> SF plays White, bots play Black
  // - FEN -> mover = SF, opponent = selected bots
  const defaultSfSide: PlayerColor =
    entryMode === 'pgn'
      ? parsedPgn.lastMoveSide ?? 'b'
      : parsedFen.turn;

  const activeSfSide = sfSideOverride ?? defaultSfSide;
  const activeBotsSide: PlayerColor = activeSfSide === 'w' ? 'b' : 'w';

  const activeSetupValid = entryMode === 'pgn' ? parsedPgn.valid : parsedFen.valid;

  const selectedGame = useMemo(
    () => games.find((g) => g.id === selectedGameId) ?? games[games.length - 1] ?? null,
    [games, selectedGameId]
  );

  const displayedBoardFen = useMemo(() => {
    if (running && liveBoardFen) return liveBoardFen;
    if (selectedGame && reviewMoveIdx !== null) {
      if (reviewMoveIdx <= 0) return selectedGame.initialFen;
      return selectedGame.moves[reviewMoveIdx - 1]?.fen ?? selectedGame.initialFen;
    }
    if (selectedGame && selectedGame.moves.length > 0) {
      return selectedGame.moves[selectedGame.moves.length - 1].fen;
    }
    return entryMode === 'pgn' ? parsedPgn.endFen : parsedFen.fen;
  }, [entryMode, liveBoardFen, parsedFen.fen, parsedPgn.endFen, reviewMoveIdx, running, selectedGame]);

  const handlePracticeClick = () => {
    if (!activeSetupValid) return;
    if (entryMode === 'pgn') {
      const targetColor: PlayerColor =
        pgnPracticeMode === 'pgn-end' ? parsedPgn.nextTurn : pgnHumanColor;
      onStartPracticeMatch(practiceBotId, {
        mode: pgnPracticeMode,
        label: `PGN Study (${parsedPgn.moves.length} plies)`,
        initialFen: pgnPracticeMode === 'pgn-end' ? parsedPgn.endFen : STANDARD_START_FEN,
        forcedLineUcis: pgnPracticeMode === 'pgn-follow' ? parsedPgn.ucis : [],
        prefillMoves: pgnPracticeMode === 'pgn-end' ? parsedPgn.moves : [],
        humanColor: targetColor,
      });
    } else {
      // FEN entry: mover = me, bot plays the other side
      onStartPracticeMatch(practiceBotId, {
        mode: 'fen',
        label: `FEN Study (${parsedFen.turn === 'w' ? 'White' : 'Black'} to move)`,
        initialFen: parsedFen.fen,
        forcedLineUcis: [],
        prefillMoves: [],
        humanColor: parsedFen.turn,
      });
    }
  };

  const handleRunSfVsBots = async () => {
    if (!activeSetupValid || selectedBotIds.length === 0 || running) return;
    const chosenBots = bots.filter((b) => selectedBotIds.includes(b.id));
    if (chosenBots.length === 0) return;

    stopFlagRef.current = false;
    setRunning(true);
    setGames([]);
    setSelectedGameId(null);
    setReviewMoveIdx(null);

    if (!sfEngineRef.current) {
      sfEngineRef.current = new Stockfish19LiteEngine();
    }
    const sf = sfEngineRef.current;
    const rapidTc = TIME_CONTROL_PRESETS[2]; // 15+10 Rapid virtual clock
    const initialFen = entryMode === 'pgn' ? parsedPgn.endFen : parsedFen.fen;
    const prefixMoves = entryMode === 'pgn' ? parsedPgn.moves : [];

    const completed: AutomatedGameRecord[] = [];
    for (let i = 0; i < chosenBots.length; i++) {
      if (stopFlagRef.current) break;
      const bot = chosenBots[i];
      setProgressLabel(
        `Game ${i + 1}/${chosenBots.length}: SF19 D${sfDepth} (${activeSfSide === 'w' ? 'White' : 'Black'}) vs ${bot.name} (${activeBotsSide === 'w' ? 'White' : 'Black'})`
      );

      const whiteParticipant =
        activeSfSide === 'w'
          ? ({ kind: 'stockfish', name: `Stockfish 19 (D${sfDepth})`, sfDepth } as const)
          : ({ kind: 'bot', bot } as const);
      const blackParticipant =
        activeSfSide === 'b'
          ? ({ kind: 'stockfish', name: `Stockfish 19 (D${sfDepth})`, sfDepth } as const)
          : ({ kind: 'bot', bot } as const);

      const game = await playAutomatedGame({
        id: `study-${Date.now()}-${i}`,
        event: entryMode === 'pgn' ? 'PGN Opening Study (SF19 vs Bot)' : 'FEN Position Study (SF19 vs Bot)',
        roundLabel: String(i + 1),
        white: whiteParticipant,
        black: blackParticipant,
        sfEngine: sf,
        initialFen,
        prefixMoves,
        timeControl: rapidTc,
        maxPlies: 160,
        shouldStop: () => stopFlagRef.current,
        onProgress: (fen) => setLiveBoardFen(fen),
      });

      if (!game) break;
      completed.push(game);
      setGames([...completed]);
      setSelectedGameId(game.id);
      setReviewMoveIdx(game.moves.length);
    }

    setLiveBoardFen(null);
    setRunning(false);
    setProgressLabel(
      stopFlagRef.current
        ? `Stopped after ${completed.length} game(s).`
        : `Completed ${completed.length} sample game(s).`
    );
  };

  const handleStop = () => {
    stopFlagRef.current = true;
    sfEngineRef.current?.stop();
  };

  const allPgnsText = useMemo(
    () => games.map((g) => g.pgn).join('\n'),
    [games]
  );

  const handleDownloadPgns = () => {
    if (!allPgnsText) return;
    const blob = new Blob([allPgnsText], { type: 'application/x-chess-pgn;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cadence-study-${entryMode}-${new Date().toISOString().slice(0, 10)}.pgn`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleCopyPgns = () => {
    if (!allPgnsText) return;
    navigator.clipboard?.writeText(allPgnsText).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const toggleBotId = (id: string) => {
    setSelectedBotIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[#efe9de]/10 pb-4">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#efe9de]">
            PGN &amp; FEN Study Lab
          </h1>
          <p className="text-xs text-[#efe9de]/65 mt-1">
            Practice opening lines from a PGN, drill exact middlegame/endgame FENs, or watch Stockfish 19 demonstrate how to handle the line against your bot roster.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 rounded-md bg-[#1D1B17] border border-[#efe9de]/10 shrink-0">
          <button
            type="button"
            data-testid="study-mode-pgn"
            onClick={() => setEntryMode('pgn')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded cursor-pointer ${
              entryMode === 'pgn'
                ? 'bg-[#C99A49] text-[#161512] font-semibold'
                : 'text-[#efe9de]/70 hover:text-[#efe9de]'
            }`}
          >
            PGN Opening Entry
          </button>
          <button
            type="button"
            data-testid="study-mode-fen"
            onClick={() => setEntryMode('fen')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded cursor-pointer ${
              entryMode === 'fen'
                ? 'bg-[#C99A49] text-[#161512] font-semibold'
                : 'text-[#efe9de]/70 hover:text-[#efe9de]'
            }`}
          >
            FEN Position Entry
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Board Preview + Sample Games Output */}
        <div className="lg:col-span-5 space-y-4">
          <div className="max-w-[440px] mx-auto space-y-3">
            <ChessBoard
              fen={displayedBoardFen}
              orientation={
                selectedGame
                  ? activeSfSide
                  : entryMode === 'pgn'
                    ? pgnPracticeMode === 'pgn-end'
                      ? parsedPgn.nextTurn
                      : pgnHumanColor
                    : parsedFen.turn
              }
              interactive={false}
              onMove={() => {}}
            />

            {selectedGame && !running && (
              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded bg-[#1D1B17] border border-[#efe9de]/10 text-xs">
                <span className="text-[#efe9de]/80 truncate">
                  {selectedGame.whiteName} vs {selectedGame.blackName} ·{' '}
                  <span className="font-mono tabular-nums text-[#C99A49]">
                    {selectedGame.result}
                  </span>
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    aria-label="Start of game"
                    onClick={() => setReviewMoveIdx(0)}
                    className="p-1 rounded bg-[#2A2721] hover:bg-[#353129] text-[#efe9de] cursor-pointer"
                  >
                    <ChevronsLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Previous move"
                    onClick={() =>
                      setReviewMoveIdx((idx) => Math.max(0, (idx ?? selectedGame.moves.length) - 1))
                    }
                    className="p-1 rounded bg-[#2A2721] hover:bg-[#353129] text-[#efe9de] cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <span className="font-mono tabular-nums text-[11px] text-[#efe9de]/70 px-1.5">
                    {reviewMoveIdx ?? selectedGame.moves.length}/{selectedGame.moves.length}
                  </span>
                  <button
                    type="button"
                    aria-label="Next move"
                    onClick={() =>
                      setReviewMoveIdx((idx) =>
                        Math.min(selectedGame.moves.length, (idx ?? selectedGame.moves.length) + 1)
                      )
                    }
                    className="p-1 rounded bg-[#2A2721] hover:bg-[#353129] text-[#efe9de] cursor-pointer"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="End of game"
                    onClick={() => setReviewMoveIdx(selectedGame.moves.length)}
                    className="p-1 rounded bg-[#2A2721] hover:bg-[#353129] text-[#efe9de] cursor-pointer"
                  >
                    <ChevronsRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Completed Sample Games + PGN Export */}
          {games.length > 0 && (
            <section className="p-4 rounded-lg bg-[#1D1B17] border border-[#efe9de]/10 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-[#efe9de]">
                  Sample Games ({games.length})
                </h2>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopyPgns}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/15 text-[11px] text-[#efe9de] cursor-pointer"
                  >
                    {copied ? <Check className="w-3 h-3 text-[#84B37E]" /> : <Copy className="w-3 h-3" />}
                    {copied ? 'Copied' : 'Copy PGN'}
                  </button>
                  <button
                    type="button"
                    data-testid="study-download-pgn"
                    onClick={handleDownloadPgns}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#C99A49] hover:bg-[#d7aa5c] text-[11px] font-semibold text-[#161512] cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    Save All PGNs
                  </button>
                </div>
              </div>

              <div className="divide-y divide-[#efe9de]/8 max-h-60 overflow-y-auto">
                {games.map((g) => {
                  const isSel = selectedGame?.id === g.id;
                  return (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => {
                        setSelectedGameId(g.id);
                        setReviewMoveIdx(g.moves.length);
                      }}
                      className={`w-full text-left px-2.5 py-2 rounded transition-colors flex items-center justify-between gap-2 text-xs cursor-pointer ${
                        isSel ? 'bg-[#2A2721] text-[#efe9de]' : 'hover:bg-[#23201B] text-[#efe9de]/80'
                      }`}
                    >
                      <span className="truncate">
                        {g.whiteName} vs {g.blackName}
                      </span>
                      <span className="font-mono tabular-nums text-[#C99A49] shrink-0">
                        {g.result} · {Math.ceil(g.moves.length / 2)}m
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}
        </div>

        {/* Right Column: Setup, Practice Launch, SF vs Selected Bots */}
        <div className="lg:col-span-7 space-y-5">
          {/* 01. Input Box */}
          <section className="p-5 rounded-lg bg-[#1D1B17] border border-[#efe9de]/10 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#efe9de]">
                {entryMode === 'pgn' ? '01. Opening Line PGN' : '01. Position FEN'}
              </h2>
              <div className="flex flex-wrap items-center gap-1.5">
                {(entryMode === 'pgn' ? SAMPLE_PGN_PRESETS : SAMPLE_FEN_PRESETS).map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() =>
                      entryMode === 'pgn'
                        ? setPgnInput((preset as typeof SAMPLE_PGN_PRESETS[number]).pgn)
                        : setFenInput((preset as typeof SAMPLE_FEN_PRESETS[number]).fen)
                    }
                    className="px-2.5 py-1 rounded bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/10 text-[11px] text-[#efe9de]/80 cursor-pointer"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {entryMode === 'pgn' ? (
              <>
                <textarea
                  id="study-pgn-input"
                  rows={3}
                  value={pgnInput}
                  onChange={(e) => setPgnInput(e.target.value)}
                  placeholder="1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6"
                  className="w-full px-3 py-2 rounded bg-[#161512] border border-[#efe9de]/15 text-xs font-mono text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                />
                {parsedPgn.valid ? (
                  <p className="text-xs text-[#84B37E] font-mono tabular-nums">
                    Valid PGN ({parsedPgn.moves.length} plies · last move{' '}
                    {parsedPgn.lastMoveSide === 'w' ? 'White' : 'Black'} ·{' '}
                    {parsedPgn.nextTurn === 'w' ? 'White' : 'Black'} to move next)
                  </p>
                ) : (
                  <p className="text-xs text-[#D9786C]">{parsedPgn.error}</p>
                )}
              </>
            ) : (
              <>
                <input
                  id="study-fen-input"
                  type="text"
                  value={fenInput}
                  onChange={(e) => setFenInput(e.target.value)}
                  placeholder="Paste full FEN string..."
                  className="w-full px-3 py-2 rounded bg-[#161512] border border-[#efe9de]/15 text-xs font-mono text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                />
                {parsedFen.valid ? (
                  <p className="text-xs text-[#84B37E] font-mono">
                    Valid FEN · Mover is {parsedFen.turn === 'w' ? 'White' : 'Black'}
                  </p>
                ) : (
                  <p className="text-xs text-[#D9786C]">{parsedFen.error}</p>
                )}
              </>
            )}
          </section>

          {/* 02. Practice Against a Bot */}
          <section className="p-5 rounded-lg bg-[#1D1B17] border border-[#efe9de]/10 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-[#efe9de]">
                02. Practice This {entryMode === 'pgn' ? 'Opening' : 'Position'} vs Bot
              </h2>
              <p className="text-xs text-[#efe9de]/60 mt-0.5">
                {entryMode === 'pgn'
                  ? 'Bot follows the entered PGN line for its side so you can practice the variation, or jump straight to the end position.'
                  : 'Mover in the FEN is You; the selected bot takes the opposite side.'}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
              <div className={entryMode === 'pgn' ? 'sm:col-span-5' : 'sm:col-span-8'}>
                <label className="block text-[11px] text-[#efe9de]/60 mb-1">
                  Opponent Bot
                </label>
                <select
                  value={practiceBotId}
                  onChange={(e) => setPracticeBotId(e.target.value)}
                  className="w-full px-3 py-2 rounded bg-[#161512] border border-[#efe9de]/15 text-xs text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                >
                  {bots.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({Math.round(b.rating)})
                    </option>
                  ))}
                </select>
              </div>

              {entryMode === 'pgn' ? (
                <>
                  <div className="sm:col-span-4">
                    <label className="block text-[11px] text-[#efe9de]/60 mb-1">
                      Opening Mode
                    </label>
                    <select
                      value={pgnPracticeMode}
                      onChange={(e) =>
                        setPgnPracticeMode(e.target.value as 'pgn-follow' | 'pgn-end')
                      }
                      className="w-full px-3 py-2 rounded bg-[#161512] border border-[#efe9de]/15 text-xs text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                    >
                      <option value="pgn-follow">Follow PGN from Move 1</option>
                      <option value="pgn-end">Start at PGN End</option>
                    </select>
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-[11px] text-[#efe9de]/60 mb-1">
                      You Play
                    </label>
                    <div className="grid grid-cols-2 gap-1 p-1 rounded bg-[#161512] border border-[#efe9de]/15">
                      {(['w', 'b'] as const).map((c) => {
                        const effective =
                          pgnPracticeMode === 'pgn-end' ? parsedPgn.nextTurn : pgnHumanColor;
                        return (
                          <button
                            key={c}
                            type="button"
                            disabled={pgnPracticeMode === 'pgn-end'}
                            onClick={() => setPgnHumanColor(c)}
                            className={`py-1 text-xs rounded cursor-pointer disabled:opacity-60 ${
                              effective === c
                                ? 'bg-[#C99A49] text-[#161512] font-semibold'
                                : 'text-[#efe9de]/70'
                            }`}
                          >
                            {c === 'w' ? 'W' : 'B'}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              ) : (
                <div className="sm:col-span-4 text-xs font-mono text-[#efe9de]/75 py-2">
                  You: {parsedFen.turn === 'w' ? 'White (Mover)' : 'Black (Mover)'}
                </div>
              )}
            </div>

            <button
              type="button"
              data-testid="study-launch-practice"
              disabled={!activeSetupValid}
              onClick={handlePracticeClick}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#C99A49] hover:bg-[#d7aa5c] disabled:opacity-40 text-xs font-semibold text-[#161512] cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              Practice on Match Board
            </button>
          </section>

          {/* 03. Stockfish 19 vs Selected Bots (Sample Games) */}
          <section className="p-5 rounded-lg bg-[#1D1B17] border border-[#efe9de]/10 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#efe9de]">
                  03. Stockfish 19 vs Selected Bots (Sample Games)
                </h2>
                <p className="text-xs text-[#efe9de]/60 mt-0.5">
                  SF19 plays <span className="text-[#C99A49] font-medium">{activeSfSide === 'w' ? 'White' : 'Black'}</span> against each selected bot playing <span className="text-[#efe9de] font-medium">{activeBotsSide === 'w' ? 'White' : 'Black'}</span> ({selectedBotIds.length} game{selectedBotIds.length === 1 ? '' : 's'}).
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <div className="flex items-center gap-1 p-1 rounded bg-[#161512] border border-[#efe9de]/15 text-[11px]">
                  <span className="px-1.5 text-[#efe9de]/55">SF:</span>
                  {(['w', 'b'] as const).map((c) => (
                    <button
                      key={c}
                      type="button"
                      disabled={running}
                      onClick={() => setSfSideOverride(c)}
                      className={`px-2 py-0.5 rounded cursor-pointer ${
                        activeSfSide === c
                          ? 'bg-[#C99A49] text-[#161512] font-semibold'
                          : 'text-[#efe9de]/70 hover:text-[#efe9de]'
                      }`}
                    >
                      {c === 'w' ? 'White' : 'Black'}
                    </button>
                  ))}
                </div>

                <select
                  aria-label="Stockfish sample depth"
                  value={sfDepth}
                  disabled={running}
                  onChange={(e) => setSfDepth(Number(e.target.value))}
                  className="px-2 py-1 rounded bg-[#161512] border border-[#efe9de]/15 text-xs font-mono tabular-nums text-[#efe9de]"
                >
                  <option value={8}>SF D8</option>
                  <option value={10}>SF D10</option>
                  <option value={12}>SF D12</option>
                  <option value={14}>SF D14</option>
                </select>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#efe9de]/65">
                  Select Bots ({selectedBotIds.length} selected)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => setSelectedBotIds(bots.map((b) => b.id))}
                    className="text-[11px] text-[#C99A49] hover:underline cursor-pointer"
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => setSelectedBotIds([])}
                    className="text-[11px] text-[#efe9de]/55 hover:underline cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-44 overflow-y-auto pr-1">
                {bots.map((bot) => {
                  const checked = selectedBotIds.includes(bot.id);
                  return (
                    <label
                      key={bot.id}
                      className={`flex items-center justify-between gap-2 px-3 py-2 rounded border text-xs cursor-pointer ${
                        checked
                          ? 'bg-[#26231D] border-[#C99A49]/40 text-[#efe9de]'
                          : 'bg-[#161512] border-[#efe9de]/10 text-[#efe9de]/70'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={running}
                          onChange={() => toggleBotId(bot.id)}
                          className="accent-[#C99A49]"
                        />
                        <span className="truncate">{bot.name}</span>
                      </span>
                      <span className="font-mono tabular-nums text-[11px] text-[#efe9de]/55 shrink-0">
                        {Math.round(bot.rating)}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              {running ? (
                <button
                  type="button"
                  onClick={handleStop}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#D14949] text-white text-xs font-semibold cursor-pointer"
                >
                  <StopIcon className="w-3.5 h-3.5 fill-current" />
                  Stop Match Series
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="study-run-sf-vs-bots"
                  disabled={!activeSetupValid || selectedBotIds.length === 0}
                  onClick={handleRunSfVsBots}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#2E2A23] hover:bg-[#3A352C] disabled:opacity-40 border border-[#C99A49]/40 text-xs font-semibold text-[#C99A49] cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  Run SF19 vs {selectedBotIds.length} Selected Bot{selectedBotIds.length === 1 ? '' : 's'}
                </button>
              )}

              {progressLabel && (
                <span className="text-xs font-mono tabular-nums text-[#efe9de]/70">
                  {progressLabel}
                </span>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
