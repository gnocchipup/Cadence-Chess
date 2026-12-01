import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import {
  applyMoveToClock,
  createInitialClockState,
  formatClockMs,
  formatPgnClock,
  formatPgnTimeControlTag,
  TIME_CONTROL_PRESETS,
} from './timeControl';
import {
  buildPolyglotBookFromPgn,
  computePolyglotZobristKey,
  lookupPolyglotMoves,
  pickWeightedPolyglotMove,
} from './polyglot';
import {
  BINPROP_KEYS,
  createNeutralMotifProfile,
  extractMoveBinprops,
  extractPositionContext,
  trainMotifProfileFromPgn,
} from './binprop';
import { evaluateTesterBatch, sampleTargetPositionsFromPgn } from './botTester';
import { estimateSlidersFromSfProbe } from './sfProbe';
import { computeHumanThinkTimeMs, decideHumanBotMove } from './humanDecision';
import { evaluateMaterialFilter } from './materialEngine';
import {
  applyEloMatchResult,
  computeGauntletPerformance,
  computeTournamentStandings,
  formatAutomatedGamePgn,
  generateGauntletPairings,
  generateRoundRobinPairings,
  pickRandomMatchOpponent,
  shouldRateHumanMatch,
} from './elo';
import {
  classifyWinPctDrop,
  cpToWinPercentWhite,
  summarizeGameAnalysis,
} from './gameAnalysis';
import { SAMPLE_PGN_DATASET } from './lichessHarvester';
import type { BotPersonality, MoveRecord, PositionEval, TimeControlConfig } from '../types/chess';

test('Polyglot Zobrist hashing matches official Polyglot test vectors', () => {
  const chess = new Chess();
  assert.equal(
    computePolyglotZobristKey(chess.fen()).toString(16).padStart(16, '0'),
    '463b96181691fc9c'
  );
  chess.move('e4');
  assert.equal(
    computePolyglotZobristKey(chess.fen()).toString(16).padStart(16, '0'),
    '823c9b50fd114196'
  );
  chess.move('d5');
  assert.equal(
    computePolyglotZobristKey(chess.fen()).toString(16).padStart(16, '0'),
    '0756b94461c50fb0'
  );
});

test('PGN to Polyglot .bin book builds sorted entries and resolves legal opening moves', () => {
  const { bytes, entryCount, gamesUsed } = buildPolyglotBookFromPgn(
    SAMPLE_PGN_DATASET,
    'Mikhail_T',
    16
  );
  assert.ok(gamesUsed >= 5);
  assert.ok(entryCount > 20);
  assert.equal(bytes.byteLength % 16, 0);

  const startMoves = lookupPolyglotMoves(bytes, new Chess().fen());
  assert.ok(startMoves.length >= 1);
  assert.equal(startMoves[0].uci, 'e2e4');

  const picked = pickWeightedPolyglotMove(startMoves, () => 0.1);
  assert.equal(picked?.uci, 'e2e4');
});

test('Two-stage FIDE time control rolls over at move 40 and G in Stage 1 disables Stage 2', () => {
  const classical = TIME_CONTROL_PRESETS[0]; // 120+0 / 40 -> 60+30 / G
  let clock = createInitialClockState(classical);
  assert.equal(clock.whiteMs, 120 * 60_000);
  assert.equal(clock.whiteStage, 1);

  // Play 39 moves for White (10 seconds each)
  for (let i = 0; i < 39; i++) {
    const res = applyMoveToClock(clock, 'w', 10_000, classical);
    clock = res.nextState;
    assert.equal(res.stageTransitioned, false);
    assert.equal(clock.whiteStage, 1);
  }
  assert.equal(clock.whiteMovesInStage, 39);

  // Move 40 triggers Stage 2 rollover (+60 min added!)
  const rollover = applyMoveToClock(clock, 'w', 10_000, classical);
  clock = rollover.nextState;
  assert.equal(rollover.stageTransitioned, true);
  assert.equal(clock.whiteStage, 2);
  assert.equal(clock.whiteMovesInStage, 0);
  // 120m - 40*10s + 60m = 180m - 400s
  assert.equal(clock.whiteMs, 180 * 60_000 - 400_000);

  // Now Stage 2 increment (30s) applies on move 41
  const move41 = applyMoveToClock(clock, 'w', 5_000, classical);
  assert.equal(move41.nextState.whiteMs, clock.whiteMs - 5_000 + 30_000);

  // Sudden death in Stage 1 ('G') never transitions to Stage 2
  const suddenDeath: TimeControlConfig = {
    id: 'sd',
    name: 'SD',
    stage1: { minutes: 10, incrementSec: 5, moves: 'G' },
    stage2: { minutes: 60, incrementSec: 30, moves: 'G' },
  };
  let sdClock = createInitialClockState(suddenDeath);
  for (let i = 0; i < 45; i++) {
    const r = applyMoveToClock(sdClock, 'w', 2_000, suddenDeath);
    sdClock = r.nextState;
    assert.equal(r.stageTransitioned, false);
    assert.equal(sdClock.whiteStage, 1);
  }

  assert.equal(formatClockMs(120 * 60_000), '2:00:00');
  assert.equal(formatClockMs(15_400), '00:15.4');
});

