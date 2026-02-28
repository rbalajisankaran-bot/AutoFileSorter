/**
 * AI Auto File Sorter — Main Agent Loop
 *
 * This is the entry point. It boots the agent, starts folder watchers,
 * and orchestrates the full pipeline for every detected file event:
 *
 *   file event → metadata extraction → local rules / AI decision → action execution → notification
 *
 * Two processing modes:
 *   - **Bulk (initial scan):** Existing files → batch AI calls (10 per request)
 *   - **Live (watcher):** New files → local rules first, then single AI call as fallback
 *
 * The agent runs indefinitely as a background process until stopped
 * with Ctrl+C (SIGINT) or SIGTERM.
 */

import config from './config/env';
import logger from './utils/logger';
import { ACTIONS } from './utils/constants';
import { resolveWatchFolders } from './config/folders';
import { startWatching, stopWatching, scanExistingFiles } from './watchers/folderWatcher';
import { analyzeFile } from './services/fileAnalyzer';
import { getDecision, getBatchDecisions } from './services/aiDecisionEngine';
import { getLocalDecision } from './services/localRules';
import { execute } from './services/actionExecutor';
import { notifyAction, notifyInfo, notifyError } from './services/notifier';
import { initIndex, closeIndex } from './services/fileIndex';
import { startServer, stopServer } from './server/webServer';
import { Decision, FileMetadata } from './types';
import { FSWatcher } from 'chokidar';

// Confidence threshold — below this the file goes to Review regardless of AI suggestion
const CONFIDENCE_THRESHOLD = 0.6;

// Simple in-memory set to avoid processing the same file twice concurrently
const processing = new Set<string>();

// Reference to the active watcher (used for graceful shutdown)
let watcher: FSWatcher | null = null;

// ── Decision helpers ───────────────────────────────────────────────

/**
 * Apply confidence threshold: low-confidence decisions get overridden to review.
 */
function applyConfidenceThreshold(decision: Decision, fileName: string): Decision {
    if (decision.confidence < CONFIDENCE_THRESHOLD && decision.action !== ACTIONS.SKIP) {
        logger.info(
            `Low confidence (${decision.confidence}) for "${fileName}" — overriding to review.`
        );
        return {
            action: ACTIONS.REVIEW,
            destination: '_Review',
            reason: `AI confidence too low (${decision.confidence}). Original: ${decision.action} → ${decision.destination}. ${decision.reason}`,
            confidence: decision.confidence,
        };
    }
    return decision;
}

/**
 * Execute a decision and send notification.
 */
async function executeAndNotify(decision: Decision, metadata: FileMetadata): Promise<void> {
    const result = await execute(decision, metadata);

    if (result.error) {
        notifyError(`Failed to process ${metadata.fileName}: ${result.error}`);
    } else {
        notifyAction(result, metadata);
    }
}

// ── Live file event pipeline ───────────────────────────────────────

/**
 * Process a single file event end-to-end (live watcher).
 * Uses local rules first (if enabled), then AI as fallback.
 */
async function handleFileEvent(_eventType: string, filePath: string): Promise<void> {
    // Guard against duplicate concurrent processing of the same file
    if (processing.has(filePath)) {
        logger.debug(`Already processing, skipping duplicate event: ${filePath}`);
        return;
    }

    processing.add(filePath);

    try {
        // Step 1 — Extract metadata
        const metadata = await analyzeFile(filePath);

        // Step 2 — Try local rules first (if enabled)
        let decision: Decision | null = null;

        if (config.localRules) {
            decision = getLocalDecision(metadata);
        }

        // Step 3 — Fall back to AI if no local rule matched
        if (!decision) {
            decision = await getDecision(metadata);
            decision = applyConfidenceThreshold(decision, metadata.fileName);
        }

        // Step 4 — Execute and notify
        await executeAndNotify(decision, metadata);
    } catch (err) {
        logger.error(`Pipeline error for "${filePath}": ${(err as Error).message}`);
        notifyError(`Error processing file: ${(err as Error).message}`);
    } finally {
        processing.delete(filePath);
    }
}

// ── Bulk scan pipeline ─────────────────────────────────────────────

/**
 * Process all existing files in the watched folders.
 * Uses local rules for obvious types, then batch AI calls for the rest.
 */
