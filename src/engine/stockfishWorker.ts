export interface StockfishPositionEvalResult {
  whiteCp: number;
  whiteMate: number | null;
  bestUci: string | null;
  depth: number;
}

/**
 * Browser Web Worker interface for Stockfish 19 WASM Lite (single-threaded).
 * `getRankedCandidates` strips all centipawn / mate evaluation numbers before returning
 * ranked candidate moves so live human-like bots remain strictly evaluation-blind.
 * `analyzePositionEval` is dedicated exclusively to post-game review after a match ends.
 *
 * All UCI commands are serialized behind a strict `stop` -> `bestmove` + `isready` -> `readyok`
 * barrier so stale `info` or `bestmove` lines from an aborted search can never bleed into a
 * subsequent `analyzePositionEval` or `getRankedCandidates` call.
 */
export class Stockfish19LiteEngine {
  private worker: Worker | null = null;
  private readyPromise: Promise<void> | null = null;
  private commandQueue: Promise<void> = Promise.resolve();
  private inFlightSearchDone: (() => void) | null = null;
  private readyWaiters: (() => void)[] = [];
  private searchTimerId: ReturnType<typeof setTimeout> | null = null;

  private activeRequest: {
    resolve: (ucis: string[]) => void;
    reject: (err: Error) => void;
    pvMap: Map<number, string>;
  } | null = null;

  private activeEvalRequest: {
    resolve: (res: StockfishPositionEvalResult) => void;
    reject: (err: Error) => void;
    isBlackTurn: boolean;
    whiteCp: number;
    whiteMate: number | null;
    bestUci: string | null;
    depth: number;
    hasExactScore: boolean;
  } | null = null;

  private clearSearchTimer(): void {
    if (this.searchTimerId !== null) {
      clearTimeout(this.searchTimerId);
      this.searchTimerId = null;
    }
  }