test('Binprop PGN trainer learns 48-motif profile for target player and replenishes skipped variant games', () => {
  assert.equal(BINPROP_KEYS.length, 48);

  const result = trainMotifProfileFromPgn(SAMPLE_PGN_DATASET, 'Mikhail_T', 80, () => 0.42);
  assert.equal(result.gamesMatched, 6);
  assert.equal(result.positionsStudied, 80);
  assert.equal(Object.keys(result.profile).length, 48);
  // Verify weights stay bounded in [-1, 1]
  for (const val of Object.values(result.profile)) {
    assert.ok(val >= -1 && val <= 1);
  }

  // Verify tactical motifs (knight fork on c7/f6, attacks queen, centralization)
  const forkChess = new Chess('4k3/2r5/5q2/8/8/4N3/8/4K3 w - - 0 1');
  const forkCtx = extractPositionContext(forkChess);
  const nd5 = forkChess.moves({ verbose: true }).find((m) => m.san === 'Nd5');
  assert.ok(nd5);
  const forkVec = extractMoveBinprops(forkChess, nd5, forkCtx);
  assert.equal(forkVec.isDoubleAttackOrFork, true);
  assert.equal(forkVec.isAttacksQueen, true);
  assert.equal(forkVec.isKnightToCenter, true);

  const mixedPgn = `[Event "Chess960"]
[White "Mikhail_T"]
[Black "Opponent"]
[Variant "Chess960"]

1. e4 e5 1-0

[Event "Broken Game"]
[White "Mikhail_T"]
[Black "Opponent"]

1. e4 Qxe9 1-0

${SAMPLE_PGN_DATASET}`;
  const replenished = trainMotifProfileFromPgn(mixedPgn, 'Mikhail_T', 100, () => 0.25);
  assert.equal(replenished.positionsStudied, 100);
});

test('Bot Maker Tester samples target player positions and computes Actual vs SF19 vs Bot match percentages', () => {
  const positions = sampleTargetPositionsFromPgn(SAMPLE_PGN_DATASET, 'Mikhail_T', 8, () => 0.3);
  assert.equal(positions.length, 8);
  for (const p of positions) {
    assert.ok(p.legalMoveCount > 1);
    assert.ok(p.actualSan.length > 0);
  }

  const profile = createNeutralMotifProfile();
  const bot: BotPersonality = {
    id: 'tester-bot',
    name: 'Tester Bot',
    description: '',
    positionsStudied: 80,
    sliders: {
      speedMultiplier: 1,
      sfDepth: 12,
      candidateFilterPct: 0,
      randomnessPct: 0,
      materialFilterPly: 0,
      materialTolerancePawns: -2,
      materialExemptTopN: 0,
      sfBiasPct: 0,
    },
    motifProfile: profile,
    rating: 1500,
    gamesPlayed: 0,
    createdAt: '',
    updatedAt: '',
  };

  // Craft synthetic SF rankings where first half have actual move #1 and second half have actual move last
  const sfMap: Record<string, string[]> = {};
  positions.forEach((p, idx) => {
    const legalUcis = new Chess(p.fen)
      .moves({ verbose: true })
      .map((m) => `${m.from}${m.to}${m.promotion ?? ''}`);
    const others = legalUcis.filter((u) => u !== p.actualUci);
    sfMap[p.id] = idx < 4 ? [p.actualUci, ...others] : [...others, p.actualUci];
  });

  const unfiltered = evaluateTesterBatch(positions, sfMap, bot, {}, () => 0.5);
  assert.equal(unfiltered.sfMatchPct, 50);
  assert.equal(unfiltered.actualInPoolPct, 100);

  const strictBot: BotPersonality = {
    ...bot,
    sliders: { ...bot.sliders, candidateFilterPct: 100 },
  };
  const strict = evaluateTesterBatch(positions, sfMap, strictBot, {}, () => 0.5);
  assert.equal(strict.actualInPoolPct, 50);
  assert.equal(strict.botMatchPct, 50);
  assert.equal(strict.botMatchesSfPct, 100);
});

