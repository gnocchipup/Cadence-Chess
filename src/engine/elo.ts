import type {
  AutomatedGameRecord,
  BotPersonality,
  MoveAnalysis,
  MoveRecord,
  PlayerColor,
  TimeControlConfig,
} from '../types/chess';
import { formatPgnClock, formatPgnTimeControlTag } from './timeControl';

export interface RoundRobinPairing {
  round: number;
  board: number;
  whiteId: string;
  blackId: string;
}

export interface TournamentStandingRow {
  botId: string;
  botName: string;
  ratingBefore: number;
  ratingAfter: number;
  ratingDelta: number;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  points: number;
  sonnebornBerger: number;
}

/**
 * Generates balanced round-robin pairings using the Berger circle algorithm.
 * When `cycles = 2` (Double Round Robin), each pair plays both White and Black.
 */
export function generateRoundRobinPairings(
  botIds: string[],
  cycles: 1 | 2 = 2
): RoundRobinPairing[] {
  if (botIds.length < 2) return [];
  const ids = [...botIds];
  if (ids.length % 2 === 1) ids.push('__BYE__');

  const n = ids.length;
  const half = n / 2;
  const roundsPerCycle = n - 1;
  const pairings: RoundRobinPairing[] = [];

  for (let cycle = 0; cycle < cycles; cycle++) {
    const rotating = ids.slice(1);
    for (let r = 0; r < roundsPerCycle; r++) {
      const roundNum = cycle * roundsPerCycle + r + 1;
      const circle = [ids[0], ...rotating];
      let board = 1;
      for (let i = 0; i < half; i++) {
        const a = circle[i];
        const b = circle[n - 1 - i];
        if (a === '__BYE__' || b === '__BYE__') continue;

        const flip = (r + i + cycle) % 2 === 1;
        pairings.push({
          round: roundNum,
          board: board++,
          whiteId: flip ? b : a,
          blackId: flip ? a : b,
        });
      }
      // Rotate clockwise
      rotating.unshift(rotating.pop()!);
    }
  }

  return pairings;
}

/**
 * Generates Gauntlet pairings where one Hero bot plays each selected opponent
 * either 1x (alternating colors across opponents) or 2x (both White and Black).
 */
export function generateGauntletPairings(
  heroBotId: string,
  opponentIds: string[],
  gamesPerOpponent: 1 | 2 = 2
): RoundRobinPairing[] {
  const cleanOpps = opponentIds.filter((id) => id && id !== heroBotId);
  if (!heroBotId || cleanOpps.length === 0) return [];

  const pairings: RoundRobinPairing[] = [];
  for (let i = 0; i < cleanOpps.length; i++) {
    const oppId = cleanOpps[i];
    const heroWhiteFirst = i % 2 === 0;
    const roundNum = i + 1;

    if (gamesPerOpponent === 1) {
      pairings.push({
        round: roundNum,
        board: 1,
        whiteId: heroWhiteFirst ? heroBotId : oppId,
        blackId: heroWhiteFirst ? oppId : heroBotId,
      });
    } else {
      pairings.push({
        round: roundNum,
        board: 1,
        whiteId: heroWhiteFirst ? heroBotId : oppId,
        blackId: heroWhiteFirst ? oppId : heroBotId,
      });
      pairings.push({
        round: roundNum,
        board: 2,
        whiteId: heroWhiteFirst ? oppId : heroBotId,
        blackId: heroWhiteFirst ? heroBotId : oppId,
      });
    }
  }

  return pairings;
}

/**
 * Computes FIDE-style tournament performance rating for a hero bot given
 * its completed gauntlet games and opponent pre-tournament ratings.
 */