  private ensureWorker(): Promise<void> {
    if (this.readyPromise) return this.readyPromise;

    this.readyPromise = new Promise<void>((resolve, reject) => {
      try {
        // Resolved against the deployed base URL so the engine also loads from a
        // GitHub Pages project site (e.g. /cadence-chess/) instead of only from "/".
        const worker = new Worker(
          `${import.meta.env.BASE_URL}engines/stockfish-19-lite-single.js`
        );
        this.worker = worker;

        let uciOk = false;

        const handleLine = (line: string) => {
          if (line === 'uciok') {
            uciOk = true;
            worker.postMessage('isready');
            return;
          }
          if (line === 'readyok') {
            if (uciOk) {
              resolve();
            }
            const waiters = this.readyWaiters.splice(0, this.readyWaiters.length);
            for (const w of waiters) w();
            return;
          }

          if (this.activeEvalRequest) {
            const er = this.activeEvalRequest;
            if (
              line.startsWith('info ') &&
              (line.includes(' score cp ') || line.includes(' score mate '))
            ) {
              const mpvMatch = line.match(/\bmultipv (\d+)\b/);
              if (!mpvMatch || Number(mpvMatch[1]) === 1) {
                const isBound = /\b(upperbound|lowerbound)\b/.test(line);
                if (!isBound || !er.hasExactScore) {
                  const depthMatch = line.match(/\bdepth (\d+)\b/);
                  const cpMatch = line.match(/\bscore cp (-?\d+)\b/);
                  const mateMatch = line.match(/\bscore mate (-?\d+)\b/);
                  const pvMatch = line.match(/\bpv ([a-h][1-8][a-h][1-8][qrbn]?)\b/);

                  if (depthMatch) er.depth = Number(depthMatch[1]);
                  if (mateMatch) {
                    const rawMate = Number(mateMatch[1]);
                    er.whiteMate = er.isBlackTurn ? -rawMate : rawMate;
                    er.whiteCp = er.whiteMate > 0 ? 10000 : -10000;
                    if (!isBound) er.hasExactScore = true;
                  } else if (cpMatch) {
                    const rawCp = Number(cpMatch[1]);
                    er.whiteMate = null;
                    er.whiteCp = er.isBlackTurn ? -rawCp : rawCp;
                    if (!isBound) er.hasExactScore = true;
                  }
                  if (pvMatch) er.bestUci = pvMatch[1];
                }
              }
            } else if (line.startsWith('bestmove ')) {
              this.clearSearchTimer();
              const bestMatch = line.match(/^bestmove ([a-h][1-8][a-h][1-8][qrbn]?)/);
              if (bestMatch && bestMatch[1] && !er.bestUci) {
                er.bestUci = bestMatch[1];
              }
              this.activeEvalRequest = null;
              const done = this.inFlightSearchDone;
              this.inFlightSearchDone = null;
              done?.();
              er.resolve({
                whiteCp: er.whiteCp,
                whiteMate: er.whiteMate,
                bestUci: er.bestUci,
                depth: er.depth,
              });
            }
            return;
          }

          if (this.activeRequest) {
            // Parse MultiPV candidate moves ONLY (intentionally discarding cp/mate evals!)
            if (line.startsWith('info ') && line.includes(' pv ')) {
              const mpvMatch = line.match(/\bmultipv (\d+)\b/);
              const pvMatch = line.match(/\bpv ([a-h][1-8][a-h][1-8][qrbn]?)\b/);
              if (pvMatch) {
                const idx = mpvMatch ? Number(mpvMatch[1]) : 1;
                this.activeRequest.pvMap.set(idx, pvMatch[1]);
              }
            } else if (line.startsWith('bestmove ')) {
              this.clearSearchTimer();
              const bestMatch = line.match(/^bestmove ([a-h][1-8][a-h][1-8][qrbn]?)/);
              const pvEntries = [...this.activeRequest.pvMap.entries()]
                .sort((a, b) => a[0] - b[0])
                .map(([, uci]) => uci);

              if (bestMatch && bestMatch[1] && !pvEntries.includes(bestMatch[1])) {
                pvEntries.unshift(bestMatch[1]);
              }

              const req = this.activeRequest;
              this.activeRequest = null;
              const done = this.inFlightSearchDone;
              this.inFlightSearchDone = null;
              done?.();
              req.resolve(pvEntries);
            }
            return;
          }

          // Drain stray bestmove from a cancelled/stopped search cleanly
          if (line.startsWith('bestmove ')) {
            this.clearSearchTimer();
            const done = this.inFlightSearchDone;
            this.inFlightSearchDone = null;
            done?.();
          }
        };

        worker.onmessage = (event: MessageEvent) => {
          const data = String(event.data ?? '');
          for (const raw of data.split(/\r?\n/)) {
            const line = raw.trim();
            if (line) handleLine(line);
          }
        };

        worker.onerror = (err) => {
          this.clearSearchTimer();
          const error = new Error(err.message || 'Stockfish 19 WASM Lite worker error');
          if (this.activeRequest) {
            const req = this.activeRequest;
            this.activeRequest = null;
            req.reject(error);
          }
          if (this.activeEvalRequest) {
            const er = this.activeEvalRequest;
            this.activeEvalRequest = null;
            er.reject(error);
          }
          const done = this.inFlightSearchDone;
          this.inFlightSearchDone = null;
          done?.();
          const waiters = this.readyWaiters.splice(0, this.readyWaiters.length);
          for (const w of waiters) w();
          reject(error);
        };

        worker.postMessage('uci');
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

    return this.readyPromise;
  }

  private waitForReadyBarrier(worker: Worker): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      this.readyWaiters.push(finish);
      worker.postMessage('isready');
      setTimeout(finish, 1500);
    });
  }

  private abortCurrentSearchSync(): Promise<void> {
    const worker = this.worker;
    if (!worker) return Promise.resolve();

    this.clearSearchTimer();

    const waitBestmove = this.inFlightSearchDone
      ? new Promise<void>((resolve) => {
          const prev = this.inFlightSearchDone;
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            resolve();
          };
          this.inFlightSearchDone = () => {
            prev?.();
            finish();
          };
          setTimeout(finish, 1500);
        })
      : Promise.resolve();

