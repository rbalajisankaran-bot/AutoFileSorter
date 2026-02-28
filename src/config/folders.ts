/**
 * Resolves and validates the list of folders to watch.
 *
 * Sources (in priority order):
 *   1. Explicit override (passed by the orchestrator on settings change)
 *   2. Settings manager (persisted runtime settings)
 *   3. WATCH_FOLDERS from .env (comma-separated absolute paths)
 *   4. Sensible Windows defaults (Downloads, Desktop, Documents)
 *
 * Every path is checked for existence on startup. Non-existent paths
 * are logged as warnings and skipped — they won't crash the agent.
 */

import path from 'path';
import fs from 'fs-extra';
import { getSettings } from './settingsManager';
import logger from '../utils/logger';

/**
 * Build the default watch list from the current user's profile folders.
 */
function getDefaults(): string[] {
    const home = process.env.USERPROFILE || '';
    return [
        path.join(home, 'Downloads'),
        path.join(home, 'Desktop'),
        path.join(home, 'Documents'),
    ];
}

/**
 * Return an array of verified, absolute folder paths ready for the watcher.
 * @param overrideFolders — optional explicit list (used on hot-reload from settings change)
 */
export async function resolveWatchFolders(overrideFolders?: string[]): Promise<string[]> {
    let raw: string[];

    if (overrideFolders && overrideFolders.length > 0) {
        raw = overrideFolders;
    } else {
        const settings = getSettings();
        raw = settings.watchFolders.length > 0 ? settings.watchFolders : getDefaults();
    }

    const verified: string[] = [];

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
        logger.warn('No valid watch folders found. Agent will start in standby mode.');
    }

    return verified;
}

