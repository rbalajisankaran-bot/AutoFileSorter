# CLAUDE.md — Agent Context for AI Auto File Sorter

This file gives any AI agent (or developer) full context to understand, modify, and extend this project.

## What This Project Does

A Windows background Node.js agent that monitors user folders and automatically organizes files. It uses a **hybrid approach**: local rules for obvious file types (instant, zero API calls) and Google Gemini as an AI reasoning engine for ambiguous files. Files are never deleted — only moved, copied, or quarantined. Every action is logged and reversible via undo history.

## Tech Stack

- **Runtime:** Node.js (no frontend, no UI — pure CLI background agent)
- **File watching:** chokidar
- **AI API:** Google Gemini REST API (v1beta generateContent)
- **Filesystem:** fs-extra
- **Notifications:** node-notifier (Windows toast via snoretoast)
- **Config:** dotenv
- **MIME detection:** mime-types

## Architecture

```
src/
├── index.js                      # Entry point & orchestrator
├── config/
│   ├── env.js                    # Loads .env, exports frozen config object
│   └── folders.js                # Resolves & validates watch folder paths
├── services/
│   ├── localRules.js             # Extension/filename rule engine (no AI)
│   ├── aiDecisionEngine.js       # Gemini API: single + batch decisions
│   ├── fileAnalyzer.js           # Extracts metadata via fs.stat + mime-types
│   ├── actionExecutor.js         # move/copy/review/quarantine + undo log
│   └── notifier.js               # Windows toast notifications
├── watchers/
│   └── folderWatcher.js          # chokidar watcher + initial file scanner
└── utils/
    ├── constants.js              # ACTIONS, FILE_EVENTS, LOG_LEVELS, paths
    └── logger.js                 # Timestamped file + console logger
```

## File-by-File Reference

### `src/index.js` — Main Orchestrator
- Boots the agent, validates config, resolves folders
- Runs initial scan on startup (if `SCAN_EXISTING=true`) using hybrid approach
- Starts live chokidar watcher for new/changed files
- **Live pipeline per file:** metadata → local rules (if `LOCAL_RULES=true`) → AI fallback → execute → notify
- **Bulk pipeline:** metadata all → local rules split (if `LOCAL_RULES=true`) → batch AI for remainder → execute all
- When `LOCAL_RULES=false`, all files go directly to Gemini (single call for live, batch for scan)
- Handles SIGINT/SIGTERM graceful shutdown (waits up to 5s for in-flight files)
- Catches uncaughtException and unhandledRejection

### `src/config/env.js` — Config Loader
- Loads `.env` from project root via dotenv
- Exports a frozen `config` object
- Throws immediately if `GEMINI_API_KEY` is missing
- All other values have sensible defaults

### `src/config/folders.js` — Folder Resolver
- Reads `WATCH_FOLDERS` from config (comma-separated paths)
- Falls back to Windows defaults: Downloads, Desktop, Documents
- Validates each path exists and is a directory
- Skips invalid paths with warnings; throws if zero valid folders remain

### `src/services/localRules.js` — Local Rule Engine
- Controlled by `LOCAL_RULES` env var (default `true`). When `false`, this module is bypassed entirely.
- 90+ extension-to-folder mappings (images, videos, audio, docs, archives, fonts, etc.)
- 6 filename pattern rules (screenshot, invoice, receipt, resume, wallpaper, screen recording)
- `getLocalDecision(metadata)` returns a decision object or `null` (needs AI)
- Filename patterns take priority over extension rules
- All local decisions get confidence 0.95

### `src/services/aiDecisionEngine.js` — Gemini AI Integration
- **Single mode:** `getDecision(metadata)` — one file per API call (used by live watcher)
- **Batch mode:** `getBatchDecisions(metadataList)` — 10 files per API call (used by initial scan)
- System prompt constrains AI to return JSON with: action, destination, reason, confidence
- Supports thinking models (gemini-2.5-*): scans all response parts, picks last text part
- `responseMimeType: 'application/json'` for structured output
- Temperature 0.2 for deterministic sorting
- Retry logic: up to 3 retries on 429 errors with delay from Google's RetryInfo or exponential backoff
- On any failure: falls back to `action: "review"` — no file is ever lost

### `src/services/fileAnalyzer.js` — Metadata Extractor
- `analyzeFile(filePath)` returns: fileName, extension, mimeType, sizeBytes, sizeHuman, createdAt, modifiedAt, accessedAt, parentFolder, fullPath
- Uses `fs.stat()` + `mime-types` lookup — never reads file contents (privacy-safe)
- Throws if file disappeared between detection and analysis

