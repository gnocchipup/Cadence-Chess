import { useMemo, useState, type MouseEvent } from 'react';
import { Activity, Check, Copy, Download, Play, Square as StopIcon } from 'lucide-react';
import type { GameAnalysisResult, MoveAnalysis, MoveRecord } from '../types/chess';
import { cpToWinningChancesWhite, formatEvalLabel } from '../engine/gameAnalysis';
import { formatPgnClock } from '../engine/timeControl';

interface PostGameAnalysisPanelProps {
  whiteName: string;
  blackName: string;
  moves: MoveRecord[];
  activePly: number;
  onSelectPly: (ply: number) => void;
  analysis: GameAnalysisResult | null;
  analyzing: boolean;
  onStartAnalysis: () => void;
  onStopAnalysis: () => void;
  onCopyPgn: () => void;
  onDownloadPgn: () => void;
  copiedPgn: boolean;
}

const CHART_W = 560;
const CHART_H = 148;
const PAD_X = 6;
const PAD_Y = 8;

export function PostGameAnalysisPanel({
  whiteName,
  blackName,
  moves,
  activePly,
  onSelectPly,
  analysis,
  analyzing,
  onStartAnalysis,
  onStopAnalysis,
  onCopyPgn,
  onDownloadPgn,
  copiedPgn,
}: PostGameAnalysisPanelProps) {
  const [hoverEvalPly, setHoverEvalPly] = useState<number | null>(null);
  const [hoverTimePly, setHoverTimePly] = useState<number | null>(null);

  const analysisByPly = useMemo(() => {
    const map = new Map<number, MoveAnalysis>();
    if (analysis) {
      for (const m of analysis.moves) map.set(m.ply, m);
    }
    return map;
  }, [analysis]);

  const evalGeometry = useMemo(() => {
    if (!analysis || analysis.positions.length < 2) return null;
    const total = Math.max(1, moves.length);
    const midY = CHART_H / 2;
    const halfH = CHART_H / 2 - PAD_Y;
    const usableW = CHART_W - PAD_X * 2;

    const pts = analysis.positions.map((pos, idx) => {
      const wc = cpToWinningChancesWhite(pos.whiteCp, pos.whiteMate);
      const x = PAD_X + (idx / total) * usableW;
      const y = midY - wc * halfH;
      return { x, y, pos, idx };
    });

    // Area path between curve and midY
    const first = pts[0];
    const last = pts[pts.length - 1];
    const linePath = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(' ');
    const areaPath = `${linePath} L${last.x.toFixed(1)},${midY.toFixed(1)} L${first.x.toFixed(1)},${midY.toFixed(1)} Z`;

    const errorDots = pts
      .slice(1)
      .map((pt) => {
        const ma = analysisByPly.get(pt.idx);
        if (!ma || ma.judgment === 'none') return null;
        const fill =
          ma.judgment === 'blunder'
            ? '#E05252'
            : ma.judgment === 'mistake'
              ? '#E59F36'
              : '#60A5FA';
        return { x: pt.x, y: pt.y, ply: pt.idx, judgment: ma.judgment, fill };
      })
      .filter((d): d is NonNullable<typeof d> => d !== null);

    return { pts, midY, linePath, areaPath, errorDots, usableW };
  }, [analysis, analysisByPly, moves.length]);

  const maxThinkSec = useMemo(() => {
    if (moves.length === 0) return 10;
    const maxMs = Math.max(...moves.map((m) => m.thinkMs), 2000);
    return Math.max(2, Math.ceil((maxMs / 1000) * 1.1));
  }, [moves]);

  const inspectedEvalPly = hoverEvalPly ?? activePly;
  const inspectedMoveForEval =
    inspectedEvalPly > 0 ? moves[inspectedEvalPly - 1] : undefined;
  const inspectedAnalysis =
    inspectedEvalPly > 0 ? analysisByPly.get(inspectedEvalPly) : undefined;
  const inspectedEvalPos =
    analysis && inspectedEvalPly >= 0
      ? analysis.positions[Math.min(inspectedEvalPly, analysis.positions.length - 1)]
      : undefined;

  const inspectedTimePly = hoverTimePly ?? activePly;
  const inspectedMoveForTime =
    inspectedTimePly > 0 ? moves[inspectedTimePly - 1] : undefined;

  const handleEvalPointer = (e: MouseEvent<SVGSVGElement>, clickSelect: boolean) => {
    if (moves.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = Math.max(0, Math.min(1, (e.clientX - rect.left - (PAD_X / CHART_W) * rect.width) / (rect.width * ((CHART_W - PAD_X * 2) / CHART_W))));
    const ply = Math.max(1, Math.min(moves.length, Math.round(relX * moves.length)));
    setHoverEvalPly(ply);
    if (clickSelect) onSelectPly(ply);
  };

  const handleTimePointer = (e: MouseEvent<SVGSVGElement>, clickSelect: boolean) => {
    if (moves.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const usableRatio = (CHART_W - PAD_X * 2) / CHART_W;
    const startRatio = PAD_X / CHART_W;
    const rel = Math.max(0, Math.min(0.9999, (e.clientX - rect.left) / rect.width - startRatio) / usableRatio);
    const ply = Math.max(1, Math.min(moves.length, Math.floor(rel * moves.length) + 1));
    setHoverTimePly(ply);
    if (clickSelect) onSelectPly(ply);
  };

  const progressPct =
    analysis && analysis.totalPlies > 0
      ? Math.round((analysis.completedPlies / analysis.totalPlies) * 100)
      : 0;

  return (
    <section
      data-testid="post-game-analysis-panel"
      className="p-2.5 rounded-lg bg-[#1D1B17] border border-[#efe9de]/10 space-y-2 shrink-0"
    >
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-[#efe9de]/10">
        <div className="flex items-baseline gap-2 min-w-0">
          <h2 className="font-display text-sm font-semibold text-[#efe9de] whitespace-nowrap">
            Post-Game Analysis
          </h2>
          {analysis && (
            <span className="text-[11px] font-mono tabular-nums text-[#efe9de]/55 truncate">
              SF19 · d{analysis.depth} ({analysis.completedPlies}/{analysis.totalPlies})
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {analyzing ? (
            <button
              type="button"
              data-testid="analyze-sf19-stop"
              onClick={onStopAnalysis}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#3A2222] hover:bg-[#4D2929] border border-[#D14949]/40 text-xs font-semibold text-[#FCA5A5] cursor-pointer"
            >
              <StopIcon className="w-3 h-3" />
              Stop ({analysis?.completedPlies ?? 0}/{moves.length})
            </button>
          ) : (
            <button
              type="button"
              data-testid="analyze-sf19-btn"
              onClick={onStartAnalysis}
              disabled={moves.length === 0}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#C99A49] hover:bg-[#d7aa5c] disabled:opacity-40 text-xs font-semibold text-[#161512] cursor-pointer"
            >
              {analysis && analysis.completedPlies === moves.length ? (
                <Activity className="w-3 h-3" />
              ) : (
                <Play className="w-3 h-3" />
              )}
              {analysis && analysis.completedPlies === moves.length
                ? 'Re-Analyze (d20)'
                : 'Analyze (SF19 · d20)'}
            </button>
          )}

          <button
            type="button"
            data-testid="analysis-copy-pgn"
            onClick={onCopyPgn}
            disabled={moves.length === 0}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/15 disabled:opacity-40 text-xs font-medium text-[#efe9de] cursor-pointer"
          >
            {copiedPgn ? (
              <Check className="w-3 h-3 text-[#84B37E]" />
            ) : (
              <Copy className="w-3 h-3" />
            )}
            {copiedPgn ? 'Copied' : 'Copy PGN'}
          </button>

          <button
            type="button"
            data-testid="analysis-download-pgn"
            onClick={onDownloadPgn}
            disabled={moves.length === 0}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/15 disabled:opacity-40 text-xs font-medium text-[#efe9de] cursor-pointer"
          >
            <Download className="w-3 h-3 text-[#C99A49]" />
            PGN
          </button>
        </div>
      </div>

      {/* Analysis Progress Bar */}
      {analyzing && (
        <div className="space-y-1">
          <div className="h-1 w-full rounded bg-[#161512] overflow-hidden">
            <div
              className="h-full bg-[#C99A49] transition-all duration-150"
              style={{ width: `${Math.max(4, progressPct)}%` }}
            />
          </div>
          <p className="text-[11px] font-mono tabular-nums text-[#C99A49]">
            Stockfish 19 WASM Lite evaluating d20 — {analysis?.completedPlies ?? 0}/{moves.length} plies
          </p>
        </div>
      )}

      {/* Accuracy & Inaccuracy / Mistake / Blunder Summary Table */}
      {analysis && analysis.moves.length > 0 && (
        <div className="overflow-x-auto" data-testid="analysis-accuracy-summary">
          <table className="w-full text-left border-collapse text-[11px]">
            <thead>
              <tr className="border-b border-[#efe9de]/10 text-[#efe9de]/55">
                <th className="py-1 pr-2 font-medium">Player</th>
                <th className="py-1 px-2 font-medium text-right">Acc</th>
                <th className="py-1 px-2 font-medium text-right">ACPL</th>
                <th className="py-1 px-2 font-medium text-right text-[#60A5FA]">?!</th>
                <th className="py-1 px-2 font-medium text-right text-[#E59F36]">?</th>
                <th className="py-1 pl-2 font-medium text-right text-[#E05252]">??</th>
              </tr>
            </thead>
            <tbody className="font-mono tabular-nums divide-y divide-[#efe9de]/8">
              <tr>
                <td className="py-1 pr-2 font-sans font-medium text-[#efe9de] truncate max-w-[180px]">
                  White · {whiteName}
                </td>
                <td className="py-1 px-2 text-right font-semibold text-[#efe9de]">
                  {analysis.white.accuracyPct.toFixed(1)}%
                </td>
                <td className="py-1 px-2 text-right text-[#efe9de]/80">
                  {analysis.white.acpl}
                </td>
                <td className="py-1 px-2 text-right text-[#60A5FA]">
                  {analysis.white.inaccuracies}
                </td>
                <td className="py-1 px-2 text-right text-[#E59F36]">
                  {analysis.white.mistakes}
                </td>
                <td className="py-1 pl-2 text-right text-[#E05252]">
                  {analysis.white.blunders}
                </td>
              </tr>
              <tr>
                <td className="py-1 pr-2 font-sans font-medium text-[#efe9de] truncate max-w-[180px]">
                  Black · {blackName}
                </td>
                <td className="py-1 px-2 text-right font-semibold text-[#efe9de]">
                  {analysis.black.accuracyPct.toFixed(1)}%
                </td>
                <td className="py-1 px-2 text-right text-[#efe9de]/80">
                  {analysis.black.acpl}
                </td>
                <td className="py-1 px-2 text-right text-[#60A5FA]">
                  {analysis.black.inaccuracies}
                </td>
                <td className="py-1 px-2 text-right text-[#E59F36]">
                  {analysis.black.mistakes}
                </td>
                <td className="py-1 pl-2 text-right text-[#E05252]">
                  {analysis.black.blunders}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {/* Dual Lichess-Style Graphs: Advantage Evaluation + Move Time Spent */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {/* 1. Evaluation Advantage Graph */}
        <div className="p-2 rounded-md bg-[#161512] border border-[#efe9de]/8 space-y-1">
          <div className="flex items-center justify-between gap-1.5 text-[11px]">
            <span className="font-semibold text-[#efe9de] shrink-0">Advantage</span>
            <span className="font-mono tabular-nums text-[10px] text-[#efe9de]/75 truncate">
              {inspectedEvalPos ? (
                <>
                  {inspectedMoveForEval
                    ? `${inspectedMoveForEval.moveNumber}${inspectedMoveForEval.color === 'w' ? '.' : '...'} ${inspectedMoveForEval.san}`
                    : 'Start'}{' '}
                  · {formatEvalLabel(inspectedEvalPos)}
                  {inspectedAnalysis && inspectedAnalysis.judgment !== 'none'
                    ? ` · ${inspectedAnalysis.judgment}`
                    : inspectedAnalysis?.bestSan
                      ? ` · best ${inspectedAnalysis.bestSan}`
                      : ''}
                </>
              ) : (
                'Run SF19 · d20'
              )}
            </span>
          </div>

          {evalGeometry ? (
            <svg
              data-testid="eval-advantage-graph"
              viewBox={`0 0 ${CHART_W} ${CHART_H}`}
              className="w-full h-20 2xl:h-24 rounded bg-[#211F1B] cursor-pointer select-none"
              onMouseMove={(e) => handleEvalPointer(e, false)}
              onMouseLeave={() => setHoverEvalPly(null)}
              onClick={(e) => handleEvalPointer(e, true)}
              role="img"
              aria-label="Stockfish evaluation advantage chart"
            >
              <defs>
                <clipPath id="cadence-eval-white-half">
                  <rect x="0" y="0" width={CHART_W} height={evalGeometry.midY} />
                </clipPath>
                <clipPath id="cadence-eval-black-half">
                  <rect x="0" y={evalGeometry.midY} width={CHART_W} height={CHART_H - evalGeometry.midY} />
                </clipPath>
              </defs>

              {/* Subtle +/- advantage reference guides */}
              <line
                x1={PAD_X}
                y1={CHART_H * 0.25}
                x2={CHART_W - PAD_X}
                y2={CHART_H * 0.25}
                stroke="#efe9de"
                strokeOpacity="0.07"
                strokeDasharray="3 3"
              />
              <line
                x1={PAD_X}
                y1={CHART_H * 0.75}
                x2={CHART_W - PAD_X}
                y2={CHART_H * 0.75}
                stroke="#efe9de"
                strokeOpacity="0.07"
                strokeDasharray="3 3"
              />

              {/* White Advantage Area (above midline) */}
              <path
                d={evalGeometry.areaPath}
                fill="#efe9de"
                fillOpacity="0.86"
                clipPath="url(#cadence-eval-white-half)"
              />

              {/* Black Advantage Area (below midline) */}
              <path
                d={evalGeometry.areaPath}
                fill="#0b0a08"
                fillOpacity="0.92"
                clipPath="url(#cadence-eval-black-half)"
              />

              {/* Center 0.0 line */}
              <line
                x1={PAD_X}
                y1={evalGeometry.midY}
                x2={CHART_W - PAD_X}
                y2={evalGeometry.midY}
                stroke="#C99A49"
                strokeOpacity="0.45"
                strokeWidth="1"
              />

              {/* Curve outline */}
              <path
                d={evalGeometry.linePath}
                fill="none"
                stroke="#C99A49"
                strokeWidth="1.4"
              />

              {/* Inaccuracy / Mistake / Blunder markers */}
              {evalGeometry.errorDots.map((dot) => (
                <circle
                  key={dot.ply}
                  cx={dot.x}
                  cy={dot.y}
                  r={dot.ply === inspectedEvalPly ? 4.2 : 3}
                  fill={dot.fill}
                  stroke="#161512"
                  strokeWidth="1"
                />
              ))}

              {/* Active / Hovered Ply Cursor */}
              {inspectedEvalPly >= 0 &&
                evalGeometry.pts[Math.min(inspectedEvalPly, evalGeometry.pts.length - 1)] && (
                  <line
                    x1={
                      evalGeometry.pts[
                        Math.min(inspectedEvalPly, evalGeometry.pts.length - 1)
                      ].x
                    }
                    y1={PAD_Y / 2}
                    x2={
                      evalGeometry.pts[
                        Math.min(inspectedEvalPly, evalGeometry.pts.length - 1)
                      ].x
                    }
                    y2={CHART_H - PAD_Y / 2}
                    stroke="#C99A49"
                    strokeWidth="1.5"
                    strokeOpacity="0.9"
                  />
                )}
            </svg>
          ) : (
            <div
              data-testid="eval-advantage-empty"
              className="w-full h-20 2xl:h-24 rounded bg-[#211F1B]/70 border border-dashed border-[#efe9de]/10 flex flex-col items-center justify-center gap-1.5 text-center px-3"
            >
              <p className="text-[11px] text-[#efe9de]/55">
                Analyze with SF19 · d20 for eval curve
              </p>
              <button
                type="button"
                onClick={onStartAnalysis}
                disabled={analyzing || moves.length === 0}
                className="px-2.5 py-1 rounded bg-[#2A2721] hover:bg-[#353129] border border-[#C99A49]/40 text-[11px] font-medium text-[#C99A49] cursor-pointer"
              >
                Run SF19 · d20
              </button>
            </div>
          )}
        </div>

        {/* 2. Move Time Spent Graph */}
        <div className="p-2 rounded-md bg-[#161512] border border-[#efe9de]/8 space-y-1">
          <div className="flex items-center justify-between gap-1.5 text-[11px]">
            <span className="font-semibold text-[#efe9de] shrink-0">Move Times</span>
            <span className="font-mono tabular-nums text-[10px] text-[#efe9de]/75 truncate">
              {inspectedMoveForTime ? (
                <>
                  {inspectedMoveForTime.moveNumber}
                  {inspectedMoveForTime.color === 'w' ? '.' : '...'} {inspectedMoveForTime.san} ·{' '}
                  {(inspectedMoveForTime.thinkMs / 1000).toFixed(1)}s
                  {inspectedMoveForTime.clockAfterMs !== undefined
                    ? ` (${formatPgnClock(inspectedMoveForTime.clockAfterMs)})`
                    : ''}
                </>
              ) : (
                `Max ${maxThinkSec}s`
              )}
            </span>
          </div>

          <svg
            data-testid="time-spent-graph"
            viewBox={`0 0 ${CHART_W} ${CHART_H}`}
            className="w-full h-20 2xl:h-24 rounded bg-[#211F1B] cursor-pointer select-none"
            onMouseMove={(e) => handleTimePointer(e, false)}
            onMouseLeave={() => setHoverTimePly(null)}
            onClick={(e) => handleTimePointer(e, true)}
            role="img"
            aria-label="Move time spent bar chart"
          >
            {/* Horizontal 0s midline */}
            <line
              x1={PAD_X}
              y1={CHART_H / 2}
              x2={CHART_W - PAD_X}
              y2={CHART_H / 2}
              stroke="#efe9de"
              strokeOpacity="0.22"
              strokeWidth="1"
            />
            <text
              x={PAD_X + 2}
              y={14}
              fill="#efe9de"
              fillOpacity="0.4"
              fontSize="9"
              fontFamily="monospace"
            >
              W {maxThinkSec}s
            </text>
            <text
              x={PAD_X + 2}
              y={CHART_H - 6}
              fill="#efe9de"
              fillOpacity="0.4"
              fontSize="9"
              fontFamily="monospace"
            >
              B {maxThinkSec}s
            </text>

            {moves.map((m, i) => {
              const usableW = CHART_W - PAD_X * 2;
              const stepW = usableW / Math.max(1, moves.length);
              const barW = Math.max(1.5, stepW * 0.72);
              const x = PAD_X + i * stepW + (stepW - barW) / 2;
              const sec = Math.max(0.15, m.thinkMs / 1000);
              const halfH = CHART_H / 2 - PAD_Y;
              const barH = Math.max(2, Math.min(halfH, (sec / maxThinkSec) * halfH));
              const isWhite = m.color === 'w';
              const y = isWhite ? CHART_H / 2 - barH : CHART_H / 2;
              const isActive = m.ply === inspectedTimePly;

              return (
                <rect
                  key={m.ply}
                  x={x}
                  y={y}
                  width={barW}
                  height={barH}
                  rx="1"
                  fill={
                    isActive
                      ? '#C99A49'
                      : isWhite
                        ? '#efe9de'
                        : '#8B795E'
                  }
                  fillOpacity={isActive ? 1 : isWhite ? 0.82 : 0.85}
                />
              );
            })}
          </svg>
        </div>
      </div>
    </section>
  );
}