test('Human decision pipeline handles instant book moves, candidate filtering, and Round 2', () => {
  const profile = createNeutralMotifProfile();
  profile.isCheck = 0.85;
  profile.isKingZoneAttack = 0.7;

  const bot: BotPersonality = {
    id: 'test-bot',
    name: 'Test Bot',
    description: 'Unit test bot',
    positionsStudied: 100,
    sliders: {
      speedMultiplier: 1.0,
      sfDepth: 8,
      candidateFilterPct: 0, // 0% filtered -> includes all legal moves!
      randomnessPct: 15,
      materialFilterPly: 0,
      materialTolerancePawns: -2,
      materialExemptTopN: 0,
      sfBiasPct: 0,
    },
    motifProfile: profile,
    rating: 1500,
    gamesPlayed: 0,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };

  // 1. Opening book instant play
  const bookDecision = decideHumanBotMove({
    fen: new Chess().fen(),
    lastMoveTo: null,
    remainingClockMs: 600_000,
    ply: 1,
    rankedCandidateUcis: ['d2d4', 'e2e4'],
    bot,
    bookMoveUci: 'e2e4',
    rng: () => 0.5,
  });
  assert.equal(bookDecision.source, 'book');
  assert.equal(bookDecision.uci, 'e2e4');
  assert.ok(bookDecision.simulatedThinkMs < 1000);

  // 2. 0% filter keeps all legal moves; 90% filter narrows pool
  const complexFen = 'r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 w - - 0 9';
  const allLegalCount = new Chess(complexFen).moves().length;

  const unfilteredDecision = decideHumanBotMove({
    fen: complexFen,
    lastMoveTo: 'd5',
    remainingClockMs: 1_800_000,
    ply: 17,
    rankedCandidateUcis: ['d4c5', 'e3e4', 'b2b3'],
    bot,
    rng: () => 0.5,
  });
  assert.equal(unfilteredDecision.candidatesConsidered, allLegalCount);

  const strictBot: BotPersonality = {
    ...bot,
    sliders: { ...bot.sliders, candidateFilterPct: 85 },
  };
  const filteredDecision = decideHumanBotMove({
    fen: complexFen,
    lastMoveTo: 'd5',
    remainingClockMs: 1_800_000,
    ply: 17,
    rankedCandidateUcis: ['d4c5', 'e3e4', 'b2b3'],
    bot: strictBot,
    rng: () => 0.5,
  });
  assert.ok(filteredDecision.candidatesConsidered < allLegalCount);
  assert.ok(filteredDecision.candidatesConsidered >= 1);
});

