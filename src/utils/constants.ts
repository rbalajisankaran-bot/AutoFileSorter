/**
 * Shared constants used across the application.
 */

import path from 'path';
import { ACTIONS, FILE_EVENTS, LOG_LEVELS } from '../types';

// Re-export from types for convenience
export { ACTIONS, FILE_EVENTS, LOG_LEVELS };

// Default undo-history file location
export const UNDO_LOG_PATH: string = path.join(__dirname, '..', '..', 'logs', 'undo-history.json');

// Default log file location
export const LOG_FILE_PATH: string = path.join(__dirname, '..', '..', 'logs', 'agent.log');
