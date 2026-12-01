import { Chess, type Move, type PieceSymbol } from 'chess.js';

/**
 * Pure Material-Only Alpha-Beta + Quiescence Tactics Engine (0x88 board).
 * Intentionally contains ZERO positional heuristics (no PSTs, mobility, or space evals)
 * so no positional advice leaks into human motif selection — it strictly detects
 * hanging pieces, tactical losses, and mate blunders up to N plies.
 */

const EMPTY = 0;
const WP = 1, WN = 2, WB = 3, WR = 4, WQ = 5, WK = 6;
const BP = -1, BN = -2, BB = -3, BR = -4, BQ = -5, BK = -6;

const PIECE_CP = [0, 100, 300, 300, 500, 900, 20000];
const MATE_CP = 100000;

const KNIGHT_OFFSETS = [-33, -31, -18, -14, 14, 18, 31, 33];
const BISHOP_OFFSETS = [-17, -15, 15, 17];
const ROOK_OFFSETS = [-16, -1, 1, 16];
const KING_OFFSETS = [-17, -16, -15, -1, 1, 15, 16, 17];

function sqStrTo0x88(sq: string): number {
  const file = sq.charCodeAt(0) - 97;
  const rank = sq.charCodeAt(1) - 49; // 0..7 (rank 1..8)
  const row = 7 - rank; // 0x88 row 0 = rank 8
  return (row << 4) | file;
}

function charToPiece(ch: string): number {
  switch (ch) {
    case 'P': return WP;
    case 'N': return WN;
    case 'B': return WB;
    case 'R': return WR;
    case 'Q': return WQ;
    case 'K': return WK;
    case 'p': return BP;
    case 'n': return BN;
    case 'b': return BB;
    case 'r': return BR;
    case 'q': return BQ;
    case 'k': return BK;
    default: return EMPTY;
  }
}

function promoTypeToAbs(p?: PieceSymbol): number {
  switch (p) {
    case 'q': return 5;
    case 'r': return 4;
    case 'b': return 3;
    case 'n': return 2;
    default: return 0;
  }
}

interface SearchBoard {
  squares: Int8Array;
  turn: 1 | -1;
  castling: number; // 1=WK, 2=WQ, 4=BK, 8=BQ
  epSq: number; // -1 or 0x88 index
  wKingSq: number;
  bKingSq: number;
  materialWhiteCp: number; // White material - Black material (from White's perspective)
  nodes: number;
  maxNodes: number;
  aborted: boolean;
}

function parseFenToSearchBoard(fen: string, maxNodes: number): SearchBoard {
  const parts = fen.split(' ');
  const placement = parts[0];
  const turnStr = parts[1] || 'w';
  const castleStr = parts[2] || '-';
  const epStr = parts[3] || '-';

  const squares = new Int8Array(128);
  let wKingSq = -1;
  let bKingSq = -1;
  let materialWhiteCp = 0;

  let row = 0;
  let col = 0;
  for (let i = 0; i < placement.length; i++) {
    const ch = placement[i];
    if (ch === '/') {
      row++;
      col = 0;
    } else if (ch >= '1' && ch <= '8') {
      col += Number(ch);
    } else {
      const sq = (row << 4) | col;
      const piece = charToPiece(ch);
      squares[sq] = piece;
      if (piece === WK) wKingSq = sq;
      else if (piece === BK) bKingSq = sq;
      else if (piece > 0) materialWhiteCp += PIECE_CP[piece];
      else if (piece < 0) materialWhiteCp -= PIECE_CP[-piece];
      col++;
    }
  }

  let castling = 0;
  if (castleStr.includes('K')) castling |= 1;
  if (castleStr.includes('Q')) castling |= 2;
  if (castleStr.includes('k')) castling |= 4;
  if (castleStr.includes('q')) castling |= 8;

  const epSq = epStr !== '-' && epStr.length === 2 ? sqStrTo0x88(epStr) : -1;

  return {
    squares,
    turn: turnStr === 'w' ? 1 : -1,
    castling,
    epSq,
    wKingSq,
    bKingSq,
    materialWhiteCp,
    nodes: 0,
    maxNodes,
    aborted: false,
  };
}