test('Pure material engine spots hung pieces/mates, honors pawn tolerance, and blocks blunders in decideHumanBotMove', () => {
  // Position: White Queen on d4 can move to d6 where Black pawn on e7 captures it cleanly (Qd4-d6? loses -9 pawns),
  // whereas quiet moves like Kg1-h1 or Qd4-d2 lose 0 pawns.
  // Also include a defended pawn capture or Knight sacrifice (-3 vs -2):
  const fen = '4k3/4p3/8/8/3Q4/8/8/6K1 w - - 0 1';
  const totalLegal = new Chess(fen).moves().length;

  // 1. depthPly = 0 disables material filter -> keeps every legal move
  const disabled = evaluateMaterialFilter(fen, 0, -2);
  assert.equal(disabled.keptUcis.size, totalLegal);

  // 2. depthPly = 2, tolerance -2.0 -> prunes Qd4-d6 (d4d6), Qd4-f6 (d4f6), Qd4-e7? wait Qe7+ is defended? Black king on e8 defends e7! So Qxe7+ loses Q for P (-8).
  const res2 = evaluateMaterialFilter(fen, 2, -2);
  assert.equal(res2.keptUcis.has('d4d6'), false);
  assert.equal(res2.keptUcis.has('d4f6'), false);
  assert.equal(res2.keptUcis.has('d4e7'), false);
  assert.equal(res2.keptUcis.has('g1h1'), true);
  assert.equal(res2.keptUcis.has('d4d2'), true);

  // 3. Test exact -2.0 pawn tolerance boundary:
  // White Rook (5) on a5 can capture Black Knight (3) on a7 defended by Black King on b8 (Rxa7 Kxa7 = -2 pawns!).
  // Quiet moves keep 0 material loss.
  const sacFen = '1k6/n7/8/R7/8/8/8/6K1 w - - 0 1';
  const allowTwo = evaluateMaterialFilter(sacFen, 3, -2);
  assert.equal(allowTwo.evalsByUci['a5a7'].lossVsBestPawns, -2);
  assert.equal(allowTwo.keptUcis.has('a5a7'), true);

  const disallowTwo = evaluateMaterialFilter(sacFen, 3, -1);
  assert.equal(disallowTwo.keptUcis.has('a5a7'), false);

  // 4. Verify decideHumanBotMove with candidateFilterPct=0 STILL blocks hanging the Queen
  // even if the blunder move is ranked #1 in rankedCandidateUcis and heavily favored by motifProfile!
  const aggressiveProfile = createNeutralMotifProfile();
  aggressiveProfile.isCheck = 1.0;
  aggressiveProfile.isCapture = 1.0;
  aggressiveProfile.isQueenMove = 1.0;

  const botWithGuard: BotPersonality = {
    id: 'guarded-bot',
    name: 'Guarded Bot',
    description: '',
    positionsStudied: 100,
    sliders: {
      speedMultiplier: 1.0,
      sfDepth: 8,
      candidateFilterPct: 0,
      randomnessPct: 0,
      materialFilterPly: 3,
      materialTolerancePawns: -2,
      materialExemptTopN: 0,
      sfBiasPct: 0,
    },
    motifProfile: aggressiveProfile,
    rating: 1500,
    gamesPlayed: 0,
    createdAt: '',
    updatedAt: '',
  };

  // With materialExemptTopN = 0, Qxe7+ is strictly checked and pruned even if ranked #1
  const decision = decideHumanBotMove({
    fen,
    lastMoveTo: null,
    remainingClockMs: 600_000,
    ply: 25,
    rankedCandidateUcis: ['d4e7', 'd4d6', 'd4f6', 'd4d2', 'g1h1'],
    bot: botWithGuard,
    rng: () => 0.5,
  });
  assert.notEqual(decision.uci, 'd4e7');
  assert.notEqual(decision.uci, 'd4d6');
  assert.notEqual(decision.uci, 'd4f6');

  // 5. Verify materialExemptTopN = 2 preserves a legit sacrifice ranked in SF19 Top 2
  // even when shallow material engine sees -2.0 pawns vs -1.0 pawn tolerance
  const sacBotStrict: BotPersonality = {
    ...botWithGuard,
    sliders: {
      ...botWithGuard.sliders,
      materialFilterPly: 3,
      materialTolerancePawns: -1,
      materialExemptTopN: 0,
    },
  };
  const sacBotExempt: BotPersonality = {
    ...sacBotStrict,
    sliders: {
      ...sacBotStrict.sliders,
      materialExemptTopN: 2,
    },
  };
  const sacDecisionWithoutExempt = decideHumanBotMove({
    fen: sacFen,
    lastMoveTo: null,
    remainingClockMs: 600_000,
    ply: 30,
    rankedCandidateUcis: ['a5a7', 'g1h1', 'a5a6'],
    bot: sacBotStrict,
    rng: () => 0.5,
  });
  assert.notEqual(sacDecisionWithoutExempt.uci, 'a5a7');

  const sacDecisionWithExempt = decideHumanBotMove({
    fen: sacFen,
    lastMoveTo: null,
    remainingClockMs: 600_000,
    ply: 30,
    rankedCandidateUcis: ['a5a7', 'g1h1', 'a5a6'],
    bot: sacBotExempt,
    rng: () => 0.5,
  });
  assert.equal(sacDecisionWithExempt.uci, 'a5a7');
});

