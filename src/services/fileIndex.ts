/**
 * File Index — SQLite-backed index that tracks every file the agent processes.
 *
 * Uses sql.js (WASM-based SQLite) for zero native dependencies — bundles
 * cleanly into a standalone .exe without external files.
 *
 * Features:
 *   - Automatic indexing on every move/copy/review/quarantine
 *   - Full-text search across file names, categories, and AI reasons
 *   - Filter by extension, category, date range
 *   - Stats dashboard (files per category, per extension)
 *   - Persists to disk as `logs/file-index.db`
 */

import fs from 'fs-extra';
import path from 'path';
import initSqlJs, { Database } from 'sql.js';
import logger from '../utils/logger';
import { IndexedFile, SearchResult, IndexStats, Decision, FileMetadata } from '../types';

// Database file path — stored in logs/ alongside other data
const DB_DIR = path.join(__dirname, '..', '..', 'logs');
const DB_PATH = path.join(DB_DIR, 'file-index.db');

// Singleton database instance
let db: Database | null = null;

/**
 * Initialize the SQLite database. Creates tables on first run,
 * loads existing database from disk on subsequent runs.
 */
export async function initIndex(): Promise<void> {
    const SQL = await initSqlJs();

    fs.ensureDirSync(DB_DIR);

    // Load existing database or create new
    if (fs.existsSync(DB_PATH)) {
        const buffer = fs.readFileSync(DB_PATH);
        db = new SQL.Database(buffer);
        logger.debug('File index loaded from disk.');
    } else {
        db = new SQL.Database();
        logger.info('Created new file index database.');
    }

    // Create tables (idempotent)
    db.run(`
    CREATE TABLE IF NOT EXISTS files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_name TEXT NOT NULL,
      extension TEXT,
      mime_type TEXT,
      size_bytes INTEGER,
      category TEXT,
      ai_reason TEXT,
      confidence REAL,
      original_path TEXT NOT NULL,
      current_path TEXT NOT NULL,
      action TEXT NOT NULL,
      sorted_at TEXT NOT NULL,
      tags TEXT DEFAULT ''
    )
  `);

    // Indexes for common queries
    db.run('CREATE INDEX IF NOT EXISTS idx_extension ON files(extension)');
    db.run('CREATE INDEX IF NOT EXISTS idx_category ON files(category)');
    db.run('CREATE INDEX IF NOT EXISTS idx_sorted_at ON files(sorted_at)');
    db.run('CREATE INDEX IF NOT EXISTS idx_file_name ON files(file_name)');

    // Save to disk
    saveToDisk();

    logger.debug('File index initialized.');
}

/**
 * Persist the in-memory database to disk.
 */
function saveToDisk(): void {
    if (!db) return;
    try {
        const data = db.export();
        const buffer = Buffer.from(data);
        fs.writeFileSync(DB_PATH, buffer);
    } catch (err) {
        logger.error(`Failed to save index to disk: ${(err as Error).message}`);
    }
}

/**
 * Add a file to the index after a successful sort operation.
 */
