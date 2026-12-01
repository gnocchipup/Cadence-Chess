import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Download,
  FlaskConical,
  FolderOpen,
  Play,
  Save,
  Sparkles,
  Square as StopIcon,
  Upload,
} from 'lucide-react';
import { Chess } from 'chess.js';
import type {
  BinpropCategory,
  BookRecord,
  BotPersonality,
  BotSliders,
  MotifProfile,
} from '../types/chess';
import {
  BINPROP_CATEGORIES,
  BINPROP_CATEGORY_MAP,
  BINPROP_KEYS,
  BINPROP_LABELS,
  createNeutralMotifProfile,
  trainMotifProfileFromPgn,
} from '../engine/binprop';
import { extractUniquePlayersFromPgn, parseMultiGamePgn } from '../engine/pgnUtils';
import {
  buildPolyglotBookFromPgn,
  lookupPolyglotMoves,
  pickWeightedPolyglotMove,
} from '../engine/polyglot';
import { harvestLichessPgn, SAMPLE_PGN_DATASET } from '../engine/lichessHarvester';
import { Stockfish19LiteEngine } from '../engine/stockfishWorker';
import {
  evaluateTesterBatch,
  sampleTargetPositionsFromPgn,
  type SampledTestPosition,
} from '../engine/botTester';
import {
  estimateSlidersFromSfProbe,
  type SfProbeSummary,
} from '../engine/sfProbe';
import {
  evaluateMaterialFilter,
  type MaterialFilterResult,
} from '../engine/materialEngine';
import {
  chooseLocalSqliteAutoSaveFile,
  createBookRecordFromBytes,
  DEFAULT_BOT_RATING,
  DEFAULT_BOT_SLIDERS,
  getBookBytes,
  getLocalSqliteSyncState,
  isDirectoryPickerSupported,
  pickBinFolder,
  reconnectLocalSqliteAutoSave,
  saveBook,
  subscribeLocalSqliteSync,
  type LocalSqliteSyncState,
} from '../storage/botDatabase';
import { BotSlidersPanel } from './BotSlidersPanel';

interface BotBuilderProps {
  initialBot?: BotPersonality | null;
  existingBots?: BotPersonality[];
  books: Omit<BookRecord, 'data'>[];
  onSaveBot: (bot: BotPersonality) => Promise<void>;
  onBooksChanged: () => Promise<void>;
  onPlayBot: (botId: string) => void;
}