test('Time scramble accelerates slow movers and SF Rank Bias prioritizes higher SF ranks', () => {
  const ctxChess = new Chess('r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 w - - 0 9');
  const features = extractPositionContext(ctxChess, 'd5').features;

  // Even a 2.0x slow mover in an ambiguous position compresses aggressively under low clock
  const thinkAt25s = computeHumanThinkTimeMs({
    remainingClockMs: 25_000,
    ply: 40,
    features,
    chosenIsRecapture: false,
    topScoreGap: 0.2,
    speedMultiplier: 2.0,
    rng: () => 0.5,
  });
  const thinkAt6s = computeHumanThinkTimeMs({
    remainingClockMs: 6_000,
    ply: 45,
    features,
    chosenIsRecapture: false,
    topScoreGap: 0.2,
    speedMultiplier: 2.0,
    rng: () => 0.5,
  });
  assert.ok(thinkAt25s <= 2600, `Expected <=2600ms at 25s, got ${thinkAt25s}`);
  assert.ok(thinkAt6s <= 500, `Expected <=500ms at 6s, got ${thinkAt6s}`);

  // SF Bias Priority = 100% pulls selection to #1 ranked SF move when motif profile is neutral
  const neutralBot: BotPersonality = {
    id: 'bias-bot',
    name: 'Bias Bot',
    description: '',
    positionsStudied: 100,
    sliders: {
      speedMultiplier: 1.0,
      sfDepth: 10,
      candidateFilterPct: 0,
      randomnessPct: 0,
      materialFilterPly: 0,
      materialTolerancePawns: -2,
      materialExemptTopN: 0,
      sfBiasPct: 100,
    },
    motifProfile: createNeutralMotifProfile(),
    rating: 1500,
    gamesPlayed: 0,
    createdAt: '',
    updatedAt: '',
  };

  // Pick a quiet top SF move (e.g., h2h3 or a2a3) vs a flashy capture (d4c5) that normally wins on salience alone
  const biasedDecision = decideHumanBotMove({
    fen: ctxChess.fen(),
    lastMoveTo: 'd5',
    remainingClockMs: 300_000,
    ply: 17,
    rankedCandidateUcis: ['a2a3', 'd4c5', 'e3e4'],
    bot: neutralBot,
    rng: () => 0.5,
  });
  assert.equal(biasedDecision.uci, 'a2a3');
});

test('Round-robin pairings, Elo updates, standings, and FEN PGN export work cleanly', () => {
  const pairings = generateRoundRobinPairings(['a', 'b', 'c'], 2);
  // 3 bots double round robin = 6 games (each pair meets once as White and once as Black)
  assert.equal(pairings.length, 6);
  const abGames = pairings.filter(
    (p) => (p.whiteId === 'a' && p.blackId === 'b') || (p.whiteId === 'b' && p.blackId === 'a')
  );
  assert.equal(abGames.length, 2);
  assert.notEqual(abGames[0].whiteId, abGames[1].whiteId);

  const elo = applyEloMatchResult(1500, 0, 1500, 0, 1);
  assert.equal(elo.nextRatingA, 1516);
  assert.equal(elo.nextRatingB, 1484);

  const mkBot = (id: string, name: string): BotPersonality => ({
    id,
    name,
    description: '',
    positionsStudied: 50,
    sliders: {
      speedMultiplier: 1,
      sfDepth: 8,
      candidateFilterPct: 50,
      randomnessPct: 20,
      materialFilterPly: 3,
      materialTolerancePawns: -2,
      materialExemptTopN: 2,
      sfBiasPct: 25,
    },
    motifProfile: createNeutralMotifProfile(),
    rating: 1500,
    gamesPlayed: 0,
    createdAt: '',
    updatedAt: '',
  });

  const bots = [mkBot('a', 'Alpha'), mkBot('b', 'Beta')];
  const standings = computeTournamentStandings(
    bots,
    [
      {
        id: 'g1',
        event: 'RR',
        roundLabel: '1.1',
        whiteId: 'a',
        whiteName: 'Alpha',
        blackId: 'b',
        blackName: 'Beta',
        initialFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
        result: '1-0',
        termination: 'Checkmate',
        moves: [],
        pgn: '',
      },
    ],
    { a: { rating: 1500, gamesPlayed: 0 }, b: { rating: 1500, gamesPlayed: 0 } }
  );
  assert.equal(standings[0].botId, 'a');
  assert.equal(standings[0].ratingAfter, 1516);
  assert.equal(standings[1].ratingAfter, 1484);

  const customFen = '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1';
  const pgn = formatAutomatedGamePgn({
    event: 'Study Test',
    whiteName: 'SF19',
    blackName: 'Bot',
    result: '1-0',
    initialFen: customFen,
    moves: [
      {
        ply: 1,
        moveNumber: 1,
        color: 'w',
        san: 'e4',
        uci: 'e2e4',
        fen: '4k3/8/8/8/4P3/8/8/4K3 b - - 0 1',
        thinkMs: 500,
      },
    ],
  });
  assert.ok(pgn.includes('[SetUp "1"]'));
  assert.ok(pgn.includes(`[FEN "${customFen}"]`));
  assert.ok(pgn.includes('1. e4 1-0'));
});

