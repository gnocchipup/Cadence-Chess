import { Chess } from 'chess.js';
import { POLYGLOT_RANDOM_64 } from './polyglotKeys';
import { parseMultiGamePgn } from './pgnUtils';

export interface PolyglotMoveEntry {
  key: bigint;
  rawMove: number;
  uci: string;
  weight: number;
  learn: number;
}

export interface PolyglotCandidate {
  uci: string;
  weight: number;
  probability: number;
}

const FILES = 'abcdefgh';
const PROMO_CHARS = ['', 'n', 'b', 'r', 'q'] as const;

const PIECE_TO_POLYGLOT_KIND: Record<string, number> = {
  p: 0, // black pawn
  P: 1, // white pawn
  n: 2,
  N: 3,
  b: 4,
  B: 5,
  r: 6,
  R: 7,
  q: 8,
  Q: 9,
  k: 10,
  K: 11,
};

/**
 * Computes the official 64-bit Polyglot Zobrist key for any FEN string.
 * Matches standard Polyglot test vectors:
 *   startpos -> 0x463b96181691fc9cn
 *   1. e4    -> 0x823c9b50fd114196n
 */
export function computePolyglotZobristKey(fen: string): bigint {
  const parts = fen.trim().split(/\s+/);
  if (parts.length < 4) {
    throw new Error(`Invalid FEN for Polyglot hash: ${fen}`);
  }
  const [boardPart, turnPart, castlingPart, epPart] = parts;
  const rows = boardPart.split('/');
  if (rows.length !== 8) {
    throw new Error(`Invalid FEN board ranks: ${boardPart}`);
  }

  let hash = 0n;
  let epFile = -1;
  let epRank = -1;
  if (epPart !== '-' && epPart.length === 2) {
    epFile = epPart.charCodeAt(0) - 97;
    epRank = epPart.charCodeAt(1) - 49;
  }

  let canTakeEp = false;

  for (let i = 0; i < 8; i++) {
    const rank = 7 - i; // 7 down to 0
    let file = 0;
    for (const ch of rows[i]) {
      const code = ch.charCodeAt(0);
      if (code >= 49 && code <= 56) {
        file += code - 48;
      } else {
        const kind = PIECE_TO_POLYGLOT_KIND[ch];
        if (kind === undefined) {
          throw new Error(`Invalid FEN piece: ${ch}`);
        }
        hash ^= POLYGLOT_RANDOM_64[64 * kind + 8 * rank + file];

        // Polyglot only hashes en-passant if an enemy pawn can actually capture en-passant
        if (ch === 'p' && epRank === 2 && rank === 3 && Math.abs(file - epFile) === 1) {
          canTakeEp = true;
        }
        if (ch === 'P' && epRank === 5 && rank === 4 && Math.abs(file - epFile) === 1) {
          canTakeEp = true;
        }
        file++;
      }
    }
  }

  if (canTakeEp && epFile >= 0 && epFile < 8) {
    hash ^= POLYGLOT_RANDOM_64[772 + epFile];
  }

  if (castlingPart.includes('K')) hash ^= POLYGLOT_RANDOM_64[768];
  if (castlingPart.includes('Q')) hash ^= POLYGLOT_RANDOM_64[769];
  if (castlingPart.includes('k')) hash ^= POLYGLOT_RANDOM_64[770];
  if (castlingPart.includes('q')) hash ^= POLYGLOT_RANDOM_64[771];

  if (turnPart === 'w') {
    hash ^= POLYGLOT_RANDOM_64[780];
  }

  return hash;
}

export function decodePolyglotMove(rawMove: number): string {
  const toFile = rawMove & 0x7;
  const toRank = (rawMove >> 3) & 0x7;
  const fromFile = (rawMove >> 6) & 0x7;
  const fromRank = (rawMove >> 9) & 0x7;
  const promo = (rawMove >> 12) & 0x7;

  const fromSq = `${FILES[fromFile]}${fromRank + 1}`;
  let toSq = `${FILES[toFile]}${toRank + 1}`;

  // Standard Polyglot encodes castling as king-captures-rook
  if (fromSq === 'e1' && toSq === 'h1') toSq = 'g1';
  else if (fromSq === 'e1' && toSq === 'a1') toSq = 'c1';
  else if (fromSq === 'e8' && toSq === 'h8') toSq = 'g8';
  else if (fromSq === 'e8' && toSq === 'a8') toSq = 'c8';

  const promoStr = promo > 0 && promo <= 4 ? PROMO_CHARS[promo] : '';
  return `${fromSq}${toSq}${promoStr}`;
}

export function encodePolyglotMove(uci: string, isCastling: boolean): number {
  const fromFile = uci.charCodeAt(0) - 97;
  const fromRank = uci.charCodeAt(1) - 49;
  let toFile = uci.charCodeAt(2) - 97;
  const toRank = uci.charCodeAt(3) - 49;

  if (isCastling) {
    if (uci === 'e1g1') toFile = 7; // h1
    else if (uci === 'e1c1') toFile = 0; // a1
    else if (uci === 'e8g8') toFile = 7; // h8
    else if (uci === 'e8c8') toFile = 0; // a8
  }

  let promo = 0;
  if (uci.length === 5) {
    const p = uci[4].toLowerCase();
    promo = PROMO_CHARS.indexOf(p as (typeof PROMO_CHARS)[number]);
    if (promo < 0) promo = 0;
  }

  return (promo << 12) | (fromRank << 9) | (fromFile << 6) | (toRank << 3) | toFile;
}

