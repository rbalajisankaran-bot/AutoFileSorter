/**
 * Shared constants used across the application.
 */

const path = require('path');

// Supported AI actions the decision engine may return
const ACTIONS = Object.freeze({
  MOVE: 'move',
  COPY: 'copy',
  REVIEW: 'review',
  QUARANTINE: 'quarantine',
  SKIP: 'skip',
});

// File-event types emitted by the watcher
const FILE_EVENTS = Object.freeze({
  ADD: 'add',
  CHANGE: 'change',
});

// Log levels in ascending severity
const LOG_LEVELS = Object.freeze({
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
});

// Default undo-history file location
const UNDO_LOG_PATH = path.join(__dirname, '..', '..', 'logs', 'undo-history.json');

// Default log file location
const LOG_FILE_PATH = path.join(__dirname, '..', '..', 'logs', 'agent.log');

module.exports = {
  ACTIONS,
  FILE_EVENTS,
  LOG_LEVELS,
  UNDO_LOG_PATH,
  LOG_FILE_PATH,
};
