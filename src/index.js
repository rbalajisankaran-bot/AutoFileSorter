/**
 * AI Auto File Sorter — Main Agent Loop
 *
 * This is the entry point. It boots the agent, starts folder watchers,
 * and orchestrates the full pipeline for every detected file event:
 *
 *   file event → metadata extraction → AI decision → action execution → notification
 *
 * The agent runs indefinitely as a background process until stopped
 * with Ctrl+C (SIGINT) or SIGTERM.
 */

const config = require('./config/env');
const logger = require('./utils/logger');
const { ACTIONS } = require('./utils/constants');
const { resolveWatchFolders } = require('./config/folders');
const { startWatching, stopWatching } = require('./watchers/folderWatcher');
const { analyzeFile } = require('./services/fileAnalyzer');
const { getDecision } = require('./services/aiDecisionEngine');
const { execute } = require('./services/actionExecutor');
const { notifyAction, notifyInfo, notifyError } = require('./services/notifier');

// Confidence threshold — below this the file goes to Review regardless of AI suggestion
const CONFIDENCE_THRESHOLD = 0.6;

// Simple in-memory set to avoid processing the same file twice concurrently
const processing = new Set();

// Reference to the active watcher (used for graceful shutdown)
let watcher = null;

// ── File event pipeline ────────────────────────────────────────────

/**
 * Process a single file event end-to-end.
 * This is the core pipeline that every detected file passes through.
 */
async function handleFileEvent(eventType, filePath) {
  // Guard against duplicate concurrent processing of the same file
  if (processing.has(filePath)) {
    logger.debug(`Already processing, skipping duplicate event: ${filePath}`);
    return;
  }

  processing.add(filePath);

  try {
    // Step 1 — Extract metadata
    const metadata = await analyzeFile(filePath);

    // Step 2 — Ask the AI for a decision
    let decision = await getDecision(metadata);

    // Step 3 — Override low-confidence decisions to "review"
    if (decision.confidence < CONFIDENCE_THRESHOLD && decision.action !== ACTIONS.SKIP) {
      logger.info(
        `Low confidence (${decision.confidence}) for "${metadata.fileName}" — overriding to review.`
      );
      decision = {
        action: ACTIONS.REVIEW,
        destination: '_Review',
        reason: `AI confidence too low (${decision.confidence}). Original suggestion: ${decision.action} → ${decision.destination}. ${decision.reason}`,
        confidence: decision.confidence,
      };
    }

    // Step 4 — Execute the action (or log in dry-run mode)
    const result = await execute(decision, metadata);

    // Step 5 — Notify the user
    if (result.error) {
      notifyError(`Failed to process ${metadata.fileName}: ${result.error}`);
    } else {
      notifyAction(result, metadata);
    }
  } catch (err) {
    logger.error(`Pipeline error for "${filePath}": ${err.message}`);
    notifyError(`Error processing file: ${err.message}`);
  } finally {
    processing.delete(filePath);
  }
}

// ── Agent lifecycle ────────────────────────────────────────────────

/**
 * Boot the agent: validate config, resolve folders, start watchers.
 */
async function start() {
  logger.info('=== AI Auto File Sorter Agent ===');
  logger.info(`Mode: ${config.dryRun ? 'DRY-RUN (no files will be moved)' : 'LIVE'}`);
  logger.info(`AI model: ${config.geminiModel}`);
  logger.info(`Sort destination: ${config.sortDestination}`);
  logger.info(`Notifications: ${config.notificationsEnabled ? 'ON' : 'OFF'}`);

  // Resolve and validate watch folders
  const folders = await resolveWatchFolders();
  logger.info(`Watching ${folders.length} folder(s): ${folders.join(', ')}`);

  // Start the file watcher
  watcher = startWatching(folders, handleFileEvent);

  notifyInfo(`Agent started — watching ${folders.length} folder(s).`);
}

/**
 * Gracefully shut down: close watchers, flush logs.
 */
async function shutdown(signal) {
  logger.info(`\nReceived ${signal}. Shutting down gracefully...`);

  // Wait for any in-flight file processing to finish (best-effort, 5s max)
  const deadline = Date.now() + 5000;
  while (processing.size > 0 && Date.now() < deadline) {
    logger.info(`Waiting for ${processing.size} file(s) to finish processing...`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  await stopWatching(watcher);
  notifyInfo('Agent stopped.');
  logger.info('Agent stopped. Goodbye.');
  process.exit(0);
}

// Listen for termination signals
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// Catch unhandled errors so the agent doesn't crash silently
process.on('uncaughtException', (err) => {
  logger.error(`Uncaught exception: ${err.message}`);
  notifyError(`Agent crashed: ${err.message}`);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  logger.error(`Unhandled rejection: ${reason}`);
});

// ── Launch ─────────────────────────────────────────────────────────

start().catch((err) => {
  logger.error(`Fatal startup error: ${err.message}`);
  notifyError(`Agent failed to start: ${err.message}`);
  process.exit(1);
});