export function computeGauntletPerformance(
  heroBotId: string,
  games: AutomatedGameRecord[],
  ratingsById: Record<string, number>
): {
  played: number;
  points: number;
  avgOpponentRating: number;
  performanceRating: number;
} | null {
  let played = 0;
  let points = 0;
  let oppRatingSum = 0;

  for (const g of games) {
    if (g.whiteId !== heroBotId && g.blackId !== heroBotId) continue;
    const isWhite = g.whiteId === heroBotId;
    const oppId = isWhite ? g.blackId : g.whiteId;
    const oppRating =
      ratingsById[oppId] ?? (isWhite ? g.blackElo : g.whiteElo) ?? 1500;

    played++;
    oppRatingSum += oppRating;
    if (g.result === '1/2-1/2') {
      points += 0.5;
    } else if ((isWhite && g.result === '1-0') || (!isWhite && g.result === '0-1')) {
      points += 1;
    }
  }

  if (played === 0) return null;
  const avgOpponentRating = Math.round(oppRatingSum / played);
  // Clamp fractional score away from 0/1 (+/- 550 Elo cap on 0% or 100% scores)
  const ratio = Math.min(0.96, Math.max(0.04, points / played));
  const dp = Math.round(-400 * Math.log10((1 - ratio) / ratio));
  return {
    played,
    points,
    avgOpponentRating,
    performanceRating: avgOpponentRating + dp,
  };
}

export function applyEloMatchResult(
  ratingA: number,
  gamesA: number,
  ratingB: number,
  gamesB: number,
  scoreA: 1 | 0.5 | 0
): {
  nextRatingA: number;
  nextRatingB: number;
  deltaA: number;
  deltaB: number;
} {
  const expectedA = 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
  const expectedB = 1 - expectedA;

  const kA = gamesA < 30 ? 32 : 24;
  const kB = gamesB < 30 ? 32 : 24;

  const deltaA = kA * (scoreA - expectedA);
  const deltaB = kB * (1 - scoreA - expectedB);

  return {
    nextRatingA: Math.round((ratingA + deltaA) * 10) / 10,
    nextRatingB: Math.round((ratingB + deltaB) * 10) / 10,
    deltaA: Math.round(deltaA * 10) / 10,
    deltaB: Math.round(deltaB * 10) / 10,
  };
}

export function shouldRateHumanMatch(params: {
  isStudyExercise: boolean;
  initialFen: string;
  pliesPlayed: number;
}): boolean {
  return (
    !params.isStudyExercise &&
    params.initialFen === STANDARD_START_FEN &&
    params.pliesPlayed > 0
  );
}

/**
 * Picks a random opponent from the pool weighted tightly toward the bots closest
 * to `userRating`, avoiding `lastBotId` (and de-prioritizing recent session opponents)
 * and assigning a random color ('w' or 'b') to mimic an online matchmaking queue.
 */
export function pickRandomMatchOpponent(params: {
  bots: BotPersonality[];
  userRating: number;
  lastBotId?: string | null;
  recentBotIds?: string[];
  rng?: () => number;
}): { bot: BotPersonality; color: PlayerColor; ratingGap: number } | null {
  const { bots, userRating, lastBotId, recentBotIds = [], rng = Math.random } = params;
  if (bots.length === 0) return null;

  const color: PlayerColor = rng() < 0.5 ? 'w' : 'b';
  if (bots.length === 1) {
    return {
      bot: bots[0],
      color,
      ratingGap: Math.round(Math.abs(bots[0].rating - userRating)),
    };
  }

  const withoutLast = lastBotId ? bots.filter((b) => b.id !== lastBotId) : bots;
  const pool = withoutLast.length > 0 ? withoutLast : bots;
  const recentSet = new Set(recentBotIds);

  const ranked = pool
    .map((bot) => ({
      bot,
      diff: Math.abs(bot.rating - userRating),
    }))
    .sort((a, b) => a.diff - b.diff);

  // Focus on up to top 24 closest-rated candidates so large 1000-bot pools stay sharp
  const topSlice = ranked.slice(0, Math.min(24, ranked.length));
  const minDiff = topSlice[0].diff;
  const hasFreshNearby = topSlice.some(
    (entry) => !recentSet.has(entry.bot.id) && entry.diff - minDiff <= 80
  );

  const weighted = topSlice.map((entry) => {
    const rel = entry.diff - minDiff;
    let weight = Math.exp(-Math.pow(rel / 75, 2));
    if (hasFreshNearby && recentSet.has(entry.bot.id)) {
      weight *= 0.25;
    }
    return { bot: entry.bot, diff: entry.diff, weight: Math.max(1e-6, weight) };
  });

  const totalWeight = weighted.reduce((acc, item) => acc + item.weight, 0);
  let target = rng() * totalWeight;
  let chosen = weighted[0];
  for (const item of weighted) {
    target -= item.weight;
    if (target <= 0) {
      chosen = item;
      break;
    }
  }

  return {
    bot: chosen.bot,
    color,
    ratingGap: Math.round(chosen.diff),
  };
}