function isSquareAttacked(b: SearchBoard, sq: number, byColor: 1 | -1): boolean {
  const squares = b.squares;

  // Pawn attacks (looking backwards from sq to pawn origin)
  const pawnPiece = byColor === 1 ? WP : BP;
  const pawnDir = byColor === 1 ? 16 : -16; // White pawns sit one row below (+16 in 0x88)
  const p1 = sq + pawnDir - 1;
  if ((p1 & 0x88) === 0 && squares[p1] === pawnPiece) return true;
  const p2 = sq + pawnDir + 1;
  if ((p2 & 0x88) === 0 && squares[p2] === pawnPiece) return true;

  // Knight attacks
  const knightPiece = byColor * WN;
  for (let i = 0; i < 8; i++) {
    const to = sq + KNIGHT_OFFSETS[i];
    if ((to & 0x88) === 0 && squares[to] === knightPiece) return true;
  }

  // King attacks
  const kingPiece = byColor * WK;
  for (let i = 0; i < 8; i++) {
    const to = sq + KING_OFFSETS[i];
    if ((to & 0x88) === 0 && squares[to] === kingPiece) return true;
  }

  // Diagonal rays (Bishop / Queen)
  const bishopPiece = byColor * WB;
  const queenPiece = byColor * WQ;
  for (let i = 0; i < 4; i++) {
    const off = BISHOP_OFFSETS[i];
    let to = sq + off;
    while ((to & 0x88) === 0) {
      const p = squares[to];
      if (p !== EMPTY) {
        if (p === bishopPiece || p === queenPiece) return true;
        break;
      }
      to += off;
    }
  }

  // Orthogonal rays (Rook / Queen)
  const rookPiece = byColor * WR;
  for (let i = 0; i < 4; i++) {
    const off = ROOK_OFFSETS[i];
    let to = sq + off;
    while ((to & 0x88) === 0) {
      const p = squares[to];
      if (p !== EMPTY) {
        if (p === rookPiece || p === queenPiece) return true;
        break;
      }
      to += off;
    }
  }

  return false;
}

// Move encoding in 32-bit integer:
// bits 0..7: from (0x88)
// bits 8..15: to (0x88)
// bits 16..18: promo abs piece (0 or 2..5)
// bit 19: ep capture
// bit 20: castling
function encodeMove(from: number, to: number, promo = 0, isEp = 0, isCastle = 0): number {
  return from | (to << 8) | (promo << 16) | (isEp << 19) | (isCastle << 20);
}

