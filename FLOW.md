# AI Auto File Sorter — Project Flow Documentation

## Architecture Overview

```
AutoFileSorter/
├── src/
│   ├── index.js                    ← Entry point & orchestrator
│   ├── config/
│   │   ├── env.js                  ← Environment config loader
│   │   └── folders.js              ← Watch folder resolver
│   ├── services/
│   │   ├── fileAnalyzer.js         ← File metadata extraction
│   │   ├── aiDecisionEngine.js     ← Gemini AI integration
│   │   ├── actionExecutor.js       ← Safe file operations + undo
│   │   └── notifier.js             ← Windows toast notifications
│   ├── watchers/
│   │   └── folderWatcher.js        ← chokidar folder watcher
│   └── utils/
│       ├── constants.js            ← Shared enums & paths
│       └── logger.js               ← File + console logger
├── logs/
│   ├── agent.log                   ← Runtime log output
│   └── undo-history.json           ← Reversible action history
├── .env                            ← User configuration (git-ignored)
├── .env.example                    ← Config template
└── package.json
```

---

## Complete Pipeline Flow

```
                            ┌──────────────────┐
                            │   npm start       │
                            │   src/index.js    │
                            └────────┬─────────┘
                                     │
                        ┌────────────▼────────────┐
                        │  1. Load config (env.js) │
                        │  2. Validate API key     │
                        └────────────┬────────────┘
                                     │
                        ┌────────────▼────────────┐
                        │  3. Resolve watch folders│
                        │     (folders.js)         │
                        └────────────┬────────────┘
                                     │
                        ┌────────────▼────────────┐
                        │  4. Start chokidar       │
                        │     (folderWatcher.js)   │
                        │     Watching & waiting...│
                        └────────────┬────────────┘
                                     │
                          ╔══════════▼══════════╗
                          ║  New/changed file!  ║
                          ╚══════════╤══════════╝
                                     │
                        ┌────────────▼────────────┐
                        │  5. Extract metadata     │
                        │     (fileAnalyzer.js)    │
                        │     name, ext, mime,     │
                        │     size, dates, path    │
                        └────────────┬────────────┘
                                     │
                        ┌────────────▼────────────┐
                        │  6. Send to Gemini AI    │
                        │     (aiDecisionEngine)   │
                        │     → returns decision   │
                        └────────────┬────────────┘
                                     │
                          ┌──────────▼──────────┐
                          │ confidence < 0.6 ?  │
                          └───┬─────────────┬───┘
                           YES│             │NO
                              ▼             ▼
                        ┌──────────┐  ┌───────────┐
                        │ Override │  │ Use AI    │
                        │ → review │  │ decision  │
                        └────┬─────┘  └─────┬─────┘
                             └───────┬──────┘
                                     │
                        ┌────────────▼────────────┐
                        │  7. Execute action       │
                        │     (actionExecutor.js)  │
                        │     move/copy/review/    │
                        │     quarantine/skip      │
                        │     + write undo log     │
                        └────────────┬────────────┘
                                     │
                        ┌────────────▼────────────┐
                        │  8. Send notification    │
                        │     (notifier.js)        │
                        │     Windows toast alert  │
                        └────────────┬────────────┘
                                     │
                          ╔══════════▼══════════╗
                          ║  Done. Waiting for  ║
                          ║  next file event... ║
                          ╚═════════════════════╝
```

---

## Module Documentation

### 1. `src/config/env.js` — Environment Config Loader

Loads `.env` using `dotenv` and exports a frozen config object. Every other module reads config from here. Throws immediately at startup if `GEMINI_API_KEY` is missing.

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

---

### 2. `src/config/folders.js` — Watch Folder Resolver

Resolves which folders the agent monitors at startup.

- **Priority 1:** `WATCH_FOLDERS` from `.env` (comma-separated absolute paths)
- **Priority 2:** Windows defaults — `Downloads`, `Desktop`, `Documents`
- Validates each path exists and is a directory
- Warns and skips invalid paths
- Throws fatal error if zero valid folders remain

---

### 3. `src/watchers/folderWatcher.js` — Folder Watcher

Monitors resolved directories using `chokidar` for filesystem events.

