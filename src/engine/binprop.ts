import { Chess, type Move, type PieceSymbol, type Square } from 'chess.js';
import type {
  BinpropCategory,
  BinpropKey,
  GamePhase,
  MotifProfile,
  PlayerColor,
  PositionFeatures,
} from '../types/chess';
import { parseMultiGamePgn } from './pgnUtils';

export const BINPROP_KEYS: readonly BinpropKey[] = [
  // Tactics & Forcing (12)
  'isCapture',
  'isRecapture',
  'isCheck',
  'isDiscoveredCheck',
  'isDoubleAttackOrFork',
  'isPinCreation',
  'isSkewerOrXray',
  'isCaptureUndefended',
  'isWinningExchange',
  'isTradeEqual',
  'isSacrificeOrHanging',
  'isPromotion',
  // Pawn Structure & Breaks (10)
  'isCentralPawnPush',
  'isFlankPawnPush',
  'isPawnBreak',
  'isPassedPawnPush',
  'isCreatesPassedPawn',
  'isPawnRepair',
  'isOutpostCreation',
  'isFianchettoPawnPush',
  'isPawnShieldPush',
  'isPawnCaptureTowardCenter',
  // Piece Activity & Geometry (12)
  'isPieceDevelopment',
  'isKnightToCenter',
  'isKnightRimMove',
  'isBishopLongDiagonal',
  'isBishopPairPreserved',
  'isRookOpenFile',
  'isRookSemiOpenFile',
  'isRookSeventhRank',
  'isRookDoubling',
  'isQueenMove',
  'isEarlyQueenMove',
  'isCentralization',
  // King Safety, Defense & Prophylaxis (8)
  'isCastling',
  'isKingsideCastle',
  'isQueensideCastle',
  'isKingZoneAttack',
  'isKingMove',
  'isKingEndgameActivation',
  'isDefendsAttackedPiece',
  'isGuardsFriendlyPiece',
  // Dynamics, Space & Tempo (6)
  'isForwardMove',
  'isRetreat',
  'isInvasionEnemyHalf',
  'isBackRankMove',
  'isAttacksQueen',
  'isClearanceOrLineOpen',
] as const;

export const BINPROP_LABELS: Record<BinpropKey, string> = {
  isCapture: 'Captures',
  isRecapture: 'Immediate Recaptures',
  isCheck: 'Checks',
  isDiscoveredCheck: 'Discovered Checks',
  isDoubleAttackOrFork: 'Forks / Double Attacks',
  isPinCreation: 'Creates Pin',
  isSkewerOrXray: 'Skewer / X-Ray Alignment',
  isCaptureUndefended: 'Captures Hanging Piece',
  isWinningExchange: 'Winning Material Exchange',
  isTradeEqual: 'Equal Material Trades',
  isSacrificeOrHanging: 'Speculative / Sacrifice',
  isPromotion: 'Pawn Promotions',

  isCentralPawnPush: 'Central Pawn Push (c/d/e)',
  isFlankPawnPush: 'Flank Pawn Storm (a/b/g/h)',
  isPawnBreak: 'Pawn Break / Lever',
  isPassedPawnPush: 'Passed Pawn Advance',
  isCreatesPassedPawn: 'Creates Passed Pawn',
  isPawnRepair: 'Undoubles / Repairs Pawns',
  isOutpostCreation: 'Secures Outpost Square',
  isFianchettoPawnPush: 'Fianchetto Setup (b3/g3/b6/g6)',
  isPawnShieldPush: 'King-Shield Pawn Push',
  isPawnCaptureTowardCenter: 'Pawn Captures Toward Center',

  isPieceDevelopment: 'Minor Piece Development',
  isKnightToCenter: 'Knight to Central Outpost',
  isKnightRimMove: 'Knight to Rim (a/h)',
  isBishopLongDiagonal: 'Bishop on Long Diagonal',
  isBishopPairPreserved: 'Preserves Bishop Pair',
  isRookOpenFile: 'Rook on Open File',
  isRookSemiOpenFile: 'Rook on Semi-Open File',
  isRookSeventhRank: 'Rook on 7th / 2nd Rank',
  isRookDoubling: 'Doubles Rooks on File/Rank',
  isQueenMove: 'Active Queen Moves',
  isEarlyQueenMove: 'Early Opening Queen Move',
  isCentralization: 'Piece Centralization (c3-f6)',

  isCastling: 'Castling Safety',
  isKingsideCastle: 'Kingside Castling (O-O)',
  isQueensideCastle: 'Queenside Castling (O-O-O)',
  isKingZoneAttack: 'Enemy King-Zone Pressure',
  isKingMove: 'King Walks',
  isKingEndgameActivation: 'Endgame King Activation',
  isDefendsAttackedPiece: 'Defensive Rescue / Escape',
  isGuardsFriendlyPiece: 'Guards Attacked Teammate',

  isForwardMove: 'Forward Aggression',
  isRetreat: 'Piece Retreats',
  isInvasionEnemyHalf: 'Invades Enemy Territory',
  isBackRankMove: 'Back-Rank Maneuver',
  isAttacksQueen: 'Tempo Attack on Queen',
  isClearanceOrLineOpen: 'File / Diagonal Clearance',
};

export const BINPROP_CATEGORIES: { id: BinpropCategory; label: string }[] = [
  { id: 'tactics', label: 'Tactics' },
  { id: 'pawns', label: 'Pawns' },
  { id: 'pieces', label: 'Pieces' },
  { id: 'safety', label: 'King & Defense' },
  { id: 'dynamics', label: 'Dynamics' },
];

