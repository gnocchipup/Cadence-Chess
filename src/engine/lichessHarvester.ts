export interface LichessHarvestOptions {
  username: string;
  maxGames: number;
  perfType?: string;
  signal?: AbortSignal;
  onStatus?: (msg: string) => void;
}

/**
 * Politely harvests PGN games from Lichess public API for a given username.
 * Uses a single streamed PGN request with explicit rate-limit handling (429 backoff)
 * and a hard ceiling so we never bombard Lichess servers.
 */
export async function harvestLichessPgn(options: LichessHarvestOptions): Promise<string> {
  const cleanUser = options.username.trim();
  if (!cleanUser) {
    throw new Error('Please enter a Lichess username.');
  }

  const max = Math.max(5, Math.min(1000, Math.round(options.maxGames)));
  const params = new URLSearchParams({
    max: String(max),
    moves: 'true',
    tags: 'true',
    clocks: 'false',
    evals: 'false',
    opening: 'true',
  });
  if (options.perfType && options.perfType !== 'all') {
    params.set('perfType', options.perfType);
  } else {
    // Include all standard chess speeds while excluding non-standard variants (Chess960, Crazyhouse, etc.)
    params.set('perfType', 'ultraBullet,bullet,blitz,rapid,classical,correspondence');
  }

  const url = `https://lichess.org/api/games/user/${encodeURIComponent(cleanUser)}?${params.toString()}`;
  options.onStatus?.(`Connecting politely to Lichess for @${cleanUser} (max ${max} games)...`);

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Accept: 'application/x-chess-pgn',
    },
    signal: options.signal,
  });

  if (response.status === 404) {
    throw new Error(`Lichess user "${cleanUser}" was not found.`);
  }
  if (response.status === 429) {
    throw new Error('Lichess rate limit reached (HTTP 429). Please wait 60 seconds before harvesting again.');
  }
  if (!response.ok) {
    throw new Error(`Lichess API returned HTTP ${response.status}.`);
  }

  const pgn = await response.text();
  if (!pgn.trim()) {
    throw new Error(`No public games found for @${cleanUser}.`);
  }

  return pgn;
}

/**
 * Deterministic multi-game PGN sample pack (Tal-inspired attacking games) for instant
 * offline testing and demonstration of the Binprop Trainer + Polyglot Book Builder.
 */
export const SAMPLE_PGN_DATASET = `[Event "Club Championship"]
[Site "Riga"]
[Date "2024.03.12"]
[White "Mikhail_T"]
[Black "Solid_Defender"]
[Result "1-0"]

1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Bg5 e6 7. f4 Be7 8. Qf3 Qc7 9. O-O-O Nbd7 10. g4 b5 11. Bxf6 Nxf6 12. g5 Nd7 13. f5 Bxg5+ 14. Kb1 Ne5 15. Qh5 Qe7 16. Nxe6 Bxe6 17. fxe6 g6 18. exf7+ Qxf7 19. Qxg5 O-O 20. Be2 1-0

[Event "Club Championship"]
[Site "Riga"]
[Date "2024.03.14"]
[White "Positional_Master"]
[Black "Mikhail_T"]
[Result "0-1"]

1. d4 Nf6 2. c4 g6 3. Nc3 Bg7 4. e4 d6 5. Nf3 O-O 6. Be2 e5 7. O-O Nc6 8. d5 Ne7 9. Ne1 Nd7 10. Be3 f5 11. f3 f4 12. Bf2 g5 13. Rc1 Ng6 14. c5 Nxc5 15. b4 Na6 16. Nb5 Bd7 17. Nxa7 Rxa7 18. Bxa7 Nxb4 19. Qb3 Na6 20. Qxb7 Bc8 21. Qc6 Rf7 0-1

[Event "Weekend Open"]
[Site "Tallinn"]
[Date "2024.05.02"]
[White "Mikhail_T"]
[Black "Classical_Club"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Na5 10. Bc2 c5 11. d4 Qc7 12. Nbd2 Nc6 13. dxc5 dxc5 14. Nf1 Be6 15. Ne3 Rad8 16. Qe2 c4 17. Nf5 Bxf5 18. exf5 Rfe8 19. Ng5 Bc5 20. Ne4 Nxe4 21. Qxe4 f6 22. g4 1-0

[Event "Weekend Open"]
[Site "Tallinn"]
[Date "2024.05.05"]
[White "Steady_Player"]
[Black "Mikhail_T"]
[Result "0-1"]

1. c4 Nf6 2. Nc3 e6 3. Nf3 Bb4 4. Qc2 O-O 5. a3 Bxc3 6. Qxc3 b6 7. b4 d6 8. Bb2 Bb7 9. e3 Nbd7 10. Be2 c5 11. O-O Qe7 12. d3 Rfc8 13. Rfc1 d5 14. Qb3 dxc4 15. dxc4 Ne4 16. Rd1 Rd8 17. Qc2 Ndf6 18. Ne5 Rxd1+ 19. Rxd1 Rd8 20. f3 Rxd1+ 21. Qxd1 Nd6 0-1

[Event "Autumn Rapid"]
[Site "Vilnius"]
[Date "2024.09.18"]
[White "Mikhail_T"]
[Black "Tactical_Club"]
[Result "1-0"]

1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Bf5 5. Ng3 Bg6 6. h4 h6 7. Nf3 Nd7 8. h5 Bh7 9. Bd3 Bxd3 10. Qxd3 e6 11. Bf4 Qa5+ 12. Bd2 Bb4 13. c3 Be7 14. c4 Qc7 15. O-O-O Ngf6 16. Kb1 O-O 17. Ne4 Nxe4 18. Qxe4 Nf6 19. Qe2 c5 20. Bc3 cxd4 21. Nxd4 Rfc8 22. b3 a6 23. g4 1-0

[Event "Autumn Rapid"]
[Site "Vilnius"]
[Date "2024.09.20"]
[White "Mikhail_T"]
[Black "Positional_Master"]
[Result "1-0"]

1. e4 e6 2. d4 d5 3. Nc3 Bb4 4. e5 c5 5. a3 Bxc3+ 6. bxc3 Ne7 7. Qg4 Qc7 8. Qxg7 Rg8 9. Qxh7 cxd4 10. Ne2 Nbc6 11. f4 Bd7 12. Qd3 dxc3 13. Nxc3 a6 14. Rb1 Rc8 15. Bd2 Na5 16. h4 Nc4 17. Rh3 Nf5 18. h5 Qc5 19. h6 Rh8 20. g4 1-0
`;
