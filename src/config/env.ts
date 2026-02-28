/**
 * Loads and validates environment variables.
 * Call this once at application startup before accessing any config.
 */

import path from 'path';
import dotenv from 'dotenv';
import { AppConfig } from '../types';

// Load .env from project root
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

/**
 * Read an env var with an optional default. Throws if required and missing.
 */
function env(key: string): string;
function env(key: string, defaultValue: string): string;
function env(key: string, defaultValue?: string): string {
    const value = process.env[key];
    // Treat empty strings as unset so defaults can kick in
    if (value !== undefined && value !== '') return value;
    if (defaultValue !== undefined) return defaultValue;
    throw new Error(`Missing required environment variable: ${key}`);
}

const config: AppConfig = Object.freeze({
    // AI
    geminiApiKey: env('GEMINI_API_KEY'),
    geminiModel: env('GEMINI_MODEL', 'gemini-2.0-flash'),

    // Folders
    watchFolders: env('WATCH_FOLDERS', '')
        .split(',')
        .map((f) => f.trim())
        .filter(Boolean),
    sortDestination: env('SORT_DESTINATION', path.join(process.env.USERPROFILE || '', 'SortedFiles')),
    reviewFolder: env('REVIEW_FOLDER', path.join(process.env.USERPROFILE || '', 'SortedFiles', '_Review')),
    quarantineFolder: env('QUARANTINE_FOLDER', path.join(process.env.USERPROFILE || '', 'SortedFiles', '_Quarantine')),

    // Behaviour
    minFileAgeSeconds: parseInt(env('MIN_FILE_AGE_SECONDS', '5'), 10),
    logLevel: env('LOG_LEVEL', 'info'),
    notificationsEnabled: env('NOTIFICATIONS_ENABLED', 'true') === 'true',
    dryRun: env('DRY_RUN', 'false') === 'true',
    scanExisting: env('SCAN_EXISTING', 'true') === 'true',
    localRules: env('LOCAL_RULES', 'true') === 'true',
    apiPort: parseInt(env('API_PORT', '3847'), 10),
});

export default config;
