import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import type {
  BookRecord,
  BotPersonality,
  BotSliders,
  MotifProfile,
  UserProfile,
} from '../types/chess';
import { createNeutralMotifProfile } from '../engine/binprop';
import { parsePolyglotEntryCount } from '../engine/polyglot';

const IDB_NAME = 'cadence-chess-storage';
const IDB_STORE = 'sqlite-files';
const IDB_KEY = 'bots-db-v1';
const IDB_LINKED_HANDLE_KEY = 'linked-sqlite-handle-v1';

interface HandleWithPermissions extends FileSystemFileHandle {
  queryPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
}

interface StoredLinkedHandleRecord {
  handle: HandleWithPermissions;
  autoSaveEnabled: boolean;
}

export interface LocalSqliteSyncState {
  supported: boolean;
  linkedFileName: string | null;
  autoSaveEnabled: boolean;
  needsPermission: boolean;
  lastSavedAt: string | null;
  lastError: string | null;
}

let sqlModulePromise: Promise<SqlJsStatic> | null = null;
let dbInstance: Database | null = null;
let initPromise: Promise<Database> | null = null;

let linkedSqliteHandle: HandleWithPermissions | null = null;
let autoSaveWriteChain: Promise<void> = Promise.resolve();
const syncListeners = new Set<(state: LocalSqliteSyncState) => void>();

export function isSaveFilePickerSupported(): boolean {
  return typeof window !== 'undefined' && 'showSaveFilePicker' in window;
}

let localSyncState: LocalSqliteSyncState = {
  supported: isSaveFilePickerSupported(),
  linkedFileName: null,
  autoSaveEnabled: false,
  needsPermission: false,
  lastSavedAt: null,
  lastError: null,
};

function updateLocalSyncState(patch: Partial<LocalSqliteSyncState>): void {
  localSyncState = {
    ...localSyncState,
    supported: isSaveFilePickerSupported(),
    ...patch,
  };
  for (const listener of syncListeners) {
    listener(localSyncState);
  }
}

export function getLocalSqliteSyncState(): LocalSqliteSyncState {
  return localSyncState;
}

export function subscribeLocalSqliteSync(
  listener: (state: LocalSqliteSyncState) => void
): () => void {
  syncListeners.add(listener);
  listener(localSyncState);
  return () => {
    syncListeners.delete(listener);
  };
}

function getSqlModule(): Promise<SqlJsStatic> {
  if (!sqlModulePromise) {
    sqlModulePromise = initSqlJs({
      // Base-aware so the WASM binary resolves on subpath deployments (GitHub Pages).
      locateFile: () => `${import.meta.env.BASE_URL}wasm/sql-wasm.wasm`,
    });
  }
  return sqlModulePromise;
}

function openIndexedDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadBytesFromIdb(): Promise<Uint8Array | null> {
  try {
    const idb = await openIndexedDb();
    return await new Promise((resolve, reject) => {
      const tx = idb.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(IDB_KEY);
      req.onsuccess = () => {
        const res = req.result;
        resolve(res instanceof Uint8Array ? res : null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function saveBytesToIdb(bytes: Uint8Array): Promise<void> {
  try {
    const idb = await openIndexedDb();
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.put(bytes, IDB_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // Ignore IDB failure in restricted contexts
  }
}

async function saveLinkedHandleToIdb(record: StoredLinkedHandleRecord | null): Promise<void> {
  try {
    const idb = await openIndexedDb();
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = record
        ? store.put(record, IDB_LINKED_HANDLE_KEY)
        : store.delete(IDB_LINKED_HANDLE_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // Ignore structured-clone or IDB errors in restricted contexts
  }
}

async function loadLinkedHandleFromIdb(): Promise<StoredLinkedHandleRecord | null> {
  try {
    const idb = await openIndexedDb();
    return await new Promise((resolve, reject) => {
      const tx = idb.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(IDB_LINKED_HANDLE_KEY);
      req.onsuccess = () => {
        const res = req.result as StoredLinkedHandleRecord | undefined;
        resolve(res && res.handle ? res : null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function writeBytesToLinkedFile(
  handle: HandleWithPermissions,
  bytes: Uint8Array
): Promise<boolean> {
  try {
    if (handle.queryPermission) {
      const perm = await handle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        updateLocalSyncState({ needsPermission: true });
        return false;
      }
    }
    const writable = await handle.createWritable();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    await writable.write(copy.buffer);
    await writable.close();
    updateLocalSyncState({
      needsPermission: false,
      lastSavedAt: new Date().toISOString(),
      lastError: null,
    });
    return true;
  } catch (err) {
    updateLocalSyncState({
      lastError: err instanceof Error ? err.message : 'Auto-save to local .sqlite failed.',
    });
    return false;
  }
}

function scheduleLinkedFileWrite(bytes: Uint8Array): void {
  const handle = linkedSqliteHandle;
  if (!handle || !localSyncState.autoSaveEnabled) return;
  autoSaveWriteChain = autoSaveWriteChain.then(async () => {
    if (!linkedSqliteHandle || !localSyncState.autoSaveEnabled) return;
    await writeBytesToLinkedFile(linkedSqliteHandle, bytes);
  });
}

function makeProfile(overrides: Partial<MotifProfile>): MotifProfile {
  return { ...createNeutralMotifProfile(), ...overrides };
}

export const DEFAULT_BOT_RATING = 1500;

export const DEFAULT_USER_PROFILE: UserProfile = {
  name: 'Player',
  rating: DEFAULT_BOT_RATING,
  gamesPlayed: 0,
  wins: 0,
  draws: 0,
  losses: 0,
  updatedAt: '2026-01-10T09:00:00Z',
};

export const DEFAULT_BOT_SLIDERS: BotSliders = {
  speedMultiplier: 1.0,
  sfDepth: 9,
  candidateFilterPct: 65,
  randomnessPct: 20,
  materialFilterPly: 3,
  materialTolerancePawns: -2,
  materialExemptTopN: 2,
  sfBiasPct: 25,
};

export const SEED_BOTS: BotPersonality[] = [
  {
    id: 'seed-club-tactician',
    name: 'Mikhail (Club Tactician)',
    description: 'Seeks checks, king-zone pressure, and speculative sacrifices with brisk human rhythm.',
    sourcePlayer: 'Mikhail_T',
    positionsStudied: 160,
    sliders: {
      speedMultiplier: 0.85,
      sfDepth: 8,
      candidateFilterPct: 68,
      randomnessPct: 24,
      materialFilterPly: 3,
      materialTolerancePawns: -2,
      materialExemptTopN: 3,
      sfBiasPct: 25,
    },
    motifProfile: makeProfile({
      isCheck: 0.82,
      isKingZoneAttack: 0.78,
      isSacrificeOrHanging: 0.45,
      isForwardMove: 0.56,
      isFlankPawnPush: 0.42,
      isQueenMove: 0.35,
      isTradeEqual: -0.35,
      isRetreat: -0.45,
    }),
    bookId: null,
    bookName: null,
    rating: DEFAULT_BOT_RATING,
    gamesPlayed: 0,
    createdAt: '2026-01-10T09:00:00Z',
    updatedAt: '2026-01-10T09:00:00Z',
    isSeed: true,
  },
  {
    id: 'seed-positional-anchor',
    name: 'Elena (Positional Steward)',
    description: 'Deliberate thinker who favors central pawn control, open files, and piece coordination.',
    sourcePlayer: 'Positional_Master',
    positionsStudied: 220,
    sliders: {
      speedMultiplier: 1.35,
      sfDepth: 11,
      candidateFilterPct: 84,
      randomnessPct: 12,
      materialFilterPly: 4,
      materialTolerancePawns: -1,
      materialExemptTopN: 2,
      sfBiasPct: 40,
    },
    motifProfile: makeProfile({
      isCentralPawnPush: 0.74,
      isPieceDevelopment: 0.68,
      isCastling: 0.72,
      isRookOpenFile: 0.65,
      isDefendsAttackedPiece: 0.58,
      isPassedPawnPush: 0.6,
      isSacrificeOrHanging: -0.78,
      isFlankPawnPush: -0.28,
    }),
    bookId: null,
    bookName: null,
    rating: DEFAULT_BOT_RATING,
    gamesPlayed: 0,
    createdAt: '2026-01-10T09:00:00Z',
    updatedAt: '2026-01-10T09:00:00Z',
    isSeed: true,
  },
  {
    id: 'seed-coffeehouse-blitz',
    name: 'Sam (Coffeehouse Sprinter)',
    description: 'Fast-moving amateur who leaves candidate blunders on the table and loves wild wing pushes.',
    sourcePlayer: 'Coffeehouse_Sam',
    positionsStudied: 90,
    sliders: {
      speedMultiplier: 0.55,
      sfDepth: 5,
      candidateFilterPct: 22,
      randomnessPct: 48,
      materialFilterPly: 2,
      materialTolerancePawns: -3,
      materialExemptTopN: 2,
      sfBiasPct: 10,
    },
    motifProfile: makeProfile({
      isFlankPawnPush: 0.68,
      isCapture: 0.54,
      isQueenMove: 0.52,
      isKingMove: 0.28,
      isForwardMove: 0.44,
      isDefendsAttackedPiece: -0.25,
    }),
    bookId: null,
    bookName: null,
    rating: DEFAULT_BOT_RATING,
    gamesPlayed: 0,
    createdAt: '2026-01-10T09:00:00Z',
    updatedAt: '2026-01-10T09:00:00Z',
    isSeed: true,
  },
  {
    id: 'seed-endgame-grinder',
    name: 'Arthur (Classical Grinder)',
    description: 'Patient classical tournament player who trades evenly and pushes passed pawns.',
    sourcePlayer: 'Classical_Arthur',
    positionsStudied: 250,
    sliders: {
      speedMultiplier: 1.55,
      sfDepth: 13,
      candidateFilterPct: 92,
      randomnessPct: 8,
      materialFilterPly: 4,
      materialTolerancePawns: -0.5,
      materialExemptTopN: 2,
      sfBiasPct: 45,
    },
    motifProfile: makeProfile({
      isTradeEqual: 0.66,
      isPassedPawnPush: 0.84,
      isRookOpenFile: 0.72,
      isDefendsAttackedPiece: 0.62,
      isRecapture: 0.58,
      isSacrificeOrHanging: -0.82,
    }),
    bookId: null,
    bookName: null,
    rating: DEFAULT_BOT_RATING,
    gamesPlayed: 0,
    createdAt: '2026-01-10T09:00:00Z',
    updatedAt: '2026-01-10T09:00:00Z',
    isSeed: true,
  },
];

function ensureSchema(db: Database): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS books (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      data BLOB NOT NULL,
      entry_count INTEGER NOT NULL,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bots (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      source_player TEXT,
      positions_studied INTEGER NOT NULL DEFAULT 0,
      sliders_json TEXT NOT NULL,
      motif_profile_json TEXT NOT NULL,
      book_id TEXT,
      book_name TEXT,
      rating REAL NOT NULL DEFAULT 1500,
      games_played INTEGER NOT NULL DEFAULT 0,
      is_seed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_profile (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      rating REAL NOT NULL DEFAULT 1500,
      games_played INTEGER NOT NULL DEFAULT 0,
      wins INTEGER NOT NULL DEFAULT 0,
      draws INTEGER NOT NULL DEFAULT 0,
      losses INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
  `);

  // Safe migration for existing SQLite files created before ratings were added
  const info = db.exec('PRAGMA table_info(bots)');
  const existingCols = new Set(
    (info[0]?.values ?? []).map((row) => String(row[1]))
  );
  if (!existingCols.has('rating')) {
    db.run('ALTER TABLE bots ADD COLUMN rating REAL NOT NULL DEFAULT 1500');
  }
  if (!existingCols.has('games_played')) {
    db.run('ALTER TABLE bots ADD COLUMN games_played INTEGER NOT NULL DEFAULT 0');
  }

  const userCountRes = db.exec("SELECT COUNT(*) FROM user_profile WHERE id = 'primary'");
  const userCount = Number(userCountRes[0]?.values?.[0]?.[0] ?? 0);
  if (userCount === 0) {
    db.run(
      `INSERT INTO user_profile (id, name, rating, games_played, wins, draws, losses, updated_at)
       VALUES ('primary', ?, ?, 0, 0, 0, 0, ?)`,
      [DEFAULT_USER_PROFILE.name, DEFAULT_USER_PROFILE.rating, new Date().toISOString()]
    );
  }
}

function seedIfEmpty(db: Database): void {
  const res = db.exec('SELECT COUNT(*) FROM bots');
  const count = res[0]?.values?.[0]?.[0];
  if (Number(count) > 0) return;

  const stmt = db.prepare(`
    INSERT INTO bots (
      id, name, description, source_player, positions_studied,
      sliders_json, motif_profile_json, book_id, book_name,
      rating, games_played, is_seed, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const bot of SEED_BOTS) {
    stmt.run([
      bot.id,
      bot.name,
      bot.description,
      bot.sourcePlayer ?? null,
      bot.positionsStudied,
      JSON.stringify(bot.sliders),
      JSON.stringify(bot.motifProfile),
      bot.bookId ?? null,
      bot.bookName ?? null,
      bot.rating ?? DEFAULT_BOT_RATING,
      bot.gamesPlayed ?? 0,
      bot.isSeed ? 1 : 0,
      bot.createdAt,
      bot.updatedAt,
    ]);
  }
  stmt.free();
}

export async function initBotDatabase(): Promise<Database> {
  if (dbInstance) return dbInstance;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const SQL = await getSqlModule();
    const [saved, storedHandle] = await Promise.all([
      loadBytesFromIdb(),
      loadLinkedHandleFromIdb(),
    ]);
    const db = saved ? new SQL.Database(saved) : new SQL.Database();
    ensureSchema(db);
    seedIfEmpty(db);
    dbInstance = db;

    if (storedHandle?.handle) {
      linkedSqliteHandle = storedHandle.handle;
      let needsPerm = false;
      try {
        if (storedHandle.handle.queryPermission) {
          const perm = await storedHandle.handle.queryPermission({ mode: 'readwrite' });
          needsPerm = perm !== 'granted';
        }
      } catch {
        needsPerm = true;
      }
      updateLocalSyncState({
        linkedFileName: storedHandle.handle.name,
        autoSaveEnabled: storedHandle.autoSaveEnabled,
        needsPermission: needsPerm,
        lastError: null,
      });
    }

    await persistDb(db);
    return db;
  })();

  return initPromise;
}

async function persistDb(db: Database): Promise<void> {
  const exported = db.export();
  await saveBytesToIdb(exported);
  scheduleLinkedFileWrite(exported);
}

export async function listBots(): Promise<BotPersonality[]> {
  const db = await initBotDatabase();
  const res = db.exec(`
    SELECT id, name, description, source_player, positions_studied,
           sliders_json, motif_profile_json, book_id, book_name,
           rating, games_played, is_seed, created_at, updated_at
    FROM bots
    ORDER BY is_seed ASC, rating DESC, updated_at DESC
  `);
  if (!res[0]) return [];

  return res[0].values.map((row) => ({
    id: String(row[0]),
    name: String(row[1]),
    description: String(row[2]),
    sourcePlayer: row[3] ? String(row[3]) : undefined,
    positionsStudied: Number(row[4]),
    sliders: { ...DEFAULT_BOT_SLIDERS, ...JSON.parse(String(row[5])) },
    motifProfile: { ...createNeutralMotifProfile(), ...JSON.parse(String(row[6])) },
    bookId: row[7] ? String(row[7]) : null,
    bookName: row[8] ? String(row[8]) : null,
    rating: row[9] !== null && row[9] !== undefined ? Number(row[9]) : DEFAULT_BOT_RATING,
    gamesPlayed: row[10] !== null && row[10] !== undefined ? Number(row[10]) : 0,
    isSeed: Number(row[11]) === 1,
    createdAt: String(row[12]),
    updatedAt: String(row[13]),
  }));
}

export async function saveBot(bot: BotPersonality): Promise<void> {
  const db = await initBotDatabase();
  db.run(
    `INSERT INTO bots (
      id, name, description, source_player, positions_studied,
      sliders_json, motif_profile_json, book_id, book_name,
      rating, games_played, is_seed, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      description = excluded.description,
      source_player = excluded.source_player,
      positions_studied = excluded.positions_studied,
      sliders_json = excluded.sliders_json,
      motif_profile_json = excluded.motif_profile_json,
      book_id = excluded.book_id,
      book_name = excluded.book_name,
      rating = excluded.rating,
      games_played = excluded.games_played,
      updated_at = excluded.updated_at`,
    [
      bot.id,
      bot.name,
      bot.description,
      bot.sourcePlayer ?? null,
      bot.positionsStudied,
      JSON.stringify(bot.sliders),
      JSON.stringify(bot.motifProfile),
      bot.bookId ?? null,
      bot.bookName ?? null,
      bot.rating ?? DEFAULT_BOT_RATING,
      bot.gamesPlayed ?? 0,
      bot.isSeed ? 1 : 0,
      bot.createdAt,
      bot.updatedAt,
    ]
  );
  await persistDb(db);
}

export async function updateBotRatings(
  updates: { id: string; rating: number; gamesPlayed: number }[]
): Promise<void> {
  if (updates.length === 0) return;
  const db = await initBotDatabase();
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `UPDATE bots SET rating = ?, games_played = ?, updated_at = ? WHERE id = ?`
  );
  for (const u of updates) {
    stmt.run([Math.round(u.rating * 10) / 10, u.gamesPlayed, now, u.id]);
  }
  stmt.free();
  await persistDb(db);
}

export async function deleteBot(id: string): Promise<void> {
  const db = await initBotDatabase();
  db.run('DELETE FROM bots WHERE id = ?', [id]);
  await persistDb(db);
}

export async function getUserProfile(): Promise<UserProfile> {
  const db = await initBotDatabase();
  const res = db.exec(
    "SELECT name, rating, games_played, wins, draws, losses, updated_at FROM user_profile WHERE id = 'primary'"
  );
  const row = res[0]?.values?.[0];
  if (!row) return { ...DEFAULT_USER_PROFILE };
  return {
    name: String(row[0] || 'Player'),
    rating: Number(row[1] ?? DEFAULT_BOT_RATING),
    gamesPlayed: Number(row[2] ?? 0),
    wins: Number(row[3] ?? 0),
    draws: Number(row[4] ?? 0),
    losses: Number(row[5] ?? 0),
    updatedAt: String(row[6] || new Date().toISOString()),
  };
}

export async function saveUserProfile(updates: Partial<UserProfile>): Promise<UserProfile> {
  const db = await initBotDatabase();
  const current = await getUserProfile();
  const nextName =
    updates.name !== undefined ? updates.name.trim() || 'Player' : current.name;
  const next: UserProfile = {
    name: nextName,
    rating:
      updates.rating !== undefined
        ? Math.round(updates.rating * 10) / 10
        : current.rating,
    gamesPlayed: updates.gamesPlayed ?? current.gamesPlayed,
    wins: updates.wins ?? current.wins,
    draws: updates.draws ?? current.draws,
    losses: updates.losses ?? current.losses,
    updatedAt: new Date().toISOString(),
  };

  db.run(
    `INSERT INTO user_profile (id, name, rating, games_played, wins, draws, losses, updated_at)
     VALUES ('primary', ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       rating = excluded.rating,
       games_played = excluded.games_played,
       wins = excluded.wins,
       draws = excluded.draws,
       losses = excluded.losses,
       updated_at = excluded.updated_at`,
    [
      next.name,
      next.rating,
      next.gamesPlayed,
      next.wins,
      next.draws,
      next.losses,
      next.updatedAt,
    ]
  );
  await persistDb(db);
  return next;
}

export async function saveBook(book: BookRecord): Promise<void> {
  const db = await initBotDatabase();
  db.run(
    `INSERT INTO books (id, name, data, entry_count, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       data = excluded.data,
       entry_count = excluded.entry_count,
       source = excluded.source`,
    [book.id, book.name, book.data, book.entryCount, book.source, book.createdAt]
  );
  await persistDb(db);
}

export async function listBooks(): Promise<Omit<BookRecord, 'data'>[]> {
  const db = await initBotDatabase();
  const res = db.exec(
    'SELECT id, name, entry_count, source, created_at FROM books ORDER BY created_at DESC'
  );
  if (!res[0]) return [];
  return res[0].values.map((row) => ({
    id: String(row[0]),
    name: String(row[1]),
    entryCount: Number(row[2]),
    source: String(row[3]) as BookRecord['source'],
    createdAt: String(row[4]),
  }));
}

export async function getBookBytes(bookId: string): Promise<Uint8Array | null> {
  const db = await initBotDatabase();
  const stmt = db.prepare('SELECT data FROM books WHERE id = ?');
  stmt.bind([bookId]);
  if (stmt.step()) {
    const val = stmt.get()[0];
    stmt.free();
    if (val instanceof Uint8Array) return val;
  } else {
    stmt.free();
  }
  return null;
}

export async function exportSqliteBytes(): Promise<Uint8Array> {
  const db = await initBotDatabase();
  return db.export();
}

export async function importSqliteBytes(bytes: Uint8Array): Promise<void> {
  const SQL = await getSqlModule();
  const nextDb = new SQL.Database(bytes);
  ensureSchema(nextDb);
  dbInstance = nextDb;
  await persistDb(nextDb);
}

export async function chooseLocalSqliteAutoSaveFile(): Promise<{
  linked: boolean;
  fileName: string | null;
  fallbackDownloaded: boolean;
  error?: string;
}> {
  const bytes = await exportSqliteBytes();

  if (!isSaveFilePickerSupported()) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: 'application/x-sqlite3' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'cadence-bots.sqlite';
    a.click();
    URL.revokeObjectURL(url);
    return {
      linked: false,
      fileName: null,
      fallbackDownloaded: true,
      error: 'Direct auto-save requires a Chromium browser with File System Access API; downloaded cadence-bots.sqlite instead.',
    };
  }

  try {
    const showSave = (
      window as unknown as {
        showSaveFilePicker: (opts?: {
          suggestedName?: string;
          types?: { description: string; accept: Record<string, string[]> }[];
        }) => Promise<HandleWithPermissions>;
      }
    ).showSaveFilePicker;

    const handle = await showSave({
      suggestedName: localSyncState.linkedFileName || 'cadence-bots.sqlite',
      types: [
        {
          description: 'SQLite Database',
          accept: { 'application/x-sqlite3': ['.sqlite', '.db', '.sqlite3'] },
        },
      ],
    });

    linkedSqliteHandle = handle;
    await saveLinkedHandleToIdb({ handle, autoSaveEnabled: true });
    updateLocalSyncState({
      linkedFileName: handle.name,
      autoSaveEnabled: true,
      needsPermission: false,
      lastError: null,
    });
    const wrote = await writeBytesToLinkedFile(handle, bytes);
    return { linked: wrote, fileName: handle.name, fallbackDownloaded: false };
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      return { linked: false, fileName: null, fallbackDownloaded: false };
    }
    // Cross-origin iframe / SecurityError fallback -> download copy
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: 'application/x-sqlite3' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'cadence-bots.sqlite';
    a.click();
    URL.revokeObjectURL(url);
    return {
      linked: false,
      fileName: null,
      fallbackDownloaded: true,
      error:
        'Browser prevented silent file handle linking in this frame; downloaded cadence-bots.sqlite instead.',
    };
  }
}

export async function reconnectLocalSqliteAutoSave(): Promise<boolean> {
  if (!linkedSqliteHandle) return false;
  try {
    if (linkedSqliteHandle.requestPermission) {
      const perm = await linkedSqliteHandle.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        updateLocalSyncState({ needsPermission: true });
        return false;
      }
    }
    await saveLinkedHandleToIdb({ handle: linkedSqliteHandle, autoSaveEnabled: true });
    updateLocalSyncState({ autoSaveEnabled: true, needsPermission: false, lastError: null });
    const bytes = await exportSqliteBytes();
    return await writeBytesToLinkedFile(linkedSqliteHandle, bytes);
  } catch (err) {
    updateLocalSyncState({
      lastError: err instanceof Error ? err.message : 'Could not reconnect local .sqlite file.',
    });
    return false;
  }
}

export async function setLocalSqliteAutoSaveEnabled(enabled: boolean): Promise<void> {
  if (linkedSqliteHandle) {
    await saveLinkedHandleToIdb({ handle: linkedSqliteHandle, autoSaveEnabled: enabled });
  }
  updateLocalSyncState({ autoSaveEnabled: enabled });
  if (enabled && linkedSqliteHandle && !localSyncState.needsPermission) {
    const bytes = await exportSqliteBytes();
    await writeBytesToLinkedFile(linkedSqliteHandle, bytes);
  }
}

export async function saveSqliteToLocalFileNow(): Promise<boolean> {
  if (!linkedSqliteHandle) return false;
  const bytes = await exportSqliteBytes();
  return await writeBytesToLinkedFile(linkedSqliteHandle, bytes);
}

export async function unlinkLocalSqliteFile(): Promise<void> {
  linkedSqliteHandle = null;
  await saveLinkedHandleToIdb(null);
  updateLocalSyncState({
    linkedFileName: null,
    autoSaveEnabled: false,
    needsPermission: false,
    lastSavedAt: null,
    lastError: null,
  });
}

export interface FolderBinEntry {
  name: string;
  sizeBytes: number;
  entryCount: number;
  loadBytes: () => Promise<Uint8Array>;
}

/**
 * Uses the browser File System Access API (`showDirectoryPicker`) when available
 * to read `.bin` Polyglot opening books directly from a user-specified folder,
 * and optionally save `cadence-bots.sqlite` to that folder.
 */
export function isDirectoryPickerSupported(): boolean {
  return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
}

export async function pickBinFolder(): Promise<{
  folderName: string;
  dirHandle: FileSystemDirectoryHandle;
  bins: FolderBinEntry[];
}> {
  const picker = (
    window as unknown as {
      showDirectoryPicker: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
    }
  ).showDirectoryPicker;

  const dirHandle = await picker({ mode: 'readwrite' });
  const bins: FolderBinEntry[] = [];

  for await (const [name, handle] of (
    dirHandle as unknown as AsyncIterable<[string, FileSystemHandle]>
  )) {
    if (handle.kind === 'file' && name.toLowerCase().endsWith('.bin')) {
      const fileHandle = handle as FileSystemFileHandle;
      const file = await fileHandle.getFile();
      bins.push({
        name,
        sizeBytes: file.size,
        entryCount: Math.floor(file.size / 16),
        loadBytes: async () => {
          const f = await fileHandle.getFile();
          return new Uint8Array(await f.arrayBuffer());
        },
      });
    }
  }

  bins.sort((a, b) => a.name.localeCompare(b.name));
  return { folderName: dirHandle.name, dirHandle, bins };
}

export async function saveSqliteToFolder(
  dirHandle: FileSystemDirectoryHandle,
  filename = 'cadence-bots.sqlite'
): Promise<void> {
  const bytes = await exportSqliteBytes();
  const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  await writable.write(copy.buffer);
  await writable.close();
}

export function createBookRecordFromBytes(
  name: string,
  bytes: Uint8Array,
  source: BookRecord['source']
): BookRecord {
  return {
    id: `book-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    data: bytes,
    entryCount: parsePolyglotEntryCount(bytes),
    source,
    createdAt: new Date().toISOString(),
  };
}