export const BINPROP_CATEGORY_MAP: Record<BinpropKey, BinpropCategory> = {
  isCapture: 'tactics',
  isRecapture: 'tactics',
  isCheck: 'tactics',
  isDiscoveredCheck: 'tactics',
  isDoubleAttackOrFork: 'tactics',
  isPinCreation: 'tactics',
  isSkewerOrXray: 'tactics',
  isCaptureUndefended: 'tactics',
  isWinningExchange: 'tactics',
  isTradeEqual: 'tactics',
  isSacrificeOrHanging: 'tactics',
  isPromotion: 'tactics',

  isCentralPawnPush: 'pawns',
  isFlankPawnPush: 'pawns',
  isPawnBreak: 'pawns',
  isPassedPawnPush: 'pawns',
  isCreatesPassedPawn: 'pawns',
  isPawnRepair: 'pawns',
  isOutpostCreation: 'pawns',
  isFianchettoPawnPush: 'pawns',
  isPawnShieldPush: 'pawns',
  isPawnCaptureTowardCenter: 'pawns',

  isPieceDevelopment: 'pieces',
  isKnightToCenter: 'pieces',
  isKnightRimMove: 'pieces',
  isBishopLongDiagonal: 'pieces',
  isBishopPairPreserved: 'pieces',
  isRookOpenFile: 'pieces',
  isRookSemiOpenFile: 'pieces',
  isRookSeventhRank: 'pieces',
  isRookDoubling: 'pieces',
  isQueenMove: 'pieces',
  isEarlyQueenMove: 'pieces',
  isCentralization: 'pieces',

  isCastling: 'safety',
  isKingsideCastle: 'safety',
  isQueensideCastle: 'safety',
  isKingZoneAttack: 'safety',
  isKingMove: 'safety',
  isKingEndgameActivation: 'safety',
  isDefendsAttackedPiece: 'safety',
  isGuardsFriendlyPiece: 'safety',

  isForwardMove: 'dynamics',
  isRetreat: 'dynamics',
  isInvasionEnemyHalf: 'dynamics',
  isBackRankMove: 'dynamics',
  isAttacksQueen: 'dynamics',
  isClearanceOrLineOpen: 'dynamics',
};

const PIECE_VALUE: Record<PieceSymbol, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 100,
};

export function createNeutralMotifProfile(): MotifProfile {
  const profile = {} as MotifProfile;
  for (const key of BINPROP_KEYS) {
    profile[key] = 0;
  }
  return profile;
}

export type BinpropVector = Record<BinpropKey, boolean>;

interface GridCell {
  type: PieceSymbol;
  color: PlayerColor;
}

export interface PositionContext {
  turn: PlayerColor;
  enemy: PlayerColor;
  lastMoveTo: Square | null;
  friendlyKingSq: Square | null;
  enemyKingSq: Square | null;
  enemyKingRing: Set<Square>;
  attackedFriendlySquares: Set<Square>;
  friendlyPawnFiles: Set<string>;
  enemyPawnFiles: Set<string>;
  friendlyPawnFileCounts: number[];
  friendlyBishopCount: number;
  friendlyRooks: { file: number; rank: number }[];
  pawnsByColor: { w: { file: number; rank: number }[]; b: { file: number; rank: number }[] };
  /** [rank 0..7][file 0..7] where rank 0 = chess rank 1 */
  grid: (GridCell | null)[][];
  enemyAttackMap: number[][];
  enemyMinAttackerVal: number[][];
  friendlyAttackCount: number[][];
  features: PositionFeatures;
}

function sqToCoords(sq: Square): { file: number; rank: number } {
  return {
    file: sq.charCodeAt(0) - 97,
    rank: sq.charCodeAt(1) - 49,
  };
}

function coordsToSq(file: number, rank: number): Square {
  return `${String.fromCharCode(97 + file)}${rank + 1}` as Square;
}

function getKingRing(kingSq: Square | null): Set<Square> {
  const ring = new Set<Square>();
  if (!kingSq) return ring;
  const { file, rank } = sqToCoords(kingSq);
  for (let df = -1; df <= 1; df++) {
    for (let dr = -1; dr <= 1; dr++) {
      const nf = file + df;
      const nr = rank + dr;
      if (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
        ring.add(coordsToSq(nf, nr));
      }
    }
  }
  return ring;
}

const KNIGHT_DELTAS: readonly [number, number][] = [
  [-2, -1], [-2, 1], [-1, -2], [-1, 2],
  [1, -2], [1, 2], [2, -1], [2, 1],
];
const ORTHO_DIRS: readonly [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DIAG_DIRS: readonly [number, number][] = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const ALL_DIRS: readonly [number, number][] = [...ORTHO_DIRS, ...DIAG_DIRS];

function markAttacksFromCell(
  grid: (GridCell | null)[][],
  file: number,
  rank: number,
  cell: GridCell,
  attackCount: number[][],
  minAttackerVal: number[][]
): void {
  const val = PIECE_VALUE[cell.type];
  const record = (tf: number, tr: number) => {
    attackCount[tr][tf]++;
    if (val < minAttackerVal[tr][tf]) minAttackerVal[tr][tf] = val;
  };

  if (cell.type === 'p') {
    const dir = cell.color === 'w' ? 1 : -1;
    const nr = rank + dir;
    if (nr >= 0 && nr < 8) {
      if (file - 1 >= 0) record(file - 1, nr);
      if (file + 1 < 8) record(file + 1, nr);
    }
    return;
  }
  if (cell.type === 'n') {
    for (const [df, dr] of KNIGHT_DELTAS) {
      const nf = file + df;
      const nr = rank + dr;
      if (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) record(nf, nr);
    }
    return;
  }
  if (cell.type === 'k') {
    for (const [df, dr] of ALL_DIRS) {
      const nf = file + df;
      const nr = rank + dr;
      if (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) record(nf, nr);
    }
    return;
  }
  const dirs = cell.type === 'r' ? ORTHO_DIRS : cell.type === 'b' ? DIAG_DIRS : ALL_DIRS;
  for (const [df, dr] of dirs) {
    let nf = file + df;
    let nr = rank + dr;
    while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
      record(nf, nr);
      if (grid[nr][nf] !== null) break;
      nf += df;
      nr += dr;
    }
  }
}