async function processExistingFiles(folders: string[]): Promise<void> {
    logger.info('Initial scan enabled — processing existing files...');

    // Collect all file paths from the scan
    const filePaths: string[] = [];
    await scanExistingFiles(folders, (_event, filePath) => {
        filePaths.push(filePath);
    });

    if (filePaths.length === 0) {
        logger.info('Initial scan processing complete.');
        return;
    }

    logger.info(`Processing ${filePaths.length} existing file(s)...`);

    // Step 1 — Extract metadata for all files
    const metadataList: FileMetadata[] = [];
    for (const filePath of filePaths) {
        try {
            const metadata = await analyzeFile(filePath);
            metadataList.push(metadata);
        } catch (err) {
            logger.warn(`Skipping file (analysis failed): ${filePath} — ${(err as Error).message}`);
        }
    }

    // Step 2 — Split into local-rule matches and AI-needed files
    const localMatched: { metadata: FileMetadata; decision: Decision }[] = [];
    const needsAI: FileMetadata[] = [];

    for (const metadata of metadataList) {
        if (config.localRules) {
            const localDecision = getLocalDecision(metadata);
            if (localDecision) {
                localMatched.push({ metadata, decision: localDecision });
                continue;
            }
        }
        needsAI.push(metadata);
    }

    if (localMatched.length > 0) {
        logger.info(`Local rules matched ${localMatched.length} file(s) — processing immediately.`);
    }
    if (needsAI.length > 0) {
        logger.info(`${needsAI.length} file(s) need AI classification — using batch mode.`);
    }

    // Step 3 — Execute local-rule matches
    for (const { metadata, decision } of localMatched) {
        try {
            await executeAndNotify(decision, metadata);
        } catch (err) {
            logger.error(`Failed to execute local decision for "${metadata.fileName}": ${(err as Error).message}`);
        }
    }

    // Step 4 — Batch AI for remaining files
    if (needsAI.length > 0) {
        const batchResults = await getBatchDecisions(needsAI);

        for (const metadata of needsAI) {
            let decision = batchResults.get(metadata.fullPath);
            if (!decision) {
                decision = {
                    action: ACTIONS.REVIEW,
                    destination: '_Review',
                    reason: 'No AI decision returned for this file.',
                    confidence: 0,
                };
            }

            decision = applyConfidenceThreshold(decision, metadata.fileName);

            try {
                await executeAndNotify(decision, metadata);
            } catch (err) {
                logger.error(`Failed to execute AI decision for "${metadata.fileName}": ${(err as Error).message}`);
            }
        }
    }

    logger.info('Initial scan processing complete.');
}

// ── Agent lifecycle ────────────────────────────────────────────────

/**
 * Boot the agent: validate config, resolve folders, start watchers.
 */
async function start(): Promise<void> {
    logger.info('=== AI Auto File Sorter Agent ===');
    logger.info(`Mode: ${config.dryRun ? 'DRY-RUN (no files will be moved)' : 'LIVE'}`);
    logger.info(`AI model: ${config.geminiModel}`);
    logger.info(`Sort destination: ${config.sortDestination}`);
    logger.info(`Notifications: ${config.notificationsEnabled ? 'ON' : 'OFF'}`);
    logger.info(`Local rules: ${config.localRules ? 'ON' : 'OFF'}`);
    logger.info(`Scan existing: ${config.scanExisting ? 'ON' : 'OFF'}`);

    // Resolve and validate watch folders
    const folders = await resolveWatchFolders();
    logger.info(`Watching ${folders.length} folder(s): ${folders.join(', ')}`);

    // Initialize the file index database
    await initIndex();
    logger.info('File index ready.');

    // Process existing files first (if enabled)
    if (config.scanExisting) {
        await processExistingFiles(folders);
    }

    // Start the live file watcher
    logger.info(`Starting watcher on ${folders.length} folder(s)...`);
    watcher = startWatching(folders, handleFileEvent);

    // Start the search dashboard web server
    startServer();

    notifyInfo(`Agent started — watching ${folders.length} folder(s).`);
}

/**
 * Gracefully shut down: close watchers, flush logs.
 */
async function shutdown(signal: string): Promise<void> {
    logger.info(`\nReceived ${signal}. Shutting down gracefully...`);

    // Wait for any in-flight file processing to finish (best-effort, 5s max)
    const deadline = Date.now() + 5000;
    while (processing.size > 0 && Date.now() < deadline) {
        logger.info(`Waiting for ${processing.size} file(s) to finish processing...`);
        await new Promise((resolve) => setTimeout(resolve, 500));
    }

    await stopWatching(watcher);
    await stopServer();
    closeIndex();
    notifyInfo('Agent stopped.');
    logger.info('Agent stopped. Goodbye.');
    process.exit(0);
}

// Listen for termination signals
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// Catch unhandled errors so the agent doesn't crash silently
process.on('uncaughtException', (err: Error) => {
    logger.error(`Uncaught exception: ${err.message}`);
    notifyError(`Agent crashed: ${err.message}`);
    process.exit(1);
});

process.on('unhandledRejection', (reason: unknown) => {
    logger.error(`Unhandled rejection: ${reason}`);
});

// ── Launch ─────────────────────────────────────────────────────────

start().catch((err: Error) => {
    logger.error(`Fatal startup error: ${err.message}`);
    notifyError(`Agent failed to start: ${err.message}`);
    process.exit(1);
});
