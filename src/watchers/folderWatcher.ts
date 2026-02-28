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

import chokidar, { FSWatcher } from 'chokidar';
import fs from 'fs-extra';
import path from 'path';
import { FILE_EVENTS } from '../utils/constants';
import logger from '../utils/logger';
import config from '../config/env';
import { FileEventCallback } from '../types';

// Patterns we never want to process
const IGNORED_PATTERNS: RegExp[] = [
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
 * @returns The underlying watcher instance (for cleanup).
 */
export function startWatching(folders: string[], onFileEvent: FileEventCallback): FSWatcher {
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

    watcher.on('add', (filePath: string) => {
        const resolved = path.resolve(filePath);
        logger.info(`New file detected: ${resolved}`);
        onFileEvent(FILE_EVENTS.ADD, resolved);
    });

    watcher.on('change', (filePath: string) => {
        const resolved = path.resolve(filePath);
        logger.debug(`File changed: ${resolved}`);
        onFileEvent(FILE_EVENTS.CHANGE, resolved);
    });

    watcher.on('error', (err: unknown) => {
        logger.error(`Watcher error: ${(err as Error).message}`);
    });

    watcher.on('ready', () => {
        logger.info('Watcher is ready and scanning for new files.');
    });

    return watcher;
}

/**
 * Scan existing files in the given folders and fire the callback for each one.
 * Respects the same ignore patterns as the watcher.
 */
export async function scanExistingFiles(folders: string[], onFileEvent: FileEventCallback): Promise<number> {
    logger.info(`Scanning existing files in ${folders.length} folder(s)...`);

    let totalFiles = 0;

    for (const folder of folders) {
        try {
            const entries = await fs.readdir(folder, { withFileTypes: true });

            for (const entry of entries) {
                // Skip directories at root level, then scan one level deep
                if (entry.isDirectory()) {
                    const subDir = path.join(folder, entry.name);
                    try {
                        const subEntries = await fs.readdir(subDir, { withFileTypes: true });
                        for (const subEntry of subEntries) {
                            if (subEntry.isFile()) {
                                const filePath = path.join(subDir, subEntry.name);
                                if (!isIgnored(filePath)) {
                                    totalFiles++;
                                    onFileEvent(FILE_EVENTS.ADD, path.resolve(filePath));
                                }
                            }
                        }
                    } catch {
                        logger.debug(`Could not read subfolder: ${subDir}`);
                    }
                    continue;
                }

                if (!entry.isFile()) continue;

                const filePath = path.join(folder, entry.name);
                if (isIgnored(filePath)) continue;

                totalFiles++;
                onFileEvent(FILE_EVENTS.ADD, path.resolve(filePath));
            }
        } catch (err) {
            logger.error(`Failed to scan folder ${folder}: ${(err as Error).message}`);
        }
    }

    logger.info(`Initial scan complete: ${totalFiles} existing file(s) queued for processing.`);
    return totalFiles;
}

/**
 * Check if a file path matches any of the ignored patterns.
 */
function isIgnored(filePath: string): boolean {
    const name = path.basename(filePath);
    return IGNORED_PATTERNS.some((pattern) => pattern.test(name));
}

/**
 * Gracefully stop the watcher.
 */
export async function stopWatching(watcher: FSWatcher | null): Promise<void> {
    if (watcher) {
        await watcher.close();
        logger.info('Watcher stopped.');
    }
}