export function extractPositionContext(
  chess: Chess,
  lastMoveTo: Square | null = null,
  prevTensionCount?: number
): PositionContext {
  const turn = chess.turn();
  const enemy: PlayerColor = turn === 'w' ? 'b' : 'w';
  const board = chess.board();

  const grid: (GridCell | null)[][] = Array.from({ length: 8 }, () =>
    Array<GridCell | null>(8).fill(null)
  );
  const enemyAttackMap: number[][] = Array.from({ length: 8 }, () => Array<number>(8).fill(0));
  const enemyMinAttackerVal: number[][] = Array.from({ length: 8 }, () => Array<number>(8).fill(99));
  const friendlyAttackCount: number[][] = Array.from({ length: 8 }, () => Array<number>(8).fill(0));

  let friendlyKingSq: Square | null = null;
  let enemyKingSq: Square | null = null;
  const friendlyPawnFiles = new Set<string>();
  const enemyPawnFiles = new Set<string>();
  const friendlyPawnFileCounts = new Array<number>(8).fill(0);
  let friendlyBishopCount = 0;
  const friendlyRooks: { file: number; rank: number }[] = [];
  const pawnsByColor: PositionContext['pawnsByColor'] = { w: [], b: [] };
  const attackedFriendlySquares = new Set<Square>();
  let nonPawnMaterial = 0;

  // Populate grid (chess.board()[0] is rank 8 -> rankIdx 7)
  for (let row = 0; row < 8; row++) {
    const rankIdx = 7 - row;
    for (let fileIdx = 0; fileIdx < 8; fileIdx++) {
      const cell = board[row][fileIdx];
      if (!cell) continue;
      grid[rankIdx][fileIdx] = { type: cell.type, color: cell.color };

      if (cell.type === 'k') {
        if (cell.color === turn) friendlyKingSq = cell.square;
        else enemyKingSq = cell.square;
      } else if (cell.type === 'p') {
        const fileChar = cell.square[0];
        if (cell.color === turn) {
          friendlyPawnFiles.add(fileChar);
          friendlyPawnFileCounts[fileIdx]++;
        } else {
          enemyPawnFiles.add(fileChar);
        }
        pawnsByColor[cell.color].push({ file: fileIdx, rank: rankIdx });
      } else {
        nonPawnMaterial += PIECE_VALUE[cell.type];
        if (cell.color === turn && cell.type === 'b') friendlyBishopCount++;
        if (cell.color === turn && cell.type === 'r') friendlyRooks.push({ file: fileIdx, rank: rankIdx });
      }
    }
  }

  // Build attack maps once
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const c = grid[r][f];
      if (!c) continue;
      if (c.color === enemy) {
        markAttacksFromCell(grid, f, r, c, enemyAttackMap, enemyMinAttackerVal);
      } else {
        markAttacksFromCell(grid, f, r, c, friendlyAttackCount, Array.from({ length: 8 }, () => Array<number>(8).fill(99)));
      }
    }
  }

  let tensionCount = 0;
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const c = grid[r][f];
      if (c && c.color === turn && c.type !== 'k' && enemyAttackMap[r][f] > 0) {
        attackedFriendlySquares.add(coordsToSq(f, r));
        if (enemyMinAttackerVal[r][f] <= PIECE_VALUE[c.type] || friendlyAttackCount[r][f] === 0) {
          tensionCount++;
        }
      }
    }
  }

  const friendlyKingRing = getKingRing(friendlyKingSq);
  const enemyKingRing = getKingRing(enemyKingSq);

  let kingZoneAttackers = 0;
  for (const sq of friendlyKingRing) {
    const { file, rank } = sqToCoords(sq);
    if (enemyAttackMap[rank][file] > 0) {
      kingZoneAttackers++;
    }
  }

  const legalMoves = chess.moves({ verbose: true });
  let forcingCount = 0;
  let isRecaptureAvailable = false;

  for (const m of legalMoves) {
    if (m.isCapture() || m.isPromotion() || m.san.includes('+') || m.san.includes('#')) {
      forcingCount++;
    }
    if (lastMoveTo && m.isCapture() && m.to === lastMoveTo) {
      isRecaptureAvailable = true;
    }
  }

  let gamePhase: GamePhase = 'middlegame';
  if (nonPawnMaterial >= 52 && chess.moveNumber() <= 10) {
    gamePhase = 'opening';
  } else if (nonPawnMaterial <= 24) {
    gamePhase = 'endgame';
  }

  const deltaTension =
    prevTensionCount !== undefined ? tensionCount - prevTensionCount : 0;

  return {
    turn,
    enemy,
    lastMoveTo,
    friendlyKingSq,
    enemyKingSq,
    enemyKingRing,
    attackedFriendlySquares,
    friendlyPawnFiles,
    enemyPawnFiles,
    friendlyPawnFileCounts,
    friendlyBishopCount,
    friendlyRooks,
    pawnsByColor,
    grid,
    enemyAttackMap,
    enemyMinAttackerVal,
    friendlyAttackCount,
    features: {
      inCheck: chess.inCheck(),
      kingZoneAttackers,
      forcingCount,
      isRecaptureAvailable,
      tensionCount,
      deltaTension,
      gamePhase,
      totalLegalMoves: legalMoves.length,
    },
  };
}

