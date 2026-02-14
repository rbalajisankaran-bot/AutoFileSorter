/**
 * Folder watcher — monitors registered directories for new and changed files.
 *
 * Uses chokidar under the hood with these behaviours:
 *   - Ignores dot-files, node_modules, and temporary download fragments
 *   - Waits for files to stabilise (awaitWriteFinish) so we never process
 *     a half-written download
 *   - Emits events through a user-supplied callback: onFileEvent(event, filePath)
 *   - Skips the initial scan (ignoreInitial) so existing files aren't re-processed
 */

const chokidar = require('chokidar');
const path = require('path');
const { FILE_EVENTS } = require('../utils/constants');
const logger = require('../utils/logger');
const config = require('../config/env');

// Patterns we never want to process
const IGNORED_PATTERNS = [
  /(^|[\/\\])\../,            // dot-files / dot-folders
  /node_modules/,
  /\.crdownload$/,            // Chrome partial downloads
  /\.part$/,                  // Firefox partial downloads
  /\.tmp$/,                   // generic temp files
  /~\$/,                      // Office lock files like ~$document.docx
  /desktop\.ini$/i,           // Windows metadata
  /thumbs\.db$/i,             // Windows thumbnail cache
];

/**
 * Start watching the given folders.
 *
 * @param {string[]}  folders      Absolute paths to watch.
 * @param {Function}  onFileEvent  Callback: (eventType: string, filePath: string) => void
 * @returns {import('chokidar').FSWatcher}  The underlying watcher instance (for cleanup).
 */
function startWatching(folders, onFileEvent) {
  logger.info(`Starting watcher on ${folders.length} folder(s)...`);

  const watcher = chokidar.watch(folders, {
    // Don't fire events for files that already exist when the watcher starts
    ignoreInitial: true,

    // Skip dot-files, temp files, etc.
    ignored: IGNORED_PATTERNS,

    // Wait until file writes have finished before emitting 'add' / 'change'
    awaitWriteFinish: {
      stabilityThreshold: config.minFileAgeSeconds * 1000,
      pollInterval: 500,
    },

    // Only watch files, not directories
    ignorePermissionErrors: true,
    depth: 1, // watch one level deep inside each folder
  });

  // ── Event handlers ───────────────────────────────────────────────

  watcher.on('add', (filePath) => {
    const resolved = path.resolve(filePath);
    logger.info(`New file detected: ${resolved}`);
    onFileEvent(FILE_EVENTS.ADD, resolved);
  });

  watcher.on('change', (filePath) => {
    const resolved = path.resolve(filePath);
    logger.debug(`File changed: ${resolved}`);
    onFileEvent(FILE_EVENTS.CHANGE, resolved);
  });

  watcher.on('error', (err) => {
    logger.error(`Watcher error: ${err.message}`);
  });

  watcher.on('ready', () => {
    logger.info('Watcher is ready and scanning for new files.');
  });

  return watcher;
}

/**
 * Gracefully stop the watcher.
 *
 * @param {import('chokidar').FSWatcher} watcher
 */
async function stopWatching(watcher) {
  if (watcher) {
    await watcher.close();
    logger.info('Watcher stopped.');
  }
}

module.exports = { startWatching, stopWatching };
