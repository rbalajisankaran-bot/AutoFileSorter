/**
 * File Analyzer — extracts rich metadata from a file on disk.
 *
 * The returned metadata object is the primary input for the AI decision
 * engine. It contains everything the AI needs to classify and route a file
 * without ever reading its contents (privacy-safe).
 *
 * Metadata fields:
 *   - fileName        e.g. "report-Q4.pdf"
 *   - extension       e.g. ".pdf"
 *   - mimeType        e.g. "application/pdf"
 *   - sizeBytes       raw size in bytes
 *   - sizeHuman       human-readable size  e.g. "2.4 MB"
 *   - createdAt       ISO 8601 creation timestamp
 *   - modifiedAt      ISO 8601 last-modified timestamp
 *   - accessedAt      ISO 8601 last-accessed timestamp
 *   - parentFolder    immediate parent directory name
 *   - fullPath        absolute path on disk
 */

const path = require('path');
const fs = require('fs-extra');
const mime = require('mime-types');
const logger = require('../utils/logger');

/**
 * Convert raw bytes to a human-friendly string.
 */
function humanSize(bytes) {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  const size = (bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1);
  return `${size} ${units[i]}`;
}

/**
 * Analyse a single file and return its metadata.
 *
 * @param {string} filePath  Absolute path to the file.
 * @returns {Promise<object>} Metadata object (see module header for shape).
 * @throws If the file cannot be stat'd (e.g. deleted between detection and analysis).
 */
async function analyzeFile(filePath) {
  logger.debug(`Analyzing file: ${filePath}`);

  const stat = await fs.stat(filePath);

  if (!stat.isFile()) {
    throw new Error(`Path is not a regular file: ${filePath}`);
  }

  const fileName = path.basename(filePath);
  const extension = path.extname(filePath).toLowerCase();

  // mime-types returns false for unknown extensions — fall back to a generic type
  const mimeType = mime.lookup(filePath) || 'application/octet-stream';

  const metadata = {
    fileName,
    extension,
    mimeType,
    sizeBytes: stat.size,
    sizeHuman: humanSize(stat.size),
    createdAt: stat.birthtime.toISOString(),
    modifiedAt: stat.mtime.toISOString(),
    accessedAt: stat.atime.toISOString(),
    parentFolder: path.basename(path.dirname(filePath)),
    fullPath: filePath,
  };

  logger.debug(
    `Metadata for "${fileName}": ${metadata.mimeType}, ${metadata.sizeHuman}, created ${metadata.createdAt}`
  );

  return metadata;
}

module.exports = { analyzeFile };