function isPassedPawnAt(
  ctx: PositionContext,
  file: number,
  rank: number,
  color: PlayerColor,
  ignoredEnemyPawn?: { file: number; rank: number }
): boolean {
  const enemyPawns = color === 'w' ? ctx.pawnsByColor.b : ctx.pawnsByColor.w;
  for (const ep of enemyPawns) {
    if (ignoredEnemyPawn && ep.file === ignoredEnemyPawn.file && ep.rank === ignoredEnemyPawn.rank) {
      continue;
    }
    if (Math.abs(ep.file - file) <= 1) {
      if (color === 'w' && ep.rank > rank) return false;
      if (color === 'b' && ep.rank < rank) return false;
    }
  }
  return true;
}

function getTargetsFromPostMoveSquare(
  grid: (GridCell | null)[][],
  pieceType: PieceSymbol,
  color: PlayerColor,
  toFile: number,
  toRank: number,
  fromFile: number,
  fromRank: number
): { enemyTargets: { file: number; rank: number; cell: GridCell }[]; friendlyGuards: { file: number; rank: number; cell: GridCell }[] } {
  const enemyTargets: { file: number; rank: number; cell: GridCell }[] = [];
  const friendlyGuards: { file: number; rank: number; cell: GridCell }[] = [];

  const inspect = (nf: number, nr: number): boolean => {
    if (nf === fromFile && nr === fromRank) return false; // vacated
    const cell = grid[nr][nf];
    if (!cell) return false;
    if (cell.color === color) friendlyGuards.push({ file: nf, rank: nr, cell });
    else enemyTargets.push({ file: nf, rank: nr, cell });
    return true;
  };

  if (pieceType === 'p') {
    const dir = color === 'w' ? 1 : -1;
    const nr = toRank + dir;
    if (nr >= 0 && nr < 8) {
      if (toFile - 1 >= 0) inspect(toFile - 1, nr);
      if (toFile + 1 < 8) inspect(toFile + 1, nr);
    }
    return { enemyTargets, friendlyGuards };
  }
  if (pieceType === 'n') {
    for (const [df, dr] of KNIGHT_DELTAS) {
      const nf = toFile + df;
      const nr = toRank + dr;
      if (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) inspect(nf, nr);
    }
    return { enemyTargets, friendlyGuards };
  }
  if (pieceType === 'k') {
    for (const [df, dr] of ALL_DIRS) {
      const nf = toFile + df;
      const nr = toRank + dr;
      if (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) inspect(nf, nr);
    }
    return { enemyTargets, friendlyGuards };
  }

  const dirs = pieceType === 'r' ? ORTHO_DIRS : pieceType === 'b' ? DIAG_DIRS : ALL_DIRS;
  for (const [df, dr] of dirs) {
    let nf = toFile + df;
    let nr = toRank + dr;
    while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
      if (inspect(nf, nr)) break;
      nf += df;
      nr += dr;
    }
  }
  return { enemyTargets, friendlyGuards };
}

function checkPinOrSkewer(
  grid: (GridCell | null)[][],
  pieceType: PieceSymbol,
  enemyColor: PlayerColor,
  toFile: number,
  toRank: number,
  fromFile: number,
  fromRank: number
): { isPin: boolean; isSkewer: boolean } {
  if (pieceType !== 'b' && pieceType !== 'r' && pieceType !== 'q') {
    return { isPin: false, isSkewer: false };
  }
  const dirs = pieceType === 'r' ? ORTHO_DIRS : pieceType === 'b' ? DIAG_DIRS : ALL_DIRS;
  let isPin = false;
  let isSkewer = false;

  for (const [df, dr] of dirs) {
    let nf = toFile + df;
    let nr = toRank + dr;
    let firstEnemy: GridCell | null = null;
    while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
      if (nf === fromFile && nr === fromRank) {
        nf += df;
        nr += dr;
        continue;
      }
      const cell = grid[nr][nf];
      if (!cell) {
        nf += df;
        nr += dr;
        continue;
      }
      if (!firstEnemy) {
        if (cell.color !== enemyColor) break;
        firstEnemy = cell;
        nf += df;
        nr += dr;
        continue;
      }
      // Second piece along ray
      if (cell.color === enemyColor) {
        if (PIECE_VALUE[cell.type] > PIECE_VALUE[firstEnemy.type]) {
          isPin = true;
        } else if (
          PIECE_VALUE[firstEnemy.type] > PIECE_VALUE[cell.type] &&
          (firstEnemy.type === 'k' || firstEnemy.type === 'q')
        ) {
          isSkewer = true;
        }
      }
      break;
    }
  }
  return { isPin, isSkewer };
}

function checkVacatedLineDiscovery(
  ctx: PositionContext,
  move: Move,
  fromFile: number,
  fromRank: number,
  toFile: number,
  toRank: number
): { isDiscoveredCheck: boolean; isClearance: boolean } {
  let isDiscoveredCheck = false;
  let isClearance = false;

  const isCheck = move.san.includes('+') || move.san.includes('#');

  for (const [df, dr] of ALL_DIRS) {
    // Look behind fromSq along (-df, -dr) for a friendly slider pointing through fromSq along (+df, +dr)
    const isOrtho = df === 0 || dr === 0;
    let bf = fromFile - df;
    let br = fromRank - dr;
    let sliderFound: GridCell | null = null;
    while (bf >= 0 && bf < 8 && br >= 0 && br < 8) {
      const c = ctx.grid[br][bf];
      if (!c) {
        bf -= df;
        br -= dr;
        continue;
      }
      if (
        c.color === ctx.turn &&
        (c.type === 'q' || (isOrtho && c.type === 'r') || (!isOrtho && c.type === 'b'))
      ) {
        sliderFound = c;
      }
      break;
    }

    if (!sliderFound) continue;

    // Make sure destination square didn't just re-block the same ray!
    const dFile = toFile - fromFile;
    const dRank = toRank - fromRank;
    const staysOnSameRay =
      (df === 0 ? dFile === 0 : dFile * df > 0 && dFile % df === 0) &&
      (dr === 0 ? dRank === 0 : dRank * dr > 0 && dRank % dr === 0) &&
      (df === 0 || dr === 0 || Math.abs(dFile) === Math.abs(dRank));

    if (staysOnSameRay) continue;

    // Walk forward along (+df, +dr) past fromSq
    let ff = fromFile + df;
    let fr = fromRank + dr;
    let clearedSquares = 0;
    while (ff >= 0 && ff < 8 && fr >= 0 && fr < 8) {
      if (ff === toFile && fr === toRank) break;
      const c = ctx.grid[fr][ff];
      clearedSquares++;
      if (c) {
        if (isCheck && c.color === ctx.enemy && c.type === 'k') {
          isDiscoveredCheck = true;
        }
        break;
      }
      ff += df;
      fr += dr;
    }
    if (clearedSquares >= 2) {
      isClearance = true;
    }
  }

  return { isDiscoveredCheck, isClearance };
}

