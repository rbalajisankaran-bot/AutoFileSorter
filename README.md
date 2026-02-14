# AI Auto File Sorter & Space Management Agent

A Windows background agent built with Node.js that monitors user folders and uses **Google Gemini** as an AI reasoning engine to decide how files should be organized — safely, automatically, and with full undo history.

## Features

- **Folder Monitoring** — watches configured directories for new / changed files using chokidar.
- **File Metadata Extraction** — captures name, extension, MIME type, size, dates, and path.
- **AI-Powered Decisions** — sends metadata to Gemini and receives structured sorting instructions.
- **Safe Execution** — moves or copies files; never deletes. Maintains full undo log.
- **Duplicate Quarantine** — suspected duplicates go to a quarantine folder for review.
- **Desktop Notifications** — Windows toast notifications for every action taken.
- **Dry-Run Mode** — test the AI decisions without touching any files.

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Copy env template and fill in your values
cp .env.example .env

# 3. Start the agent
npm start
```

## Configuration

All settings live in `.env`. Key variables:

| Variable | Description |
|---|---|
| `GEMINI_API_KEY` | Your Google Gemini API key |
| `WATCH_FOLDERS` | Comma-separated list of folders to monitor |
| `SORT_DESTINATION` | Root folder where sorted files are placed |
| `DRY_RUN` | Set `true` to preview decisions without moving files |

## Project Structure

```
AutoFileSorter/
├── src/
│   ├── index.js              # Main orchestrator
│   ├── config/
│   │   ├── env.js            # Environment config loader
│   │   └── folders.js        # Watch-folder definitions
│   ├── services/
│   │   ├── fileAnalyzer.js   # Metadata extraction
│   │   ├── aiDecisionEngine.js # Gemini integration
│   │   ├── actionExecutor.js # File move / copy / quarantine
│   │   └── notifier.js       # Windows notifications
│   ├── watchers/
│   │   └── folderWatcher.js  # chokidar watcher
│   └── utils/
│       ├── logger.js         # Logging utility
│       └── constants.js      # Shared constants
├── logs/                     # Runtime log files
├── .env.example
├── .gitignore
├── package.json
└── README.md
```

## Safety Guarantees

1. **No permanent deletions** — files are only moved or copied, never removed.
2. **Undo history** — every action is logged with source and destination so it can be reversed.
3. **Review folder** — uncertain files go to `_Review` for manual inspection.
4. **Quarantine** — potential duplicates are isolated in `_Quarantine`.

## License

MIT
