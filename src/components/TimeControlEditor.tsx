import type { TimeControlConfig } from '../types/chess';
import { describeTimeControl, TIME_CONTROL_PRESETS } from '../engine/timeControl';

interface TimeControlEditorProps {
  value: TimeControlConfig;
  onChange: (next: TimeControlConfig) => void;
  compact?: boolean;
}

export function TimeControlEditor({ value, onChange, compact = false }: TimeControlEditorProps) {
  const isStage1SuddenDeath = value.stage1.moves === 'G';

  const handleStage1Change = (
    field: 'minutes' | 'incrementSec' | 'moves',
    raw: number | 'G'
  ) => {
    const nextStage1 = { ...value.stage1, [field]: raw };
    if (field === 'moves' && raw === 'G') {
      onChange({
        ...value,
        id: 'custom',
        name: describeTimeControl({ ...value, stage1: nextStage1, stage2: undefined }),
        stage1: nextStage1,
        stage2: undefined,
      });
      return;
    }

    const nextStage2 =
      nextStage1.moves !== 'G'
        ? value.stage2 ?? { minutes: 60, incrementSec: 30, moves: 'G' }
        : undefined;

    const draft: TimeControlConfig = {
      ...value,
      id: 'custom',
      stage1: nextStage1,
      stage2: nextStage2,
    };
    onChange({
      ...draft,
      name: describeTimeControl(draft),
    });
  };

  const handleStage2Change = (field: 'minutes' | 'incrementSec', raw: number) => {
    const baseStage2 = value.stage2 ?? { minutes: 60, incrementSec: 30, moves: 'G' as const };
    const nextStage2 = { ...baseStage2, [field]: raw, moves: 'G' as const };
    const draft: TimeControlConfig = {
      ...value,
      id: 'custom',
      stage2: nextStage2,
    };
    onChange({
      ...draft,
      name: describeTimeControl(draft),
    });
  };

  return (
    <div className="space-y-4">
      <div>
        <label className="block text-xs font-medium text-[#efe9de]/70 mb-2">
          Time Control Presets
        </label>
        <div className="flex flex-wrap gap-1.5">
          {TIME_CONTROL_PRESETS.map((preset) => {
            const active = value.id === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onChange(preset)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-[#C99A49] text-[#161512] border-[#C99A49]'
                    : 'bg-[#211F1B] text-[#efe9de]/85 border-[#efe9de]/10 hover:border-[#efe9de]/25'
                }`}
              >
                {preset.name}
              </button>
            );
          })}
        </div>
      </div>

      <div className={`grid gap-4 ${compact ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2'}`}>
        {/* Stage 1 */}
        <div className="p-3.5 rounded-lg bg-[#1D1B17] border border-[#efe9de]/10 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[#efe9de]">
              1st Time Control
            </span>
            <span className="text-xs font-mono tabular-nums text-[#C99A49]">
              {isStage1SuddenDeath ? 'Sudden Death (G)' : `${value.stage1.moves} moves`}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label htmlFor="tc-s1-min" className="block text-[11px] text-[#efe9de]/60 mb-1">
                Minutes
              </label>
              <input
                id="tc-s1-min"
                type="number"
                min={1}
                max={300}
                value={value.stage1.minutes}
                onChange={(e) =>
                  handleStage1Change('minutes', Math.max(1, Number(e.target.value) || 1))
                }
                className="w-full px-2.5 py-1.5 rounded bg-[#161512] border border-[#efe9de]/15 text-sm font-mono tabular-nums text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
              />
            </div>

            <div>
              <label htmlFor="tc-s1-inc" className="block text-[11px] text-[#efe9de]/60 mb-1">
                Inc (sec)
              </label>
              <input
                id="tc-s1-inc"
                type="number"
                min={0}
                max={120}
                value={value.stage1.incrementSec}
                onChange={(e) =>
                  handleStage1Change('incrementSec', Math.max(0, Number(e.target.value) || 0))
                }
                className="w-full px-2.5 py-1.5 rounded bg-[#161512] border border-[#efe9de]/15 text-sm font-mono tabular-nums text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
              />
            </div>

            <div>
              <label htmlFor="tc-s1-moves" className="block text-[11px] text-[#efe9de]/60 mb-1">
                Moves / G
              </label>
              <div className="flex items-center gap-1">
                {isStage1SuddenDeath ? (
                  <button
                    type="button"
                    id="tc-s1-moves"
                    onClick={() => handleStage1Change('moves', 40)}
                    className="w-full px-2.5 py-1.5 rounded bg-[#C99A49]/15 border border-[#C99A49]/40 text-sm font-mono text-[#C99A49] hover:bg-[#C99A49]/25 cursor-pointer"
                    title="Click to switch back to numeric move count"
                  >
                    G
                  </button>
                ) : (
                  <>
                    <input
                      id="tc-s1-moves"
                      type="number"
                      min={1}
                      max={120}
                      value={value.stage1.moves}
                      onChange={(e) =>
                        handleStage1Change('moves', Math.max(1, Number(e.target.value) || 40))
                      }
                      className="w-full px-2 py-1.5 rounded bg-[#161512] border border-[#efe9de]/15 text-sm font-mono tabular-nums text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                    />
                    <button
                      type="button"
                      onClick={() => handleStage1Change('moves', 'G')}
                      aria-label="Set 1st time control to G (rest of game)"
                      title="Set Stage 1 to G (rest of game)"
                      className="px-2 py-1.5 rounded bg-[#2A2721] border border-[#efe9de]/15 text-xs font-mono text-[#efe9de]/80 hover:text-[#C99A49] cursor-pointer"
                    >
                      G
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Stage 2 — Hidden/Disabled when Stage 1 is G */}
        {!isStage1SuddenDeath ? (
          <div
            className="p-3.5 rounded-lg bg-[#1D1B17] border border-[#efe9de]/10 space-y-3"
            data-testid="stage2-tc-panel"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#efe9de]">
                2nd Time Control
              </span>
              <span className="text-xs font-mono text-[#efe9de]/55">
                Rest of Game (G)
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label htmlFor="tc-s2-min" className="block text-[11px] text-[#efe9de]/60 mb-1">
                  + Minutes
                </label>
                <input
                  id="tc-s2-min"
                  type="number"
                  min={1}
                  max={180}
                  value={value.stage2?.minutes ?? 60}
                  onChange={(e) =>
                    handleStage2Change('minutes', Math.max(1, Number(e.target.value) || 1))
                  }
                  className="w-full px-2.5 py-1.5 rounded bg-[#161512] border border-[#efe9de]/15 text-sm font-mono tabular-nums text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                />
              </div>

              <div>
                <label htmlFor="tc-s2-inc" className="block text-[11px] text-[#efe9de]/60 mb-1">
                  Inc (sec)
                </label>
                <input
                  id="tc-s2-inc"
                  type="number"
                  min={0}
                  max={120}
                  value={value.stage2?.incrementSec ?? 30}
                  onChange={(e) =>
                    handleStage2Change('incrementSec', Math.max(0, Number(e.target.value) || 0))
                  }
                  className="w-full px-2.5 py-1.5 rounded bg-[#161512] border border-[#efe9de]/15 text-sm font-mono tabular-nums text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
                />
              </div>

              <div>
                <span className="block text-[11px] text-[#efe9de]/60 mb-1">Moves</span>
                <div className="px-2.5 py-1.5 rounded bg-[#161512]/60 border border-[#efe9de]/10 text-sm font-mono text-[#efe9de]/55 text-center">
                  G
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div
            className="p-3.5 rounded-lg bg-[#1D1B17]/50 border border-dashed border-[#efe9de]/10 flex items-center justify-center text-center"
            data-testid="stage2-tc-disabled"
          >
            <p className="text-xs text-[#efe9de]/50">
              1st time control is set to G (rest of game) — no 2nd time control applies.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
