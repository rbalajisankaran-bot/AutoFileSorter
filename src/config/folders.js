/**
 * Resolves and validates the list of folders to watch.
 *
 * Sources (in priority order):
 *   1. WATCH_FOLDERS from .env (comma-separated absolute paths)
 *   2. Sensible Windows defaults (Downloads, Desktop, Documents)
 *
 * Every path is checked for existence on startup. Non-existent paths
 * are logged as warnings and skipped — they won't crash the agent.
 */

const path = require('path');
const fs = require('fs-extra');
const config = require('./env');
const logger = require('../utils/logger');

/**
 * Build the default watch list from the current user's profile folders.
 */
function getDefaults() {
  const home = process.env.USERPROFILE || '';
  return [
    path.join(home, 'Downloads'),
    path.join(home, 'Desktop'),
    path.join(home, 'Documents'),
  ];
}

/**
 * Return an array of verified, absolute folder paths ready for the watcher.
 */
async function resolveWatchFolders() {
  const raw = config.watchFolders.length > 0 ? config.watchFolders : getDefaults();

  const verified = [];

  for (const folder of raw) {
    const abs = path.resolve(folder);

    try {
      const stat = await fs.stat(abs);
      if (!stat.isDirectory()) {
        logger.warn(`Watch path is not a directory, skipping: ${abs}`);
        continue;
      }
      verified.push(abs);
      logger.info(`Watch folder registered: ${abs}`);
    } catch {
      logger.warn(`Watch folder does not exist, skipping: ${abs}`);
    }
  }

  if (verified.length === 0) {
    throw new Error('No valid watch folders found. Check WATCH_FOLDERS in your .env file.');
  }

  return verified;
}

module.exports = { resolveWatchFolders };
