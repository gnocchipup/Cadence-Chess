import { useMemo, useState } from 'react';
import { Chess, type PieceSymbol, type Square } from 'chess.js';
import type { PlayerColor } from '../types/chess';
import { ChessPieceSvg } from './ChessPieceSvg';

interface ChessBoardProps {
  fen: string;
  orientation: PlayerColor;
  interactive: boolean;
  lastMove?: { from: Square; to: Square } | null;
  onMove: (from: Square, to: Square, promotion?: PieceSymbol) => void;
  maxWidthClass?: string;
}

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'] as const;

export function ChessBoard({
  fen,
  orientation,
  interactive,
  lastMove,
  onMove,
  maxWidthClass = 'max-w-[600px]',
}: ChessBoardProps) {
  const [selectedSq, setSelectedSq] = useState<Square | null>(null);
  const [pendingPromotion, setPendingPromotion] = useState<{
    from: Square;
    to: Square;
    color: PlayerColor;
  } | null>(null);

  const chess = useMemo(() => new Chess(fen), [fen]);
  const turn = chess.turn();
  const inCheck = chess.inCheck();

  const kingInCheckSq = useMemo(() => {
    if (!inCheck) return null;
    const kings = chess.findPiece({ type: 'k', color: turn });
    return kings[0] ?? null;
  }, [chess, inCheck, turn]);

  const legalTargetsForSelected = useMemo(() => {
    const map = new Map<Square, { isCapture: boolean; isPromotion: boolean }>();
    if (!selectedSq || !interactive) return map;
    const moves = chess.moves({ square: selectedSq, verbose: true });
    for (const m of moves) {
      map.set(m.to, { isCapture: m.isCapture(), isPromotion: m.isPromotion() });
    }
    return map;
  }, [chess, selectedSq, interactive]);

  const displayRanks = orientation === 'w' ? RANKS : [...RANKS].reverse();
  const displayFiles = orientation === 'w' ? FILES : [...FILES].reverse();

  const tryMove = (from: Square, to: Square) => {
    const candidates = chess
      .moves({ square: from, verbose: true })
      .filter((m) => m.to === to);
    if (candidates.length === 0) return false;

    if (candidates.some((m) => m.isPromotion())) {
      setPendingPromotion({ from, to, color: turn });
      setSelectedSq(null);
      return true;
    }

    setSelectedSq(null);
    onMove(from, to);
    return true;
  };

  const handleSquareClick = (sq: Square) => {
    if (!interactive || pendingPromotion) return;

    if (selectedSq === sq) {
      setSelectedSq(null);
      return;
    }

    if (selectedSq && legalTargetsForSelected.has(sq)) {
      tryMove(selectedSq, sq);
      return;
    }

    const piece = chess.get(sq);
    if (piece && piece.color === turn) {
      setSelectedSq(sq);
    } else {
      setSelectedSq(null);
    }
  };

  return (
    <div
      className={`relative select-none aspect-square w-full ${maxWidthClass} rounded-md overflow-hidden border border-[#efe9de]/15 shadow-2xl bg-[#201d18]`}
      data-testid="chessboard"
      aria-label="Chessboard"
    >
      <div className="grid grid-cols-8 grid-rows-8 w-full h-full">
        {displayRanks.map((rank, rIdx) =>
          displayFiles.map((file, fIdx) => {
            const sq = `${file}${rank}` as Square;
            const fileIndex = FILES.indexOf(file); // 0..7 (a..h)
            const rankIndex = Number(rank); // 1..8
            // Chessboard parity: a1 (0+1=1) and h8 (7+8=15) are dark; a8 (0+8=8) and h1 (7+1=8) are light
            const isLight = (fileIndex + rankIndex) % 2 === 0;
            const piece = chess.get(sq);
            const isSelected = selectedSq === sq;
            const isLast = lastMove && (lastMove.from === sq || lastMove.to === sq);
            const targetInfo = legalTargetsForSelected.get(sq);
            const isKingCheck = kingInCheckSq === sq;

            // Classic tournament sage-maple contrast
            let bgClass = isLight ? 'bg-[#E9DFC9]' : 'bg-[#6F8966]';
            if (isSelected) {
              bgClass = isLight ? 'bg-[#D7C37A]' : 'bg-[#949E48]';
            } else if (isLast) {
              bgClass = isLight ? 'bg-[#DFE09B]' : 'bg-[#8EA45A]';
            }

            const showRankLabel = fIdx === 0;
            const showFileLabel = rIdx === 7;
            const labelColor = isLight ? 'text-[#556B4E]' : 'text-[#E9DFC9]/85';

            return (
              <button
                key={sq}
                type="button"
                data-square={sq}
                data-square-color={isLight ? 'light' : 'dark'}
                aria-label={`Square ${sq}${piece ? ` ${piece.color === 'w' ? 'white' : 'black'} ${piece.type}` : ''}`}
                onClick={() => handleSquareClick(sq)}
                onDragOver={(e) => {
                  if (interactive) e.preventDefault();
                }}
                onDrop={(e) => {
                  if (!interactive) return;
                  e.preventDefault();
                  const from = e.dataTransfer.getData('text/plain') as Square;
                  if (from && from !== sq) {
                    tryMove(from, sq);
                  }
                }}
                className={`relative flex items-center justify-center w-full h-full min-w-0 min-h-0 aspect-square overflow-hidden p-0 border-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#C99A49] ${bgClass} ${
                  interactive ? 'cursor-pointer' : 'cursor-default'
                }`}
              >
                {isKingCheck && (
                  <span
                    className="absolute inset-0 pointer-events-none"
                    style={{
                      background:
                        'radial-gradient(circle, rgba(220,38,38,0.75) 0%, rgba(185,28,28,0.4) 55%, transparent 75%)',
                    }}
                  />
                )}

                {showRankLabel && (
                  <span
                    className={`absolute top-0.5 left-1 text-[10px] font-mono font-semibold leading-none pointer-events-none ${labelColor}`}
                  >
                    {rank}
                  </span>
                )}

                {showFileLabel && (
                  <span
                    className={`absolute bottom-0.5 right-1 text-[10px] font-mono font-semibold leading-none pointer-events-none ${labelColor}`}
                  >
                    {file}
                  </span>
                )}

                {piece && (
                  <div
                    draggable={interactive && piece.color === turn}
                    onDragStart={(e) => {
                      if (!interactive || piece.color !== turn) {
                        e.preventDefault();
                        return;
                      }
                      e.dataTransfer.setData('text/plain', sq);
                      setSelectedSq(sq);
                    }}
                    className="relative z-10 w-[84%] h-[84%] flex items-center justify-center"
                  >
                    <ChessPieceSvg type={piece.type} color={piece.color} />
                  </div>
                )}

                {targetInfo && !targetInfo.isCapture && (
                  <span
                    aria-hidden="true"
                    className="absolute z-20 w-[26%] h-[26%] rounded-full bg-[#161512]/28 pointer-events-none"
                  />
                )}

                {targetInfo && targetInfo.isCapture && (
                  <span
                    aria-hidden="true"
                    className="absolute z-20 inset-[6%] rounded-full border-[4px] border-[#161512]/32 pointer-events-none"
                  />
                )}
              </button>
            );
          })
        )}
      </div>

      {pendingPromotion && (
        <div
          className="absolute inset-0 z-30 flex items-center justify-center bg-black/55"
          role="dialog"
          aria-label="Choose promotion piece"
        >
          <div className="bg-[#211F1B] border border-[#efe9de]/20 rounded-lg p-4 shadow-2xl">
            <p className="text-xs font-medium text-[#efe9de]/80 mb-3 text-center">
              Promote pawn to
            </p>
            <div className="flex items-center gap-2">
              {(['q', 'r', 'b', 'n'] as const).map((promo) => (
                <button
                  key={promo}
                  type="button"
                  aria-label={`Promote to ${promo}`}
                  onClick={() => {
                    onMove(pendingPromotion.from, pendingPromotion.to, promo);
                    setPendingPromotion(null);
                  }}
                  className="w-14 h-14 p-2 rounded-md bg-[#2B2822] hover:bg-[#3A352C] border border-[#efe9de]/10 transition-colors cursor-pointer"
                >
                  <ChessPieceSvg type={promo} color={pendingPromotion.color} />
                </button>
              ))}
              <button
                type="button"
                onClick={() => setPendingPromotion(null)}
                className="ml-2 px-3 py-2 text-xs text-[#efe9de]/70 hover:text-[#efe9de] cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