### `src/services/actionExecutor.js` — Safe File Executor
- 5 actions: `move`, `copy`, `review`, `quarantine`, `skip`
- `move/review/quarantine` use `fs.move()`; `copy` uses `fs.copy()`; `skip` logs only
- Collision-safe naming: `file.pdf` → `file (1).pdf` → `file (2).pdf`
- Every action appended to `logs/undo-history.json`
- `undoLast()` reverses the most recent action
- Dry-run mode: logs planned action without touching filesystem
- **Never deletes files permanently**

### `src/services/notifier.js` — Windows Notifications
- `notifyAction(result, metadata)` — after every file operation
- `notifyInfo(message)` — agent start/stop
- `notifyError(message)` — pipeline failures
- Uses node-notifier → snoretoast.exe → Windows Toast API
- Fire-and-forget; failures never block the pipeline
- Silent when `NOTIFICATIONS_ENABLED=false`
- Sound enabled (`sound: true`)

### `src/watchers/folderWatcher.js` — File Watcher
- `startWatching(folders, callback)` — chokidar with `ignoreInitial: true`
- `scanExistingFiles(folders, callback)` — reads all files for initial bulk processing
- `stopWatching(watcher)` — graceful cleanup
- `awaitWriteFinish` with configurable stability threshold (default 5s)
- Depth: 1 (folder + one subfolder level)
- Ignores: dot-files, node_modules, .crdownload, .part, .tmp, ~$ (Office locks), desktop.ini, Thumbs.db

### `src/utils/constants.js` — Shared Enums
- `ACTIONS`: move, copy, review, quarantine, skip
- `FILE_EVENTS`: add, change
- `LOG_LEVELS`: debug(0), info(1), warn(2), error(3)
- `UNDO_LOG_PATH`: logs/undo-history.json
- `LOG_FILE_PATH`: logs/agent.log

### `src/utils/logger.js` — Logger
- Writes to console + `logs/agent.log`
- Respects `LOG_LEVEL` from config
- Async file writes (non-blocking)

## Data Flow

### Live Watcher (new files)
```
chokidar event → handleFileEvent() → analyzeFile()
  │
  ├── LOCAL_RULES=true:  getLocalDecision()
  │     ├── matched → executeDecision() → execute() → notifyAction()
  │     └── null    → getDecision() (single AI call) → executeDecision()
  │
  └── LOCAL_RULES=false: getDecision() (single AI call) → executeDecision()
```

### Initial Scan (existing files)
```
scanExistingFiles() → collect all paths → processExistingFiles()
  │
  ├── analyzeFile() for all
  │
  ├── LOCAL_RULES=true:
  │     ├── getLocalDecision() split:
  │     │     ├── matched files → executeDecision() one by one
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
| `LOCAL_RULES` | No | `true` | Use local extension/filename rules before AI. When `false`, all files go to Gemini. |

## Safety Rules

1. Files are **never deleted** — only moved or copied
2. Name collisions resolved with counter suffix, never overwritten
3. Every action logged to `logs/undo-history.json` for reversal
4. Low AI confidence (< 0.6) auto-overridden to review folder
5. API failures fall back to review — no file is abandoned
6. Dry-run mode available for testing
7. Graceful shutdown waits for in-flight processing

## Key Design Decisions

- **Hybrid sorting (toggleable):** When `LOCAL_RULES=true`, local rules handle ~70% of files instantly; only ambiguous files hit the AI API. When `false`, everything goes through Gemini (batch for scan, single for live).
- **Batch API calls:** Initial scan sends 10 files per Gemini call, not one-by-one
- **Privacy-safe:** Only file metadata (name, size, dates) sent to AI — never file contents
- **Thinking model support:** Response parser handles gemini-2.5-* multi-part responses (thought + answer)
- **Sequential scan, concurrent watch:** Bulk scan processes files one-by-one to avoid rate limits; live watcher allows concurrent processing with dedup guard
- **Windows-first:** Uses USERPROFILE, snoretoast, Windows-specific ignore patterns (desktop.ini, Thumbs.db)

## Common Tasks for Future Agents

### Adding a new local rule
Edit `src/services/localRules.js` → add to `EXTENSION_RULES` or `FILENAME_PATTERNS`.

### Changing AI behavior
Edit the `SYSTEM_PROMPT` in `src/services/aiDecisionEngine.js`.

### Adding a new action type
1. Add to `ACTIONS` in `src/utils/constants.js`
2. Handle in `actionExecutor.js` switch statements
3. Add to AI system prompt valid actions list
4. Add notification label/icon in `notifier.js`

### Changing batch size
Edit `BATCH_SIZE` constant in `src/services/aiDecisionEngine.js` (default: 10).

### Debugging
Use VS Code → Run & Debug → "Start Agent (DRY-RUN)" for safe testing with `LOG_LEVEL=debug`.