/**
 * Extracts all 48 binary property motifs (evaluation-free) for a single legal Move.
 */
export function extractMoveBinprops(
  _chess: Chess,
  move: Move,
  ctx: PositionContext
): BinpropVector {
  const fromCoords = sqToCoords(move.from);
  const toCoords = sqToCoords(move.to);
  const activePiece: PieceSymbol = move.promotion ?? move.piece;

  const isCapture = move.isCapture();
  const isCheck = move.san.includes('+') || move.san.includes('#');
  const isKingsideCastle = move.isKingsideCastle();
  const isQueensideCastle = move.isQueensideCastle();
  const isCastling = isKingsideCastle || isQueensideCastle;
  const isPromotion = move.isPromotion();
  const isRecapture = Boolean(ctx.lastMoveTo && isCapture && move.to === ctx.lastMoveTo);

  const enemyAttackersOnTo = ctx.enemyAttackMap[toCoords.rank][toCoords.file];
  const minAttackerVal = ctx.enemyMinAttackerVal[toCoords.rank][toCoords.file];
  // Subtract 1 if mover itself was counted as guarding `to` before moving? friendlyAttackCount includes mover from `from`!
  const friendlyDefendersOnTo = Math.max(0, ctx.friendlyAttackCount[toCoords.rank][toCoords.file] - 1);
  const capturedVal = move.captured ? PIECE_VALUE[move.captured] : 0;

  const isCaptureUndefended = isCapture && enemyAttackersOnTo === 0;
  const isWinningExchange =
    isCapture && move.captured !== undefined && PIECE_VALUE[move.captured] > PIECE_VALUE[move.piece];
  const isTradeEqual =
    isCapture && move.captured !== undefined && PIECE_VALUE[move.piece] === PIECE_VALUE[move.captured];
  const isSacrificeOrHanging =
    enemyAttackersOnTo > 0 &&
    ((minAttackerVal < PIECE_VALUE[activePiece] && capturedVal < PIECE_VALUE[activePiece]) ||
      (friendlyDefendersOnTo === 0 && capturedVal < PIECE_VALUE[activePiece]));

  const { enemyTargets, friendlyGuards } = getTargetsFromPostMoveSquare(
    ctx.grid,
    activePiece,
    move.color,
    toCoords.file,
    toCoords.rank,
    fromCoords.file,
    fromCoords.rank
  );

  // Fork / Double attack: attacks 2+ valuable or undefended enemy pieces
  let forkTargets = 0;
  let isAttacksQueen = false;
  for (const t of enemyTargets) {
    if (t.cell.type === 'q') isAttacksQueen = true;
    const isUndefended = ctx.enemyAttackMap[t.rank][t.file] === 0; // enemy's own defenders aren't in enemyAttackMap, approximate with friendly vs target value:
    if (
      PIECE_VALUE[t.cell.type] > PIECE_VALUE[activePiece] ||
      t.cell.type === 'k' ||
      t.cell.type !== 'p' ||
      isUndefended
    ) {
      forkTargets++;
    }
  }
  const isDoubleAttackOrFork = forkTargets >= 2 && !isCastling;

  const { isPin: isPinCreation, isSkewer: isSkewerOrXray } = checkPinOrSkewer(
    ctx.grid,
    activePiece,
    ctx.enemy,
    toCoords.file,
    toCoords.rank,
    fromCoords.file,
    fromCoords.rank
  );

  const { isDiscoveredCheck, isClearance } = checkVacatedLineDiscovery(
    ctx,
    move,
    fromCoords.file,
    fromCoords.rank,
    toCoords.file,
    toCoords.rank
  );

  // Pawn Structure & Breaks
  const toFile = move.to[0];
  const isCentralPawnPush = move.piece === 'p' && !isCapture && 'cde'.includes(toFile);
  const isFlankPawnPush = move.piece === 'p' && 'abgh'.includes(toFile);
  const isPawnBreak =
    move.piece === 'p' &&
    !isCapture &&
    enemyTargets.some((t) => t.cell.type === 'p');
  const isPassedPawnPush =
    move.piece === 'p' && isPassedPawnAt(ctx, fromCoords.file, fromCoords.rank, move.color);
  const isCreatesPassedPawn =
    move.piece === 'p' &&
    isCapture &&
    !isPassedPawnPush &&
    isPassedPawnAt(ctx, toCoords.file, toCoords.rank, move.color, {
      file: toCoords.file,
      rank: toCoords.rank,
    });
  const isPawnRepair =
    move.piece === 'p' && isCapture && ctx.friendlyPawnFileCounts[fromCoords.file] >= 2;

  const isOutpostCreation =
    move.piece === 'p' &&
    !isCapture &&
    'bcfg'.includes(toFile) &&
    ((move.color === 'w' && toCoords.rank >= 2 && toCoords.rank <= 4) ||
      (move.color === 'b' && toCoords.rank >= 3 && toCoords.rank <= 5));

  const isFianchettoPawnPush =
    move.piece === 'p' &&
    !isCapture &&
    (toFile === 'b' || toFile === 'g') &&
    ((move.color === 'w' && toCoords.rank === 2) ||
      (move.color === 'b' && toCoords.rank === 5));

  let isPawnShieldPush = false;
  if (move.piece === 'p' && ctx.friendlyKingSq) {
    const kCoords = sqToCoords(ctx.friendlyKingSq);
    if (
      Math.abs(fromCoords.file - kCoords.file) <= 1 &&
      Math.abs(fromCoords.rank - kCoords.rank) <= 2 &&
      ((move.color === 'w' && kCoords.rank === 0) || (move.color === 'b' && kCoords.rank === 7))
    ) {
      isPawnShieldPush = true;
    }
  }

  const isPawnCaptureTowardCenter =
    move.piece === 'p' &&
    isCapture &&
    Math.abs(toCoords.file - 3.5) < Math.abs(fromCoords.file - 3.5);

  // Piece Activity & Geometry
  const isPieceDevelopment =
    (move.piece === 'n' || move.piece === 'b') &&
    ((move.color === 'w' && fromCoords.rank === 0) ||
      (move.color === 'b' && fromCoords.rank === 7));

  const inCenterBox =
    toCoords.file >= 2 && toCoords.file <= 5 && toCoords.rank >= 2 && toCoords.rank <= 5;
  const isKnightToCenter = move.piece === 'n' && inCenterBox;
  const isKnightRimMove = move.piece === 'n' && (toCoords.file === 0 || toCoords.file === 7);
  const isBishopLongDiagonal =
    move.piece === 'b' && (toCoords.file === toCoords.rank || toCoords.file + toCoords.rank === 7);
  const isBishopPairPreserved =
    ctx.friendlyBishopCount >= 2 &&
    move.piece === 'b' &&
    ctx.attackedFriendlySquares.has(move.from) &&
    !isCapture;

  const hasFriendlyPawn = ctx.friendlyPawnFiles.has(toFile);
  const hasEnemyPawn = ctx.enemyPawnFiles.has(toFile);
  const isRookOpenFile = move.piece === 'r' && !hasFriendlyPawn && !hasEnemyPawn;
  const isRookSemiOpenFile = move.piece === 'r' && !hasFriendlyPawn && hasEnemyPawn;
  const isRookSeventhRank =
    move.piece === 'r' &&
    ((move.color === 'w' && toCoords.rank === 6) || (move.color === 'b' && toCoords.rank === 1));

  let isRookDoubling = false;
  if (move.piece === 'r' && ctx.friendlyRooks.length >= 2) {
    for (const r of ctx.friendlyRooks) {
      if (r.file === fromCoords.file && r.rank === fromCoords.rank) continue;
      if (r.file === toCoords.file) {
        const minR = Math.min(r.rank, toCoords.rank);
        const maxR = Math.max(r.rank, toCoords.rank);
        let clear = true;
        for (let rr = minR + 1; rr < maxR; rr++) {
          if (rr !== fromCoords.rank && ctx.grid[rr][r.file] !== null) {
            clear = false;
            break;
          }
        }
        if (clear) {
          isRookDoubling = true;
          break;
        }
      } else if (r.rank === toCoords.rank) {
        const minF = Math.min(r.file, toCoords.file);
        const maxF = Math.max(r.file, toCoords.file);
        let clear = true;
        for (let ff = minF + 1; ff < maxF; ff++) {
          if (ff !== fromCoords.file && ctx.grid[r.rank][ff] !== null) {
            clear = false;
            break;
          }
        }
        if (clear) {
          isRookDoubling = true;
          break;
        }
      }
    }
  }

  const isQueenMove = move.piece === 'q';
  const isEarlyQueenMove = move.piece === 'q' && ctx.features.gamePhase === 'opening';
  const isCentralization =
    inCenterBox && move.piece !== 'p' && move.piece !== 'k';

  // King Safety & Defense
  const isKingZoneAttack = ctx.enemyKingRing.has(move.to);
  const isKingMove = move.piece === 'k' && !isCastling;
  const distCenterBefore = Math.abs(fromCoords.file - 3.5) + Math.abs(fromCoords.rank - 3.5);
  const distCenterAfter = Math.abs(toCoords.file - 3.5) + Math.abs(toCoords.rank - 3.5);
  const isKingEndgameActivation =
    isKingMove && ctx.features.gamePhase === 'endgame' && distCenterAfter < distCenterBefore;

  const isDefendsAttackedPiece =
    ctx.attackedFriendlySquares.has(move.from) && enemyAttackersOnTo === 0;

  const isGuardsFriendlyPiece = friendlyGuards.some((fg) =>
    ctx.attackedFriendlySquares.has(coordsToSq(fg.file, fg.rank))
  );

  // Dynamics, Space & Tempo
  const isForwardMove =
    (move.color === 'w' && toCoords.rank > fromCoords.rank) ||
    (move.color === 'b' && toCoords.rank < fromCoords.rank);
  const isRetreat =
    (move.color === 'w' && toCoords.rank < fromCoords.rank) ||
    (move.color === 'b' && toCoords.rank > fromCoords.rank);
  const isInvasionEnemyHalf =
    (move.color === 'w' && toCoords.rank >= 4) || (move.color === 'b' && toCoords.rank <= 3);
  const isBackRankMove =
    (move.color === 'w' && toCoords.rank === 0) || (move.color === 'b' && toCoords.rank === 7);

  const isClearanceOrLineOpen =
    isClearance || (move.piece === 'p' && isCapture && !hasFriendlyPawn);

  return {
    isCapture,
    isRecapture,
    isCheck,
    isDiscoveredCheck,
    isDoubleAttackOrFork,
    isPinCreation,
    isSkewerOrXray,
    isCaptureUndefended,
    isWinningExchange,
    isTradeEqual,
    isSacrificeOrHanging,
    isPromotion,

    isCentralPawnPush,
    isFlankPawnPush,
    isPawnBreak,
    isPassedPawnPush,
    isCreatesPassedPawn,
    isPawnRepair,
    isOutpostCreation,
    isFianchettoPawnPush,
    isPawnShieldPush,
    isPawnCaptureTowardCenter,

    isPieceDevelopment,
    isKnightToCenter,
    isKnightRimMove,
    isBishopLongDiagonal,
    isBishopPairPreserved,
    isRookOpenFile,
    isRookSemiOpenFile,
    isRookSeventhRank,
    isRookDoubling,
    isQueenMove,
    isEarlyQueenMove,
    isCentralization,

    isCastling,
    isKingsideCastle,
    isQueensideCastle,
    isKingZoneAttack,
    isKingMove,
    isKingEndgameActivation,
    isDefendsAttackedPiece,
    isGuardsFriendlyPiece,

    isForwardMove,
    isRetreat,
    isInvasionEnemyHalf,
    isBackRankMove,
    isAttacksQueen,
    isClearanceOrLineOpen,
  };
}