function generatePseudoMoves(b: SearchBoard, capturesOnly: boolean, out: number[]): void {
  const squares = b.squares;
  const turn = b.turn;
  const pawnStep = turn === 1 ? -16 : 16;
  const startRow = turn === 1 ? 6 : 1;
  const promoRow = turn === 1 ? 0 : 7;

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const from = (row << 4) | col;
      const piece = squares[from];
      if (piece === EMPTY || (piece > 0 ? 1 : -1) !== turn) continue;
      const absP = piece > 0 ? piece : -piece;

      if (absP === 1) {
        // Pawn captures
        for (const capOff of [pawnStep - 1, pawnStep + 1]) {
          const to = from + capOff;
          if ((to & 0x88) !== 0) continue;
          const target = squares[to];
          const toRow = to >> 4;
          if (target !== EMPTY && (target > 0 ? 1 : -1) !== turn) {
            if (toRow === promoRow) {
              out.push(encodeMove(from, to, WQ));
              out.push(encodeMove(from, to, WN));
            } else {
              out.push(encodeMove(from, to));
            }
          } else if (to === b.epSq) {
            out.push(encodeMove(from, to, 0, 1));
          }
        }

        // Pawn pushes
        const one = from + pawnStep;
        if ((one & 0x88) === 0 && squares[one] === EMPTY) {
          const oneRow = one >> 4;
          if (oneRow === promoRow) {
            // Queen promotion affects material immediately, include in capturesOnly too
            out.push(encodeMove(from, one, WQ));
            if (!capturesOnly) out.push(encodeMove(from, one, WN));
          } else if (!capturesOnly) {
            out.push(encodeMove(from, one));
            if (row === startRow) {
              const two = one + pawnStep;
              if (squares[two] === EMPTY) {
                out.push(encodeMove(from, two));
              }
            }
          }
        }
      } else if (absP === 2) {
        for (let i = 0; i < 8; i++) {
          const to = from + KNIGHT_OFFSETS[i];
          if ((to & 0x88) !== 0) continue;
          const target = squares[to];
          if (target === EMPTY) {
            if (!capturesOnly) out.push(encodeMove(from, to));
          } else if ((target > 0 ? 1 : -1) !== turn) {
            out.push(encodeMove(from, to));
          }
        }
      } else if (absP === 6) {
        for (let i = 0; i < 8; i++) {
          const to = from + KING_OFFSETS[i];
          if ((to & 0x88) !== 0) continue;
          const target = squares[to];
          if (target === EMPTY) {
            if (!capturesOnly) out.push(encodeMove(from, to));
          } else if ((target > 0 ? 1 : -1) !== turn) {
            out.push(encodeMove(from, to));
          }
        }
        // Castling
        if (!capturesOnly) {
          if (turn === 1 && from === 0x74) {
            if (
              (b.castling & 1) &&
              squares[0x75] === EMPTY &&
              squares[0x76] === EMPTY &&
              squares[0x77] === WR &&
              !isSquareAttacked(b, 0x74, -1) &&
              !isSquareAttacked(b, 0x75, -1)
            ) {
              out.push(encodeMove(0x74, 0x76, 0, 0, 1));
            }
            if (
              (b.castling & 2) &&
              squares[0x73] === EMPTY &&
              squares[0x72] === EMPTY &&
              squares[0x71] === EMPTY &&
              squares[0x70] === WR &&
              !isSquareAttacked(b, 0x74, -1) &&
              !isSquareAttacked(b, 0x73, -1)
            ) {
              out.push(encodeMove(0x74, 0x72, 0, 0, 1));
            }
          } else if (turn === -1 && from === 0x04) {
            if (
              (b.castling & 4) &&
              squares[0x05] === EMPTY &&
              squares[0x06] === EMPTY &&
              squares[0x07] === BR &&
              !isSquareAttacked(b, 0x04, 1) &&
              !isSquareAttacked(b, 0x05, 1)
            ) {
              out.push(encodeMove(0x04, 0x06, 0, 0, 1));
            }
            if (
              (b.castling & 8) &&
              squares[0x03] === EMPTY &&
              squares[0x02] === EMPTY &&
              squares[0x01] === EMPTY &&
              squares[0x00] === BR &&
              !isSquareAttacked(b, 0x04, 1) &&
              !isSquareAttacked(b, 0x03, 1)
            ) {
              out.push(encodeMove(0x04, 0x02, 0, 0, 1));
            }
          }
        }
      } else {
        const dirs = absP === 3 ? BISHOP_OFFSETS : absP === 4 ? ROOK_OFFSETS : KING_OFFSETS;
        for (let i = 0; i < dirs.length; i++) {
          const off = dirs[i];
          let to = from + off;
          while ((to & 0x88) === 0) {
            const target = squares[to];
            if (target === EMPTY) {
              if (!capturesOnly) out.push(encodeMove(from, to));
            } else {
              if ((target > 0 ? 1 : -1) !== turn) {
                out.push(encodeMove(from, to));
              }
              break;
            }
            to += off;
          }
        }
      }
    }
  }
}

interface UndoState {
  move: number;
  movedPiece: number;
  captured: number;
  prevCastling: number;
  prevEpSq: number;
  prevMaterialCp: number;
  prevWKing: number;
  prevBKing: number;
}

