export type PlayerColor = 'w' | 'b';

export type GamePhase = 'opening' | 'middlegame' | 'endgame';

export type BinpropCategory = 'tactics' | 'pawns' | 'pieces' | 'safety' | 'dynamics';

export type BinpropKey =
  // Tactics & Forcing (12)
  | 'isCapture'
  | 'isRecapture'
  | 'isCheck'
  | 'isDiscoveredCheck'
  | 'isDoubleAttackOrFork'
  | 'isPinCreation'
  | 'isSkewerOrXray'
  | 'isCaptureUndefended'
  | 'isWinningExchange'
  | 'isTradeEqual'
  | 'isSacrificeOrHanging'
  | 'isPromotion'
  // Pawn Structure & Breaks (10)
  | 'isCentralPawnPush'
  | 'isFlankPawnPush'
  | 'isPawnBreak'
  | 'isPassedPawnPush'
  | 'isCreatesPassedPawn'
  | 'isPawnRepair'
  | 'isOutpostCreation'
  | 'isFianchettoPawnPush'
  | 'isPawnShieldPush'
  | 'isPawnCaptureTowardCenter'
  // Piece Activity & Geometry (12)
  | 'isPieceDevelopment'
  | 'isKnightToCenter'
  | 'isKnightRimMove'
  | 'isBishopLongDiagonal'
  | 'isBishopPairPreserved'
  | 'isRookOpenFile'
  | 'isRookSemiOpenFile'
  | 'isRookSeventhRank'
  | 'isRookDoubling'
  | 'isQueenMove'
  | 'isEarlyQueenMove'
  | 'isCentralization'
  // King Safety, Defense & Prophylaxis (8)
  | 'isCastling'
  | 'isKingsideCastle'
  | 'isQueensideCastle'
  | 'isKingZoneAttack'
  | 'isKingMove'
  | 'isKingEndgameActivation'
  | 'isDefendsAttackedPiece'
  | 'isGuardsFriendlyPiece'
  // Dynamics, Space & Tempo (6)
  | 'isForwardMove'
  | 'isRetreat'
  | 'isInvasionEnemyHalf'
  | 'isBackRankMove'
  | 'isAttacksQueen'
  | 'isClearanceOrLineOpen';

export type MotifProfile = Record<BinpropKey, number>;

export interface TimeControlStage {
  minutes: number;
  incrementSec: number;
  moves: number | 'G';
}

export interface TimeControlConfig {
  id: string;
  name: string;
  stage1: TimeControlStage;
  stage2?: TimeControlStage;
}

export interface ClockState {
  whiteMs: number;
  blackMs: number;
  whiteStage: 1 | 2;
  blackStage: 1 | 2;
  whiteMovesInStage: number;
  blackMovesInStage: number;
  flagged: PlayerColor | null;
}

export interface BotSliders {
  /** Multiplier for think time: < 1 = faster mover, > 1 = slower mover */
  speedMultiplier: number;
  /** Stockfish 19 WASM Lite depth (1..18) for candidate ranking */
  sfDepth: number;
  /** Percentage (0..100) of weakest candidate moves filtered out. 0% = all material-safe moves considered */
  candidateFilterPct: number;
  /** Percentage (0..100) randomness around motif preference (0% = deterministic motif best, 100% = high entropy) */
  randomnessPct: number;
  /** Pure material lookahead depth in plies (0 = off, 1..6 plies) to prune obvious piece-hanging blunders */
  materialFilterPly: number;
  /** Maximum material loss in pawns vs best material move allowed in candidate pool (e.g. -2.0 allows -2 sac) */
  materialTolerancePawns: number;
  /** Top N Stockfish-ranked candidates (0..10) exempt from material-engine pruning so legit sacrifices are preserved */
  materialExemptTopN: number;
  /** Percentage (0..100) bias toward higher-ranking Stockfish candidates (rank index only, zero eval leakage) */
  sfBiasPct: number;
}

