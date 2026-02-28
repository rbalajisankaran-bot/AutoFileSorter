/**
 * Settings Manager — runtime-mutable folder settings with persistence.
 *
 * On startup, loads `logs/settings.json` (if it exists) to override the
 * frozen defaults from env.ts. When the user updates settings via the
 * dashboard, changes are persisted to the JSON file and take effect
 * immediately (watchers are restarted, executor reads new paths).
 *
 * This module is the SINGLE SOURCE OF TRUTH for folder paths at runtime.
 */

import path from 'path';
import fs from 'fs-extra';
import config from './env';
import logger from '../utils/logger';
import { FolderSettings } from '../types';

const SETTINGS_FILE = path.join(__dirname, '..', '..', 'logs', 'settings.json');

// In-memory current settings
let currentSettings: FolderSettings;

// Callback invoked when watch folders change (set by the orchestrator)
let onWatchFoldersChanged: ((folders: string[]) => Promise<void>) | null = null;

// ── Initialisation ─────────────────────────────────────────────────

/**
 * Build the default settings from the frozen env config.
 */
function getDefaults(): FolderSettings {
    return {
        watchFolders: config.watchFolders,
        sortDestination: config.sortDestination,
        reviewFolder: config.reviewFolder,
        quarantineFolder: config.quarantineFolder,
    };
}

/**
 * Load settings from disk, falling back to env defaults.
 * Call this once at startup, before any other module reads folder paths.
 */
export async function loadSettings(): Promise<FolderSettings> {
    const defaults = getDefaults();

    try {
        const exists = await fs.pathExists(SETTINGS_FILE);
        if (exists) {
            const saved = await fs.readJson(SETTINGS_FILE);
            currentSettings = {
                watchFolders: Array.isArray(saved.watchFolders) && saved.watchFolders.length > 0
                    ? saved.watchFolders
                    : defaults.watchFolders,
                sortDestination: saved.sortDestination || defaults.sortDestination,
                reviewFolder: saved.reviewFolder || defaults.reviewFolder,
                quarantineFolder: saved.quarantineFolder || defaults.quarantineFolder,
            };
            logger.info('Loaded folder settings from settings.json');
        } else {
            currentSettings = defaults;
            logger.info('No settings.json found — using .env defaults.');
        }
    } catch (err) {
        logger.warn(`Failed to read settings.json, using defaults: ${(err as Error).message}`);
        currentSettings = defaults;
    }

    return currentSettings;
}

// ── Getters ────────────────────────────────────────────────────────

/**
 * Return the current folder settings (in-memory).
 */
export function getSettings(): FolderSettings {
    if (!currentSettings) {
        // Fallback if called before loadSettings (shouldn't happen)
        currentSettings = getDefaults();
    }
    return currentSettings;
}

// ── Updaters ───────────────────────────────────────────────────────

/**
 * Register a callback to be invoked when watch folders change.
 * The orchestrator (index.ts) uses this to restart chokidar.
 */
export function onWatchFoldersChange(callback: (folders: string[]) => Promise<void>): void {
    onWatchFoldersChanged = callback;
}

/**
 * Validate that all provided folder paths are non-empty strings.
 * Returns an array of validation errors (empty = all good).
 */
function validateSettings(settings: FolderSettings): string[] {
    const errors: string[] = [];

    if (!Array.isArray(settings.watchFolders) || settings.watchFolders.length === 0) {
        errors.push('At least one watch folder is required.');
    }

    if (!settings.sortDestination || settings.sortDestination.trim() === '') {
        errors.push('Sort destination cannot be empty.');
    }

    if (!settings.reviewFolder || settings.reviewFolder.trim() === '') {
        errors.push('Review folder cannot be empty.');
    }

    if (!settings.quarantineFolder || settings.quarantineFolder.trim() === '') {
        errors.push('Quarantine folder cannot be empty.');
    }

    return errors;
}

/**
 * Update settings, persist to disk, and trigger watcher restart if needed.
 * Throws on validation failure.
 */
export async function updateSettings(newSettings: FolderSettings): Promise<FolderSettings> {
    // Normalise paths
    const normalised: FolderSettings = {
        watchFolders: newSettings.watchFolders
            .map((f) => f.trim())
            .filter(Boolean)
            .map((f) => path.resolve(f)),
        sortDestination: path.resolve(newSettings.sortDestination.trim()),
        reviewFolder: path.resolve(newSettings.reviewFolder.trim()),
        quarantineFolder: path.resolve(newSettings.quarantineFolder.trim()),
    };

    // Validate
    const errors = validateSettings(normalised);
    if (errors.length > 0) {
        throw new Error(errors.join(' '));
    }

    // Check if watch folders changed
    const oldWatchFolders = currentSettings.watchFolders;
    const watchFoldersChanged =
        JSON.stringify(oldWatchFolders.sort()) !== JSON.stringify(normalised.watchFolders.sort());

    // Update in-memory
    currentSettings = normalised;

    // Persist to disk
    await fs.ensureDir(path.dirname(SETTINGS_FILE));
    await fs.writeJson(SETTINGS_FILE, currentSettings, { spaces: 2 });
    logger.info('Settings saved to settings.json');

    // Restart watchers if watch folders changed
    if (watchFoldersChanged && onWatchFoldersChanged) {
        logger.info('Watch folders changed — restarting watcher...');
        await onWatchFoldersChanged(normalised.watchFolders);
    }

    return currentSettings;
}