**Events detected:**

| Event | Trigger | Log Level |
|---|---|---|
| `add` | New file appears | `info` |
| `change` | Existing file modified | `debug` |

**Watcher settings:**

| Setting | Value | Purpose |
|---|---|---|
| `ignoreInitial` | `true` | Skip files already present at startup |
| `awaitWriteFinish` | `5000ms` | Wait for file to stabilize before firing |
| `depth` | `1` | Watch folder + one level of subfolders |
| `ignorePermissionErrors` | `true` | Skip inaccessible files silently |

---

### 4. `src/services/fileAnalyzer.js` — File Metadata Extractor

Extracts metadata from a file path using `fs.stat()` and `mime-types`. **Never reads file contents** (privacy-safe).

**Output shape:**

```json
{
  "fileName":     "report-Q4.pdf",
  "extension":    ".pdf",
  "mimeType":     "application/pdf",
  "sizeBytes":    2516582,
  "sizeHuman":    "2.4 MB",
  "createdAt":    "2026-02-14T10:30:00.000Z",
  "modifiedAt":   "2026-02-14T10:32:15.000Z",
  "accessedAt":   "2026-02-14T11:00:00.000Z",
  "parentFolder": "Downloads",
  "fullPath":     "C:\\Users\\balaji\\Downloads\\report-Q4.pdf"
}
```

---

### 5. `src/services/aiDecisionEngine.js` — Gemini AI Integration

Sends file metadata to the Gemini REST API and parses a structured JSON decision.

**Request details:**
- Endpoint: `v1beta/models/{model}:generateContent`
- Temperature: `0.2` (deterministic)
- Response mode: `application/json`
- Timeout: `15 seconds`

**AI decision shape:**

```json
{
  "action":      "move",
  "destination": "Documents/Reports",
  "reason":      "PDF report based on filename pattern.",
  "confidence":  0.92
}
```

**5 possible actions:**

| Action | Meaning |
|---|---|
| `move` | Relocate file to the suggested destination |
| `copy` | Keep original, place a copy in destination |
| `review` | AI is unsure — send to Review folder for user |
| `quarantine` | File looks like a duplicate — isolate it |
| `skip` | File should stay where it is |

**Fallback:** If the API fails, times out, or returns invalid JSON → automatically returns `review` action. No file is ever lost.

---

### 6. `src/services/actionExecutor.js` — Safe File Executor

Performs the filesystem operation based on the AI decision.

**Action routing:**

| Action | Target Directory | Operation |
|---|---|---|
| `move` | `SORT_DESTINATION/<destination>` | `fs.move()` |
| `copy` | `SORT_DESTINATION/<destination>` | `fs.copy()` |
| `review` | `REVIEW_FOLDER` | `fs.move()` |
| `quarantine` | `QUARANTINE_FOLDER` | `fs.move()` |
| `skip` | — | Log only |

**Safety guarantees:**

1. **No permanent deletes** — files are only moved or copied
2. **Collision resolution** — `report.pdf` → `report (1).pdf` → `report (2).pdf`
3. **Undo history** — every action logged to `logs/undo-history.json`
4. **Dry-run mode** — when `DRY_RUN=true`, logs actions without touching files

**Undo history entry:**

```json
{
  "action": "move",
  "source": "C:\\Users\\balaji\\Downloads\\report.pdf",
  "destination": "C:\\Users\\balaji\\SortedFiles\\Documents\\Reports\\report.pdf",
  "reason": "PDF report based on filename.",
  "timestamp": "2026-02-14T10:35:00.000Z"
}
```

---

### 7. `src/services/notifier.js` — Windows Notifications

Sends Windows 10/11 toast notifications via `node-notifier`.

| Function | When | Example Title |
|---|---|---|
| `notifyAction()` | After every file operation | `Auto File Sorter — Moved` |
| `notifyInfo()` | Agent start/stop | `Auto File Sorter` |
| `notifyError()` | Pipeline failures | `Auto File Sorter — Error` |

- Silent when `NOTIFICATIONS_ENABLED=false`
- Fire-and-forget — failures never block the pipeline
- No sound (`sound: false`)

