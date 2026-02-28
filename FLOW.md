# AI Auto File Sorter — Project Flow Documentation

## Architecture Overview

```
AutoFileSorter/
├── src/
│   ├── types.ts                      ← Shared TypeScript interfaces
│   ├── index.ts                      ← Entry point & orchestrator
│   ├── config/
│   │   ├── env.ts                    ← Environment config loader
│   │   └── folders.ts                ← Watch folder resolver
│   ├── services/
│   │   ├── fileAnalyzer.ts           ← File metadata extraction
│   │   ├── localRules.ts             ← Extension/filename rule engine
│   │   ├── aiDecisionEngine.ts       ← Gemini AI integration
│   │   ├── actionExecutor.ts         ← Safe file operations + undo + index
│   │   ├── notifier.ts              ← Windows toast notifications
│   │   └── fileIndex.ts              ← SQLite file index (sql.js WASM)
│   ├── server/
│   │   ├── api.ts                    ← Express REST API routes
│   │   ├── webServer.ts              ← Express app lifecycle
│   │   └── public/
│   │       └── index.html            ← Search dashboard UI
│   ├── watchers/
│   │   └── folderWatcher.ts          ← chokidar folder watcher
│   └── utils/
│       ├── constants.ts              ← Shared enums & paths
│       └── logger.ts                 ← File + console logger
├── logs/
│   ├── agent.log                     ← Runtime log output
│   ├── undo-history.json             ← Reversible action history
│   └── file-index.db                 ← SQLite file index
├── .env                              ← User configuration (git-ignored)
├── .env.example                      ← Config template
├── tsconfig.json                     ← TypeScript configuration
└── package.json
```

---

## Complete Pipeline Flow

```
                            ┌──────────────────┐
                            │   npm start       │
                            │   src/index.ts    │
                            └────────┬─────────┘
                                     │
                        ┌────────────▼────────────┐
                        │  1. Load config (env.ts) │
                        │  2. Validate API key     │
                        └────────────┬────────────┘
                                     │
                        ┌────────────▼────────────┐
                        │  3. Resolve watch folders│
                        │     (folders.ts)         │
                        └────────────┬────────────┘
                                     │
                        ┌────────────▼────────────┐
                        │  4. Init file index      │
                        │     (fileIndex.ts)        │
                        │     SQLite via sql.js     │
                        └────────────┬────────────┘
                                     │
                    ┌────────────────┼────────────────┐
                    │ SCAN_EXISTING? │                 │
                    ▼ YES            │ NO              │
         ┌──────────────────┐       │                 │
         │ 5a. Scan existing │       │                 │
         │ files (bulk mode) │       │                 │
         │ → local rules     │       │                 │
         │ → batch AI (10/   │       │                 │
         │   call)           │       │                 │
         │ → execute all     │       │                 │
         └────────┬─────────┘       │                 │
                  └────────────────┼─────────────────┘
                                   │
                        ┌──────────▼──────────┐
                        │  6. Start chokidar   │
                        │     (folderWatcher)  │
                        │     Watching...      │
                        └──────────┬──────────┘
                                   │
                        ┌──────────▼──────────┐
                        │  7. Start Express    │
                        │     web server       │
                        │     :3847 dashboard  │
                        └──────────┬──────────┘
                                   │
                          ╔════════▼════════╗
                          ║  New file!      ║
                          ╚════════╤════════╝
                                   │
                        ┌──────────▼──────────┐
                        │  8. Extract metadata │
                        │     (fileAnalyzer)   │
                        └──────────┬──────────┘
                                   │
                    ┌──────────────┼──────────────┐
                    │ LOCAL_RULES? │               │
                    ▼ YES          │ NO            │
         ┌──────────────────┐     │               │
         │ 9a. Check local  │     │               │
         │ rules first      │     │               │
         └──────┬───────────┘     │               │
            ┌───┴───┐            │               │
         matched  null           │               │
            │       │            │               │
            │    ┌──▼────────────▼──────────┐    │
            │    │ 9b. Send to Gemini AI    │    │
            │    │     (single mode)        │    │
            │    │     → decision           │    │
            │    └──────────┬───────────────┘    │
            └───────────────┤                     │
                            │                     │
                  ┌─────────▼─────────┐           │
                  │ confidence < 0.6? │           │
                  └───┬───────────┬───┘           │
                   YES│           │NO             │
                      ▼           ▼               │
                ┌──────────┐ ┌──────────┐         │
                │ Override │ │ Use AI   │         │
                │ → review │ │ decision │         │
                └────┬─────┘ └────┬─────┘         │
                     └──────┬─────┘               │
                            │                     │
                 ┌──────────▼──────────┐          │
                 │ 10. Execute action   │          │
                 │   (actionExecutor)   │          │
                 │   + write undo log   │          │
                 │   + index in SQLite  │          │
                 └──────────┬──────────┘          │
                            │                     │
                 ┌──────────▼──────────┐          │
                 │ 11. Send notification│          │
                 │     (notifier)       │          │
                 └──────────┬──────────┘          │
                            │                     │
                  ╔═════════▼═════════╗           │
                  ║  Done. Waiting... ║           │
                  ╚═══════════════════╝           │
```

