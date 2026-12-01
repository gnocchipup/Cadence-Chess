import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Copy,
  Download,
  Play,
  Square as StopIcon,
} from 'lucide-react';
import type { AutomatedGameRecord, BotPersonality } from '../types/chess';
import { TIME_CONTROL_PRESETS } from '../engine/timeControl';
import { Stockfish19LiteEngine } from '../engine/stockfishWorker';
import { playAutomatedGame, STANDARD_START_FEN } from '../engine/automatedMatch';
import {
  computeGauntletPerformance,
  computeTournamentStandings,
  generateGauntletPairings,
  generateRoundRobinPairings,
  type RoundRobinPairing,
} from '../engine/elo';
import { ChessBoard } from './ChessBoard';

interface TournamentArenaProps {
  bots: BotPersonality[];
  onCommitRatings: (
    updates: { id: string; rating: number; gamesPlayed: number }[]
  ) => Promise<void>;
}

export function TournamentArena({
  bots,
  onCommitRatings,
}: TournamentArenaProps) {
  const [tournamentMode, setTournamentMode] = useState<'rr' | 'gauntlet'>('rr');
  const [participantIds, setParticipantIds] = useState<string[]>(() =>
    bots.slice(0, Math.min(4, bots.length)).map((b) => b.id)
  );
  const [heroBotId, setHeroBotId] = useState<string>(() => {
    const custom = bots.find((b) => !b.isSeed);
    return custom?.id ?? bots[0]?.id ?? '';
  });
  const [gauntletOpponentIds, setGauntletOpponentIds] = useState<string[]>(() => {
    const custom = bots.find((b) => !b.isSeed);
    const defaultHero = custom?.id ?? bots[0]?.id ?? '';
    return bots.filter((b) => b.id !== defaultHero).map((b) => b.id);
  });

  const [cycles, setCycles] = useState<1 | 2>(2);
  const [tcId, setTcId] = useState<string>(TIME_CONTROL_PRESETS[2].id); // Rapid 15+10
  const [fastCapDepth, setFastCapDepth] = useState<number>(0); // 0 = exact bot depth, 6 = fast cap

  const [running, setRunning] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [ratingsSavedMsg, setRatingsSavedMsg] = useState('');
  const [liveFen, setLiveFen] = useState<string | null>(null);
  const [games, setGames] = useState<AutomatedGameRecord[]>([]);
  const [initialRatingsSnapshot, setInitialRatingsSnapshot] = useState<
    Record<string, { rating: number; gamesPlayed: number }>
  >({});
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

  // Keep hero & roster IDs valid if bots list changes
  useEffect(() => {
    if (bots.length === 0) return;
    if (!bots.some((b) => b.id === heroBotId)) {
      const nextHero = bots.find((b) => !b.isSeed)?.id ?? bots[0].id;
      setHeroBotId(nextHero);
      setGauntletOpponentIds(bots.filter((b) => b.id !== nextHero).map((b) => b.id));
    }
  }, [bots, heroBotId]);

  const heroBot = useMemo(
    () => bots.find((b) => b.id === heroBotId) ?? bots[0] ?? null,
    [bots, heroBotId]
  );

  const participants = useMemo(() => {
    if (tournamentMode === 'rr') {
      return bots.filter((b) => participantIds.includes(b.id));
    }
    const opps = bots.filter((b) => b.id !== heroBotId && gauntletOpponentIds.includes(b.id));
    return heroBot ? [heroBot, ...opps] : opps;
  }, [bots, gauntletOpponentIds, heroBot, heroBotId, participantIds, tournamentMode]);

  const plannedPairings: RoundRobinPairing[] = useMemo(() => {
    if (tournamentMode === 'rr') {
      return generateRoundRobinPairings(participantIds, cycles);
    }
    return generateGauntletPairings(heroBotId, gauntletOpponentIds, cycles);
  }, [cycles, gauntletOpponentIds, heroBotId, participantIds, tournamentMode]);

  const standings = useMemo(
    () => computeTournamentStandings(participants, games, initialRatingsSnapshot),
    [games, initialRatingsSnapshot, participants]
  );

  const gauntletHeroPerf = useMemo(() => {
    if (tournamentMode !== 'gauntlet' || !heroBot || games.length === 0) return null;
    const preRatings: Record<string, number> = {};
    for (const b of participants) {
      preRatings[b.id] = initialRatingsSnapshot[b.id]?.rating ?? b.rating;
    }
    return computeGauntletPerformance(heroBot.id, games, preRatings);
  }, [games, heroBot, initialRatingsSnapshot, participants, tournamentMode]);

  const selectedGame = useMemo(
    () => games.find((g) => g.id === selectedGameId) ?? games[games.length - 1] ?? null,
    [games, selectedGameId]
  );

  const displayedBoardFen = useMemo(() => {
    if (running && liveFen) return liveFen;
    if (selectedGame && reviewMoveIdx !== null) {
      if (reviewMoveIdx <= 0) return selectedGame.initialFen;
      return selectedGame.moves[reviewMoveIdx - 1]?.fen ?? selectedGame.initialFen;
    }
    if (selectedGame && selectedGame.moves.length > 0) {
      return selectedGame.moves[selectedGame.moves.length - 1].fen;
    }
    return STANDARD_START_FEN;
  }, [liveFen, reviewMoveIdx, running, selectedGame]);

  const handleToggleBot = (id: string) => {
    if (tournamentMode === 'rr') {
      setParticipantIds((prev) =>
        prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
      );
    } else {
      setGauntletOpponentIds((prev) =>
        prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
      );
    }
  };

  const switchMode = (nextMode: 'rr' | 'gauntlet') => {
    if (running || nextMode === tournamentMode) return;
    setTournamentMode(nextMode);
    setGames([]);
    setSelectedGameId(null);
    setReviewMoveIdx(null);
    setRatingsSavedMsg('');
    setStatusMsg('');
  };

  const handleStartTournament = async () => {
    if (participants.length < 2 || running) return;
    stopFlagRef.current = false;
    setRunning(true);
    setGames([]);
    setSelectedGameId(null);
    setReviewMoveIdx(null);
    setRatingsSavedMsg('');

    const snapshot: Record<string, { rating: number; gamesPlayed: number }> = {};
    for (const b of participants) {
      snapshot[b.id] = { rating: b.rating, gamesPlayed: b.gamesPlayed };
    }
    setInitialRatingsSnapshot(snapshot);

    if (!sfEngineRef.current) {
      sfEngineRef.current = new Stockfish19LiteEngine();
    }
    const sf = sfEngineRef.current;
    const tc = TIME_CONTROL_PRESETS.find((t) => t.id === tcId) ?? TIME_CONTROL_PRESETS[2];
    const botById = new Map(participants.map((b) => [b.id, b]));
    const completed: AutomatedGameRecord[] = [];

    for (let i = 0; i < plannedPairings.length; i++) {
      if (stopFlagRef.current) break;
      const p = plannedPairings[i];
      const whiteBot = botById.get(p.whiteId);
      const blackBot = botById.get(p.blackId);
      if (!whiteBot || !blackBot) continue;

      setStatusMsg(
        `Game ${i + 1}/${plannedPairings.length} (Round ${p.round}): ${whiteBot.name} vs ${blackBot.name}`
      );

      const game = await playAutomatedGame({
        id: `${tournamentMode}-${Date.now()}-${i}`,
        event:
          tournamentMode === 'gauntlet'
            ? 'Cadence Chess Hero Gauntlet'
            : 'Cadence Chess Round Robin',
        roundLabel: `${p.round}.${p.board}`,
        white: { kind: 'bot', bot: whiteBot },
        black: { kind: 'bot', bot: blackBot },
        sfEngine: sf,
        initialFen: STANDARD_START_FEN,
        timeControl: tc,
        maxPlies: 200,
        fastCapSfDepth: fastCapDepth > 0 ? fastCapDepth : undefined,
        shouldStop: () => stopFlagRef.current,
        onProgress: (fen) => setLiveFen(fen),
      });

      if (!game) break;
      completed.push(game);
      setGames([...completed]);
      setSelectedGameId(game.id);
      setReviewMoveIdx(game.moves.length);
    }

    setLiveFen(null);
    setRunning(false);

    if (completed.length > 0 && !stopFlagRef.current) {
      const finalStandings = computeTournamentStandings(participants, completed, snapshot);
      const updates = finalStandings.map((row) => ({
        id: row.botId,
        rating: row.ratingAfter,
        gamesPlayed: (snapshot[row.botId]?.gamesPlayed ?? 0) + row.played,
      }));
      await onCommitRatings(updates);
      setRatingsSavedMsg(
        tournamentMode === 'gauntlet'
          ? 'Gauntlet complete — Hero & all opponent Elo ratings saved to SQLite.'
          : 'Tournament complete — updated bot ratings saved to SQLite.'
      );
      setStatusMsg(`Completed all ${completed.length} ${tournamentMode === 'gauntlet' ? 'gauntlet' : 'tournament'} games.`);
    } else if (stopFlagRef.current) {
      setStatusMsg(`Stopped after ${completed.length} game(s); ratings unchanged.`);
    }
  };

  const handleStop = () => {
    stopFlagRef.current = true;
    sfEngineRef.current?.stop();
  };

  const tournamentPgn = useMemo(
    () => games.map((g) => g.pgn).join('\n'),
    [games]
  );

  const handleDownloadPgn = () => {
    if (!tournamentPgn) return;
    const blob = new Blob([tournamentPgn], { type: 'application/x-chess-pgn;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const prefix = tournamentMode === 'gauntlet' ? 'cadence-gauntlet' : 'cadence-round-robin';
    a.download = `${prefix}-${new Date().toISOString().slice(0, 10)}.pgn`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleCopyPgn = () => {
    if (!tournamentPgn) return;
    navigator.clipboard?.writeText(tournamentPgn).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[#efe9de]/10 pb-4">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#efe9de]">
            {tournamentMode === 'gauntlet'
              ? 'Hero Gauntlet Calibration'
              : 'Round Robin Tournament'}
          </h1>
          <p className="text-xs text-[#efe9de]/65 mt-1">
            {tournamentMode === 'gauntlet'
              ? 'Test one hero bot directly against a chosen gauntlet lineup; Hero and all opponent Elo ratings update automatically in SQLite when finished.'
              : 'Match your personalities head-to-head to calibrate Elo ratings in SQLite and export the complete tournament PGN.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="flex items-center gap-1 p-1 rounded-md bg-[#1D1B17] border border-[#efe9de]/10">
            <button
              type="button"
              data-testid="tournament-mode-rr"
              disabled={running}
              onClick={() => switchMode('rr')}
              className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer ${
                tournamentMode === 'rr'
                  ? 'bg-[#C99A49] text-[#161512] font-semibold'
                  : 'text-[#efe9de]/70 hover:text-[#efe9de]'
              }`}
            >
              Round Robin
            </button>
            <button
              type="button"
              data-testid="tournament-mode-gauntlet"
              disabled={running}
              onClick={() => switchMode('gauntlet')}
              className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer ${
                tournamentMode === 'gauntlet'
                  ? 'bg-[#C99A49] text-[#161512] font-semibold'
                  : 'text-[#efe9de]/70 hover:text-[#efe9de]'
              }`}
            >
              Hero Gauntlet
            </button>
          </div>

          {games.length > 0 && (
            <>
              <button
                type="button"
                onClick={handleCopyPgn}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/15 text-xs text-[#efe9de] cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-[#84B37E]" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied' : 'Copy PGN'}
              </button>
              <button
                type="button"
                data-testid="tournament-download-pgn"
                onClick={handleDownloadPgn}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#2A2721] hover:bg-[#353129] border border-[#C99A49]/40 text-xs font-medium text-[#C99A49] cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Save Tournament PGN
              </button>
            </>
          )}
        </div>
      </div>

      {ratingsSavedMsg && (
        <div
          data-testid="tournament-ratings-saved"
          className="px-4 py-2.5 rounded-md bg-[#1F291E] border border-[#84B37E]/35 text-xs text-[#BCE3B7]"
        >
          {ratingsSavedMsg}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Setup + Live Board */}
        <div className="lg:col-span-5 space-y-5">
          <section className="p-5 rounded-lg bg-[#1D1B17] border border-[#efe9de]/10 space-y-4">
            {tournamentMode === 'gauntlet' && (
              <div className="space-y-1.5">
                <label
                  htmlFor="gauntlet-hero-select"
                  className="block text-[11px] font-medium text-[#C99A49]"
                >
                  Hero Bot (Being Rated)
                </label>
                <select
                  id="gauntlet-hero-select"
                  value={heroBotId}
                  disabled={running}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setHeroBotId(nextId);
                    setGauntletOpponentIds((prev) => prev.filter((x) => x !== nextId));
                  }}
                  className="w-full px-3 py-2 rounded bg-[#161512] border border-[#C99A49]/40 text-xs font-medium text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                >
                  {bots.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({Math.round(b.rating)} Elo · D{b.sliders.sfDepth})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#efe9de]">
                {tournamentMode === 'gauntlet'
                  ? `01. Gauntlet Opponents (${Math.max(0, participants.length - (heroBot ? 1 : 0))} selected)`
                  : `01. Tournament Roster (${participants.length} bots)`}
              </h2>
              <div className="flex items-center gap-2 text-[11px]">
                <button
                  type="button"
                  disabled={running}
                  onClick={() =>
                    tournamentMode === 'rr'
                      ? setParticipantIds(bots.map((b) => b.id))
                      : setGauntletOpponentIds(
                          bots.filter((b) => b.id !== heroBotId).map((b) => b.id)
                        )
                  }
                  className="text-[#C99A49] hover:underline cursor-pointer"
                >
                  Select All
                </button>
                <button
                  type="button"
                  disabled={running}
                  onClick={() =>
                    tournamentMode === 'rr'
                      ? setParticipantIds([])
                      : setGauntletOpponentIds([])
                  }
                  className="text-[#efe9de]/55 hover:underline cursor-pointer"
                >
                  Clear
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-1.5 max-h-52 overflow-y-auto pr-1">
              {bots
                .filter((b) => (tournamentMode === 'gauntlet' ? b.id !== heroBotId : true))
                .map((bot) => {
                  const checked =
                    tournamentMode === 'rr'
                      ? participantIds.includes(bot.id)
                      : gauntletOpponentIds.includes(bot.id);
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
                          onChange={() => handleToggleBot(bot.id)}
                          className="accent-[#C99A49]"
                        />
                        <span className="truncate">{bot.name}</span>
                      </span>
                      <span className="font-mono tabular-nums text-[11px] text-[#efe9de]/60 shrink-0">
                        {Math.round(bot.rating)} Elo · D{bot.sliders.sfDepth}
                      </span>
                    </label>
                  );
                })}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="block text-[11px] text-[#efe9de]/60 mb-1">Format</label>
                <select
                  value={cycles}
                  disabled={running}
                  onChange={(e) => setCycles(Number(e.target.value) as 1 | 2)}
                  className="w-full px-2.5 py-1.5 rounded bg-[#161512] border border-[#efe9de]/15 text-xs text-[#efe9de]"
                >
                  {tournamentMode === 'gauntlet' ? (
                    <>
                      <option value={1}>1 Game / Opp</option>
                      <option value={2}>2 Games / Opp (W+B)</option>
                    </>
                  ) : (
                    <>
                      <option value={1}>Single RR (1x)</option>
                      <option value={2}>Double RR (2x)</option>
                    </>
                  )}
                </select>
              </div>

              <div>
                <label className="block text-[11px] text-[#efe9de]/60 mb-1">Clock</label>
                <select
                  value={tcId}
                  disabled={running}
                  onChange={(e) => setTcId(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded bg-[#161512] border border-[#efe9de]/15 text-xs text-[#efe9de]"
                >
                  {TIME_CONTROL_PRESETS.map((tc) => (
                    <option key={tc.id} value={tc.id}>
                      {tc.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] text-[#efe9de]/60 mb-1">Depth Mode</label>
                <select
                  value={fastCapDepth}
                  disabled={running}
                  onChange={(e) => setFastCapDepth(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 rounded bg-[#161512] border border-[#efe9de]/15 text-xs text-[#efe9de]"
                >
                  <option value={0}>Exact Bot Depth</option>
                  <option value={6}>Fast Cap (D6)</option>
                  <option value={4}>Blitz Cap (D4)</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {running ? (
                <button
                  type="button"
                  onClick={handleStop}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#D14949] text-white text-xs font-semibold cursor-pointer"
                >
                  <StopIcon className="w-3.5 h-3.5 fill-current" />
                  Stop {tournamentMode === 'gauntlet' ? 'Gauntlet' : 'Tournament'}
                </button>
              ) : (
                <button
                  type="button"
                  data-testid={tournamentMode === 'gauntlet' ? 'start-gauntlet' : 'start-round-robin'}
                  disabled={plannedPairings.length === 0}
                  onClick={handleStartTournament}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#C99A49] hover:bg-[#d7aa5c] disabled:opacity-40 text-xs font-semibold text-[#161512] cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  {tournamentMode === 'gauntlet'
                    ? `Run Gauntlet (${plannedPairings.length} Games)`
                    : `Start Round Robin (${plannedPairings.length} Games)`}
                </button>
              )}

              {statusMsg && (
                <span className="text-[11px] font-mono tabular-nums text-[#efe9de]/70">
                  {statusMsg}
                </span>
              )}
            </div>
          </section>

          {/* Board Preview / Game Stepper */}
          <div className="max-w-[420px] mx-auto space-y-2.5">
            <ChessBoard
              fen={displayedBoardFen}
              orientation="w"
              interactive={false}
              onMove={() => {}}
            />
            {selectedGame && !running && (
              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded bg-[#1D1B17] border border-[#efe9de]/10 text-xs">
                <span className="truncate text-[#efe9de]/80">
                  R{selectedGame.roundLabel}: {selectedGame.whiteName} vs {selectedGame.blackName}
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
        </div>

        {/* Right: Standings + Pairings / Results */}
        <div className="lg:col-span-7 space-y-5">
          {/* 02. Standings Table */}
          <section className="p-5 rounded-lg bg-[#1D1B17] border border-[#efe9de]/10 space-y-3">
            <h2 className="text-sm font-semibold text-[#efe9de]">
              {tournamentMode === 'gauntlet'
                ? '02. Gauntlet Calibration & Live Elo'
                : '02. Standings & Live Elo Calibration'}
            </h2>

            {gauntletHeroPerf && heroBot && (
              <div
                data-testid="gauntlet-hero-summary"
                className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pb-1"
              >
                <div className="p-2.5 rounded bg-[#161512] border border-[#C99A49]/35">
                  <div className="text-[10px] text-[#efe9de]/55">Hero Score</div>
                  <div className="font-mono tabular-nums text-base font-semibold text-[#C99A49]">
                    {gauntletHeroPerf.points.toFixed(1)}/{gauntletHeroPerf.played}
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[#161512] border border-[#efe9de]/10">
                  <div className="text-[10px] text-[#efe9de]/55">Avg Opp Elo</div>
                  <div className="font-mono tabular-nums text-base font-semibold text-[#efe9de]">
                    {gauntletHeroPerf.avgOpponentRating}
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[#161512] border border-[#efe9de]/10">
                  <div className="text-[10px] text-[#efe9de]/55">Gauntlet Perf Elo</div>
                  <div className="font-mono tabular-nums text-base font-semibold text-[#84B37E]">
                    {gauntletHeroPerf.performanceRating}
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[#161512] border border-[#efe9de]/10">
                  <div className="text-[10px] text-[#efe9de]/55">Updated Elo</div>
                  <div
                    data-testid="gauntlet-sqlite-elo"
                    className="font-mono tabular-nums text-base font-semibold text-[#efe9de]"
                  >
                    {Math.round(heroBot.rating)}
                  </div>
                </div>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#efe9de]/10 text-[11px] text-[#efe9de]/60">
                  <tr>
                    <th className="py-2 pr-2 font-medium">#</th>
                    <th className="py-2 px-2 font-medium">Bot</th>
                    <th className="py-2 px-2 font-medium text-right">Rating</th>
                    <th className="py-2 px-2 font-medium text-right">Δ</th>
                    <th className="py-2 px-2 font-medium text-right">P</th>
                    <th className="py-2 px-2 font-medium text-right">W-D-L</th>
                    <th className="py-2 px-2 font-medium text-right">Pts</th>
                    <th className="py-2 pl-2 font-medium text-right">SB</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#efe9de]/6 font-mono tabular-nums">
                  {standings.map((row, idx) => {
                    const isHeroRow = tournamentMode === 'gauntlet' && row.botId === heroBotId;
                    return (
                    <tr key={row.botId} className={isHeroRow ? 'bg-[#252119]' : 'hover:bg-[#23201B]'}>
                      <td className="py-2 pr-2 text-[#efe9de]/55">{idx + 1}</td>
                      <td className="py-2 px-2 font-sans font-medium text-[#efe9de]">
                        {row.botName}
                        {isHeroRow && (
                          <span className="ml-1.5 text-[10px] font-semibold text-[#C99A49]">
                            (Hero)
                          </span>
                        )}
                      </td>
                      <td className="py-2 px-2 text-right font-semibold text-[#C99A49]">
                        {row.ratingAfter}
                      </td>
                      <td
                        className={`py-2 px-2 text-right ${
                          row.ratingDelta > 0
                            ? 'text-[#84B37E]'
                            : row.ratingDelta < 0
                              ? 'text-[#D9786C]'
                              : 'text-[#efe9de]/50'
                        }`}
                      >
                        {row.ratingDelta > 0 ? `+${row.ratingDelta}` : row.ratingDelta}
                      </td>
                      <td className="py-2 px-2 text-right text-[#efe9de]/75">{row.played}</td>
                      <td className="py-2 px-2 text-right text-[#efe9de]/70">
                        {row.wins}-{row.draws}-{row.losses}
                      </td>
                      <td className="py-2 px-2 text-right font-semibold text-[#efe9de]">
                        {row.points.toFixed(1)}
                      </td>
                      <td className="py-2 pl-2 text-right text-[#efe9de]/60">
                        {row.sonnebornBerger.toFixed(2)}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* 03. Completed Games & Pairings */}
          <section className="p-5 rounded-lg bg-[#1D1B17] border border-[#efe9de]/10 space-y-3">
            <h2 className="text-sm font-semibold text-[#efe9de]">
              03. Pairings &amp; Results ({games.length}/{plannedPairings.length})
            </h2>

            <div className="max-h-72 overflow-y-auto divide-y divide-[#efe9de]/6">
              {plannedPairings.map((p, idx) => {
                const done = games[idx];
                const whiteName =
                  done?.whiteName ?? bots.find((b) => b.id === p.whiteId)?.name ?? p.whiteId;
                const blackName =
                  done?.blackName ?? bots.find((b) => b.id === p.blackId)?.name ?? p.blackId;
                const isSelected = done && selectedGame?.id === done.id;

                return (
                  <button
                    key={`${p.round}-${p.board}`}
                    type="button"
                    disabled={!done}
                    onClick={() => {
                      if (!done) return;
                      setSelectedGameId(done.id);
                      setReviewMoveIdx(done.moves.length);
                    }}
                    className={`w-full text-left px-3 py-2 text-xs flex items-center justify-between gap-2 rounded transition-colors ${
                      done ? 'cursor-pointer' : 'cursor-default opacity-55'
                    } ${isSelected ? 'bg-[#2A2721]' : done ? 'hover:bg-[#23201B]' : ''}`}
                  >
                    <span className="truncate text-[#efe9de]/85">
                      <span className="font-mono tabular-nums text-[#efe9de]/45 mr-2">
                        R{p.round}.{p.board}
                      </span>
                      {whiteName} <span className="text-[#efe9de]/45">vs</span> {blackName}
                    </span>
                    <span className="font-mono tabular-nums shrink-0 text-[#C99A49]">
                      {done ? `${done.result} · ${done.termination}` : 'Pending'}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