export function addToIndex(
    metadata: FileMetadata,
    decision: Decision,
    finalPath: string
): void {
    if (!db) {
        logger.warn('File index not initialized — skipping index write.');
        return;
    }

    try {
        db.run(
            `INSERT INTO files (file_name, extension, mime_type, size_bytes, category, ai_reason, confidence, original_path, current_path, action, sorted_at, tags)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                metadata.fileName,
                metadata.extension,
                metadata.mimeType,
                metadata.sizeBytes,
                decision.destination,
                decision.reason,
                decision.confidence,
                metadata.fullPath,
                finalPath,
                decision.action,
                new Date().toISOString(),
                generateTags(metadata, decision),
            ]
        );

        saveToDisk();
        logger.debug(`Indexed: "${metadata.fileName}" → ${decision.destination}`);
    } catch (err) {
        logger.error(`Failed to index "${metadata.fileName}": ${(err as Error).message}`);
    }
}

/**
 * Remove a file from the index (used during undo).
 */
export function removeFromIndex(currentPath: string): void {
    if (!db) return;

    try {
        db.run('DELETE FROM files WHERE current_path = ?', [currentPath]);
        saveToDisk();
        logger.debug(`Removed from index: ${currentPath}`);
    } catch (err) {
        logger.error(`Failed to remove from index: ${(err as Error).message}`);
    }
}

/**
 * Search files by name, category, or any text. Uses LIKE for flexible matching.
 */
export function search(query: string, limit: number = 50): SearchResult {
    if (!db) {
        return { files: [], totalCount: 0, query };
    }

    const pattern = `%${query}%`;

    // Count total matches
    const countResult = db.exec(
        `SELECT COUNT(*) as cnt FROM files
     WHERE file_name LIKE ? OR category LIKE ? OR ai_reason LIKE ? OR tags LIKE ?`,
        [pattern, pattern, pattern, pattern]
    );
    const totalCount = countResult.length > 0 ? (countResult[0].values[0][0] as number) : 0;

    // Get matching files
    const results = db.exec(
        `SELECT * FROM files
     WHERE file_name LIKE ? OR category LIKE ? OR ai_reason LIKE ? OR tags LIKE ?
     ORDER BY sorted_at DESC
     LIMIT ?`,
        [pattern, pattern, pattern, pattern, limit]
    );

    const files = parseResults(results);

    return { files, totalCount, query };
}

/**
 * Search files by extension.
 */
export function searchByExtension(ext: string, limit: number = 50): IndexedFile[] {
    if (!db) return [];

    const normalizedExt = ext.startsWith('.') ? ext : `.${ext}`;
    const results = db.exec(
        'SELECT * FROM files WHERE extension = ? ORDER BY sorted_at DESC LIMIT ?',
        [normalizedExt, limit]
    );

    return parseResults(results);
}

/**
 * Search files by AI-assigned category.
 */
export function searchByCategory(category: string, limit: number = 50): IndexedFile[] {
    if (!db) return [];

    const pattern = `%${category}%`;
    const results = db.exec(
        'SELECT * FROM files WHERE category LIKE ? ORDER BY sorted_at DESC LIMIT ?',
        [pattern, limit]
    );

    return parseResults(results);
}

/**
 * Search files sorted within a date range.
 */
export function searchByDateRange(from: string, to: string, limit: number = 50): IndexedFile[] {
    if (!db) return [];

    const results = db.exec(
        'SELECT * FROM files WHERE sorted_at >= ? AND sorted_at <= ? ORDER BY sorted_at DESC LIMIT ?',
        [from, to, limit]
    );

    return parseResults(results);
}

/**
 * Get index statistics — total count, breakdown by category and extension.
 */
export function getStats(): IndexStats {
    if (!db) {
        return { totalFiles: 0, byCategory: {}, byExtension: {}, oldestEntry: null, newestEntry: null };
    }

    const totalResult = db.exec('SELECT COUNT(*) FROM files');
    const totalFiles = totalResult.length > 0 ? (totalResult[0].values[0][0] as number) : 0;

    const catResult = db.exec(
        'SELECT category, COUNT(*) as cnt FROM files GROUP BY category ORDER BY cnt DESC'
    );
    const byCategory: Record<string, number> = {};
    if (catResult.length > 0) {
        for (const row of catResult[0].values) {
            byCategory[row[0] as string] = row[1] as number;
        }
    }

    const extResult = db.exec(
        'SELECT extension, COUNT(*) as cnt FROM files GROUP BY extension ORDER BY cnt DESC'
    );
    const byExtension: Record<string, number> = {};
    if (extResult.length > 0) {
        for (const row of extResult[0].values) {
            byExtension[row[0] as string] = row[1] as number;
        }
    }

    const dateResult = db.exec(
        'SELECT MIN(sorted_at), MAX(sorted_at) FROM files'
    );
    let oldestEntry: string | null = null;
    let newestEntry: string | null = null;
    if (dateResult.length > 0 && dateResult[0].values.length > 0) {
        oldestEntry = dateResult[0].values[0][0] as string | null;
        newestEntry = dateResult[0].values[0][1] as string | null;
    }

    return { totalFiles, byCategory, byExtension, oldestEntry, newestEntry };
}

/**
 * Close the database connection gracefully.
 */
export function closeIndex(): void {
    if (db) {
        saveToDisk();
        db.close();
        db = null;
        logger.debug('File index closed.');
    }
}

// ── Internal helpers ───────────────────────────────────────────────

/**
 * Generate searchable tags from file metadata and AI decision.
 */
function generateTags(metadata: FileMetadata, decision: Decision): string {
    const tags: string[] = [];

    // Add category components as tags (e.g., "Documents/Invoices" → ["documents", "invoices"])
    if (decision.destination) {
        tags.push(...decision.destination.split('/').map((s) => s.toLowerCase()));
    }

    // Add extension without dot
    if (metadata.extension) {
        tags.push(metadata.extension.replace('.', ''));
    }

    // Add MIME type parts
    if (metadata.mimeType) {
        tags.push(...metadata.mimeType.split('/').map((s) => s.toLowerCase()));
    }

    return [...new Set(tags)].join(',');
}

/**
 * Parse sql.js query results into IndexedFile array.
 */
function parseResults(results: ReturnType<Database['exec']>): IndexedFile[] {
    if (results.length === 0) return [];

    const columns = results[0].columns;
    const rows = results[0].values;

    return rows.map((row) => {
        const obj: Record<string, unknown> = {};
        columns.forEach((col, i) => {
            obj[col] = row[i];
        });

        return {
            id: obj.id as number,
            fileName: obj.file_name as string,
            extension: obj.extension as string,
            mimeType: obj.mime_type as string,
            sizeBytes: obj.size_bytes as number,
            category: obj.category as string,
            aiReason: obj.ai_reason as string,
            confidence: obj.confidence as number,
            originalPath: obj.original_path as string,
            currentPath: obj.current_path as string,
            action: obj.action as string as IndexedFile['action'],
            sortedAt: obj.sorted_at as string,
            tags: obj.tags as string,
        };
    });
}
