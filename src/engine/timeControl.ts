import type { ClockState, PlayerColor, TimeControlConfig } from '../types/chess';

export const TIME_CONTROL_PRESETS: TimeControlConfig[] = [
  {
    id: 'classical-120-40-60-30',
    name: 'Classical 120+0 / 40 · 60+30 / G',
    stage1: { minutes: 120, incrementSec: 0, moves: 40 },
    stage2: { minutes: 60, incrementSec: 30, moves: 'G' },
  },
  {
    id: 'fide-90-40-30-30',
    name: 'FIDE Standard 90+30 / 40 · 30+30 / G',
    stage1: { minutes: 90, incrementSec: 30, moves: 40 },
    stage2: { minutes: 30, incrementSec: 30, moves: 'G' },
  },
  {
    id: 'rapid-15-10',
    name: 'Rapid 15+10 (G)',
    stage1: { minutes: 15, incrementSec: 10, moves: 'G' },
  },
  {
    id: 'rapid-10-0',
    name: 'Rapid 10+0 (G)',
    stage1: { minutes: 10, incrementSec: 0, moves: 'G' },
  },
  {
    id: 'blitz-5-3',
    name: 'Blitz 5+3 (G)',
    stage1: { minutes: 5, incrementSec: 3, moves: 'G' },
  },
  {
    id: 'bullet-3-0',
    name: 'Blitz 3+0 (G)',
    stage1: { minutes: 3, incrementSec: 0, moves: 'G' },
  },
];

export function createInitialClockState(config: TimeControlConfig): ClockState {
  const startMs = Math.max(1000, Math.round(config.stage1.minutes * 60_000));
  return {
    whiteMs: startMs,
    blackMs: startMs,
    whiteStage: 1,
    blackStage: 1,
    whiteMovesInStage: 0,
    blackMovesInStage: 0,
    flagged: null,
  };
}

export function getActiveStageConfig(config: TimeControlConfig, stage: 1 | 2) {
  if (stage === 2 && config.stage1.moves !== 'G' && config.stage2) {
    return config.stage2;
  }
  return config.stage1;
}

/**
 * Applies elapsed think time, increment, and Stage 1 -> Stage 2 rollover
 * when a side completes stage1.moves (if stage1.moves !== 'G' and stage2 is defined).
 */
export function applyMoveToClock(
  state: ClockState,
  color: PlayerColor,
  elapsedMs: number,
  config: TimeControlConfig
): { nextState: ClockState; stageTransitioned: boolean } {
  const isWhite = color === 'w';
  const currentMs = isWhite ? state.whiteMs : state.blackMs;
  const currentStage = isWhite ? state.whiteStage : state.blackStage;
  const movesInStage = isWhite ? state.whiteMovesInStage : state.blackMovesInStage;

  const afterThinkMs = currentMs - Math.max(0, elapsedMs);
  if (afterThinkMs <= 0) {
    return {
      nextState: {
        ...state,
        whiteMs: isWhite ? 0 : state.whiteMs,
        blackMs: isWhite ? state.blackMs : 0,
        flagged: color,
      },
      stageTransitioned: false,
    };
  }

  const stageCfg = getActiveStageConfig(config, currentStage);
  let nextMs = afterThinkMs + stageCfg.incrementSec * 1000;
  let nextStage: 1 | 2 = currentStage;
  let nextMovesInStage = movesInStage + 1;
  let stageTransitioned = false;

  if (
    currentStage === 1 &&
    config.stage1.moves !== 'G' &&
    nextMovesInStage >= config.stage1.moves &&
    config.stage2
  ) {
    nextStage = 2;
    nextMovesInStage = 0;
    nextMs += Math.max(0, Math.round(config.stage2.minutes * 60_000));
    stageTransitioned = true;
  }

  return {
    nextState: {
      ...state,
      whiteMs: isWhite ? nextMs : state.whiteMs,
      blackMs: isWhite ? state.blackMs : nextMs,
      whiteStage: isWhite ? nextStage : state.whiteStage,
      blackStage: isWhite ? state.blackStage : nextStage,
      whiteMovesInStage: isWhite ? nextMovesInStage : state.whiteMovesInStage,
      blackMovesInStage: isWhite ? state.blackMovesInStage : nextMovesInStage,
      flagged: state.flagged,
    },
    stageTransitioned,
  };
}

export function deductTickFromClock(
  state: ClockState,
  activeColor: PlayerColor,
  deltaMs: number
): ClockState {
  if (state.flagged) return state;
  if (activeColor === 'w') {
    const next = Math.max(0, state.whiteMs - deltaMs);
    return {
      ...state,
      whiteMs: next,
      flagged: next <= 0 ? 'w' : null,
    };
  }
  const next = Math.max(0, state.blackMs - deltaMs);
  return {
    ...state,
    blackMs: next,
    flagged: next <= 0 ? 'b' : null,
  };
}

export function formatClockMs(ms: number): string {
  const clamped = Math.max(0, ms);
  if (clamped < 20_000) {
    const totalTenths = Math.floor(clamped / 100);
    const tenths = totalTenths % 10;
    const totalSec = Math.floor(totalTenths / 10);
    const secs = totalSec % 60;
    const mins = Math.floor(totalSec / 60);
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
  }
  const totalSec = Math.ceil(clamped / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function describeTimeControl(config: TimeControlConfig): string {
  const s1 = `${config.stage1.minutes}+${config.stage1.incrementSec} (${config.stage1.moves === 'G' ? 'G' : `${config.stage1.moves}m`})`;
  if (config.stage1.moves === 'G' || !config.stage2) {
    return s1;
  }
  const s2 = `${config.stage2.minutes}+${config.stage2.incrementSec} (G)`;
  return `${s1} → ${s2}`;
}

/**
 * Formats remaining time as standard PGN clock annotation `[%clk H:MM:SS]`.
 */
export function formatPgnClock(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Formats standard PGN `[TimeControl "..."]` header value (e.g. `600+0` or `40/7200:3600+30`).
 */
export function formatPgnTimeControlTag(config: TimeControlConfig): string {
  const s1Base = config.stage1.minutes * 60;
  const s1 =
    config.stage1.moves === 'G'
      ? `${s1Base}+${config.stage1.incrementSec}`
      : `${config.stage1.moves}/${s1Base}${config.stage1.incrementSec > 0 ? `+${config.stage1.incrementSec}` : ''}`;
  if (config.stage1.moves === 'G' || !config.stage2) {
    return s1;
  }
  const s2Base = config.stage2.minutes * 60;
  const s2 = `${s2Base}+${config.stage2.incrementSec}`;
  return `${s1}:${s2}`;
}