test('Optional SF probe estimates SF Bias, Candidate Filter, and Randomness via ordinal rank + Binprop MLE', () => {
  const positions = sampleTargetPositionsFromPgn(SAMPLE_PGN_DATASET, 'Mikhail_T', 10, () => 0.25);
  assert.equal(positions.length, 10);

  const profile = createNeutralMotifProfile();

  // Case 1: Player always chooses SF #1 -> high SF bias & tight candidate filter
  const topSfMap: Record<string, string[]> = {};
  for (const pos of positions) {
    const ucis = new Chess(pos.fen)
      .moves({ verbose: true })
      .map((m) => `${m.from}${m.to}${m.promotion ?? ''}`);
    const rest = ucis.filter((u) => u !== pos.actualUci);
    topSfMap[pos.id] = [pos.actualUci, ...rest];
  }

  const topFit = estimateSlidersFromSfProbe(positions, topSfMap, profile, 8);
  assert.ok(topFit);
  assert.equal(topFit.probeCount, 10);
  assert.equal(topFit.meanSfRank, 1);
  assert.equal(topFit.sfTop1Pct, 100);
  assert.ok(topFit.estimatedSfBiasPct >= 60, `Expected high SF bias >=60, got ${topFit.estimatedSfBiasPct}`);
  assert.ok(
    topFit.estimatedCandidateFilterPct >= 75,
    `Expected tight filter >=75, got ${topFit.estimatedCandidateFilterPct}`
  );
  assert.ok(topFit.probeMatchPct >= 80, `Expected >=80% probe match, got ${topFit.probeMatchPct}`);

  // Case 2: Player prefers non-top SF rank (placed around rank index 8) -> low SF bias & wider candidate filter
  const deepSfMap: Record<string, string[]> = {};
  for (const pos of positions) {
    const ucis = new Chess(pos.fen)
      .moves({ verbose: true })
      .map((m) => `${m.from}${m.to}${m.promotion ?? ''}`);
    const rest = ucis.filter((u) => u !== pos.actualUci);
    const insertIdx = Math.min(rest.length, Math.max(4, Math.floor(rest.length * 0.45)));
    const ranked = [...rest];
    ranked.splice(insertIdx, 0, pos.actualUci);
    deepSfMap[pos.id] = ranked;
  }

  const deepFit = estimateSlidersFromSfProbe(positions, deepSfMap, profile, 8);
  assert.ok(deepFit);
  assert.equal(deepFit.sfTop1Pct, 0);
  assert.ok(deepFit.meanSfRank >= 5, `Expected mean rank >=5, got ${deepFit.meanSfRank}`);
  assert.ok(
    deepFit.estimatedSfBiasPct <= 25,
    `Expected low SF bias <=25 for deep human choices, got ${deepFit.estimatedSfBiasPct}`
  );
  assert.ok(
    deepFit.estimatedCandidateFilterPct <= 60,
    `Expected wider filter <=60, got ${deepFit.estimatedCandidateFilterPct}`
  );
});

test('Gauntlet pairings isolate Hero bot against selected opponents and compute performance rating', () => {
  // Single gauntlet excludes accidentally passed hero ID and alternates colors
  const single = generateGauntletPairings('hero', ['hero', 'opp1', 'opp2', 'opp3'], 1);
  assert.equal(single.length, 3);
  assert.equal(single[0].whiteId, 'hero');
  assert.equal(single[1].blackId, 'hero');
  assert.equal(single[2].whiteId, 'hero');

  // Double gauntlet gives 1 White + 1 Black per opponent
  const dbl = generateGauntletPairings('hero', ['opp1', 'opp2'], 2);
  assert.equal(dbl.length, 4);
  const heroWhites = dbl.filter((p) => p.whiteId === 'hero').length;
  const heroBlacks = dbl.filter((p) => p.blackId === 'hero').length;
  assert.equal(heroWhites, 2);
  assert.equal(heroBlacks, 2);

  // Performance rating check: scoring 3/4 (75%) against 1600 avg -> ~1791 Perf Elo
  const perf = computeGauntletPerformance(
    'hero',
    [
      {
        id: '1',
        event: 'G',
        whiteId: 'hero',
        whiteName: 'Hero',
        blackId: 'opp1',
        blackName: 'Opp1',
        initialFen: '',
        result: '1-0',
        termination: 'Mate',
        moves: [],
        pgn: '',
      },
      {
        id: '2',
        event: 'G',
        whiteId: 'opp1',
        whiteName: 'Opp1',
        blackId: 'hero',
        blackName: 'Hero',
        initialFen: '',
        result: '0-1',
        termination: 'Mate',
        moves: [],
        pgn: '',
      },
      {
        id: '3',
        event: 'G',
        whiteId: 'opp2',
        whiteName: 'Opp2',
        blackId: 'hero',
        blackName: 'Hero',
        initialFen: '',
        result: '1/2-1/2',
        termination: 'Rep',
        moves: [],
        pgn: '',
      },
      {
        id: '4',
        event: 'G',
        whiteId: 'hero',
        whiteName: 'Hero',
        blackId: 'opp2',
        blackName: 'Opp2',
        initialFen: '',
        result: '1/2-1/2',
        termination: 'Rep',
        moves: [],
        pgn: '',
      },
    ],
    { hero: 1500, opp1: 1500, opp2: 1700 }
  );
  assert.ok(perf);
  assert.equal(perf.played, 4);
  assert.equal(perf.points, 3);
  assert.equal(perf.avgOpponentRating, 1600);
  assert.equal(perf.performanceRating, 1791);
});