/**
 * Step B from the Human Cognition Model: computes human salience score S_i
 * directly from board geometry (no centipawn evaluation).
 */
export function computeHumanSalience(
  _chess: Chess,
  move: Move,
  ctx: PositionContext,
  vec: BinpropVector
): number {
  let salience = 0;

  // Tier 1 — High Salience (Instinctive / Forcing)
  if (vec.isRecapture) salience += 3.2;
  if (vec.isCheck) salience += 2.6;
  if (vec.isDiscoveredCheck) salience += 1.0;
  if (vec.isPromotion) salience += 3.0;
  if (vec.isCastling) salience += 2.4;

  if (vec.isCapture && move.captured) {
    const gain = PIECE_VALUE[move.captured] - PIECE_VALUE[move.piece];
    if (vec.isCaptureUndefended) {
      salience += 2.8 + PIECE_VALUE[move.captured] * 0.25;
    } else if (gain > 0) {
      salience += 2.4 + gain * 0.3;
    } else if (gain === 0) {
      salience += 1.2;
    } else {
      salience -= 0.4;
    }
  }

  if (vec.isDoubleAttackOrFork) salience += 1.1;
  if (vec.isPinCreation) salience += 0.75;
  if (vec.isAttacksQueen) salience += 0.9;

  if (ctx.features.inCheck) {
    salience += 1.5;
  }

  // Tier 2 — Medium Salience (Developing / Active / Defensive)
  if (vec.isPieceDevelopment && ctx.features.gamePhase === 'opening') salience += 1.7;
  if (vec.isCentralPawnPush && ctx.features.gamePhase !== 'endgame') salience += 1.3;
  if (vec.isDefendsAttackedPiece) salience += 1.4;
  if (vec.isGuardsFriendlyPiece) salience += 0.85;
  if (vec.isRookOpenFile) salience += 0.9;
  if (vec.isRookSeventhRank) salience += 0.7;
  if (vec.isPassedPawnPush && ctx.features.gamePhase === 'endgame') salience += 1.6;
  if (vec.isKingEndgameActivation) salience += 1.2;
  if (vec.isKingZoneAttack) salience += 0.8;
  if (vec.isCentralization) salience += 0.55;

  // Tier 3 — Low Salience (Quiet / Computer-like edge moves or leaving attacked pieces en prise)
  if (vec.isRetreat && (move.piece === 'r' || move.piece === 'q') && !ctx.attackedFriendlySquares.has(move.from)) {
    salience -= 0.9;
  }
  if (vec.isFlankPawnPush && (move.to[0] === 'a' || move.to[0] === 'h') && ctx.features.gamePhase === 'opening') {
    salience -= 0.85;
  }
  if (vec.isEarlyQueenMove) {
    salience -= 0.75;
  }
  if (vec.isSacrificeOrHanging && !vec.isCheck && !vec.isRecapture) {
    salience -= 1.6;
  }

  return salience;
}