function makeMove(b: SearchBoard, move: number): UndoState | null {
  const from = move & 0xff;
  const to = (move >> 8) & 0xff;
  const promo = (move >> 16) & 0x7;
  const isEp = (move >> 19) & 1;
  const isCastle = (move >> 20) & 1;

  const squares = b.squares;
  const movedPiece = squares[from];
  const turn = b.turn;
  const captured = isEp ? -turn * WP : squares[to];

  const undo: UndoState = {
    move,
    movedPiece,
    captured,
    prevCastling: b.castling,
    prevEpSq: b.epSq,
    prevMaterialCp: b.materialWhiteCp,
    prevWKing: b.wKingSq,
    prevBKing: b.bKingSq,
  };

  // Update board
  squares[from] = EMPTY;
  if (isEp) {
    const epCapSq = to + (turn === 1 ? 16 : -16);
    squares[epCapSq] = EMPTY;
  }

  const placedPiece = promo ? turn * promo : movedPiece;
  squares[to] = placedPiece;

  // Material delta (from White's perspective)
  if (captured !== EMPTY) {
    const capAbs = captured > 0 ? captured : -captured;
    b.materialWhiteCp -= (captured > 0 ? 1 : -1) * PIECE_CP[capAbs];
  }
  if (promo) {
    b.materialWhiteCp += turn * (PIECE_CP[promo] - PIECE_CP[WP]);
  }

  // King square & castling rook move
  if (movedPiece === WK) {
    b.wKingSq = to;
    b.castling &= ~(1 | 2);
  } else if (movedPiece === BK) {
    b.bKingSq = to;
    b.castling &= ~(4 | 8);
  }

  if (isCastle) {
    if (to === 0x76) {
      squares[0x77] = EMPTY;
      squares[0x75] = WR;
    } else if (to === 0x72) {
      squares[0x70] = EMPTY;
      squares[0x73] = WR;
    } else if (to === 0x06) {
      squares[0x07] = EMPTY;
      squares[0x05] = BR;
    } else if (to === 0x02) {
      squares[0x00] = EMPTY;
      squares[0x03] = BR;
    }
  }

  // Revoke castling if rook moved or captured on corner
  if (from === 0x77 || to === 0x77) b.castling &= ~1;
  if (from === 0x70 || to === 0x70) b.castling &= ~2;
  if (from === 0x07 || to === 0x07) b.castling &= ~4;
  if (from === 0x00 || to === 0x00) b.castling &= ~8;

  // En passant target
  const absP = movedPiece > 0 ? movedPiece : -movedPiece;
  if (absP === 1 && Math.abs(to - from) === 32) {
    b.epSq = (from + to) >> 1;
  } else {
    b.epSq = -1;
  }

  // Verify mover's own king is not left in check
  const ownKingSq = turn === 1 ? b.wKingSq : b.bKingSq;
  if (ownKingSq < 0 || isSquareAttacked(b, ownKingSq, (turn === 1 ? -1 : 1))) {
    // Revert immediately
    unmakeMove(b, undo);
    return null;
  }

  b.turn = turn === 1 ? -1 : 1;
  return undo;
}

function unmakeMove(b: SearchBoard, undo: UndoState): void {
  const move = undo.move;
  const from = move & 0xff;
  const to = (move >> 8) & 0xff;
  const isEp = (move >> 19) & 1;
  const isCastle = (move >> 20) & 1;
  const turn: 1 | -1 = undo.movedPiece > 0 ? 1 : -1;

  b.turn = turn;
  b.castling = undo.prevCastling;
  b.epSq = undo.prevEpSq;
  b.materialWhiteCp = undo.prevMaterialCp;
  b.wKingSq = undo.prevWKing;
  b.bKingSq = undo.prevBKing;

  b.squares[from] = undo.movedPiece;
  if (isEp) {
    b.squares[to] = EMPTY;
    const epCapSq = to + (turn === 1 ? 16 : -16);
    b.squares[epCapSq] = undo.captured;
  } else {
    b.squares[to] = undo.captured;
  }

  if (isCastle) {
    if (to === 0x76) {
      b.squares[0x75] = EMPTY;
      b.squares[0x77] = WR;
    } else if (to === 0x72) {
      b.squares[0x73] = EMPTY;
      b.squares[0x70] = WR;
    } else if (to === 0x06) {
      b.squares[0x05] = EMPTY;
      b.squares[0x07] = BR;
    } else if (to === 0x02) {
      b.squares[0x03] = EMPTY;
      b.squares[0x00] = BR;
    }
  }
}

