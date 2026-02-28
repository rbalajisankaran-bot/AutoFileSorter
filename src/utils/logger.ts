/**
 * Simple file + console logger with configurable log levels.
 * Writes timestamped entries to both stdout and logs/agent.log.
 */

import fs from 'fs-extra';
import path from 'path';
import { LOG_LEVELS, LOG_FILE_PATH } from './constants';

// Ensure the logs directory exists on startup
fs.ensureDirSync(path.dirname(LOG_FILE_PATH));

// Resolve the active log level from the environment (default: info)
const activeLevel: number = LOG_LEVELS[process.env.LOG_LEVEL || ''] ?? LOG_LEVELS.info;

/**
 * Format a log line with ISO timestamp and level tag.
 */
function formatMessage(level: string, message: string): string {
    const timestamp = new Date().toISOString();
    return `[${timestamp}] [${level.toUpperCase()}] ${message}`;
}

/**
 * Core log writer — prints to console and appends to log file.
 */
function log(level: string, message: string): void {
    if ((LOG_LEVELS[level] ?? 0) < activeLevel) return;

    const line = formatMessage(level, message);

    // Console output with colour hints
    switch (level) {
        case 'error':
            console.error(line);
            break;
        case 'warn':
            console.warn(line);
            break;
        default:
            console.log(line);
    }

    // Append to log file (fire-and-forget)
    fs.appendFile(LOG_FILE_PATH, line + '\n').catch(() => { });
}

const logger = {
    debug: (msg: string): void => log('debug', msg),
    info: (msg: string): void => log('info', msg),
    warn: (msg: string): void => log('warn', msg),
    error: (msg: string): void => log('error', msg),
};

export default logger;