export function computeTournamentStandings(
  participants: BotPersonality[],
  games: AutomatedGameRecord[],
  initialRatingsById: Record<string, { rating: number; gamesPlayed: number }>
): TournamentStandingRow[] {
  const runningRating: Record<string, number> = {};
  const runningGames: Record<string, number> = {};
  const stats: Record<
    string,
    { played: number; wins: number; draws: number; losses: number; points: number; sb: number }
  > = {};

  for (const bot of participants) {
    const base = initialRatingsById[bot.id] ?? { rating: bot.rating, gamesPlayed: bot.gamesPlayed };
    runningRating[bot.id] = base.rating;
    runningGames[bot.id] = base.gamesPlayed;
    stats[bot.id] = { played: 0, wins: 0, draws: 0, losses: 0, points: 0, sb: 0 };
  }

  for (const g of games) {
    const wStats = stats[g.whiteId];
    const bStats = stats[g.blackId];
    if (!wStats || !bStats) continue;

    const scoreW: 1 | 0.5 | 0 = g.result === '1-0' ? 1 : g.result === '0-1' ? 0 : 0.5;
    wStats.played++;
    bStats.played++;
    if (scoreW === 1) {
      wStats.wins++;
      wStats.points += 1;
      bStats.losses++;
    } else if (scoreW === 0) {
      bStats.wins++;
      bStats.points += 1;
      wStats.losses++;
    } else {
      wStats.draws++;
      bStats.draws++;
      wStats.points += 0.5;
      bStats.points += 0.5;
    }

    const updated = applyEloMatchResult(
      runningRating[g.whiteId],
      runningGames[g.whiteId],
      runningRating[g.blackId],
      runningGames[g.blackId],
      scoreW
    );
    runningRating[g.whiteId] = updated.nextRatingA;
    runningRating[g.blackId] = updated.nextRatingB;
    runningGames[g.whiteId]++;
    runningGames[g.blackId]++;
  }

  // Sonneborn-Berger tiebreak
  for (const g of games) {
    const wStats = stats[g.whiteId];
    const bStats = stats[g.blackId];
    if (!wStats || !bStats) continue;
    if (g.result === '1-0') {
      wStats.sb += bStats.points;
    } else if (g.result === '0-1') {
      bStats.sb += wStats.points;
    } else {
      wStats.sb += bStats.points * 0.5;
      bStats.sb += wStats.points * 0.5;
    }
  }

  return participants
    .map((bot) => {
      const start = initialRatingsById[bot.id]?.rating ?? bot.rating;
      const end = runningRating[bot.id] ?? start;
      const st = stats[bot.id];
      return {
        botId: bot.id,
        botName: bot.name,
        ratingBefore: Math.round(start),
        ratingAfter: Math.round(end),
        ratingDelta: Math.round(end - start),
        played: st.played,
        wins: st.wins,
        draws: st.draws,
        losses: st.losses,
        points: st.points,
        sonnebornBerger: Math.round(st.sb * 100) / 100,
      };
    })
    .sort((a, b) => {
      if (b.points !== a.points) return b.points - a.points;
      if (b.sonnebornBerger !== a.sonnebornBerger) return b.sonnebornBerger - a.sonnebornBerger;
      return b.ratingAfter - a.ratingAfter;
    });
}

