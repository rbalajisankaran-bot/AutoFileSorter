/**
 * Shared type definitions for the AI Auto File Sorter.
 */

// ── Action types ───────────────────────────────────────────────────

export const ACTIONS = {
    MOVE: 'move',
    COPY: 'copy',
    REVIEW: 'review',
    QUARANTINE: 'quarantine',
    SKIP: 'skip',
} as const;

export type Action = (typeof ACTIONS)[keyof typeof ACTIONS];

// ── File event types ───────────────────────────────────────────────

export const FILE_EVENTS = {
    ADD: 'add',
    CHANGE: 'change',
} as const;

export type FileEvent = (typeof FILE_EVENTS)[keyof typeof FILE_EVENTS];

// ── Log levels ─────────────────────────────────────────────────────

export const LOG_LEVELS: Record<string, number> = {
    debug: 0,
    info: 1,
    warn: 2,
    error: 3,
};

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

// ── File metadata (output of analyzeFile) ──────────────────────────

export interface FileMetadata {
    fileName: string;
    extension: string;
    mimeType: string;
    sizeBytes: number;
    sizeHuman: string;
    createdAt: string;
    modifiedAt: string;
    accessedAt: string;
    parentFolder: string;
    fullPath: string;
}

// ── Decision (from AI or local rules) ──────────────────────────────

export interface Decision {
    action: Action;
    destination: string;
    reason: string;
    confidence: number;
}

// ── Execution result ───────────────────────────────────────────────

export interface ExecutionResult {
    action: Action;
    source: string;
    destination: string | null;
    reason: string;
    timestamp: string;
    error?: string;
}

// ── Undo history entry ─────────────────────────────────────────────

export interface UndoEntry {
    action: Action;
    source: string;
    destination: string;
    reason: string;
    timestamp: string;
}

// ── App configuration ──────────────────────────────────────────────

export interface AppConfig {
    geminiApiKey: string;
    geminiModel: string;
    watchFolders: string[];
    sortDestination: string;
    reviewFolder: string;
    quarantineFolder: string;
    minFileAgeSeconds: number;
    logLevel: string;
    notificationsEnabled: boolean;
    dryRun: boolean;
}

// ── Local rule shapes ──────────────────────────────────────────────

export interface ExtensionRule {
    destination: string;
    reason: string;
}

export interface FilenamePattern {
    test: RegExp;
    destination: string;
    reason: string;
}

// ── File event callback ────────────────────────────────────────────

export type FileEventCallback = (eventType: string, filePath: string) => void;
