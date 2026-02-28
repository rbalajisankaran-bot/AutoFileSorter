/**
 * Notifier — sends Windows desktop toast notifications to keep the user
 * informed about file sorting actions taken by the agent.
 *
 * Uses node-notifier which maps to Windows Toast notifications on Win 10/11.
 * Notifications are fire-and-forget; failures are logged but never block
 * the main pipeline.
 */

import notifier from 'node-notifier';
import path from 'path';
import config from '../config/env';
import logger from '../utils/logger';
import { ACTIONS } from '../utils/constants';
import { ExecutionResult, FileMetadata, Action } from '../types';

// Human-friendly labels for each action type
const ACTION_LABELS: Record<Action, string> = {
    [ACTIONS.MOVE]: 'Moved',
    [ACTIONS.COPY]: 'Copied',
    [ACTIONS.REVIEW]: 'Sent to Review',
    [ACTIONS.QUARANTINE]: 'Quarantined',
    [ACTIONS.SKIP]: 'Skipped',
};

// Icon emojis mapped to action severity (used in the message body)
const ACTION_ICONS: Record<Action, string> = {
    [ACTIONS.MOVE]: '📁',
    [ACTIONS.COPY]: '📋',
    [ACTIONS.REVIEW]: '🔍',
    [ACTIONS.QUARANTINE]: '⚠️',
    [ACTIONS.SKIP]: '⏭️',
};

/**
 * Send a Windows toast notification about a completed file action.
 */
export function notifyAction(result: ExecutionResult, metadata: FileMetadata): void {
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
 */
export function notifyInfo(message: string): void {
    if (!config.notificationsEnabled) return;
    sendToast('Auto File Sorter', message);
}

/**
 * Send an error notification so the user knows something went wrong.
 */
export function notifyError(message: string): void {
    if (!config.notificationsEnabled) return;
    sendToast('Auto File Sorter — Error', message);
}

/**
 * Low-level toast sender. Wraps node-notifier and catches errors.
 */
function sendToast(title: string, message: string): void {
    try {
        notifier.notify(
            {
                title,
                message,
                appID: 'AutoFileSorter',
                sound: true,
                wait: false,
            },
            (err: Error | null) => {
                if (err) {
                    logger.debug(`Notification delivery error: ${err.message}`);
                }
            }
        );
        logger.debug(`Notification sent: ${title}`);
    } catch (err) {
        logger.debug(`Failed to send notification: ${(err as Error).message}`);
    }
}
