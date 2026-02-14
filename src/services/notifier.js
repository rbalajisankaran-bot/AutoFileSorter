/**
 * Notifier — sends Windows desktop toast notifications to keep the user
 * informed about file sorting actions taken by the agent.
 *
 * Uses node-notifier which maps to Windows Toast notifications on Win 10/11.
 * Notifications are fire-and-forget; failures are logged but never block
 * the main pipeline.
 */

const notifier = require('node-notifier');
const path = require('path');
const config = require('../config/env');
const logger = require('../utils/logger');
const { ACTIONS } = require('../utils/constants');

// Human-friendly labels for each action type
const ACTION_LABELS = {
  [ACTIONS.MOVE]: 'Moved',
  [ACTIONS.COPY]: 'Copied',
  [ACTIONS.REVIEW]: 'Sent to Review',
  [ACTIONS.QUARANTINE]: 'Quarantined',
  [ACTIONS.SKIP]: 'Skipped',
};

// Icon emojis mapped to action severity (used in the message body)
const ACTION_ICONS = {
  [ACTIONS.MOVE]: '📁',
  [ACTIONS.COPY]: '📋',
  [ACTIONS.REVIEW]: '🔍',
  [ACTIONS.QUARANTINE]: '⚠️',
  [ACTIONS.SKIP]: '⏭️',
};

/**
 * Send a Windows toast notification about a completed file action.
 *
 * @param {object} result    Output from actionExecutor.execute()
 * @param {object} metadata  Output from fileAnalyzer.analyzeFile()
 */
function notifyAction(result, metadata) {
  if (!config.notificationsEnabled) return;

  const label = ACTION_LABELS[result.action] || result.action;
  const icon = ACTION_ICONS[result.action] || '';
  const fileName = metadata.fileName;

  const title = `Auto File Sorter — ${label}`;

  let message = `${icon} ${fileName}`;
  if (result.destination) {
    message += `\n→ ${path.basename(path.dirname(result.destination))}\\${path.basename(result.destination)}`;
  }
  if (result.reason) {
    message += `\n${result.reason}`;
  }

  sendToast(title, message);
}

/**
 * Send a generic informational notification.
 *
 * @param {string} message  The notification body text.
 */
function notifyInfo(message) {
  if (!config.notificationsEnabled) return;
  sendToast('Auto File Sorter', message);
}

/**
 * Send an error notification so the user knows something went wrong.
 *
 * @param {string} message  Error description.
 */
function notifyError(message) {
  if (!config.notificationsEnabled) return;
  sendToast('Auto File Sorter — Error', message);
}

/**
 * Low-level toast sender. Wraps node-notifier and catches errors.
 *
 * @param {string} title    Toast title.
 * @param {string} message  Toast body.
 */
function sendToast(title, message) {
  try {
    notifier.notify(
      {
        title,
        message,
        appID: 'AutoFileSorter',
        sound: true,
        wait: false,
      },
      (err) => {
        if (err) {
          logger.debug(`Notification delivery error: ${err.message}`);
        }
      }
    );
    logger.debug(`Notification sent: ${title}`);
  } catch (err) {
    logger.debug(`Failed to send notification: ${err.message}`);
  }
}

module.exports = { notifyAction, notifyInfo, notifyError };