const STANDARD_START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export function formatMovesToPgnBody(
  moves: MoveRecord[],
  initialFen = STANDARD_START_FEN,
  analysisByPly?: Map<number, MoveAnalysis>
): string {
  if (moves.length === 0) return '';
  const startParts = initialFen.split(' ');
  const startTurn = startParts[1] === 'b' ? 'b' : 'w';
  const startMoveNum = Math.max(1, Number(startParts[5] || 1));

  const tokens: string[] = [];
  let moveNum = startMoveNum;
  let prevWhiteAnnotated = false;

  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const ma = analysisByPly?.get(m.ply);
    const nag =
      ma?.judgment === 'blunder'
        ? ' $4'
        : ma?.judgment === 'mistake'
          ? ' $2'
          : ma?.judgment === 'inaccuracy'
            ? ' $6'
            : '';

    const commentParts: string[] = [];
    if (ma) {
      const ev = ma.evalAfter;
      const evalTag =
        ev.whiteMate !== null
          ? `#${ev.whiteMate}`
          : (ev.whiteCp / 100).toFixed(2);
      commentParts.push(`[%eval ${evalTag}]`);
    }
    if (m.clockAfterMs !== undefined) {
      commentParts.push(`[%clk ${formatPgnClock(m.clockAfterMs)}]`);
    }
    const commentSuffix = commentParts.length > 0 ? ` { ${commentParts.join(' ')} }` : '';

    if (m.color === 'w') {
      tokens.push(`${moveNum}. ${m.san}${nag}${commentSuffix}`);
      prevWhiteAnnotated = Boolean(nag || commentSuffix);
    } else {
      if ((i === 0 && startTurn === 'b') || prevWhiteAnnotated) {
        tokens.push(`${moveNum}... ${m.san}${nag}${commentSuffix}`);
      } else {
        tokens.push(`${m.san}${nag}${commentSuffix}`);
      }
      prevWhiteAnnotated = false;
      moveNum++;
    }
  }
  return tokens.join(' ');
}

export function formatAutomatedGamePgn(params: {
  event: string;
  roundLabel?: string;
  whiteName: string;
  blackName: string;
  whiteElo?: number;
  blackElo?: number;
  result: '1-0' | '0-1' | '1/2-1/2';
  termination?: string;
  initialFen?: string;
  timeControl?: TimeControlConfig;
  moves: MoveRecord[];
  analysisByPly?: Map<number, MoveAnalysis>;
}): string {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '.');
  const initialFen = params.initialFen || STANDARD_START_FEN;
  const headers: string[] = [
    `[Event "${params.event}"]`,
    `[Site "Cadence Chess"]`,
    `[Date "${dateStr}"]`,
  ];
  if (params.roundLabel) headers.push(`[Round "${params.roundLabel}"]`);
  headers.push(`[White "${params.whiteName}"]`);
  headers.push(`[Black "${params.blackName}"]`);
  if (params.whiteElo !== undefined) headers.push(`[WhiteElo "${Math.round(params.whiteElo)}"]`);
  if (params.blackElo !== undefined) headers.push(`[BlackElo "${Math.round(params.blackElo)}"]`);
  headers.push(`[Result "${params.result}"]`);
  if (params.timeControl) {
    headers.push(`[TimeControl "${formatPgnTimeControlTag(params.timeControl)}"]`);
  }
  if (params.termination) headers.push(`[Termination "${params.termination}"]`);
  if (initialFen !== STANDARD_START_FEN) {
    headers.push(`[SetUp "1"]`);
    headers.push(`[FEN "${initialFen}"]`);
  }

  const body = formatMovesToPgnBody(params.moves, initialFen, params.analysisByPly);
  return `${headers.join('\n')}\n\n${body ? `${body} ${params.result}` : params.result}\n`;
}