---

## Module Documentation

### 1. `src/types.ts` — Shared Type Definitions

All TypeScript interfaces and type-safe const enums used across the application.

| Type | Purpose |
|---|---|
| `Action` | `'move' \| 'copy' \| 'review' \| 'quarantine' \| 'skip'` |
| `FileMetadata` | Output of `analyzeFile()` — name, ext, mime, size, dates, paths |
| `Decision` | AI or local rule output — action, destination, reason, confidence |
| `ExecutionResult` | Result of `execute()` — action, source, dest, error? |
| `UndoEntry` | Undo history record |
| `AppConfig` | Frozen config object (13 fields) |
| `IndexedFile` | SQLite row — file metadata + AI decision + paths |
| `SearchResult` | Search response with files array + count |
| `IndexStats` | Totals and breakdowns by category/extension |

---

### 2. `src/config/env.ts` — Environment Config Loader

Loads `.env` using `dotenv` and exports a frozen `AppConfig` object.

| Config Key | Env Variable | Default | Required |
|---|---|---|---|
| `geminiApiKey` | `GEMINI_API_KEY` | — | **Yes** |
| `geminiModel` | `GEMINI_MODEL` | `gemini-2.0-flash` | No |
| `watchFolders` | `WATCH_FOLDERS` | `[]` (falls to defaults) | No |
| `sortDestination` | `SORT_DESTINATION` | `%USERPROFILE%\SortedFiles` | No |
| `reviewFolder` | `REVIEW_FOLDER` | `...\SortedFiles\_Review` | No |
| `quarantineFolder` | `QUARANTINE_FOLDER` | `...\SortedFiles\_Quarantine` | No |
| `minFileAgeSeconds` | `MIN_FILE_AGE_SECONDS` | `5` | No |
| `logLevel` | `LOG_LEVEL` | `info` | No |
| `notificationsEnabled` | `NOTIFICATIONS_ENABLED` | `true` | No |
| `dryRun` | `DRY_RUN` | `false` | No |
| `scanExisting` | `SCAN_EXISTING` | `true` | No |
| `localRules` | `LOCAL_RULES` | `true` | No |
| `apiPort` | `API_PORT` | `3847` | No |

---

### 3. `src/config/folders.ts` — Watch Folder Resolver

- **Priority 1:** `WATCH_FOLDERS` from `.env`
- **Priority 2:** Windows defaults — Downloads, Desktop, Documents
- Validates each path, skips invalid ones, throws if zero remain

---

### 4. `src/watchers/folderWatcher.ts` — Folder Watcher

| Setting | Value | Purpose |
|---|---|---|
| `ignoreInitial` | `true` | Skip pre-existing files (handled by scan) |
| `awaitWriteFinish` | `5000ms` | Wait for file to stabilize |
| `depth` | `1` | Folder + one subfolder level |

---

### 5. `src/services/fileAnalyzer.ts` — File Metadata Extractor

Returns `FileMetadata` — never reads file contents (privacy-safe).

---

### 6. `src/services/localRules.ts` — Local Rule Engine

90+ extension rules, 6 filename patterns. Returns `Decision | null`.

---

### 7. `src/services/aiDecisionEngine.ts` — Gemini AI

Single mode (15s timeout) + batch mode (30s, 10 files/call). Retry on 429. Falls back to review on failure.

---

### 8. `src/services/actionExecutor.ts` — Safe File Executor

Move/copy/review/quarantine + collision handling + undo log + SQLite index.

---

### 9. `src/services/fileIndex.ts` — SQLite File Index

sql.js (WASM) database at `logs/file-index.db`. Search, filter, stats.

---

### 10. `src/services/notifier.ts` — Windows Notifications

Toast notifications via node-notifier. Fire-and-forget.

---

### 11. `src/server/` — Search API & Dashboard

- **api.ts:** REST endpoints (`/api/search`, `/api/stats`)
- **webServer.ts:** Express lifecycle
- **public/index.html:** Dark-themed search dashboard with live search, stats, filters

---

## Destination Folder Structure (Created Automatically)

```
SortedFiles/                    ← SORT_DESTINATION
├── Documents/
│   ├── Reports/
│   ├── Invoices/
│   └── Spreadsheets/
├── Images/
│   ├── Screenshots/
│   └── Photos/
├── Media/
│   ├── Music/
│   └── Videos/
├── Development/
│   └── Source/
├── Archives/
├── _Review/                    ← REVIEW_FOLDER (low confidence / AI unsure)
└── _Quarantine/                ← QUARANTINE_FOLDER (suspected duplicates)
```

> Subfolder names inside `SortedFiles/` are chosen dynamically by the AI based on file metadata.

---

## Scripts

| Command | Purpose |
|---|---|
| `npm start` | Run agent with ts-node |
| `npm run dev` | Run in watch mode |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm run lint` | Type check only (`tsc --noEmit`) |