test('Human match rating updates only apply to standard starting-position games, not PGN/FEN exercises', () => {
  const stdFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const customFen = '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1';

  assert.equal(
    shouldRateHumanMatch({ isStudyExercise: false, initialFen: stdFen, pliesPlayed: 12 }),
    true
  );
  assert.equal(
    shouldRateHumanMatch({ isStudyExercise: true, initialFen: stdFen, pliesPlayed: 12 }),
    false
  );
  assert.equal(
    shouldRateHumanMatch({ isStudyExercise: false, initialFen: customFen, pliesPlayed: 12 }),
    false
  );
  assert.equal(
    shouldRateHumanMatch({ isStudyExercise: false, initialFen: stdFen, pliesPlayed: 0 }),
    false
  );
});

test('TIME_CONTROL_PRESETS includes Rapid 10+0 (G) preset with sudden-death stage 1', () => {
  const rapid10 = TIME_CONTROL_PRESETS.find((tc) => tc.id === 'rapid-10-0');
  assert.ok(rapid10, 'rapid-10-0 preset should exist');
  assert.equal(rapid10.name, 'Rapid 10+0 (G)');
  assert.deepEqual(rapid10.stage1, { minutes: 10, incrementSec: 0, moves: 'G' });
  assert.equal(rapid10.stage2, undefined);
  const initClock = createInitialClockState(rapid10);
  assert.equal(initClock.whiteMs, 600_000);
  assert.equal(initClock.blackMs, 600_000);
});

