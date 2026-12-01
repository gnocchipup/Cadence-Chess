import type { BotSliders } from '../types/chess';

interface BotSlidersPanelProps {
  sliders: BotSliders;
  onChange: (next: BotSliders) => void;
}

export function BotSlidersPanel({ sliders, onChange }: BotSlidersPanelProps) {
  const speedLabel =
    sliders.speedMultiplier < 0.75
      ? 'Fast Mover'
      : sliders.speedMultiplier > 1.3
        ? 'Slow Mover'
        : 'Balanced Pace';

  const filterDescription =
    sliders.candidateFilterPct === 0
      ? '0% SF pruning · All material-safe moves remain'
      : sliders.candidateFilterPct >= 90
        ? 'Strict · Top candidates only'
        : `Drops bottom ${sliders.candidateFilterPct}% of moves`;

  const matPly = sliders.materialFilterPly ?? 3;
  const matTol = sliders.materialTolerancePawns ?? -2;
  const matExemptTopN = sliders.materialExemptTopN ?? 2;
  const sfBiasPct = sliders.sfBiasPct ?? 25;

  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-center justify-between text-xs mb-1.5">
          <label htmlFor="slider-speed" className="font-medium text-[#efe9de]">
            Mover Pace (Fast vs. Slow)
          </label>
          <span className="font-mono tabular-nums text-[#C99A49]">
            {sliders.speedMultiplier.toFixed(2)}x · {speedLabel}
          </span>
        </div>
        <input
          id="slider-speed"
          type="range"
          min={0.4}
          max={2.2}
          step={0.05}
          value={sliders.speedMultiplier}
          onChange={(e) =>
            onChange({ ...sliders, speedMultiplier: Number(e.target.value) })
          }
          className="w-full accent-[#C99A49] cursor-pointer"
        />
        <div className="flex justify-between text-[11px] text-[#efe9de]/45 mt-0.5">
          <span>Fast (0.4x)</span>
          <span>Slow (2.2x)</span>
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between text-xs mb-1.5">
          <label htmlFor="slider-depth" className="font-medium text-[#efe9de]">
            Stockfish 19 Search Depth
          </label>
          <span className="font-mono tabular-nums text-[#C99A49]">
            Depth {sliders.sfDepth}
          </span>
        </div>
        <input
          id="slider-depth"
          type="range"
          min={1}
          max={16}
          step={1}
          value={sliders.sfDepth}
          onChange={(e) =>
            onChange({ ...sliders, sfDepth: Number(e.target.value) })
          }
          className="w-full accent-[#C99A49] cursor-pointer"
        />
        <div className="flex justify-between text-[11px] text-[#efe9de]/45 mt-0.5">
          <span>Shallow (1)</span>
          <span>Master (16)</span>
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between text-xs mb-1.5">
          <label htmlFor="slider-filter" className="font-medium text-[#efe9de]">
            SF Candidate Filter
          </label>
          <span className="font-mono tabular-nums text-[#C99A49]">
            {sliders.candidateFilterPct}%
          </span>
        </div>
        <input
          id="slider-filter"
          type="range"
          min={0}
          max={100}
          step={2}
          value={sliders.candidateFilterPct}
          onChange={(e) =>
            onChange({ ...sliders, candidateFilterPct: Number(e.target.value) })
          }
          className="w-full accent-[#C99A49] cursor-pointer"
        />
        <p className="text-[11px] text-[#efe9de]/50 mt-0.5">{filterDescription}</p>
      </div>

      <div className="pt-2 border-t border-[#efe9de]/10 space-y-3.5">
        <div>
          <div className="flex items-center justify-between text-xs mb-1.5">
            <label htmlFor="slider-mat-ply" className="font-medium text-[#efe9de]">
              Material Engine Depth (Plies)
            </label>
            <span className="font-mono tabular-nums text-[#C99A49]">
              {matPly === 0 ? 'Off (0 ply)' : `${matPly} ply`}
            </span>
          </div>
          <input
            id="slider-mat-ply"
            type="range"
            min={0}
            max={6}
            step={1}
            value={matPly}
            onChange={(e) =>
              onChange({ ...sliders, materialFilterPly: Number(e.target.value) })
            }
            className="w-full accent-[#C99A49] cursor-pointer"
          />
          <div className="flex justify-between text-[11px] text-[#efe9de]/45 mt-0.5">
            <span>Off (0)</span>
            <span>Pure material · No positional bias</span>
            <span>Deep (6 ply)</span>
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between text-xs mb-1.5">
            <label htmlFor="slider-mat-tol" className="font-medium text-[#efe9de]">
              Material Loss Tolerance
            </label>
            <span className="font-mono tabular-nums text-[#C99A49]">
              {matTol === 0 ? '0.0 pawns (Exact)' : `${matTol.toFixed(1)} pawns`}
            </span>
          </div>
          <input
            id="slider-mat-tol"
            type="range"
            min={-9}
            max={0}
            step={0.5}
            value={matTol}
            disabled={matPly === 0}
            onChange={(e) =>
              onChange({ ...sliders, materialTolerancePawns: Number(e.target.value) })
            }
            className="w-full accent-[#C99A49] disabled:opacity-40 cursor-pointer"
          />
          <p className="text-[11px] text-[#efe9de]/50 mt-0.5">
            {matPly === 0
              ? 'Material blunder guard is turned off.'
              : `Allows sacrifices down to ${matTol.toFixed(1)} pawns; prunes hung pieces worse than ${matTol.toFixed(1)}.`}
          </p>
        </div>

        <div>
          <div className="flex items-center justify-between text-xs mb-1.5">
            <label htmlFor="slider-mat-exempt" className="font-medium text-[#efe9de]">
              Material-Exempt SF Top Moves
            </label>
            <span className="font-mono tabular-nums text-[#C99A49]">
              {matExemptTopN === 0 ? 'None (0)' : `Top ${matExemptTopN}`}
            </span>
          </div>
          <input
            id="slider-mat-exempt"
            type="range"
            min={0}
            max={10}
            step={1}
            value={matExemptTopN}
            disabled={matPly === 0}
            onChange={(e) =>
              onChange({ ...sliders, materialExemptTopN: Number(e.target.value) })
            }
            className="w-full accent-[#C99A49] disabled:opacity-40 cursor-pointer"
          />
          <p className="text-[11px] text-[#efe9de]/50 mt-0.5">
            {matPly === 0
              ? 'Material blunder guard is turned off.'
              : matExemptTopN === 0
                ? 'All legal moves checked by material engine (no SF top-move exemption).'
                : `Top ${matExemptTopN} SF19 candidate${matExemptTopN === 1 ? '' : 's'} bypass material pruning so legit sacrifices survive.`}
          </p>
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between text-xs mb-1.5">
          <label htmlFor="slider-sf-bias" className="font-medium text-[#efe9de]">
            SF Rank Priority Bias
          </label>
          <span className="font-mono tabular-nums text-[#C99A49]">
            {sfBiasPct}%
          </span>
        </div>
        <input
          id="slider-sf-bias"
          type="range"
          min={0}
          max={100}
          step={5}
          value={sfBiasPct}
          onChange={(e) =>
            onChange({ ...sliders, sfBiasPct: Number(e.target.value) })
          }
          className="w-full accent-[#C99A49] cursor-pointer"
        />
        <div className="flex justify-between text-[11px] text-[#efe9de]/45 mt-0.5">
          <span>Pure Motif (0%)</span>
          <span>Top-Rank Bias (100%)</span>
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between text-xs mb-1.5">
          <label htmlFor="slider-random" className="font-medium text-[#efe9de]">
            Motif Randomness
          </label>
          <span className="font-mono tabular-nums text-[#C99A49]">
            {sliders.randomnessPct}%
          </span>
        </div>
        <input
          id="slider-random"
          type="range"
          min={0}
          max={100}
          step={2}
          value={sliders.randomnessPct}
          onChange={(e) =>
            onChange({ ...sliders, randomnessPct: Number(e.target.value) })
          }
          className="w-full accent-[#C99A49] cursor-pointer"
        />
        <div className="flex justify-between text-[11px] text-[#efe9de]/45 mt-0.5">
          <span>Strict Motif (0%)</span>
          <span>Wild (100%)</span>
        </div>
      </div>
    </div>
  );
}