function scoreMoveOrder(b: SearchBoard, move: number): number {
  const from = move & 0xff;
  const to = (move >> 8) & 0xff;
  const promo = (move >> 16) & 0x7;
  const isEp = (move >> 19) & 1;
  const target = isEp ? WP : b.squares[to];
  let score = 0;
  if (target !== EMPTY) {
    const capAbs = target > 0 ? target : -target;
    const attAbs = b.squares[from] > 0 ? b.squares[from] : -b.squares[from];
    score += 10000 + PIECE_CP[capAbs] * 10 - PIECE_CP[attAbs];
  }
  if (promo) score += 9000 + PIECE_CP[promo];
  return score;
}

function sortMoves(b: SearchBoard, moves: number[]): void {
  if (moves.length <= 1) return;
  const scores = moves.map((m) => scoreMoveOrder(b, m));
  const indices = moves.map((_, idx) => idx);
  indices.sort((a, idxB) => scores[idxB] - scores[a]);
  const copy = indices.map((idx) => moves[idx]);
  for (let i = 0; i < moves.length; i++) moves[i] = copy[i];
}

function quiescence(b: SearchBoard, alpha: number, beta: number, qDepth: number): number {
  b.nodes++;
  if (b.nodes >= b.maxNodes) {
    b.aborted = true;
    return b.turn * b.materialWhiteCp;
  }

  const standPat = b.turn * b.materialWhiteCp;
  if (standPat >= beta) return beta;
  if (alpha < standPat) alpha = standPat;
  if (qDepth <= 0) return alpha;

  const caps: number[] = [];
  generatePseudoMoves(b, true, caps);
  sortMoves(b, caps);

  for (let i = 0; i < caps.length; i++) {
    const undo = makeMove(b, caps[i]);
    if (!undo) continue;
    const score = -quiescence(b, -beta, -alpha, qDepth - 1);
    unmakeMove(b, undo);
    if (b.aborted) return alpha;

    if (score >= beta) return beta;
    if (score > alpha) alpha = score;
  }
  return alpha;
}

function alphaBeta(
  b: SearchBoard,
  depth: number,
  alpha: number,
  beta: number,
  plyFromRoot: number
): number {
  if (depth <= 0) {
    return quiescence(b, alpha, beta, 4);
  }

  b.nodes++;
  if (b.nodes >= b.maxNodes) {
    b.aborted = true;
    return b.turn * b.materialWhiteCp;
  }

  const moves: number[] = [];
  generatePseudoMoves(b, false, moves);
  sortMoves(b, moves);

  let legalCount = 0;
  let best = -MATE_CP - 100;

  for (let i = 0; i < moves.length; i++) {
    const undo = makeMove(b, moves[i]);
    if (!undo) continue;
    legalCount++;
    const score = -alphaBeta(b, depth - 1, -beta, -alpha, plyFromRoot + 1);
    unmakeMove(b, undo);
    if (b.aborted) return best > -MATE_CP ? best : alpha;

    if (score > best) best = score;
    if (score > alpha) alpha = score;
    if (alpha >= beta) break;
  }

  if (legalCount === 0) {
    const ownKingSq = b.turn === 1 ? b.wKingSq : b.bKingSq;
    const inCheck = ownKingSq >= 0 && isSquareAttacked(b, ownKingSq, b.turn === 1 ? -1 : 1);
    return inCheck ? -MATE_CP + plyFromRoot : 0;
  }

  return best;
}

export interface MaterialMoveEval {
  uci: string;
  /** Material balance in pawns from the side-to-move's perspective after `depthPly` lookahead */
  materialPawns: number;
  /** Difference relative to the best material-preserving move (`<= 0`) */
  lossVsBestPawns: number;
}