test('pickRandomMatchOpponent avoids lastBotId, favors closest-rated bots, and randomizes color', () => {
  const makeBot = (id: string, rating: number): BotPersonality => ({
    id,
    name: id,
    description: '',
    positionsStudied: 0,
    rating,
    gamesPlayed: 10,
    sliders: {
      speedMultiplier: 1,
      sfDepth: 8,
      candidateFilterPct: 50,
      randomnessPct: 20,
      materialFilterPly: 2,
      materialTolerancePawns: -1.5,
      materialExemptTopN: 3,
      sfBiasPct: 50,
    },
    motifProfile: createNeutralMotifProfile(),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  const pool = [
    makeBot('low', 1200),
    makeBot('closeA', 1495),
    makeBot('closeB', 1510),
    makeBot('high', 1850),
  ];

  // Excludes lastBotId even if it's closest, assigns 'w' when rng < 0.5
  let calls = 0;
  const pickW = pickRandomMatchOpponent({
    bots: pool,
    userRating: 1500,
    lastBotId: 'closeA',
    rng: () => (calls++ === 0 ? 0.1 : 0.05),
  });
  assert.ok(pickW);
  assert.equal(pickW.color, 'w');
  assert.notEqual(pickW.bot.id, 'closeA');

  // Assigns 'b' when rng >= 0.5 and overwhelmingly picks close-rated bots over 350+ Elo outliers
  let closeCount = 0;
  for (let i = 0; i < 200; i++) {
    const seq = [0.75, i / 200];
    let idx = 0;
    const res = pickRandomMatchOpponent({
      bots: pool,
      userRating: 1500,
      lastBotId: 'closeA',
      rng: () => seq[idx++] ?? 0.5,
    });
    assert.ok(res);
    assert.equal(res.color, 'b');
    assert.notEqual(res.bot.id, 'closeA');
    if (res.bot.id === 'closeB') closeCount++;
  }
  assert.ok(closeCount > 190, `Expected closeB almost every time, got ${closeCount}/200`);
});

test('Lichess win% model classifies inaccuracy/mistake/blunder by win probability drop, not raw cp alone', () => {
  const winEqual = cpToWinPercentWhite(0);
  assert.ok(Math.abs(winEqual - 50) < 0.01);

  // Small slip (~0.25 pawns at equality) -> none
  assert.equal(classifyWinPctDrop(50, cpToWinPercentWhite(-25)), 'none');
  // Inaccuracy (~0.65 pawns at equality -> ~6% win drop)
  assert.equal(classifyWinPctDrop(50, cpToWinPercentWhite(-65)), 'inaccuracy');
  // Mistake (~1.25 pawns at equality -> ~11% win drop)
  assert.equal(classifyWinPctDrop(50, cpToWinPercentWhite(-125)), 'mistake');
  // Blunder (~2.0 pawns at equality -> ~17.6% win drop)
  assert.equal(classifyWinPctDrop(50, cpToWinPercentWhite(-200)), 'blunder');

  // Losing 300cp when already +12.00 (+1200 -> +900) barely drops win% (~98.8% -> ~96.5%) -> clean ('none')!
  assert.equal(classifyWinPctDrop(cpToWinPercentWhite(1200), cpToWinPercentWhite(900)), 'none');
});

test('summarizeGameAnalysis & PGN export include [%clk], [TimeControl], [%eval], and NAGs cleanly', () => {
  const chess = new Chess();
  const initialFen = chess.fen();
  const playedMoves: MoveRecord[] = [];

  const seq: { san: string; thinkMs: number; clockAfterMs: number }[] = [
    { san: 'e4', thinkMs: 1200, clockAfterMs: 598_800 },
    { san: 'e5', thinkMs: 2400, clockAfterMs: 597_600 },
    { san: 'Qh5', thinkMs: 4100, clockAfterMs: 594_700 },
    { san: 'g6', thinkMs: 8500, clockAfterMs: 589_100 },
  ];

  for (let i = 0; i < seq.length; i++) {
    const res = chess.move(seq[i].san);
    assert.ok(res);
    playedMoves.push({
      ply: i + 1,
      moveNumber: Math.ceil((i + 1) / 2),
      color: res.color,
      san: res.san,
      uci: `${res.from}${res.to}${res.promotion ?? ''}`,
      fen: chess.fen(),
      thinkMs: seq[i].thinkMs,
      clockAfterMs: seq[i].clockAfterMs,
    });
  }

  // Simulate evals: 2... g6?? drops -190cp -> blunder for Black!
  const positions: PositionEval[] = [
    { whiteCp: 25, whiteMate: null, winPctWhite: cpToWinPercentWhite(25), bestUci: 'e2e4', depth: 20 },
    { whiteCp: 20, whiteMate: null, winPctWhite: cpToWinPercentWhite(20), bestUci: 'e7e5', depth: 20 },
    { whiteCp: 25, whiteMate: null, winPctWhite: cpToWinPercentWhite(25), bestUci: 'g1f3', depth: 20 },
    { whiteCp: -30, whiteMate: null, winPctWhite: cpToWinPercentWhite(-30), bestUci: 'b8c6', depth: 20 },
    { whiteCp: 195, whiteMate: null, winPctWhite: cpToWinPercentWhite(195), bestUci: 'h5e5', depth: 20 },
  ];

  const summary = summarizeGameAnalysis(initialFen, playedMoves, positions, 20);
  assert.equal(summary.completedPlies, 4);
  assert.equal(summary.black.blunders, 1);
  assert.equal(summary.moves[3].judgment, 'blunder');
  assert.equal(summary.moves[3].bestSan, 'Nc6');
  assert.ok(summary.white.accuracyPct > 70 && summary.white.accuracyPct <= 100);

  const rapid10 = TIME_CONTROL_PRESETS.find((t) => t.id === 'rapid-10-0')!;
  assert.equal(formatPgnTimeControlTag(rapid10), '600+0');
  assert.equal(formatPgnClock(594_700), '0:09:55');

  const byPly = new Map(summary.moves.map((m) => [m.ply, m]));
  const pgn = formatAutomatedGamePgn({
    event: 'Test Match',
    whiteName: 'Alice',
    blackName: 'Bot',
    result: '1-0',
    initialFen,
    timeControl: rapid10,
    moves: playedMoves,
    analysisByPly: byPly,
  });

  assert.ok(pgn.includes('[TimeControl "600+0"]'));
  assert.ok(pgn.includes('[%clk 0:09:59]'));
  assert.ok(pgn.includes('[%eval 1.95]'));
  assert.ok(pgn.includes('$4'));

  // chess.js must parse exported PGN without error
  const parsed = new Chess();
  parsed.loadPgn(pgn);
  assert.equal(parsed.history().length, 4);
});

