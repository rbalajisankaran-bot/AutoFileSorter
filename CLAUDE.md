# CLAUDE.md — Agent Context for AI Auto File Sorter

This file gives any AI agent (or developer) full context to understand, modify, and extend this project.

## What This Project Does

A Windows background Node.js agent that monitors user folders and automatically organizes files. It uses a **hybrid approach**: local rules for obvious file types (instant, zero API calls) and Google Gemini as an AI reasoning engine for ambiguous files. Files are never deleted — only moved, copied, or quarantined. Every action is logged, indexed in SQLite, and reversible via undo history. Includes a **web dashboard** for searching and browsing indexed files.

## Tech Stack

- **Language:** TypeScript (strict mode)
- **Runtime:** Node.js (background agent + Express web server)
- **File watching:** chokidar
- **AI API:** Google Gemini REST API (v1beta generateContent)
- **Filesystem:** fs-extra
- **Database:** sql.js (WASM-based SQLite — exe-friendly, zero native deps)
- **Web server:** Express (search API + dashboard UI)
- **Notifications:** node-notifier (Windows toast via snoretoast)
- **Config:** dotenv
- **MIME detection:** mime-types

## Architecture

```
src/
├── types.ts                          # Shared TypeScript interfaces & type-safe enums
├── index.ts                          # Entry point & orchestrator
├── config/
│   ├── env.ts                        # Loads .env, exports frozen AppConfig object
│   └── folders.ts                    # Resolves & validates watch folder paths
├── services/
│   ├── localRules.ts                 # Extension/filename rule engine (no AI)
│   ├── aiDecisionEngine.ts           # Gemini API: single + batch decisions
│   ├── fileAnalyzer.ts               # Extracts metadata via fs.stat + mime-types
│   ├── actionExecutor.ts             # move/copy/review/quarantine + undo log + index
│   ├── notifier.ts                   # Windows toast notifications
│   └── fileIndex.ts                  # SQLite file index (sql.js WASM)
├── server/
│   ├── api.ts                        # Express REST API routes (/api/search, /api/stats)
│   ├── webServer.ts                  # Express app lifecycle (start/stop)
│   └── public/
│       └── index.html                # Search dashboard UI (dark theme)
├── watchers/
│   └── folderWatcher.ts              # chokidar watcher + initial file scanner
└── utils/
    ├── constants.ts                  # Re-exports from types + file paths
    └── logger.ts                     # Timestamped file + console logger
```

## File-by-File Reference

### `src/types.ts` — Shared Type Definitions
- `Action`: `'move' | 'copy' | 'review' | 'quarantine' | 'skip'` (const enum)
- `FileMetadata`: fileName, extension, mimeType, sizeBytes, sizeHuman, dates, paths
- `Decision`: action, destination, reason, confidence
- `ExecutionResult`: action, source, destination, reason, timestamp, error?
- `UndoEntry`: action, source, destination, reason, timestamp
- `AppConfig`: all 13 config fields (geminiApiKey through apiPort)
- `IndexedFile`, `SearchResult`, `IndexStats`: file index types
- `ExtensionRule`, `FilenamePattern`: local rule shapes
- `FileEventCallback`: watcher callback type

### `src/index.ts` — Main Orchestrator
- Boots the agent, validates config, resolves folders
- Initializes SQLite file index on startup
- Runs initial scan on startup (if `SCAN_EXISTING=true`) using hybrid approach
- Starts live chokidar watcher for new/changed files
- Starts Express web server for search dashboard
- **Live pipeline per file:** metadata → local rules (if `LOCAL_RULES=true`) → AI fallback → execute → notify
- **Bulk pipeline:** metadata all → local rules split (if `LOCAL_RULES=true`) → batch AI for remainder → execute all
- When `LOCAL_RULES=false`, all files go directly to Gemini (single call for live, batch for scan)
- Handles SIGINT/SIGTERM graceful shutdown (waits up to 5s for in-flight files, stops server, closes index)
- Catches uncaughtException and unhandledRejection

### `src/config/env.ts` — Config Loader
- Loads `.env` from project root via dotenv
- `env()` helper with TypeScript function overloads
- Exports a frozen `AppConfig` object
- Throws immediately if `GEMINI_API_KEY` is missing
- All other values have sensible defaults

### `src/config/folders.ts` — Folder Resolver
- Reads `WATCH_FOLDERS` from config (comma-separated paths)
- Falls back to Windows defaults: Downloads, Desktop, Documents
- Validates each path exists and is a directory
- Skips invalid paths with warnings; throws if zero valid folders remain