export function BotBuilder({
  initialBot,
  existingBots = [],
  books,
  onSaveBot,
  onBooksChanged,
  onPlayBot,
}: BotBuilderProps) {
  const pgnFileRef = useRef<HTMLInputElement | null>(null);
  const binFileRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [editingBotRecord, setEditingBotRecord] = useState<BotPersonality | null>(
    initialBot ?? null
  );
  const [pendingConflictBot, setPendingConflictBot] = useState<BotPersonality | null>(null);
  const [sqliteSync, setSqliteSync] = useState<LocalSqliteSyncState>(() =>
    getLocalSqliteSyncState()
  );

  useEffect(() => subscribeLocalSqliteSync(setSqliteSync), []);

  const [botName, setBotName] = useState(
    initialBot ? initialBot.name : 'Custom Human Bot'
  );
  const [description, setDescription] = useState(
    initialBot
      ? initialBot.description
      : 'Built from PGN binprop motif profiling and human time expenditure.'
  );
  const [pgnText, setPgnText] = useState('');
  const [lichessUser, setLichessUser] = useState('');
  const [lichessMaxGames, setLichessMaxGames] = useState(100);
  const [lichessPerf, setLichessPerf] = useState('all');
  const [isHarvesting, setIsHarvesting] = useState(false);

  const [targetPlayer, setTargetPlayer] = useState(initialBot?.sourcePlayer ?? '');
  const [positionsToStudy, setPositionsToStudy] = useState(150);
  const [positionsStudied, setPositionsStudied] = useState(initialBot?.positionsStudied ?? 0);
  const [motifProfile, setMotifProfile] = useState<MotifProfile>(
    initialBot?.motifProfile ?? createNeutralMotifProfile()
  );

  const [selectedBookId, setSelectedBookId] = useState<string | null>(
    initialBot?.bookId ?? null
  );
  const [selectedBookName, setSelectedBookName] = useState<string | null>(
    initialBot?.bookName ?? null
  );

  const [sliders, setSliders] = useState<BotSliders>(
    initialBot?.sliders
      ? { ...DEFAULT_BOT_SLIDERS, ...initialBot.sliders }
      : { ...DEFAULT_BOT_SLIDERS }
  );

  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [savedBotId, setSavedBotId] = useState<string | null>(
    initialBot?.id ?? null
  );
  const [motifFilter, setMotifFilter] = useState<'top' | 'all' | BinpropCategory>('top');

  // Optional Stockfish 19 Probe during Binprop analysis
  const probeEngineRef = useRef<Stockfish19LiteEngine | null>(null);
  const probeCancelRef = useRef<boolean>(false);
  const [enableSfProbe, setEnableSfProbe] = useState(false);
  const [sfProbeSampleCount, setSfProbeSampleCount] = useState(24);
  const [sfProbeDepth, setSfProbeDepth] = useState(8);
  const [sfProbeRunning, setSfProbeRunning] = useState(false);
  const [sfProbeProgress, setSfProbeProgress] = useState({ done: 0, total: 0 });
  const [sfProbeSummary, setSfProbeSummary] = useState<SfProbeSummary | null>(null);

  // Bot Accuracy & Filter Tester (SF19 D12 vs Target Player vs Newly Built Bot)
  const testerEngineRef = useRef<Stockfish19LiteEngine | null>(null);
  const testerCancelRef = useRef<boolean>(false);
  const [testerSampleCount, setTesterSampleCount] = useState(12);
  const [testerRunning, setTesterRunning] = useState(false);
  const [testerProgress, setTesterProgress] = useState({ done: 0, total: 0 });
  const [testerPositions, setTesterPositions] = useState<SampledTestPosition[]>([]);
  const [testerSfCache, setTesterSfCache] = useState<Record<string, string[]>>({});
  const [testerBookCache, setTesterBookCache] = useState<Record<string, string | null>>({});

  useEffect(() => {
    return () => {
      probeCancelRef.current = true;
      probeEngineRef.current?.terminate();
      probeEngineRef.current = null;
      testerCancelRef.current = true;
      testerEngineRef.current?.terminate();
      testerEngineRef.current = null;
    };
  }, []);

  const parsedSummary = useMemo(() => {
    const games = parseMultiGamePgn(pgnText);
    const players = extractUniquePlayersFromPgn(games);
    return { gameCount: games.length, players };
  }, [pgnText]);

  const handleLoadSample = () => {
    setErrorMsg('');
    setPgnText(SAMPLE_PGN_DATASET);
    setTargetPlayer('Mikhail_T');
    setBotName('Mikhail (Sample PGN Bot)');
    setStatusMsg('Loaded 6 sample PGN games. Target player set to Mikhail_T.');
  };

  const handleFetchLichess = async () => {
    setErrorMsg('');
    if (!lichessUser.trim()) {
      setErrorMsg('Enter a Lichess username to harvest games.');
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setIsHarvesting(true);
    try {
      const pgn = await harvestLichessPgn({
        username: lichessUser.trim(),
        maxGames: lichessMaxGames,
        perfType: lichessPerf,
        signal: controller.signal,
        onStatus: setStatusMsg,
      });
      setPgnText(pgn);
      setTargetPlayer(lichessUser.trim());
      setBotName(`${lichessUser.trim()} Bot`);
      const count = parseMultiGamePgn(pgn).length;
      setStatusMsg(`Harvested ${count} PGN games for @${lichessUser.trim()}.`);
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setErrorMsg(err instanceof Error ? err.message : 'Lichess harvest failed.');
      } else {
        setStatusMsg('Lichess harvest cancelled.');
      }
    } finally {
      setIsHarvesting(false);
      abortRef.current = null;
    }
  };

  const handlePgnUpload = async (file: File) => {
    setErrorMsg('');
    const text = await file.text();
    setPgnText(text);
    const games = parseMultiGamePgn(text);
    const players = extractUniquePlayersFromPgn(games);
    if (players.length > 0) {
      setTargetPlayer(players[0].name);
    }
    setStatusMsg(`Loaded ${games.length} games from ${file.name}.`);
  };

  const handleStopSfProbe = () => {
    probeCancelRef.current = true;
    probeEngineRef.current?.stop();
    setSfProbeRunning(false);
    setStatusMsg('Stockfish probe cancelled. Learned Binprop motif weights were kept.');
  };

  const handleAnalyzeMotifs = async () => {
    setErrorMsg('');
    if (!pgnText.trim()) {
      setErrorMsg('Load or paste a PGN dataset first (or click "Load Sample PGN").');
      return;
    }
    if (testerRunning) {
      setErrorMsg('Stop the Section 05 tester before running a new Binprop analysis.');
      return;
    }

    const result = trainMotifProfileFromPgn(pgnText, targetPlayer, positionsToStudy);
    if (result.positionsStudied === 0) {
      setErrorMsg(
        `No matching positions found for "${targetPlayer || 'any player'}". Check the Target Player name.`
      );
      return;
    }

    setMotifProfile(result.profile);
    setPositionsStudied(result.positionsStudied);
    setSfProbeSummary(null);

    if (!enableSfProbe) {
      setStatusMsg(
        `Studied ${result.positionsStudied} random positions across ${result.gamesMatched} game(s) for ${targetPlayer || 'all players'}.`
      );
      return;
    }

    const sampled = sampleTargetPositionsFromPgn(pgnText, targetPlayer, sfProbeSampleCount);
    if (sampled.length === 0) {
      setStatusMsg(
        `Studied ${result.positionsStudied} random positions across ${result.gamesMatched} game(s); no multi-move positions available for SF probing.`
      );
      return;
    }

    probeCancelRef.current = false;
    setSfProbeRunning(true);
    setSfProbeProgress({ done: 0, total: sampled.length });
    setStatusMsg(
      `Trained 48 motifs on ${result.positionsStudied} positions. Probing ${sampled.length} positions at SF19 D${sfProbeDepth}...`
    );

    try {
      if (!probeEngineRef.current) {
        probeEngineRef.current = new Stockfish19LiteEngine();
      }
      const sf = probeEngineRef.current;
      const sfRankedMap: Record<string, string[]> = {};

      for (let i = 0; i < sampled.length; i++) {
        if (probeCancelRef.current) break;
        const pos = sampled[i];
        const multiPv = Math.min(36, Math.max(2, new Chess(pos.fen).moves().length));
        const ranked = await sf.getRankedCandidates(pos.fen, sfProbeDepth, multiPv);
        if (probeCancelRef.current) break;
        sfRankedMap[pos.id] = ranked;
        setSfProbeProgress({ done: i + 1, total: sampled.length });
      }

      if (probeCancelRef.current) return;

      const summary = estimateSlidersFromSfProbe(
        sampled,
        sfRankedMap,
        result.profile,
        sfProbeDepth
      );
      if (summary) {
        setSfProbeSummary(summary);
        setSliders((prev) => ({
          ...prev,
          sfBiasPct: summary.estimatedSfBiasPct,
          candidateFilterPct: summary.estimatedCandidateFilterPct,
          randomnessPct: summary.estimatedRandomnessPct,
        }));
        setStatusMsg(
          `Studied ${result.positionsStudied} positions + probed ${summary.probeCount} at SF19 D${summary.probeDepth}. Auto-fitted SF Bias ${summary.estimatedSfBiasPct}%, Filter ${summary.estimatedCandidateFilterPct}%, Randomness ${summary.estimatedRandomnessPct}%.`
        );
      }
    } catch (err) {
      if (!probeCancelRef.current) {
        setErrorMsg(err instanceof Error ? err.message : 'Stockfish 19 probe failed.');
      }
    } finally {
      setSfProbeRunning(false);
    }
  };

  const handleBuildBookFromPgn = async () => {
    setErrorMsg('');
    if (!pgnText.trim()) {
      setErrorMsg('Load or paste PGN games before generating a Polyglot .bin opening book.');
      return;
    }
    const built = buildPolyglotBookFromPgn(pgnText, targetPlayer || undefined, 24);
    if (built.entryCount === 0) {
      setErrorMsg('No opening moves could be extracted for that target player.');
      return;
    }
    const bookName = `${(targetPlayer || 'pgn').replace(/[^a-zA-Z0-9_-]/g, '_')}_book.bin`;
    const record = createBookRecordFromBytes(bookName, built.bytes, 'pgn');
    await saveBook(record);
    await onBooksChanged();
    setSelectedBookId(record.id);
    setSelectedBookName(record.name);
    setStatusMsg(
      `Built Polyglot book "${record.name}" (${record.entryCount} entries from ${built.gamesUsed} games).`
    );
  };

  const handleUploadBin = async (file: File) => {
    setErrorMsg('');
    const buf = await file.arrayBuffer();
    if (buf.byteLength < 16 || buf.byteLength % 16 !== 0) {
      setErrorMsg('Invalid Polyglot .bin file: byte size must be a non-zero multiple of 16.');
      return;
    }
    const record = createBookRecordFromBytes(file.name, new Uint8Array(buf), 'upload');
    await saveBook(record);
    await onBooksChanged();
    setSelectedBookId(record.id);
    setSelectedBookName(record.name);
    setStatusMsg(`Loaded Polyglot book "${record.name}" (${record.entryCount} entries).`);
  };

  const handlePickBinFromFolder = async () => {
    setErrorMsg('');
    try {
      const picked = await pickBinFolder();
      if (picked.bins.length === 0) {
        setErrorMsg(`No .bin files found in folder "${picked.folderName}".`);
        return;
      }
      const first = picked.bins[0];
      const bytes = await first.loadBytes();
      const record = createBookRecordFromBytes(first.name, bytes, 'folder');
      await saveBook(record);
      await onBooksChanged();
      setSelectedBookId(record.id);
      setSelectedBookName(record.name);
      setStatusMsg(
        `Loaded "${first.name}" (${first.entryCount} entries) from folder "${picked.folderName}".`
      );
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setErrorMsg('Could not read .bin files from folder.');
      }
    }
  };

  const handleDownloadSelectedBin = async () => {
    if (!selectedBookId) return;
    const bytes = await getBookBytes(selectedBookId);
    if (!bytes) return;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = selectedBookName || 'opening-book.bin';
    a.click();
    URL.revokeObjectURL(url);
  };

  const commitSave = async (
    mode: 'update' | 'copy' | 'replace',
    targetToReplace?: BotPersonality
  ) => {
    setErrorMsg('');
    const cleanName = botName.trim();
    if (!cleanName) {
      setErrorMsg('Please provide a name for this bot personality.');
      return;
    }

    const now = new Date().toISOString();
    const baseRecord =
      mode === 'replace' && targetToReplace
        ? targetToReplace
        : mode === 'update' && editingBotRecord
          ? editingBotRecord
          : null;

    const finalName =
      mode === 'copy' &&
      editingBotRecord &&
      cleanName.toLowerCase() === editingBotRecord.name.trim().toLowerCase()
        ? `${cleanName} (Copy)`
        : cleanName;

    const bot: BotPersonality = {
      id: baseRecord
        ? baseRecord.id
        : `bot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: finalName,
      description:
        description.trim() ||
        `Human-like bot modeled on ${targetPlayer || 'custom PGN'} (${positionsStudied} studied positions).`,
      sourcePlayer: targetPlayer.trim() || undefined,
      positionsStudied,
      sliders,
      motifProfile,
      bookId: selectedBookId,
      bookName: selectedBookName,
      rating: baseRecord ? baseRecord.rating : DEFAULT_BOT_RATING,
      gamesPlayed: baseRecord ? baseRecord.gamesPlayed : 0,
      createdAt: baseRecord ? baseRecord.createdAt : now,
      updatedAt: now,
      isSeed: baseRecord ? Boolean(baseRecord.isSeed) : false,
    };

    await onSaveBot(bot);
    setEditingBotRecord(bot);
    setBotName(bot.name);
    setSavedBotId(bot.id);
    setPendingConflictBot(null);
    setStatusMsg(
      baseRecord
        ? `Updated "${bot.name}" in SQLite personality database.`
        : `Saved "${bot.name}" to SQLite personality database.`
    );
  };

  const handleSave = async () => {
    setErrorMsg('');
    const cleanName = botName.trim();
    if (!cleanName) {
      setErrorMsg('Please provide a name for this bot personality.');
      return;
    }

    // Check if this name matches another bot already in SQLite
    const conflict = existingBots.find(
      (b) =>
        b.id !== editingBotRecord?.id &&
        b.name.trim().toLowerCase() === cleanName.toLowerCase()
    );

    if (conflict) {
      setPendingConflictBot(conflict);
      return;
    }

    await commitSave(editingBotRecord ? 'update' : 'copy');
  };

  // Re-compute book matches whenever selectedBookId or sampled positions change
  useEffect(() => {
    let active = true;
    const resolveBookMoves = async () => {
      if (!selectedBookId || testerPositions.length === 0) {
        if (active) setTesterBookCache({});
        return;
      }
      const bytes = await getBookBytes(selectedBookId);
      if (!bytes || !active) {
        if (active) setTesterBookCache({});
        return;
      }
      const map: Record<string, string | null> = {};
      for (const pos of testerPositions) {
        const bookMoves = lookupPolyglotMoves(bytes, pos.fen);
        const picked = pickWeightedPolyglotMove(bookMoves, () => 0.35);
        map[pos.id] = picked?.uci ?? null;
      }
      if (active) setTesterBookCache(map);
    };
    resolveBookMoves().catch(() => {});
    return () => {
      active = false;
    };
  }, [selectedBookId, testerPositions]);

  const draftBotForTester: BotPersonality = useMemo(
    () => ({
      id: 'draft-tester',
      name: botName.trim() || 'Draft Bot',
      description,
      sourcePlayer: targetPlayer.trim() || undefined,
      positionsStudied,
      sliders,
      motifProfile,
      bookId: selectedBookId,
      bookName: selectedBookName,
      rating: initialBot?.rating ?? DEFAULT_BOT_RATING,
      gamesPlayed: initialBot?.gamesPlayed ?? 0,
      createdAt: '',
      updatedAt: '',
    }),
    [botName, description, motifProfile, positionsStudied, selectedBookId, selectedBookName, sliders, targetPlayer]
  );

  // Precompute material engine evals whenever sampled positions or materialFilterPly change
  const testerMaterialCache = useMemo(() => {
    const map: Record<string, MaterialFilterResult> = {};
    const ply = sliders.materialFilterPly ?? 0;
    if (ply <= 0 || testerPositions.length === 0) return map;
    for (const pos of testerPositions) {
      if (testerSfCache[pos.id] === undefined) continue;
      map[pos.id] = evaluateMaterialFilter(pos.fen, ply, -2);
    }
    return map;
  }, [sliders.materialFilterPly, testerPositions, testerSfCache]);

  // Deterministic seeded PRNG for live slider re-evaluation so % match changes reflect slider edits cleanly
  const testerSummary = useMemo(() => {
    if (testerPositions.length === 0) return null;
    const readyPositions = testerPositions.filter((p) => testerSfCache[p.id] !== undefined);
    if (readyPositions.length === 0) return null;
    let seed = 1337;
    const seededRng = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    return evaluateTesterBatch(
      readyPositions,
      testerSfCache,
      draftBotForTester,
      testerBookCache,
      seededRng,
      testerMaterialCache
    );
  }, [draftBotForTester, testerBookCache, testerMaterialCache, testerPositions, testerSfCache]);

  const visibleMotifKeys = useMemo(() => {
    if (motifFilter === 'all') return [...BINPROP_KEYS];
    if (motifFilter === 'top') {
      return [...BINPROP_KEYS]
        .sort((a, b) => Math.abs(motifProfile[b] ?? 0) - Math.abs(motifProfile[a] ?? 0))
        .slice(0, 16);
    }
    return BINPROP_KEYS.filter((k) => BINPROP_CATEGORY_MAP[k] === motifFilter);
  }, [motifFilter, motifProfile]);

  const handleRunTester = async () => {
    setErrorMsg('');
    if (sfProbeRunning) {
      setErrorMsg('Wait for or stop the active Section 01 SF probe first.');
      return;
    }
    if (!pgnText.trim()) {
      setErrorMsg('Load or paste a PGN dataset first before running the personality tester.');
      return;
    }

    const sampled = sampleTargetPositionsFromPgn(pgnText, targetPlayer, testerSampleCount);
    if (sampled.length === 0) {
      setErrorMsg(
        `No testable positions found for "${targetPlayer || 'any player'}". Check the Target Player name.`
      );
      return;
    }

    testerCancelRef.current = false;
    setTesterRunning(true);
    setTesterPositions(sampled);
    setTesterSfCache({});
    setTesterProgress({ done: 0, total: sampled.length });

    try {
      if (!testerEngineRef.current) {
        testerEngineRef.current = new Stockfish19LiteEngine();
      }
      const sf = testerEngineRef.current;

      for (let i = 0; i < sampled.length; i++) {
        if (testerCancelRef.current) break;
        const pos = sampled[i];
        const multiPv = Math.min(36, Math.max(2, new Chess(pos.fen).moves().length));
        const ranked = await sf.getRankedCandidates(pos.fen, 12, multiPv);
        if (testerCancelRef.current) break;

        setTesterSfCache((prev) => ({ ...prev, [pos.id]: ranked }));
        setTesterProgress({ done: i + 1, total: sampled.length });
      }
    } catch (err) {
      if (!testerCancelRef.current) {
        setErrorMsg(err instanceof Error ? err.message : 'Stockfish 19 D12 tester failed.');
      }
    } finally {
      setTesterRunning(false);
    }
  };

  const handleStopTester = () => {
    testerCancelRef.current = true;
    testerEngineRef.current?.stop();
    setTesterRunning(false);
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[#efe9de]/10 pb-4">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#efe9de]">
            Bot Personality Studio
          </h1>
          <p className="text-sm text-[#efe9de]/65 mt-1">
            Harvest Lichess games or upload PGNs, learn binprop motif preferences from random positions, attach a Polyglot .bin book, and save to SQLite.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleLoadSample}
            className="px-3.5 py-2 rounded-md bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/15 text-xs font-medium text-[#efe9de] whitespace-nowrap cursor-pointer"
          >
            Load Sample PGN
          </button>
          {editingBotRecord && (
            <button
              type="button"
              data-testid="save-bot-copy-btn"
              onClick={() => commitSave('copy')}
              className="px-3.5 py-2 rounded-md bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/15 text-xs font-medium text-[#efe9de] whitespace-nowrap cursor-pointer"
            >
              Save as Copy
            </button>
          )}
          <button
            type="button"
            data-testid="save-bot-btn"
            onClick={handleSave}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#C99A49] hover:bg-[#d7aa5c] text-xs font-semibold text-[#161512] whitespace-nowrap cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            {editingBotRecord ? 'Save Changes' : 'Save Bot to SQLite'}
          </button>
        </div>
      </div>

      {pendingConflictBot && (
        <div
          data-testid="name-conflict-banner"
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-md bg-[#2A2319] border border-[#C99A49]/60 text-xs text-[#efe9de]"
        >
          <span>
            A bot named <strong>{pendingConflictBot.name}</strong> ({Math.round(pendingConflictBot.rating)} Elo) already exists. Replace it or save as a new copy?
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="conflict-replace-btn"
              onClick={() => commitSave('replace', pendingConflictBot)}
              className="px-3 py-1.5 rounded bg-[#C99A49] hover:bg-[#d7aa5c] text-[#161512] font-semibold cursor-pointer"
            >
              Replace Existing
            </button>
            <button
              type="button"
              data-testid="conflict-copy-btn"
              onClick={() => commitSave('copy')}
              className="px-3 py-1.5 rounded bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/15 text-[#efe9de] font-medium cursor-pointer"
            >
              Save as New Copy
            </button>
            <button
              type="button"
              onClick={() => setPendingConflictBot(null)}
              className="px-2 py-1.5 text-[#efe9de]/65 hover:text-[#efe9de] cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="px-4 py-2.5 rounded-md bg-[#492424]/70 border border-[#D14949]/60 text-xs text-[#fde2e2]"
        >
          {errorMsg}
        </div>
      )}

      {statusMsg && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-md bg-[#211F1B] border border-[#C99A49]/35 text-xs text-[#efe9de]">
          <div className="flex flex-wrap items-center gap-2">
            <span>{statusMsg}</span>
            {savedBotId && sqliteSync.linkedFileName && sqliteSync.autoSaveEnabled && !sqliteSync.needsPermission && (
              <span className="text-[#84B37E]">
                · Auto-saved to {sqliteSync.linkedFileName}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {savedBotId && sqliteSync.linkedFileName && sqliteSync.needsPermission && (
              <button
                type="button"
                onClick={() => reconnectLocalSqliteAutoSave()}
                className="px-2.5 py-1 rounded bg-[#2A2721] hover:bg-[#353129] border border-[#C99A49]/40 text-[#C99A49] font-medium whitespace-nowrap cursor-pointer"
              >
                Reconnect {sqliteSync.linkedFileName}
              </button>
            )}
            {savedBotId && !sqliteSync.linkedFileName && (
              <button
                type="button"
                data-testid="builder-autosave-sqlite-btn"
                onClick={async () => {
                  const res = await chooseLocalSqliteAutoSaveFile();
                  if (res.linked && res.fileName) {
                    setStatusMsg(
                      `Linked "${res.fileName}" — future bot saves & rating updates auto-save automatically.`
                    );
                  } else if (res.fallbackDownloaded) {
                    setStatusMsg(res.error || 'Downloaded cadence-bots.sqlite.');
                  }
                }}
                className="px-2.5 py-1 rounded bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/15 text-[#efe9de]/85 font-medium whitespace-nowrap cursor-pointer"
              >
                Auto-save to local .sqlite...
              </button>
            )}
            {savedBotId && (
              <button
                type="button"
                onClick={() => onPlayBot(savedBotId)}
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-[#C99A49] text-[#161512] font-semibold whitespace-nowrap cursor-pointer"
              >
                <Play className="w-3 h-3 fill-current" />
                Play Now
              </button>
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column: PGN Harvester + Motif Trainer */}
        <div className="lg:col-span-7 space-y-6">
          {/* 01. Lichess & PGN Source */}
          <section className="p-5 rounded-lg bg-[#1D1B17] border border-[#efe9de]/10 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#efe9de]">
                01. PGN Source &amp; Lichess Harvester
              </h2>
              <span className="text-xs font-mono tabular-nums text-[#efe9de]/55">
                {parsedSummary.gameCount} games parsed
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
              <div className="sm:col-span-4">
                <label htmlFor="lichess-user" className="block text-[11px] text-[#efe9de]/65 mb-1">
                  Lichess Username
                </label>
                <input
                  id="lichess-user"
                  type="text"
                  placeholder="e.g. EricRosen"
                  value={lichessUser}
                  onChange={(e) => setLichessUser(e.target.value)}
                  className="w-full px-3 py-1.5 rounded bg-[#161512] border border-[#efe9de]/15 text-sm text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                />
              </div>

              <div className="sm:col-span-3">
                <label htmlFor="lichess-perf" className="block text-[11px] text-[#efe9de]/65 mb-1">
                  Time Control
                </label>
                <select
                  id="lichess-perf"
                  value={lichessPerf}
                  onChange={(e) => setLichessPerf(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded bg-[#161512] border border-[#efe9de]/15 text-sm text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                >
                  <option value="all">All Standard</option>
                  <option value="classical">Classical</option>
                  <option value="rapid">Rapid</option>
                  <option value="blitz">Blitz</option>
                  <option value="bullet">Bullet</option>
                </select>
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="lichess-max" className="block text-[11px] text-[#efe9de]/65 mb-1">
                  Max Games
                </label>
                <input
                  id="lichess-max"
                  type="number"
                  min={5}
                  max={1000}
                  value={lichessMaxGames}
                  onChange={(e) => setLichessMaxGames(Math.max(1, Number(e.target.value) || 1))}
                  className="w-full px-2.5 py-1.5 rounded bg-[#161512] border border-[#efe9de]/15 text-sm font-mono tabular-nums text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                />
              </div>

              <div className="sm:col-span-3 flex gap-1.5">
                {isHarvesting ? (
                  <button
                    type="button"
                    onClick={() => abortRef.current?.abort()}
                    className="w-full px-3 py-1.5 rounded bg-[#D14949] text-white text-xs font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleFetchLichess}
                    className="w-full px-3 py-1.5 rounded bg-[#2D2922] hover:bg-[#3A352C] border border-[#efe9de]/15 text-xs font-medium text-[#efe9de] whitespace-nowrap cursor-pointer"
                  >
                    Harvest PGN
                  </button>
                )}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label htmlFor="pgn-textarea" className="text-[11px] text-[#efe9de]/65">
                  PGN Games (Paste or Upload .pgn)
                </label>
                <button
                  type="button"
                  onClick={() => pgnFileRef.current?.click()}
                  className="inline-flex items-center gap-1 text-xs text-[#C99A49] hover:underline cursor-pointer"
                >
                  <Upload className="w-3 h-3" />
                  Upload .pgn file
                </button>
                <input
                  ref={pgnFileRef}
                  type="file"
                  accept=".pgn,.txt"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handlePgnUpload(file);
                    e.target.value = '';
                  }}
                />
              </div>
              <textarea
                id="pgn-textarea"
                rows={4}
                value={pgnText}
                onChange={(e) => setPgnText(e.target.value)}
                placeholder="Paste PGN games here, upload a .pgn file, harvest from Lichess, or click 'Load Sample PGN'..."
                className="w-full p-3 rounded bg-[#161512] border border-[#efe9de]/15 text-xs font-mono text-[#efe9de]/85 focus:outline-none focus:border-[#C99A49]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end pt-1">
              <div className="sm:col-span-5">
                <label htmlFor="target-player" className="block text-[11px] text-[#efe9de]/65 mb-1">
                  Target Player
                </label>
                <input
                  id="target-player"
                  type="text"
                  list="pgn-players-list"
                  placeholder="Player name in PGN"
                  value={targetPlayer}
                  onChange={(e) => setTargetPlayer(e.target.value)}
                  className="w-full px-3 py-1.5 rounded bg-[#161512] border border-[#efe9de]/15 text-sm text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                />
                <datalist id="pgn-players-list">
                  {parsedSummary.players.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name} ({p.count} games)
                    </option>
                  ))}
                </datalist>
              </div>

              <div className="sm:col-span-3">
                <label htmlFor="positions-study" className="block text-[11px] text-[#efe9de]/65 mb-1">
                  Positions to Study (X)
                </label>
                <input
                  id="positions-study"
                  type="number"
                  min={10}
                  max={5000}
                  step={10}
                  value={positionsToStudy}
                  onChange={(e) => setPositionsToStudy(Math.max(10, Number(e.target.value) || 100))}
                  className="w-full px-2.5 py-1.5 rounded bg-[#161512] border border-[#efe9de]/15 text-sm font-mono tabular-nums text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                />
              </div>

              <div className="sm:col-span-4">
                {sfProbeRunning ? (
                  <button
                    type="button"
                    data-testid="stop-sf-probe"
                    onClick={handleStopSfProbe}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded bg-[#D14949] text-xs font-semibold text-white whitespace-nowrap cursor-pointer"
                  >
                    <StopIcon className="w-3 h-3 fill-current" />
                    Stop Probe ({sfProbeProgress.done}/{sfProbeProgress.total})
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="analyze-motifs-btn"
                    onClick={handleAnalyzeMotifs}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded bg-[#C99A49] hover:bg-[#d7aa5c] text-xs font-semibold text-[#161512] whitespace-nowrap cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Analyze Binprop Motifs
                  </button>
                )}
              </div>
            </div>

            <div className="pt-3 border-t border-[#efe9de]/10 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label
                  htmlFor="enable-sf-probe"
                  className="inline-flex items-center gap-2 text-xs text-[#efe9de]/85 cursor-pointer select-none"
                >
                  <input
                    id="enable-sf-probe"
                    type="checkbox"
                    checked={enableSfProbe}
                    onChange={(e) => setEnableSfProbe(e.target.checked)}
                    disabled={sfProbeRunning}
                    className="accent-[#C99A49] rounded cursor-pointer"
                  />
                  <span>
                    Optional SF19 probe during analysis (auto-fits SF Bias, Filter &amp; Randomness)
                  </span>
                </label>

                {enableSfProbe && (
                  <div className="flex items-center gap-2">
                    <label htmlFor="sf-probe-count" className="text-[11px] text-[#efe9de]/55">
                      Sample
                    </label>
                    <select
                      id="sf-probe-count"
                      value={sfProbeSampleCount}
                      onChange={(e) => setSfProbeSampleCount(Number(e.target.value))}
                      disabled={sfProbeRunning}
                      className="px-2 py-1 rounded bg-[#161512] border border-[#efe9de]/15 text-xs font-mono tabular-nums text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                    >
                      <option value={16}>16 pos</option>
                      <option value={24}>24 pos</option>
                      <option value={40}>40 pos</option>
                      <option value={60}>60 pos</option>
                    </select>

                    <label htmlFor="sf-probe-depth" className="text-[11px] text-[#efe9de]/55">
                      Depth
                    </label>
                    <select
                      id="sf-probe-depth"
                      value={sfProbeDepth}
                      onChange={(e) => setSfProbeDepth(Number(e.target.value))}
                      disabled={sfProbeRunning}
                      className="px-2 py-1 rounded bg-[#161512] border border-[#efe9de]/15 text-xs font-mono tabular-nums text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                    >
                      <option value={8}>D8 (Fast)</option>
                      <option value={10}>D10 (Balanced)</option>
                      <option value={12}>D12 (Deep)</option>
                    </select>
                  </div>
                )}
              </div>

              {sfProbeSummary && (
                <div
                  data-testid="sf-probe-summary"
                  className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1"
                >
                  <div className="p-2 rounded bg-[#161512] border border-[#efe9de]/10">
                    <div className="text-[10px] text-[#efe9de]/55">Mean SF Rank</div>
                    <div className="font-mono tabular-nums text-sm font-semibold text-[#efe9de]">
                      #{sfProbeSummary.meanSfRank.toFixed(1)}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-[#161512] border border-[#efe9de]/10">
                    <div className="text-[10px] text-[#efe9de]/55">SF #1 / Top-3</div>
                    <div className="font-mono tabular-nums text-sm font-semibold text-[#efe9de]">
                      {sfProbeSummary.sfTop1Pct.toFixed(0)}% / {sfProbeSummary.sfTop3Pct.toFixed(0)}%
                    </div>
                  </div>
                  <div className="p-2 rounded bg-[#161512] border border-[#efe9de]/10">
                    <div className="text-[10px] text-[#efe9de]/55">Applied Sliders</div>
                    <div className="font-mono tabular-nums text-xs font-semibold text-[#C99A49] pt-0.5 whitespace-nowrap">
                      B{sfProbeSummary.estimatedSfBiasPct} · F{sfProbeSummary.estimatedCandidateFilterPct} · R{sfProbeSummary.estimatedRandomnessPct}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-[#161512] border border-[#efe9de]/10">
                    <div className="text-[10px] text-[#efe9de]/55">Probe Match Fit</div>
                    <div className="font-mono tabular-nums text-sm font-semibold text-[#84B37E]">
                      {sfProbeSummary.probeMatchPct.toFixed(1)}%{' '}
                      <span className="text-[10px] text-[#efe9de]/45 font-normal">
                        ({sfProbeSummary.baselineMatchPct.toFixed(0)}% base)
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* 02. Learned Binprop Motif Profile Chart */}
          <section className="p-5 rounded-lg bg-[#1D1B17] border border-[#efe9de]/10 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#efe9de]">
                02. Binprop Motif Preferences ({BINPROP_KEYS.length} Motifs)
              </h2>
              <span className="text-xs font-mono tabular-nums text-[#efe9de]/55">
                {positionsStudied} studied positions
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1 pt-0.5">
              <button
                type="button"
                onClick={() => setMotifFilter('top')}
                className={`px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer ${
                  motifFilter === 'top'
                    ? 'bg-[#C99A49] text-[#161512] font-semibold'
                    : 'bg-[#161512] text-[#efe9de]/70 hover:text-[#efe9de]'
                }`}
              >
                Top Learned (16)
              </button>
              <button
                type="button"
                onClick={() => setMotifFilter('all')}
                className={`px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer ${
                  motifFilter === 'all'
                    ? 'bg-[#C99A49] text-[#161512] font-semibold'
                    : 'bg-[#161512] text-[#efe9de]/70 hover:text-[#efe9de]'
                }`}
              >
                All ({BINPROP_KEYS.length})
              </button>
              {BINPROP_CATEGORIES.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setMotifFilter(cat.id)}
                  className={`px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer ${
                    motifFilter === cat.id
                      ? 'bg-[#C99A49] text-[#161512] font-semibold'
                      : 'bg-[#161512] text-[#efe9de]/70 hover:text-[#efe9de]'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 pt-1 max-h-[340px] overflow-y-auto pr-1">
              {visibleMotifKeys.map((key) => {
                const val = motifProfile[key] ?? 0;
                const pct = Math.min(100, Math.abs(val) * 100);
                const isPos = val >= 0;
                return (
                  <div key={key} className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-[#efe9de]/75 truncate pr-2">
                        {BINPROP_LABELS[key]}
                      </span>
                      <span
                        className={`font-mono tabular-nums font-medium ${
                          val > 0.05
                            ? 'text-[#84B37E]'
                            : val < -0.05
                              ? 'text-[#D9786C]'
                              : 'text-[#efe9de]/45'
                        }`}
                      >
                        {val >= 0 ? '+' : ''}
                        {val.toFixed(2)}
                      </span>
                    </div>
                    <div className="relative h-1.5 rounded-full bg-[#161512] overflow-hidden flex">
                      <div className="w-1/2 flex justify-end">
                        {!isPos && (
                          <div
                            className="h-full bg-[#D9786C]"
                            style={{ width: `${pct}%` }}
                          />
                        )}
                      </div>
                      <div className="w-px bg-[#efe9de]/20" />
                      <div className="w-1/2 flex justify-start">
                        {isPos && (
                          <div
                            className="h-full bg-[#84B37E]"
                            style={{ width: `${pct}%` }}
                          />
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 05. Bot Personality & Filter Tester (SF19 D12 vs Target Player) */}
          <section
            data-testid="bot-tester-section"
            className="p-5 rounded-lg bg-[#1D1B17] border border-[#efe9de]/10 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#efe9de]">
                  05. Bot Personality &amp; Filter Tester (SF19 D12)
                </h2>
                <p className="text-[11px] text-[#efe9de]/60 mt-0.5">
                  Samples random PGN positions with Target Player to move, benchmarks SF19 Depth 12 vs your bot, and updates live as you tune sliders.
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <label htmlFor="tester-sample-count" className="text-[11px] text-[#efe9de]/60">
                  Positions
                </label>
                <select
                  id="tester-sample-count"
                  value={testerSampleCount}
                  onChange={(e) => setTesterSampleCount(Number(e.target.value))}
                  disabled={testerRunning}
                  className="px-2 py-1 rounded bg-[#161512] border border-[#efe9de]/15 text-xs font-mono tabular-nums text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                >
                  <option value={8}>8</option>
                  <option value={12}>12</option>
                  <option value={20}>20</option>
                  <option value={30}>30</option>
                </select>

                {testerRunning ? (
                  <button
                    type="button"
                    onClick={handleStopTester}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#D14949] text-white text-xs font-semibold cursor-pointer"
                  >
                    <StopIcon className="w-3 h-3 fill-current" />
                    Stop ({testerProgress.done}/{testerProgress.total})
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="run-bot-tester"
                    onClick={handleRunTester}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#2E2A23] hover:bg-[#3A352C] border border-[#C99A49]/40 text-xs font-semibold text-[#C99A49] cursor-pointer"
                  >
                    <FlaskConical className="w-3.5 h-3.5" />
                    Test Random Positions
                  </button>
                )}
              </div>
            </div>

            {testerSummary ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="p-2.5 rounded bg-[#161512] border border-[#efe9de]/10">
                    <div className="text-[11px] text-[#efe9de]/55">Bot Match %</div>
                    <div
                      data-testid="tester-bot-match-pct"
                      className="font-mono tabular-nums text-lg font-semibold text-[#C99A49]"
                    >
                      {testerSummary.botMatchPct.toFixed(1)}%
                    </div>
                    <div className="text-[10px] font-mono tabular-nums text-[#efe9de]/45">
                      {testerSummary.botMatchCount}/{testerSummary.total} exact
                    </div>
                  </div>

                  <div className="p-2.5 rounded bg-[#161512] border border-[#efe9de]/10">
                    <div className="text-[11px] text-[#efe9de]/55">SF19 D12 Match %</div>
                    <div
                      data-testid="tester-sf-match-pct"
                      className="font-mono tabular-nums text-lg font-semibold text-[#efe9de]"
                    >
                      {testerSummary.sfMatchPct.toFixed(1)}%
                    </div>
                    <div className="text-[10px] font-mono tabular-nums text-[#efe9de]/45">
                      {testerSummary.sfMatchCount}/{testerSummary.total} top engine
                    </div>
                  </div>

                  <div className="p-2.5 rounded bg-[#161512] border border-[#efe9de]/10">
                    <div className="text-[11px] text-[#efe9de]/55">Survived Filter %</div>
                    <div
                      data-testid="tester-pool-pct"
                      className="font-mono tabular-nums text-lg font-semibold text-[#84B37E]"
                    >
                      {testerSummary.actualInPoolPct.toFixed(1)}%
                    </div>
                    <div className="text-[10px] font-mono tabular-nums text-[#efe9de]/45">
                      SF {sliders.candidateFilterPct}% · Mat {sliders.materialFilterPly}p ({sliders.materialTolerancePawns.toFixed(1)}) · Top {sliders.materialExemptTopN ?? 2} safe
                    </div>
                  </div>

                  <div className="p-2.5 rounded bg-[#161512] border border-[#efe9de]/10">
                    <div className="text-[11px] text-[#efe9de]/55">Bot = SF19 D12</div>
                    <div className="font-mono tabular-nums text-lg font-semibold text-[#efe9de]/85">
                      {testerSummary.botMatchesSfPct.toFixed(1)}%
                    </div>
                    <div className="text-[10px] font-mono tabular-nums text-[#efe9de]/45">
                      {testerSummary.botMatchesSfCount}/{testerSummary.total} engine parity
                    </div>
                  </div>
                </div>

                <div className="max-h-64 overflow-y-auto rounded bg-[#161512] border border-[#efe9de]/10">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-[#1B1915] border-b border-[#efe9de]/10 text-[11px] text-[#efe9de]/60">
                      <tr>
                        <th className="py-2 px-3 font-medium">Pos</th>
                        <th className="py-2 px-2 font-medium">Actual</th>
                        <th className="py-2 px-2 font-medium">SF19 D12</th>
                        <th className="py-2 px-2 font-medium">Your Bot</th>
                        <th className="py-2 px-3 font-medium text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#efe9de]/5 font-mono tabular-nums">
                      {testerSummary.rows.map((row) => (
                        <tr key={row.position.id} className="hover:bg-[#1D1B17]">
                          <td className="py-1.5 px-3 text-[#efe9de]/60" title={row.position.fen}>
                            #{row.position.moveNumber}
                            {row.position.moverColor === 'w' ? '.' : '...'} vs{' '}
                            <span className="font-sans text-[#efe9de]/50">
                              {row.position.opponentName.slice(0, 10)}
                            </span>
                          </td>
                          <td className="py-1.5 px-2 font-semibold text-[#efe9de]">
                            {row.actualSan}
                          </td>
                          <td
                            className={`py-1.5 px-2 ${
                              row.sfMatchesActual ? 'text-[#84B37E]' : 'text-[#efe9de]/70'
                            }`}
                          >
                            {row.sfTopSan}
                          </td>
                          <td
                            className={`py-1.5 px-2 font-semibold ${
                              row.botMatchesActual ? 'text-[#C99A49]' : 'text-[#efe9de]/80'
                            }`}
                            title={row.matchedMotifs.join(', ')}
                          >
                            {row.botSan}
                          </td>
                          <td className="py-1.5 px-3 text-right font-sans text-[11px]">
                            {row.botMatchesActual ? (
                              <span className="text-[#C99A49] font-medium">Bot Match</span>
                            ) : row.actualInFilteredPool ? (
                              <span className="text-[#84B37E]">In Pool</span>
                            ) : (
                              <span className="text-[#D9786C]">Filtered Out</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <div className="py-5 px-4 rounded bg-[#161512] border border-[#efe9de]/8 text-xs text-[#efe9de]/50 text-center">
                {testerRunning
                  ? `Running Stockfish 19 Depth 12 on position ${testerProgress.done + 1} of ${testerProgress.total}...`
                  : 'Click "Test Random Positions" after loading a PGN to benchmark Actual vs SF19 D12 vs your bot.'}
              </div>
            )}
          </section>
        </div>

        {/* Right Column: Polyglot Book + Identity + Sliders */}
        <div className="lg:col-span-5 space-y-6">
          {/* 03. Polyglot Opening Book (.bin) */}
          <section className="p-5 rounded-lg bg-[#1D1B17] border border-[#efe9de]/10 space-y-3.5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#efe9de]">
                03. Polyglot Opening Book (.bin)
              </h2>
              <BookOpen className="w-4 h-4 text-[#C99A49]" />
            </div>

            <p className="text-xs text-[#efe9de]/60 leading-relaxed">
              When the current board matches an entry in the attached Polyglot .bin tree, the bot plays its opening move instantaneously.
            </p>

            <div>
              <label htmlFor="book-select" className="block text-[11px] text-[#efe9de]/65 mb-1">
                Attached Opening Book
              </label>
              <select
                id="book-select"
                value={selectedBookId ?? ''}
                onChange={(e) => {
                  const id = e.target.value || null;
                  setSelectedBookId(id);
                  const found = books.find((b) => b.id === id);
                  setSelectedBookName(found?.name ?? null);
                }}
                className="w-full px-3 py-1.5 rounded bg-[#161512] border border-[#efe9de]/15 text-sm text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
              >
                <option value="">None (No opening book)</option>
                {books.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.entryCount.toLocaleString()} entries)
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => binFileRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/15 text-xs font-medium text-[#efe9de] cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                Upload .bin
              </button>
              <input
                ref={binFileRef}
                type="file"
                accept=".bin"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleUploadBin(file);
                  e.target.value = '';
                }}
              />

              {isDirectoryPickerSupported() && (
                <button
                  type="button"
                  onClick={handlePickBinFromFolder}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/15 text-xs font-medium text-[#efe9de] cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  Pick from Folder
                </button>
              )}

              <button
                type="button"
                onClick={handleBuildBookFromPgn}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#2E2A23] hover:bg-[#3A352C] border border-[#C99A49]/40 text-xs font-medium text-[#C99A49] cursor-pointer"
              >
                Build .bin from PGN
              </button>

              {selectedBookId && (
                <button
                  type="button"
                  onClick={handleDownloadSelectedBin}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/15 text-xs font-medium text-[#efe9de] cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download .bin
                </button>
              )}
            </div>
          </section>

          {/* 04. Identity & Tuning Sliders */}
          <section className="p-5 rounded-lg bg-[#1D1B17] border border-[#efe9de]/10 space-y-4">
            <h2 className="text-sm font-semibold text-[#efe9de]">
              04. Bot Identity &amp; Strength Sliders
            </h2>

            <div className="space-y-3">
              <div>
                <label htmlFor="bot-name-input" className="block text-[11px] text-[#efe9de]/65 mb-1">
                  Bot Name
                </label>
                <input
                  id="bot-name-input"
                  type="text"
                  value={botName}
                  onChange={(e) => setBotName(e.target.value)}
                  className="w-full px-3 py-1.5 rounded bg-[#161512] border border-[#efe9de]/15 text-sm text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                />
              </div>

              <div>
                <label htmlFor="bot-desc-input" className="block text-[11px] text-[#efe9de]/65 mb-1">
                  Style Notes
                </label>
                <input
                  id="bot-desc-input"
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full px-3 py-1.5 rounded bg-[#161512] border border-[#efe9de]/15 text-sm text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                />
              </div>
            </div>

            <div className="pt-2 border-t border-[#efe9de]/10">
              <BotSlidersPanel sliders={sliders} onChange={setSliders} />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