---

### 8. `src/utils/logger.js` — Logger

Timestamped logging to both console and `logs/agent.log`.

| Level | Severity | Example |
|---|---|---|
| `debug` | 0 | Metadata details, notification delivery |
| `info` | 1 | File detected, AI decision, action taken |
| `warn` | 2 | Low confidence override, missing folder |
| `error` | 3 | API failure, file operation error |

Controlled by `LOG_LEVEL` in `.env`. Default: `info`.

---

### 9. `src/utils/constants.js` — Shared Constants

| Constant | Values |
|---|---|
| `ACTIONS` | `move`, `copy`, `review`, `quarantine`, `skip` |
| `FILE_EVENTS` | `add`, `change` |
| `LOG_LEVELS` | `debug: 0`, `info: 1`, `warn: 2`, `error: 3` |
| `UNDO_LOG_PATH` | `logs/undo-history.json` |
| `LOG_FILE_PATH` | `logs/agent.log` |

---

### 10. `src/index.js` — Main Orchestrator

The entry point that wires everything together.

**Startup sequence:**
1. Load and validate config
2. Resolve watch folders
3. Start chokidar watcher
4. Send startup notification

**Per-file pipeline:**
1. Deduplicate (skip if already processing same path)
2. Extract metadata via `fileAnalyzer`
3. Get AI decision via `aiDecisionEngine`
4. Override to `review` if confidence < 0.6
5. Execute action via `actionExecutor`
6. Send notification via `notifier`

**Shutdown:**
- Listens for `SIGINT` (Ctrl+C) and `SIGTERM`
- Waits up to 5 seconds for in-flight files to finish
- Closes watcher gracefully
- Catches `uncaughtException` and `unhandledRejection`

---

## Watcher File Visibility

### Files it WILL detect (all extensions not in ignore list):

| Category | Extensions |
|---|---|
| Documents | `.pdf`, `.docx`, `.doc`, `.xlsx`, `.xls`, `.pptx`, `.txt`, `.csv`, `.rtf` |
| Images | `.png`, `.jpg`, `.jpeg`, `.gif`, `.bmp`, `.svg`, `.webp`, `.tiff` |
| Videos | `.mp4`, `.mkv`, `.avi`, `.mov`, `.wmv`, `.flv`, `.webm` |
| Audio | `.mp3`, `.wav`, `.flac`, `.aac`, `.ogg`, `.wma`, `.m4a` |
| Archives | `.zip`, `.rar`, `.7z`, `.tar`, `.gz`, `.bz2` |
| Code | `.js`, `.ts`, `.py`, `.java`, `.cpp`, `.html`, `.css`, `.json` |
| Executables | `.exe`, `.msi`, `.bat`, `.cmd`, `.ps1` |
| Fonts | `.ttf`, `.otf`, `.woff`, `.woff2` |
| Other | `.iso`, `.apk`, `.torrent`, `.log`, `.sql`, `.db` |

### Files it IGNORES (never processed):

| Pattern | Catches | Reason |
|---|---|---|
| `/(^\|[\/\\])\../` | `.gitignore`, `.env`, `.hidden/` | Dot-files and folders |
| `/node_modules/` | `node_modules/**` | Package dependencies |
| `/\.crdownload$/` | `file.pdf.crdownload` | Chrome partial downloads |
| `/\.part$/` | `file.zip.part` | Firefox partial downloads |
| `/\.tmp$/` | `~word1234.tmp` | Temporary files |
| `/~\$/` | `~$document.docx` | Office lock files |
| `/desktop\.ini$/i` | `desktop.ini` | Windows folder metadata |
| `/thumbs\.db$/i` | `Thumbs.db` | Windows thumbnail cache |

### Scope rules:

| Rule | Value | Meaning |
|---|---|---|
| `ignoreInitial` | `true` | Pre-existing files are skipped |
| `depth` | `1` | Folder + one subfolder level only |
| `awaitWriteFinish` | `5s` | File must be stable for 5 seconds |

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

> Subfolder names inside `SortedFiles/` are chosen dynamically by the AI based on file metadata. The structure above shows typical examples — the actual folders depend on what files you download.