export interface MaterialFilterResult {
  evalsByUci: Record<string, MaterialMoveEval>;
  bestMaterialPawns: number;
  keptUcis: Set<string>;
}

/**
 * Evaluates every legal root move in `fen` using ONLY pure material + checkmate lookahead
 * up to `depthPly` total plies (1 = bot move + capture quiescence, 2 = bot + opponent reply, etc.).
 * Keeps moves whose material score is within `tolerancePawns` (e.g. -2.0) of the best move.
 */
export function evaluateMaterialFilter(
  fen: string,
  depthPly: number,
  tolerancePawns: number,
  precomputedLegalMoves?: Move[]
): MaterialFilterResult {
  const chess = new Chess(fen);
  const legalMoves = precomputedLegalMoves ?? chess.moves({ verbose: true });
  const evalsByUci: Record<string, MaterialMoveEval> = {};
  const keptUcis = new Set<string>();

  if (legalMoves.length === 0) {
    return { evalsByUci, bestMaterialPawns: 0, keptUcis };
  }

  const clampedPly = Math.max(0, Math.min(6, Math.round(depthPly)));
  if (clampedPly === 0) {
    for (const m of legalMoves) {
      const uci = `${m.from}${m.to}${m.promotion ?? ''}`;
      evalsByUci[uci] = { uci, materialPawns: 0, lossVsBestPawns: 0 };
      keptUcis.add(uci);
    }
    return { evalsByUci, bestMaterialPawns: 0, keptUcis };
  }

  // Node budget scales cleanly with ply while staying snappy in browser UI
  const maxNodesPerMove = clampedPly <= 2 ? 4000 : clampedPly <= 3 ? 12000 : clampedPly === 4 ? 22000 : 32000;
  const board = parseFenToSearchBoard(fen, maxNodesPerMove);
  const rootColor = board.turn;

  const rawResults: { uci: string; cp: number }[] = [];
  let bestCp = -MATE_CP - 1000;

  for (const m of legalMoves) {
    const uci = `${m.from}${m.to}${m.promotion ?? ''}`;
    const from88 = sqStrTo0x88(m.from);
    const to88 = sqStrTo0x88(m.to);
    const promo = promoTypeToAbs(m.promotion);
    const isEp = m.isEnPassant() ? 1 : 0;
    const isCastle = m.isKingsideCastle() || m.isQueensideCastle() ? 1 : 0;
    const encoded = encodeMove(from88, to88, promo, isEp, isCastle);

    board.nodes = 0;
    board.aborted = false;
    const undo = makeMove(board, encoded);
    let scoreCp: number;
    if (!undo) {
      scoreCp = rootColor * board.materialWhiteCp;
    } else {
      // Remaining depth after root move = clampedPly - 1
      scoreCp = -alphaBeta(board, clampedPly - 1, -MATE_CP - 500, MATE_CP + 500, 1);
      unmakeMove(board, undo);
    }

    if (scoreCp > bestCp) bestCp = scoreCp;
    rawResults.push({ uci, cp: scoreCp });
  }

  const bestMaterialPawns = Number((bestCp / 100).toFixed(2));
  const tolCp = Math.min(0, tolerancePawns) * 100 - 1; // small epsilon for float rounding

  for (const r of rawResults) {
    const materialPawns = Number((r.cp / 100).toFixed(2));
    const lossVsBestPawns = Number(((r.cp - bestCp) / 100).toFixed(2));
    evalsByUci[r.uci] = { uci: r.uci, materialPawns, lossVsBestPawns };
    if (r.cp - bestCp >= tolCp) {
      keptUcis.add(r.uci);
    }
  }

  // Always guarantee at least 1 move remains
  if (keptUcis.size === 0 && rawResults.length > 0) {
    rawResults.sort((a, b) => b.cp - a.cp);
    keptUcis.add(rawResults[0].uci);
  }

  return { evalsByUci, bestMaterialPawns, keptUcis };
}