### `src/services/localRules.ts` — Local Rule Engine
- Controlled by `LOCAL_RULES` env var (default `true`). When `false`, this module is bypassed entirely.
- 90+ extension-to-folder mappings (images, videos, audio, docs, archives, fonts, etc.)
- 6 filename pattern rules (screenshot, invoice, receipt, resume, wallpaper, screen recording)
- `getLocalDecision(metadata)` returns a `Decision` object or `null` (needs AI)
- Filename patterns take priority over extension rules
- All local decisions get confidence 0.95

### `src/services/aiDecisionEngine.ts` — Gemini AI Integration
- **Single mode:** `getDecision(metadata)` — one file per API call (used by live watcher)
- **Batch mode:** `getBatchDecisions(metadataList)` — 10 files per API call (used by initial scan)
- System prompt constrains AI to return JSON with: action, destination, reason, confidence
- Supports thinking models (gemini-2.5-*): scans all response parts, picks last text part
- `responseMimeType: 'application/json'` for structured output
- Temperature 0.2 for deterministic sorting
- Retry logic: up to 3 retries on 429 errors with delay from Google's RetryInfo or exponential backoff
- On any failure: falls back to `action: "review"` — no file is ever lost

### `src/services/fileAnalyzer.ts` — Metadata Extractor
- `analyzeFile(filePath)` returns `Promise<FileMetadata>`
- Uses `fs.stat()` + `mime-types` lookup — never reads file contents (privacy-safe)
- Throws if file disappeared between detection and analysis

### `src/services/actionExecutor.ts` — Safe File Executor
- 5 actions: `move`, `copy`, `review`, `quarantine`, `skip`
- `move/review/quarantine` use `fs.move()`; `copy` uses `fs.copy()`; `skip` logs only
- Collision-safe naming: `file.pdf` → `file (1).pdf` → `file (2).pdf`
- Every action appended to `logs/undo-history.json`
- Every action indexed in SQLite via `addToIndex()`
- `undoLast()` reverses the most recent action and removes from index
- Dry-run mode: logs planned action without touching filesystem
- **Never deletes files permanently**

### `src/services/fileIndex.ts` — SQLite File Index
- Uses sql.js (WASM-based SQLite) — zero native dependencies, exe-friendly
- Database stored at `logs/file-index.db`, persists across restarts
- `initIndex()` — create/load DB, create tables and indexes
- `addToIndex(metadata, decision, finalPath)` — insert after successful sort
- `removeFromIndex(path)` — remove on undo
- `search(query)` — LIKE-based search across fileName, category, aiReason, tags
- `searchByExtension(ext)`, `searchByCategory(category)`, `searchByDateRange(from, to)`
- `getStats()` — totals, breakdown by category and extension
- `closeIndex()` — save to disk and close connection
- Auto-generates searchable tags from category path, extension, and MIME type

### `src/services/notifier.ts` — Windows Notifications
- `notifyAction(result, metadata)` — after every file operation
- `notifyInfo(message)` — agent start/stop
- `notifyError(message)` — pipeline failures
- Uses node-notifier → snoretoast.exe → Windows Toast API
- Fire-and-forget; failures never block the pipeline
- Silent when `NOTIFICATIONS_ENABLED=false`

### `src/server/api.ts` — REST API Routes
- `GET /api/search?q=<query>` — full-text search
- `GET /api/search?ext=<.ext>` — filter by extension
- `GET /api/search?category=<name>` — filter by AI category
- `GET /api/search?from=<iso>&to=<iso>` — filter by date range
- `GET /api/stats` — index statistics (totals, breakdowns)
- All endpoints return JSON

### `src/server/webServer.ts` — Express App
- `startServer()` — creates Express app, mounts API routes, serves static dashboard
- `stopServer()` — graceful shutdown
- CORS enabled for local dev
- Runs on configurable port (default 3847)

### `src/server/public/index.html` — Search Dashboard
- Modern dark-themed single-page UI
- Stats cards: total indexed, categories, file types, top category
- Live search with 300ms debounce
- Quick filter buttons auto-generated from top extensions
- Results table: file, category, action badge, confidence bar, size, location, date
- Category and extension sidebars with click-to-filter
- Responsive layout

### `src/watchers/folderWatcher.ts` — File Watcher
- `startWatching(folders, callback)` — chokidar with `ignoreInitial: true`
- `scanExistingFiles(folders, callback)` — reads all files for initial bulk processing
- `stopWatching(watcher)` — graceful cleanup
- `awaitWriteFinish` with configurable stability threshold (default 5s)
- Depth: 1 (folder + one subfolder level)
- Ignores: dot-files, node_modules, .crdownload, .part, .tmp, ~$ (Office locks), desktop.ini, Thumbs.db

### `src/utils/constants.ts` — Shared Constants
- Re-exports `ACTIONS`, `FILE_EVENTS`, `LOG_LEVELS` from types.ts
- `UNDO_LOG_PATH`: logs/undo-history.json
- `LOG_FILE_PATH`: logs/agent.log

