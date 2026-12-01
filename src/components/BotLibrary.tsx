import { useEffect, useRef, useState } from 'react';
import { Download, FolderOpen, Play, Trash2, Upload, Edit3, Save } from 'lucide-react';
import type { BookRecord, BotPersonality, UserProfile } from '../types/chess';
import { BINPROP_KEYS, BINPROP_LABELS } from '../engine/binprop';
import {
  chooseLocalSqliteAutoSaveFile,
  createBookRecordFromBytes,
  DEFAULT_BOT_RATING,
  exportSqliteBytes,
  getLocalSqliteSyncState,
  importSqliteBytes,
  isDirectoryPickerSupported,
  pickBinFolder,
  reconnectLocalSqliteAutoSave,
  saveBook,
  saveBot,
  saveSqliteToFolder,
  saveSqliteToLocalFileNow,
  setLocalSqliteAutoSaveEnabled,
  subscribeLocalSqliteSync,
  unlinkLocalSqliteFile,
  type FolderBinEntry,
  type LocalSqliteSyncState,
} from '../storage/botDatabase';

interface BotLibraryProps {
  bots: BotPersonality[];
  books: Omit<BookRecord, 'data'>[];
  activeBotId: string;
  userProfile: UserProfile;
  onUpdateUserProfile: (updates: Partial<UserProfile>) => Promise<void>;
  onSelectBotToPlay: (botId: string) => void;
  onEditBot: (bot: BotPersonality) => void;
  onDeleteBot: (botId: string) => void;
  onDatabaseReloaded: () => Promise<void>;
}