export function scoreMotifAffinity(vec: BinpropVector, profile: MotifProfile): number {
  let score = 0;
  for (const key of BINPROP_KEYS) {
    if (vec[key]) {
      score += profile[key] ?? 0;
    }
  }
  return score;
}

export function listActiveMotifLabels(vec: BinpropVector, profile: MotifProfile): string[] {
  return BINPROP_KEYS.filter((k) => vec[k] && (profile[k] ?? 0) > 0.12)
    .sort((a, b) => (profile[b] ?? 0) - (profile[a] ?? 0))
    .slice(0, 3)
    .map((k) => BINPROP_LABELS[k]);
}

export interface PgnTrainingResult {
  profile: MotifProfile;
  positionsStudied: number;
  gamesMatched: number;
  totalGamesParsed: number;
  playedRates: Record<BinpropKey, number>;
  baselineRates: Record<BinpropKey, number>;
}

/**
 * Randomly samples up to `targetPositions` positions from `targetPlayer`'s games in PGN,
 * compares the binprop motifs of the move actually played vs. all legal alternatives,
 * and computes normalized log-odds motif preference weights in [-1, 1].
 */
export function trainMotifProfileFromPgn(
  pgnText: string,
  targetPlayer: string,
  targetPositions: number,
  rng: () => number = Math.random
): PgnTrainingResult {
  const games = parseMultiGamePgn(pgnText);
  const needle = targetPlayer.trim().toLowerCase();

  const matchingGames: { index: number; side: PlayerColor }[] = [];
  for (let i = 0; i < games.length; i++) {
    const g = games[i];
    const variant = (g.headers.Variant || 'Standard').trim().toLowerCase();
    if (variant !== 'standard' && variant !== 'from position') {
      continue;
    }
    const w = (g.headers.White || '').trim().toLowerCase();
    const b = (g.headers.Black || '').trim().toLowerCase();
    if (!needle) {
      matchingGames.push({ index: i, side: 'w' });
      matchingGames.push({ index: i, side: 'b' });
    } else {
      if (w === needle || w.includes(needle)) matchingGames.push({ index: i, side: 'w' });
      if (b === needle || b.includes(needle)) matchingGames.push({ index: i, side: 'b' });
    }
  }

  // Collect candidate plies (skip first 4 plies to avoid pure opening memorization bias)
  const samplePool: { gameIndex: number; ply: number; side: PlayerColor }[] = [];
  for (const mg of matchingGames) {
    const moves = games[mg.index].moves;
    for (let ply = 4; ply < moves.length; ply++) {
      const plySide: PlayerColor = ply % 2 === 0 ? 'w' : 'b';
      if (plySide === mg.side) {
        samplePool.push({ gameIndex: mg.index, ply, side: mg.side });
      }
    }
  }

  // Fallback to all plies if games are very short
  if (samplePool.length === 0) {
    for (const mg of matchingGames) {
      const moves = games[mg.index].moves;
      for (let ply = 0; ply < moves.length; ply++) {
        const plySide: PlayerColor = ply % 2 === 0 ? 'w' : 'b';
        if (plySide === mg.side) {
          samplePool.push({ gameIndex: mg.index, ply, side: mg.side });
        }
      }
    }
  }

  // Shuffle samplePool using Fisher-Yates so we can draw cleanly until targetPositions is reached
  for (let i = samplePool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = samplePool[i];
    samplePool[i] = samplePool[j];
    samplePool[j] = tmp;
  }

  const playedCounts = createNeutralMotifProfile();
  const legalCounts = createNeutralMotifProfile();
  let totalPlayed = 0;
  let totalLegal = 0;
  let poolCursor = 0;

  while (totalPlayed < targetPositions && poolCursor < samplePool.length) {
    const needed = targetPositions - totalPlayed;
    const batchEnd = Math.min(samplePool.length, poolCursor + needed);
    const chosenByGame = new Map<number, Set<number>>();

    for (let i = poolCursor; i < batchEnd; i++) {
      const item = samplePool[i];
      if (!chosenByGame.has(item.gameIndex)) {
        chosenByGame.set(item.gameIndex, new Set());
      }
      chosenByGame.get(item.gameIndex)!.add(item.ply);
    }
    poolCursor = batchEnd;

    for (const [gameIdx, plies] of chosenByGame.entries()) {
      const game = games[gameIdx];
      let chess: Chess;
      try {
        chess = game.headers.FEN ? new Chess(game.headers.FEN) : new Chess();
      } catch {
        continue;
      }
      let lastMoveTo: Square | null = null;

      for (let ply = 0; ply < game.moves.length; ply++) {
        const sanTarget = game.moves[ply];
        const needStudy = plies.has(ply);

        let legalMoves: Move[] = [];
        if (needStudy) {
          legalMoves = chess.moves({ verbose: true });
        }

        let playedMove: Move | null = null;
        try {
          playedMove = chess.move(sanTarget);
        } catch {
          break;
        }
        if (!playedMove) break;

        if (needStudy && legalMoves.length > 0) {
          chess.undo();
          const ctx = extractPositionContext(chess, lastMoveTo);
          for (const lm of legalMoves) {
            const vec = extractMoveBinprops(chess, lm, ctx);
            for (const key of BINPROP_KEYS) {
              if (vec[key]) legalCounts[key]++;
            }
            totalLegal++;
            if (
              lm.from === playedMove.from &&
              lm.to === playedMove.to &&
              lm.promotion === playedMove.promotion
            ) {
              for (const key of BINPROP_KEYS) {
                if (vec[key]) playedCounts[key]++;
              }
              totalPlayed++;
            }
          }
          chess.move(sanTarget);
        }

        lastMoveTo = playedMove.to;
      }
    }
  }

  const profile = createNeutralMotifProfile();
  const playedRates = createNeutralMotifProfile();
  const baselineRates = createNeutralMotifProfile();

  if (totalPlayed > 0 && totalLegal > 0) {
    for (const key of BINPROP_KEYS) {
      const baseRate = legalCounts[key] / totalLegal;
      const playedRate = playedCounts[key] / totalPlayed;
      playedRates[key] = playedRate;
      baselineRates[key] = baseRate;

      // Variance-regularized z-score + tanh so rare motifs (e.g. promotions, skewers)
      // do not saturate to +/-1.00 from 0 or 1 occurrences
      const pLegal = (legalCounts[key] + 0.5) / (totalLegal + 1);
      const expected = pLegal * totalPlayed;
      const variance = Math.max(2.5, totalPlayed * pLegal * (1 - pLegal));
      const zScore = (playedCounts[key] - expected) / Math.sqrt(variance);
      profile[key] = Math.max(-1, Math.min(1, Number(Math.tanh(zScore / 2.5).toFixed(3))));
    }
  }

  return {
    profile,
    positionsStudied: totalPlayed,
    gamesMatched: new Set(matchingGames.map((m) => m.index)).size,
    totalGamesParsed: games.length,
    playedRates,
    baselineRates,
  };
}
