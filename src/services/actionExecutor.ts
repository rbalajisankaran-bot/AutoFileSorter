/**
 * Action Executor — carries out file operations decided by the AI engine.
 *
 * Safety guarantees:
 *   1. Files are NEVER deleted permanently.
 *   2. Name collisions are resolved by appending a counter suffix.
 *   3. Every action is recorded in an undo-history JSON log.
 *   4. Dry-run mode logs the planned action without touching the filesystem.
 */

import path from 'path';
import fs from 'fs-extra';
import config from '../config/env';
import { getSettings } from '../config/settingsManager';
import logger from '../utils/logger';
import { ACTIONS, UNDO_LOG_PATH } from '../utils/constants';
import { Decision, FileMetadata, ExecutionResult, UndoEntry } from '../types';
import { addToIndex, removeFromIndex } from './fileIndex';

// ── Undo history helpers ───────────────────────────────────────────

/**
 * Load the existing undo history from disk (or start fresh).
 */
async function loadUndoHistory(): Promise<UndoEntry[]> {
    try {
        const exists = await fs.pathExists(UNDO_LOG_PATH);
        if (!exists) return [];
        const data = await fs.readJson(UNDO_LOG_PATH);
        return Array.isArray(data) ? data : [];
    } catch {
        return [];
    }
}

/**
 * Append a single entry to the undo history file.
 */
async function recordUndo(entry: UndoEntry): Promise<void> {
    const history = await loadUndoHistory();
    history.push(entry);
    await fs.writeJson(UNDO_LOG_PATH, history, { spaces: 2 });
}

// ── Collision-safe destination path ────────────────────────────────

/**
 * If a file already exists at `destPath`, append a counter before the
 * extension until we find a free name.
 *
 * Example: report.pdf → report (1).pdf → report (2).pdf
 */
async function safeDestPath(destPath: string): Promise<string> {
    if (!(await fs.pathExists(destPath))) return destPath;

    const dir = path.dirname(destPath);
    const ext = path.extname(destPath);
    const base = path.basename(destPath, ext);

    let counter = 1;
    let candidate: string;
    do {
        candidate = path.join(dir, `${base} (${counter})${ext}`);
        counter++;
    } while (await fs.pathExists(candidate));

    logger.debug(`Name collision resolved: ${path.basename(destPath)} → ${path.basename(candidate)}`);
    return candidate;
}

// ── Core action handlers ───────────────────────────────────────────

/**
 * Move a file to the target directory.
 */
async function moveFile(sourcePath: string, targetDir: string): Promise<string> {
    await fs.ensureDir(targetDir);
    const destPath = await safeDestPath(path.join(targetDir, path.basename(sourcePath)));
    await fs.move(sourcePath, destPath);
    return destPath;
}

/**
 * Copy a file to the target directory (original stays in place).
 */
async function copyFile(sourcePath: string, targetDir: string): Promise<string> {
    await fs.ensureDir(targetDir);
    const destPath = await safeDestPath(path.join(targetDir, path.basename(sourcePath)));
    await fs.copy(sourcePath, destPath);
    return destPath;
}

// ── Public executor ────────────────────────────────────────────────

/**
 * Execute a decision returned by the AI decision engine.
 */
export async function execute(decision: Decision, metadata: FileMetadata): Promise<ExecutionResult> {
    const { action, destination, reason } = decision;
    const sourcePath = metadata.fullPath;

    // Build the result skeleton
    const result: ExecutionResult = {
        action,
        source: sourcePath,
        destination: null,
        reason,
        timestamp: new Date().toISOString(),
    };

    // ── Skip ─────────────────────────────────────────────────────────
    if (action === ACTIONS.SKIP) {
        logger.info(`SKIP: "${metadata.fileName}" — ${reason}`);
        return result;
    }

    // Read current folder paths from settings (runtime-mutable via dashboard)
    const settings = getSettings();

    // Resolve the actual target directory based on action type
    let targetDir: string;
    switch (action) {
        case ACTIONS.REVIEW:
            targetDir = settings.reviewFolder;
            break;
        case ACTIONS.QUARANTINE:
            targetDir = settings.quarantineFolder;
            break;
        case ACTIONS.MOVE:
        case ACTIONS.COPY:
            targetDir = path.join(settings.sortDestination, destination);
            break;
        default:
            logger.error(`Unknown action "${action}" for file: ${sourcePath}`);
            return result;
    }

    // ── Dry-run mode ─────────────────────────────────────────────────
    if (config.dryRun) {
        logger.info(`DRY-RUN | ${action.toUpperCase()}: "${metadata.fileName}" → ${targetDir} — ${reason}`);
        result.destination = targetDir;
        return result;
    }

    // ── Execute the real operation ───────────────────────────────────
    try {
        let finalPath: string | undefined;

        switch (action) {
            case ACTIONS.MOVE:
            case ACTIONS.REVIEW:
            case ACTIONS.QUARANTINE:
                finalPath = await moveFile(sourcePath, targetDir);
                break;
            case ACTIONS.COPY:
                finalPath = await copyFile(sourcePath, targetDir);
                break;
        }

        result.destination = finalPath || null;

        // Record undo entry
        if (finalPath) {
            await recordUndo({
                action,
                source: sourcePath,
                destination: finalPath,
                reason,
                timestamp: result.timestamp,
            });

            // Add to search index
            addToIndex(metadata, decision, finalPath);
        }

        logger.info(`${action.toUpperCase()}: "${metadata.fileName}" → ${finalPath}`);
    } catch (err) {
        const error = err as Error;
        logger.error(`Failed to ${action} "${metadata.fileName}": ${error.message}`);
        result.error = error.message;
    }

    return result;
}

/**
 * Undo the most recent action by reversing the file operation.
 */
export async function undoLast(): Promise<UndoEntry | null> {
    const history = await loadUndoHistory();
    if (history.length === 0) {
        logger.info('Undo history is empty — nothing to reverse.');
        return null;
    }

    const last = history.pop()!;

    // Only move-based actions can be reversed (copy leaves original intact)
    if (([ACTIONS.MOVE, ACTIONS.REVIEW, ACTIONS.QUARANTINE] as string[]).includes(last.action)) {
        try {
            await fs.move(last.destination, last.source);
            removeFromIndex(last.destination);
            logger.info(`UNDO: moved "${path.basename(last.destination)}" back to ${last.source}`);
        } catch (err) {
            logger.error(`UNDO failed: ${(err as Error).message}`);
            history.push(last); // put it back so the user can retry
        }
    } else if (last.action === ACTIONS.COPY) {
        // For copies, remove the copied file (the original was never touched)
        try {
            await fs.remove(last.destination);
            removeFromIndex(last.destination);
            logger.info(`UNDO: removed copy at ${last.destination}`);
        } catch (err) {
            logger.error(`UNDO failed: ${(err as Error).message}`);
            history.push(last);
        }
    }

    await fs.writeJson(UNDO_LOG_PATH, history, { spaces: 2 });
    return last;
}