export interface BotPersonality {
  id: string;
  name: string;
  description: string;
  sourcePlayer?: string;
  positionsStudied: number;
  sliders: BotSliders;
  motifProfile: MotifProfile;
  bookId?: string | null;
  bookName?: string | null;
  rating: number;
  gamesPlayed: number;
  createdAt: string;
  updatedAt: string;
  isSeed?: boolean;
}

export interface UserProfile {
  name: string;
  rating: number;
  gamesPlayed: number;
  wins: number;
  draws: number;
  losses: number;
  updatedAt: string;
}

export interface BookRecord {
  id: string;
  name: string;
  data: Uint8Array;
  entryCount: number;
  source: 'upload' | 'folder' | 'pgn';
  createdAt: string;
}

export interface PositionFeatures {
  inCheck: boolean;
  kingZoneAttackers: number;
  forcingCount: number;
  isRecaptureAvailable: boolean;
  tensionCount: number;
  deltaTension: number;
  gamePhase: GamePhase;
  totalLegalMoves: number;
}

export interface BotMoveDecision {
  uci: string;
  san: string;
  source: 'book' | 'motif-round1' | 'motif-round2' | 'forced';
  /** Simulated human clock expenditure deducted from the bot's clock */
  simulatedThinkMs: number;
  /** Real-world UI pause duration before playing the move */
  uiDelayMs: number;
  round2Triggered: boolean;
  candidatesConsidered: number;
  totalLegalMoves: number;
  matchedMotifs: string[];
  features: PositionFeatures;
}

export interface MoveRecord {
  ply: number;
  moveNumber: number;
  color: PlayerColor;
  san: string;
  uci: string;
  fen: string;
  thinkMs: number;
  /** Remaining clock time in ms after this move (including increment / stage rollover) */
  clockAfterMs?: number;
  source?: BotMoveDecision['source'] | 'human';
  round2Triggered?: boolean;
}

export type MoveJudgment = 'none' | 'inaccuracy' | 'mistake' | 'blunder';

export interface PositionEval {
  /** Centipawn evaluation normalized to White's perspective (+ = White better, - = Black better) */
  whiteCp: number;
  /** Mate in N moves from White's perspective (+N = White mates, -N = Black mates, 0 = already mated) */
  whiteMate: number | null;
  /** Expected winning percentage for White (0..100) using Lichess sigmoid */
  winPctWhite: number;
  bestUci: string | null;
  depth: number;
}

export interface MoveAnalysis {
  ply: number;
  evalBefore: PositionEval;
  evalAfter: PositionEval;
  /** Drop in mover's win% (0..100) */
  winPctLoss: number;
  /** Centipawn loss from mover's perspective (>= 0) */
  cpLoss: number;
  judgment: MoveJudgment;
  bestSan: string | null;
}

export interface SideAnalysisSummary {
  acpl: number;
  accuracyPct: number;
  inaccuracies: number;
  mistakes: number;
  blunders: number;
}

export interface GameAnalysisResult {
  depth: number;
  positions: PositionEval[];
  moves: MoveAnalysis[];
  white: SideAnalysisSummary;
  black: SideAnalysisSummary;
  completedPlies: number;
  totalPlies: number;
}

export interface ActiveStudySetup {
  mode: 'pgn-follow' | 'pgn-end' | 'fen';
  label: string;
  initialFen: string;
  /** UCI moves from move 1 when practicing a PGN line from move 1 */
  forcedLineUcis: string[];
  /** Pre-filled moves when starting at the end of a PGN line */
  prefillMoves: MoveRecord[];
  humanColor: PlayerColor;
}

export interface AutomatedGameRecord {
  id: string;
  event: string;
  roundLabel?: string;
  whiteId: string;
  whiteName: string;
  whiteElo?: number;
  blackId: string;
  blackName: string;
  blackElo?: number;
  initialFen: string;
  result: '1-0' | '0-1' | '1/2-1/2';
  termination: string;
  moves: MoveRecord[];
  pgn: string;
}

