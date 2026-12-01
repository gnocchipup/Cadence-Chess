export interface ParsedPgnGame {
  headers: Record<string, string>;
  moves: string[];
}

/**
 * Fast, dependency-free multi-game PGN parser that cleanly strips comments {...},
 * semicolon comments, recursive variations (...), NAGs ($1), move numbers, and results.
 */
export function parseMultiGamePgn(rawPgn: string): ParsedPgnGame[] {
  const normalized = rawPgn.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const games: ParsedPgnGame[] = [];
  const lines = normalized.split('\n');

  let currentHeaders: Record<string, string> = {};
  let moveLines: string[] = [];
  let inMoveSection = false;

  const flushGame = () => {
    const moveText = moveLines.join(' ').trim();
    if (Object.keys(currentHeaders).length > 0 || moveText.length > 0) {
      const moves = tokenizeSanMoves(moveText);
      if (moves.length > 0) {
        games.push({ headers: currentHeaders, moves });
      }
    }
    currentHeaders = {};
    moveLines = [];
    inMoveSection = false;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (inMoveSection && moveLines.length > 0) {
        // Blank line after moves often separates games; wait for next header or flush at end
      }
      continue;
    }

    const headerMatch = line.match(/^\[([A-Za-z0-9_]+)\s+"(.*)"\]$/);
    if (headerMatch) {
      if (inMoveSection) {
        flushGame();
      }
      currentHeaders[headerMatch[1]] = headerMatch[2];
    } else {
      inMoveSection = true;
      moveLines.push(line);
    }
  }

  flushGame();
  return games;
}

export function tokenizeSanMoves(moveText: string): string[] {
  let cleaned = '';
  let braceDepth = 0;
  let parenDepth = 0;
  let inLineComment = false;

  for (let i = 0; i < moveText.length; i++) {
    const ch = moveText[i];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (braceDepth > 0) {
      if (ch === '}') braceDepth--;
      continue;
    }
    if (parenDepth > 0) {
      if (ch === '(') parenDepth++;
      else if (ch === ')') parenDepth--;
      continue;
    }
    if (ch === '{') {
      braceDepth++;
      cleaned += ' ';
      continue;
    }
    if (ch === '(') {
      parenDepth++;
      cleaned += ' ';
      continue;
    }
    if (ch === ';') {
      inLineComment = true;
      continue;
    }
    cleaned += ch;
  }

  const tokens = cleaned.split(/\s+/).filter(Boolean);
  const moves: string[] = [];
  for (const tok of tokens) {
    // Skip move numbers like 1., 12..., 1.e4 -> split out move if attached
    if (/^\d+\.+$/.test(tok)) continue;
    if (/^\$\d+$/.test(tok)) continue;
    if (tok === '1-0' || tok === '0-1' || tok === '1/2-1/2' || tok === '*') continue;

    const attached = tok.replace(/^\d+\.+/, '').replace(/[!?]+$/g, '');
    if (attached && attached !== '1-0' && attached !== '0-1' && attached !== '1/2-1/2' && attached !== '*') {
      moves.push(attached);
    }
  }
  return moves;
}

export function extractUniquePlayersFromPgn(games: ParsedPgnGame[]): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const g of games) {
    const w = g.headers.White?.trim();
    const b = g.headers.Black?.trim();
    if (w && w !== '?') counts.set(w, (counts.get(w) ?? 0) + 1);
    if (b && b !== '?') counts.set(b, (counts.get(b) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
}