export function BotLibrary({
  bots,
  books,
  activeBotId,
  userProfile,
  onUpdateUserProfile,
  onSelectBotToPlay,
  onEditBot,
  onDeleteBot,
  onDatabaseReloaded,
}: BotLibraryProps) {
  const sqliteInputRef = useRef<HTMLInputElement | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [userNameDraft, setUserNameDraft] = useState<string>(userProfile.name);
  const [sqliteSync, setSqliteSync] = useState<LocalSqliteSyncState>(() =>
    getLocalSqliteSyncState()
  );
  const [linkedFolder, setLinkedFolder] = useState<{
    folderName: string;
    dirHandle: FileSystemDirectoryHandle;
    bins: FolderBinEntry[];
  } | null>(null);

  useEffect(() => subscribeLocalSqliteSync(setSqliteSync), []);

  useEffect(() => {
    setUserNameDraft(userProfile.name);
  }, [userProfile.name]);

  const handleExportSqlite = async () => {
    const bytes = await exportSqliteBytes();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: 'application/x-sqlite3' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'cadence-bots.sqlite';
    a.click();
    URL.revokeObjectURL(url);
    setStatusMessage('Exported SQLite personality database to cadence-bots.sqlite.');
  };

  const handleImportSqlite = async (file: File) => {
    try {
      const buf = await file.arrayBuffer();
      await importSqliteBytes(new Uint8Array(buf));
      await onDatabaseReloaded();
      setStatusMessage(`Loaded SQLite database from ${file.name}.`);
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? `SQLite import failed: ${err.message}` : 'SQLite import failed.'
      );
    }
  };

  const handleLinkFolder = async () => {
    try {
      const picked = await pickBinFolder();
      setLinkedFolder(picked);
      setStatusMessage(
        `Linked folder "${picked.folderName}" (${picked.bins.length} .bin book${picked.bins.length === 1 ? '' : 's'} found).`
      );
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setStatusMessage('Could not access selected folder.');
      }
    }
  };

  const handleImportFolderBin = async (entry: FolderBinEntry) => {
    const bytes = await entry.loadBytes();
    const record = createBookRecordFromBytes(entry.name, bytes, 'folder');
    await saveBook(record);
    await onDatabaseReloaded();
    setStatusMessage(`Imported "${entry.name}" (${entry.entryCount} entries) into SQLite books.`);
  };

  const handleSaveSqliteToLinkedFolder = async () => {
    if (!linkedFolder) return;
    await saveSqliteToFolder(linkedFolder.dirHandle, 'cadence-bots.sqlite');
    setStatusMessage(`Saved cadence-bots.sqlite into "${linkedFolder.folderName}".`);
  };

  const handleChooseAutoSaveFile = async () => {
    const res = await chooseLocalSqliteAutoSaveFile();
    if (res.linked && res.fileName) {
      setStatusMessage(
        `Auto-save linked to "${res.fileName}". Every bot save, edit, and rating update now writes directly to this file.`
      );
    } else if (res.fallbackDownloaded) {
      setStatusMessage(
        res.error || 'Downloaded cadence-bots.sqlite (browser does not permit silent local overwrite here).'
      );
    }
  };

  const handleSaveUserName = async () => {
    const trimmed = userNameDraft.trim() || 'Player';
    await onUpdateUserProfile({ name: trimmed });
    setStatusMessage(`Saved player username "${trimmed}" to SQLite.`);
  };

  return (
    <div className="max-w-6xl mx-auto space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[#efe9de]/10 pb-5">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#efe9de]">
            Bot Library &amp; SQLite Storage
          </h1>
          <p className="text-sm text-[#efe9de]/65 mt-1">
            Your profile, bot personalities, ratings, and Polyglot books are stored in browser SQLite (IndexedDB) and can auto-save to a chosen local .sqlite file.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            data-testid="library-link-autosave"
            onClick={handleChooseAutoSaveFile}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#2A2721] hover:bg-[#343028] border border-[#C99A49]/40 text-xs font-medium text-[#C99A49] whitespace-nowrap cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            {sqliteSync.linkedFileName ? 'Change Auto-Save .sqlite' : 'Auto-Save .sqlite File'}
          </button>

          <button
            type="button"
            onClick={handleExportSqlite}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#2A2721] hover:bg-[#343028] border border-[#efe9de]/15 text-xs font-medium text-[#efe9de] whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export .sqlite
          </button>

          <button
            type="button"
            onClick={() => sqliteInputRef.current?.click()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#2A2721] hover:bg-[#343028] border border-[#efe9de]/15 text-xs font-medium text-[#efe9de] whitespace-nowrap cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            Import .sqlite
          </button>
          <input
            ref={sqliteInputRef}
            type="file"
            accept=".sqlite,.db,.sqlite3"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleImportSqlite(file);
              e.target.value = '';
            }}
          />

          {isDirectoryPickerSupported() && (
            <button
              type="button"
              onClick={handleLinkFolder}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#C99A49] hover:bg-[#d7aa5c] text-xs font-semibold text-[#161512] whitespace-nowrap cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              Link .bin Folder
            </button>
          )}
        </div>
      </div>

      {statusMessage && (
        <div className="px-4 py-2.5 rounded-md bg-[#211F1B] border border-[#C99A49]/30 text-xs text-[#efe9de]">
          {statusMessage}
        </div>
      )}

      {sqliteSync.linkedFileName && (
        <div
          data-testid="library-autosave-strip"
          className="px-4 py-3 rounded-lg bg-[#211F1B] border border-[#efe9de]/10 flex flex-wrap items-center justify-between gap-3 text-xs"
        >
          <label className="inline-flex items-center gap-2.5 text-[#efe9de] cursor-pointer">
            <input
              type="checkbox"
              checked={sqliteSync.autoSaveEnabled}
              onChange={(e) => setLocalSqliteAutoSaveEnabled(e.target.checked)}
              className="accent-[#C99A49] cursor-pointer"
            />
            <span>
              Auto-save bots &amp; ratings to{' '}
              <span className="font-mono text-[#C99A49]">{sqliteSync.linkedFileName}</span>
            </span>
          </label>

          <div className="flex flex-wrap items-center gap-2.5">
            {sqliteSync.needsPermission ? (
              <button
                type="button"
                onClick={async () => {
                  const ok = await reconnectLocalSqliteAutoSave();
                  if (ok) setStatusMessage(`Reconnected auto-save to "${sqliteSync.linkedFileName}".`);
                }}
                className="px-3 py-1 rounded bg-[#C99A49] text-[#161512] font-semibold cursor-pointer"
              >
                Reconnect Permission
              </button>
            ) : (
              <button
                type="button"
                onClick={async () => {
                  const ok = await saveSqliteToLocalFileNow();
                  if (ok) setStatusMessage(`Saved current SQLite state to "${sqliteSync.linkedFileName}".`);
                }}
                className="px-3 py-1 rounded bg-[#2A2721] hover:bg-[#353129] border border-[#efe9de]/15 text-[#efe9de] cursor-pointer"
              >
                Save Now
              </button>
            )}
            <button
              type="button"
              onClick={async () => {
                await unlinkLocalSqliteFile();
                setStatusMessage('Unlinked local .sqlite auto-save file.');
              }}
              className="px-2 py-1 text-[#efe9de]/60 hover:text-[#efe9de] cursor-pointer"
            >
              Unlink
            </button>
          </div>
        </div>
      )}

      {/* Player Profile (SQLite) */}
      <section
        data-testid="library-user-profile"
        className="p-5 rounded-lg bg-[#1D1B17] border border-[#efe9de]/10 flex flex-col md:flex-row md:items-center justify-between gap-4"
      >
        <div className="space-y-1">
          <h2 className="text-sm font-semibold text-[#efe9de]">Your Player Profile</h2>
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#efe9de]/65">
            <span
              data-testid="library-user-rating"
              className="font-mono tabular-nums font-semibold text-[#C99A49]"
            >
              {Math.round(userProfile.rating)} Elo
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {userProfile.gamesPlayed} rated {userProfile.gamesPlayed === 1 ? 'game' : 'games'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {userProfile.wins}W-{userProfile.draws}D-{userProfile.losses}L
            </span>
          </div>
          <p className="text-[11px] text-[#efe9de]/50">
            Updates automatically after standard starting-position games against bots (PGN/FEN study exercises stay unrated).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <label htmlFor="library-user-name" className="sr-only">
            Your Username
          </label>
          <input
            id="library-user-name"
            type="text"
            value={userNameDraft}
            onChange={(e) => setUserNameDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSaveUserName();
            }}
            placeholder="Your username"
            className="px-3 py-1.5 rounded bg-[#161512] border border-[#efe9de]/15 text-xs text-[#efe9de] focus:outline-none focus:border-[#C99A49]"
          />
          <button
            type="button"
            data-testid="library-save-username"
            onClick={handleSaveUserName}
            className="px-3.5 py-1.5 rounded bg-[#C99A49] hover:bg-[#d7aa5c] text-xs font-semibold text-[#161512] cursor-pointer"
          >
            Save Name
          </button>
          {(userProfile.gamesPlayed > 0 || Math.round(userProfile.rating) !== DEFAULT_BOT_RATING) && (
            <button
              type="button"
              data-testid="library-reset-user-rating"
              onClick={async () => {
                await onUpdateUserProfile({
                  rating: DEFAULT_BOT_RATING,
                  gamesPlayed: 0,
                  wins: 0,
                  draws: 0,
                  losses: 0,
                });
                setStatusMessage(`Reset "${userProfile.name}" rating to 1500 Elo.`);
              }}
              className="px-3 py-1.5 rounded bg-[#2A2721] hover:bg-[#353129] text-xs text-[#efe9de]/75 cursor-pointer"
            >
              Reset 1500
            </button>
          )}
        </div>
      </section>

      {linkedFolder && (
        <div className="p-4 rounded-lg bg-[#211F1B] border border-[#efe9de]/10 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[#efe9de]">
                Linked Folder: {linkedFolder.folderName}
              </h2>
              <p className="text-xs text-[#efe9de]/60">
                {linkedFolder.bins.length} Polyglot .bin opening book(s) detected
              </p>
            </div>
            <button
              type="button"
              onClick={handleSaveSqliteToLinkedFolder}
              className="px-3.5 py-1.5 rounded-md bg-[#2E2A23] hover:bg-[#3A352C] border border-[#efe9de]/15 text-xs font-medium text-[#efe9de] cursor-pointer"
            >
              Write cadence-bots.sqlite to Folder
            </button>
          </div>

          {linkedFolder.bins.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {linkedFolder.bins.map((bin) => (
                <div
                  key={bin.name}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded bg-[#161512] border border-[#efe9de]/10"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[#efe9de] truncate">{bin.name}</p>
                    <p className="text-[11px] font-mono tabular-nums text-[#efe9de]/55">
                      {bin.entryCount.toLocaleString()} entries
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleImportFolderBin(bin)}
                    className="px-2.5 py-1 rounded bg-[#C99A49] text-[#161512] text-[11px] font-semibold shrink-0 cursor-pointer"
                  >
                    Load Book
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Bot Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {bots.map((bot) => {
          const isActive = bot.id === activeBotId;
          const topMotifs = [...BINPROP_KEYS]
            .sort((a, b) => Math.abs(bot.motifProfile[b]) - Math.abs(bot.motifProfile[a]))
            .slice(0, 4);

          return (
            <div
              key={bot.id}
              data-testid={`bot-card-${bot.id}`}
              className={`p-5 rounded-lg border transition-colors ${
                isActive
                  ? 'bg-[#23201B] border-[#C99A49]/50'
                  : 'bg-[#1D1B17] border-[#efe9de]/10'
              }`}
            >
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <h3 className="font-display text-lg font-semibold text-[#efe9de] truncate">
                    {bot.name}
                  </h3>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#efe9de]/55 mt-0.5">
                    <span className="font-mono tabular-nums font-semibold text-[#C99A49]">
                      {Math.round(bot.rating)} Elo
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {bot.gamesPlayed} {bot.gamesPlayed === 1 ? 'game' : 'games'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{bot.sourcePlayer ? `Model: ${bot.sourcePlayer}` : 'Custom Profile'}</span>
                    <span aria-hidden="true">·</span>
                    <span>{bot.bookName ? `Book: ${bot.bookName}` : 'No opening book'}</span>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onEditBot(bot)}
                    aria-label={`Edit ${bot.name}`}
                    className="p-2 rounded-md bg-[#2A2721] hover:bg-[#353129] text-[#efe9de]/80 hover:text-[#efe9de] cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                  {!bot.isSeed && (
                    <button
                      type="button"
                      onClick={() => onDeleteBot(bot.id)}
                      aria-label={`Delete ${bot.name}`}
                      className="p-2 rounded-md bg-[#2A2721] hover:bg-[#492424] text-[#efe9de]/70 hover:text-[#f8b4b4] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <p className="text-xs text-[#efe9de]/70 mt-3 leading-relaxed">
                {bot.description}
              </p>

              {/* Compact Motif Tendencies (clean unboxed rows) */}
              <div className="mt-4 pt-3 border-t border-[#efe9de]/8 grid grid-cols-2 gap-x-4 gap-y-1.5">
                {topMotifs.map((key) => {
                  const val = bot.motifProfile[key] ?? 0;
                  return (
                    <div key={key} className="flex items-center justify-between text-[11px]">
                      <span className="text-[#efe9de]/65 truncate pr-2">
                        {BINPROP_LABELS[key]}
                      </span>
                      <span
                        className={`font-mono tabular-nums font-medium ${
                          val >= 0 ? 'text-[#84B37E]' : 'text-[#D9786C]'
                        }`}
                      >
                        {val >= 0 ? '+' : ''}
                        {val.toFixed(2)}
                      </span>
                    </div>
                  );
                })}
              </div>

              <div className="mt-4 pt-3 border-t border-[#efe9de]/8 flex items-center justify-between gap-3">
                <div className="text-[11px] font-mono tabular-nums text-[#efe9de]/55">
                  Depth {bot.sliders.sfDepth} · Filter {bot.sliders.candidateFilterPct}% · Bias {bot.sliders.sfBiasPct ?? 25}% · {bot.sliders.speedMultiplier.toFixed(2)}x
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {(bot.gamesPlayed > 0 || Math.round(bot.rating) !== DEFAULT_BOT_RATING) && (
                    <button
                      type="button"
                      onClick={async () => {
                        await saveBot({
                          ...bot,
                          rating: DEFAULT_BOT_RATING,
                          gamesPlayed: 0,
                          updatedAt: new Date().toISOString(),
                        });
                        await onDatabaseReloaded();
                      }}
                      className="px-2.5 py-1.5 rounded-md bg-[#2A2721] hover:bg-[#353129] text-[11px] text-[#efe9de]/75 cursor-pointer"
                    >
                      Reset 1500
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onSelectBotToPlay(bot.id)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#C99A49] hover:bg-[#d7aa5c] text-xs font-semibold text-[#161512] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Play className="w-3 h-3 fill-current" />
                    {isActive ? 'Play Match' : 'Select & Play'}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Saved Polyglot Books Summary */}
      <div className="pt-4 border-t border-[#efe9de]/10">
        <h2 className="text-sm font-semibold text-[#efe9de] mb-3">
          Stored Polyglot Opening Books ({books.length})
        </h2>
        {books.length === 0 ? (
          <p className="text-xs text-[#efe9de]/50">
            No Polyglot .bin books stored yet. Upload a .bin file or generate one from PGN games in the Bot Builder.
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {books.map((book) => (
              <div
                key={book.id}
                className="px-3.5 py-2.5 rounded-md bg-[#1D1B17] border border-[#efe9de]/10 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <p className="text-xs font-medium text-[#efe9de] truncate">{book.name}</p>
                  <p className="text-[11px] font-mono tabular-nums text-[#efe9de]/55">
                    {book.entryCount.toLocaleString()} entries · {book.source}
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