    if (this.activeRequest) {
      const req = this.activeRequest;
      this.activeRequest = null;
      worker.postMessage('stop');
      req.resolve([]);
    } else if (this.activeEvalRequest) {
      const er = this.activeEvalRequest;
      this.activeEvalRequest = null;
      worker.postMessage('stop');
      er.resolve({
        whiteCp: er.whiteCp,
        whiteMate: er.whiteMate,
        bestUci: er.bestUci,
        depth: er.depth,
      });
    }

    return waitBestmove.then(() => this.waitForReadyBarrier(worker));
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.commandQueue.then(task, task);
    this.commandQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  async init(): Promise<void> {
    return this.ensureWorker();
  }

  /**
   * Queries Stockfish 19 WASM Lite at `depth` with MultiPV = `multiPv` and returns
   * ONLY the ranked UCI candidate moves (best -> worst), without exposing centipawn evals.
   * Optional `maxTimeMs` caps wall-clock search time by sending `stop` gracefully.
   */
  getRankedCandidates(
    fen: string,
    depth: number,
    multiPv: number,
    maxTimeMs?: number
  ): Promise<string[]> {
    // Interrupt any currently active search immediately so callers never wait behind stale work
    if (this.activeRequest || this.activeEvalRequest) {
      this.worker?.postMessage('stop');
    }

    return this.enqueue(async () => {
      await this.ensureWorker();
      const worker = this.worker;
      if (!worker) throw new Error('Stockfish worker unavailable');

      await this.abortCurrentSearchSync();

      const clampedDepth = Math.max(1, Math.min(18, Math.round(depth)));
      const clampedPv = Math.max(1, Math.min(48, Math.round(multiPv)));

      return new Promise<string[]>((resolve, reject) => {
        let settled = false;
        this.inFlightSearchDone = () => {
          settled = true;
        };
        this.activeRequest = {
          resolve,
          reject,
          pvMap: new Map<number, string>(),
        };

        if (maxTimeMs && maxTimeMs > 0) {
          this.searchTimerId = setTimeout(() => {
            if (!settled && this.worker && this.activeRequest) {
              this.worker.postMessage('stop');
            }
          }, Math.max(120, Math.round(maxTimeMs)));
        }

        worker.postMessage(`setoption name MultiPV value ${clampedPv}`);
        worker.postMessage(`position fen ${fen}`);
        worker.postMessage(`go depth ${clampedDepth}`);
      });
    });
  }

  /**
   * Post-game evaluation query at specified depth (default 20).
   * Returns White-normalized centipawn/mate evaluation and best move UCI.
   */
  analyzePositionEval(
    fen: string,
    depth = 20
  ): Promise<StockfishPositionEvalResult> {
    if (this.activeRequest || this.activeEvalRequest) {
      this.worker?.postMessage('stop');
    }

    return this.enqueue(async () => {
      await this.ensureWorker();
      const worker = this.worker;
      if (!worker) throw new Error('Stockfish worker unavailable');

      await this.abortCurrentSearchSync();

      const clampedDepth = Math.max(1, Math.min(22, Math.round(depth)));
      const isBlackTurn = fen.trim().split(/\s+/)[1] === 'b';

      return new Promise<StockfishPositionEvalResult>((resolve, reject) => {
        this.inFlightSearchDone = () => {};
        this.activeEvalRequest = {
          resolve,
          reject,
          isBlackTurn,
          whiteCp: 0,
          whiteMate: null,
          bestUci: null,
          depth: 0,
          hasExactScore: false,
        };

        worker.postMessage('setoption name MultiPV value 1');
        worker.postMessage(`position fen ${fen}`);
        worker.postMessage(`go depth ${clampedDepth}`);
      });
    });
  }

  stop(): void {
    this.clearSearchTimer();
    if (this.worker && (this.activeRequest || this.activeEvalRequest || this.inFlightSearchDone)) {
      this.worker.postMessage('stop');
    }
  }

  terminate(): void {
    this.clearSearchTimer();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
      this.readyPromise = null;
      this.activeRequest = null;
      this.activeEvalRequest = null;
      this.inFlightSearchDone = null;
      this.readyWaiters = [];
    }
  }
}