### `src/utils/logger.ts` — Logger
- Writes to console + `logs/agent.log`
- Respects `LOG_LEVEL` from config
- Async file writes (non-blocking)

## Data Flow

### Live Watcher (new files)
```
chokidar event → handleFileEvent() → analyzeFile()
  │
  ├── LOCAL_RULES=true:  getLocalDecision()
  │     ├── matched → execute() + addToIndex() → notifyAction()
  │     └── null    → getDecision() (single AI call) → execute() + addToIndex()
  │
  └── LOCAL_RULES=false: getDecision() (single AI call) → execute() + addToIndex()
```

### Initial Scan (existing files)
```
scanExistingFiles() → collect all paths → processExistingFiles()
  │
  ├── analyzeFile() for all
  │
  ├── LOCAL_RULES=true:
  │     ├── getLocalDecision() split:
  │     │     ├── matched files → execute() + addToIndex() one by one
  │     │     └── unmatched files → getBatchDecisions() (10 per API call)
  │
  └── LOCAL_RULES=false:
        └── ALL files → getBatchDecisions() (10 per API call)
```

## Configuration (.env)

| Variable | Required | Default | Description |
|---|---|---|---|
| `GEMINI_API_KEY` | **Yes** | — | Google AI Studio API key |
| `GEMINI_MODEL` | No | `gemini-2.0-flash` | Gemini model name |
| `WATCH_FOLDERS` | No | Downloads, Desktop, Documents | Comma-separated absolute paths |
| `SORT_DESTINATION` | No | `%USERPROFILE%\SortedFiles` | Root output folder |
| `REVIEW_FOLDER` | No | `...\SortedFiles\_Review` | Low-confidence file destination |
| `QUARANTINE_FOLDER` | No | `...\SortedFiles\_Quarantine` | Suspected duplicates |
| `MIN_FILE_AGE_SECONDS` | No | `5` | Stability wait before processing |
| `LOG_LEVEL` | No | `info` | debug, info, warn, error |
| `NOTIFICATIONS_ENABLED` | No | `true` | Windows toast notifications |
| `DRY_RUN` | No | `false` | Log decisions without moving files |
| `SCAN_EXISTING` | No | `true` | Process existing files on startup |
| `LOCAL_RULES` | No | `true` | Use local extension/filename rules before AI |
| `API_PORT` | No | `3847` | Port for search dashboard web server |

## Safety Rules

1. Files are **never deleted** — only moved or copied
2. Name collisions resolved with counter suffix, never overwritten
3. Every action logged to `logs/undo-history.json` for reversal
4. Every action indexed in `logs/file-index.db` for fast search
5. Low AI confidence (<0.6) auto-overridden to review folder
6. API failures fall back to review — no file is abandoned
7. Dry-run mode available for testing
8. Graceful shutdown waits for in-flight processing

## Key Design Decisions

- **TypeScript with strict mode:** Full type safety across all modules with shared interfaces in `types.ts`
- **Hybrid sorting (toggleable):** When `LOCAL_RULES=true`, local rules handle ~70% of files instantly; only ambiguous files hit the AI API. When `false`, everything goes through Gemini (batch for scan, single for live).
- **Batch API calls:** Initial scan sends 10 files per Gemini call, not one-by-one
- **Privacy-safe:** Only file metadata (name, size, dates) sent to AI — never file contents
- **Thinking model support:** Response parser handles gemini-2.5-* multi-part responses (thought + answer)
- **Sequential scan, concurrent watch:** Bulk scan processes files sequentially; live watcher allows concurrent processing with dedup guard
- **sql.js (WASM):** SQLite via WebAssembly — no native C++ bindings, bundles into exe without external files
- **Windows-first:** Uses USERPROFILE, snoretoast, Windows-specific ignore patterns (desktop.ini, Thumbs.db)

## Common Tasks for Future Agents

### Adding a new local rule
Edit `src/services/localRules.ts` → add to `EXTENSION_RULES` or `FILENAME_PATTERNS`.

### Changing AI behavior
Edit the `SYSTEM_PROMPT` in `src/services/aiDecisionEngine.ts`.

### Adding a new action type
1. Add to `ACTIONS` in `src/types.ts`
2. Handle in `actionExecutor.ts` switch statements
3. Add to AI system prompt valid actions list
4. Add notification label/icon in `notifier.ts`
5. Add badge style in `src/server/public/index.html`

### Changing batch size
Edit `BATCH_SIZE` constant in `src/services/aiDecisionEngine.ts` (default: 10).

### Adding a new search API endpoint
Add route to `src/server/api.ts`, use functions from `src/services/fileIndex.ts`.

### Debugging
Use VS Code → Run & Debug → "Start Agent (DRY-RUN)" for safe testing with `LOG_LEVEL=debug`.