export function parsePolyglotEntryCount(bytes: Uint8Array): number {
  return Math.floor(bytes.byteLength / 16);
}

/**
 * Binary-searches a standard 16-byte-stride sorted Polyglot .bin buffer for moves matching `fen`.
 */
export function lookupPolyglotMoves(bytes: Uint8Array, fen: string, weightPower = 0.75): PolyglotCandidate[] {
  const count = Math.floor(bytes.byteLength / 16);
  if (count === 0) return [];

  const targetKey = computePolyglotZobristKey(fen);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Lower-bound binary search for targetKey
  let lo = 0;
  let hi = count - 1;
  let firstIdx = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const key = view.getBigUint64(mid * 16, false);
    if (key === targetKey) {
      firstIdx = mid;
      hi = mid - 1;
    } else if (key < targetKey) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (firstIdx === -1) return [];

  const entries: { uci: string; weight: number }[] = [];
  let idx = firstIdx;
  while (idx < count) {
    const offset = idx * 16;
    const key = view.getBigUint64(offset, false);
    if (key !== targetKey) break;
    const rawMove = view.getUint16(offset + 8, false);
    const weight = view.getUint16(offset + 10, false);
    entries.push({ uci: decodePolyglotMove(rawMove), weight: Math.max(1, weight) });
    idx++;
  }

  // Filter to legal moves on the current board (guards against castling quirk on non-castling moves)
  const chess = new Chess(fen);
  const legalUcis = new Set(
    chess.moves({ verbose: true }).map((m) => `${m.from}${m.to}${m.promotion ?? ''}`)
  );
  const valid = entries.filter((e) => legalUcis.has(e.uci));
  if (valid.length === 0) return [];

  const weighted = valid.map((e) => ({
    uci: e.uci,
    weight: e.weight,
    adjusted: Math.pow(e.weight, weightPower),
  }));
  const total = weighted.reduce((sum, item) => sum + item.adjusted, 0);

  return weighted
    .map((item) => ({
      uci: item.uci,
      weight: item.weight,
      probability: total > 0 ? item.adjusted / total : 1 / weighted.length,
    }))
    .sort((a, b) => b.weight - a.weight);
}

export function pickWeightedPolyglotMove(
  candidates: PolyglotCandidate[],
  rng: () => number = Math.random
): PolyglotCandidate | null {
  if (candidates.length === 0) return null;
  const r = rng();
  let acc = 0;
  for (const c of candidates) {
    acc += c.probability;
    if (r <= acc) return c;
  }
  return candidates[0];
}

/**
 * Generates a valid, sorted Polyglot .bin opening book Uint8Array directly from PGN games.
 * If `targetPlayer` is provided, only records moves played by that player (matching their repertoire).
 */
export function buildPolyglotBookFromPgn(
  pgnText: string,
  targetPlayer?: string,
  maxPlies = 24
): { bytes: Uint8Array; entryCount: number; gamesUsed: number } {
  const games = parseMultiGamePgn(pgnText);
  const targetLower = targetPlayer?.trim().toLowerCase() || '';

  // Map keyHex + ":" + rawMove -> frequency count
  const freqMap = new Map<string, { key: bigint; rawMove: number; count: number }>();
  let gamesUsed = 0;

  for (const game of games) {
    const white = (game.headers.White || '').trim().toLowerCase();
    const black = (game.headers.Black || '').trim().toLowerCase();
    const includeWhite = !targetLower || white === targetLower || white.includes(targetLower);
    const includeBlack = !targetLower || black === targetLower || black.includes(targetLower);
    if (!includeWhite && !includeBlack) continue;

    gamesUsed++;
    const chess = new Chess();
    const limit = Math.min(maxPlies, game.moves.length);

    for (let ply = 0; ply < limit; ply++) {
      const turn = chess.turn();
      const shouldRecord = (turn === 'w' && includeWhite) || (turn === 'b' && includeBlack);
      const fenBefore = chess.fen();

      let moveResult;
      try {
        moveResult = chess.move(game.moves[ply]);
      } catch {
        break;
      }
      if (!moveResult) break;

      if (shouldRecord) {
        const key = computePolyglotZobristKey(fenBefore);
        const uci = `${moveResult.from}${moveResult.to}${moveResult.promotion ?? ''}`;
        const isCastling = moveResult.isKingsideCastle() || moveResult.isQueensideCastle();
        const rawMove = encodePolyglotMove(uci, isCastling);
        const composite = `${key.toString(16)}:${rawMove}`;
        const existing = freqMap.get(composite);
        if (existing) {
          existing.count++;
        } else {
          freqMap.set(composite, { key, rawMove, count: 1 });
        }
      }
    }
  }

  // Sort by 64-bit unsigned key ascending, then weight descending
  const records = [...freqMap.values()].sort((a, b) => {
    if (a.key < b.key) return -1;
    if (a.key > b.key) return 1;
    return b.count - a.count;
  });

  const maxCount = records.reduce((m, r) => Math.max(m, r.count), 1);
  const bytes = new Uint8Array(records.length * 16);
  const view = new DataView(bytes.buffer);

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    const offset = i * 16;
    const normalizedWeight = Math.min(65535, Math.max(1, Math.round((rec.count / maxCount) * 1000) + rec.count));
    view.setBigUint64(offset, rec.key, false);
    view.setUint16(offset + 8, rec.rawMove, false);
    view.setUint16(offset + 10, normalizedWeight, false);
    view.setUint32(offset + 12, 0, false);
  }

  return { bytes, entryCount: records.length, gamesUsed };
}
