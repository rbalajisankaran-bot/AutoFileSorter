/**
 * Local Rule-Based Sorter — instantly classifies files by extension/MIME type
 * without calling the AI API. Handles obvious file types that don't need
 * AI reasoning (images, videos, documents, etc.).
 *
 * Files that don't match any rule return null, signalling the caller
 * to forward them to the AI decision engine instead.
 */

import { ACTIONS } from '../utils/constants';
import logger from '../utils/logger';
import { Decision, FileMetadata, ExtensionRule, FilenamePattern } from '../types';

// Extension → { destination, reason } mapping
// Only high-confidence, unambiguous mappings belong here.
const EXTENSION_RULES: Record<string, ExtensionRule> = {
    // Images
    '.jpg': { destination: 'Images/Photos', reason: 'JPEG image file.' },
    '.jpeg': { destination: 'Images/Photos', reason: 'JPEG image file.' },
    '.png': { destination: 'Images/Photos', reason: 'PNG image file.' },
    '.gif': { destination: 'Images/GIFs', reason: 'GIF image file.' },
    '.bmp': { destination: 'Images/Photos', reason: 'BMP image file.' },
    '.webp': { destination: 'Images/Photos', reason: 'WebP image file.' },
    '.svg': { destination: 'Images/SVG', reason: 'SVG vector image.' },
    '.ico': { destination: 'Images/Icons', reason: 'Icon file.' },
    '.tiff': { destination: 'Images/Photos', reason: 'TIFF image file.' },
    '.tif': { destination: 'Images/Photos', reason: 'TIFF image file.' },
    '.heic': { destination: 'Images/Photos', reason: 'HEIC image from iPhone/iPad.' },

    // Videos
    '.mp4': { destination: 'Media/Videos', reason: 'MP4 video file.' },
    '.mkv': { destination: 'Media/Videos', reason: 'MKV video file.' },
    '.avi': { destination: 'Media/Videos', reason: 'AVI video file.' },
    '.mov': { destination: 'Media/Videos', reason: 'MOV video file.' },
    '.wmv': { destination: 'Media/Videos', reason: 'WMV video file.' },
    '.flv': { destination: 'Media/Videos', reason: 'FLV video file.' },
    '.webm': { destination: 'Media/Videos', reason: 'WebM video file.' },

    // Audio
    '.mp3': { destination: 'Media/Music', reason: 'MP3 audio file.' },
    '.wav': { destination: 'Media/Music', reason: 'WAV audio file.' },
    '.flac': { destination: 'Media/Music', reason: 'FLAC audio file.' },
    '.aac': { destination: 'Media/Music', reason: 'AAC audio file.' },
    '.ogg': { destination: 'Media/Music', reason: 'OGG audio file.' },
    '.wma': { destination: 'Media/Music', reason: 'WMA audio file.' },
    '.m4a': { destination: 'Media/Music', reason: 'M4A audio file.' },

    // Documents
    '.pdf': { destination: 'Documents/PDFs', reason: 'PDF document.' },
    '.doc': { destination: 'Documents/Word', reason: 'Word document.' },
    '.docx': { destination: 'Documents/Word', reason: 'Word document.' },
    '.xls': { destination: 'Documents/Excel', reason: 'Excel spreadsheet.' },
    '.xlsx': { destination: 'Documents/Excel', reason: 'Excel spreadsheet.' },
    '.ppt': { destination: 'Documents/PowerPoint', reason: 'PowerPoint presentation.' },
    '.pptx': { destination: 'Documents/PowerPoint', reason: 'PowerPoint presentation.' },
    '.txt': { destination: 'Documents/Text', reason: 'Plain text file.' },
    '.rtf': { destination: 'Documents/Text', reason: 'Rich text document.' },
    '.csv': { destination: 'Documents/Spreadsheets', reason: 'CSV data file.' },
    '.odt': { destination: 'Documents/Text', reason: 'OpenDocument text file.' },
    '.ods': { destination: 'Documents/Spreadsheets', reason: 'OpenDocument spreadsheet.' },

    // Archives
    '.zip': { destination: 'Archives', reason: 'ZIP archive.' },
    '.rar': { destination: 'Archives', reason: 'RAR archive.' },
    '.7z': { destination: 'Archives', reason: '7-Zip archive.' },
    '.tar': { destination: 'Archives', reason: 'TAR archive.' },
    '.gz': { destination: 'Archives', reason: 'Gzip archive.' },
    '.bz2': { destination: 'Archives', reason: 'Bzip2 archive.' },

    // Executables / Installers
    '.exe': { destination: 'Installers', reason: 'Windows executable.' },
    '.msi': { destination: 'Installers', reason: 'Windows installer package.' },
    '.dmg': { destination: 'Installers', reason: 'macOS disk image.' },

    // Fonts
    '.ttf': { destination: 'Fonts', reason: 'TrueType font.' },
    '.otf': { destination: 'Fonts', reason: 'OpenType font.' },
    '.woff': { destination: 'Fonts', reason: 'Web font (WOFF).' },
    '.woff2': { destination: 'Fonts', reason: 'Web font (WOFF2).' },

    // Disk images
    '.iso': { destination: 'DiskImages', reason: 'ISO disk image.' },
    '.img': { destination: 'DiskImages', reason: 'Disk image file.' },

    // Torrents
    '.torrent': { destination: 'Torrents', reason: 'Torrent file.' },

    // eBooks
    '.epub': { destination: 'Documents/eBooks', reason: 'EPUB eBook.' },
    '.mobi': { destination: 'Documents/eBooks', reason: 'Kindle eBook.' },

    // APK
    '.apk': { destination: 'Installers/Android', reason: 'Android app package.' },
};

// Filename patterns that override extension-based rules
const FILENAME_PATTERNS: FilenamePattern[] = [
    {
        test: /screenshot/i,
        destination: 'Images/Screenshots',
        reason: 'Screenshot based on filename.',
    },
    {
        test: /screen.?record/i,
        destination: 'Media/ScreenRecordings',
        reason: 'Screen recording based on filename.',
    },
    {
        test: /invoice/i,
        destination: 'Documents/Invoices',
        reason: 'Invoice based on filename.',
    },
    {
        test: /receipt/i,
        destination: 'Documents/Receipts',
        reason: 'Receipt based on filename.',
    },
    {
        test: /resume|cv/i,
        destination: 'Documents/Resumes',
        reason: 'Resume/CV based on filename.',
    },
    {
        test: /wallpaper/i,
        destination: 'Images/Wallpapers',
        reason: 'Wallpaper based on filename.',
    },
];

/**
 * Attempt to classify a file using local rules (no AI call).
 *
 * @returns Decision object if matched, or null if AI is needed.
 */
export function getLocalDecision(metadata: FileMetadata): Decision | null {
    const { fileName, extension } = metadata;

    // Check filename patterns first (more specific than extension)
    for (const pattern of FILENAME_PATTERNS) {
        if (pattern.test.test(fileName)) {
            logger.info(`Local rule matched (filename pattern): "${fileName}" → ${pattern.destination}`);
            return {
                action: ACTIONS.MOVE,
                destination: pattern.destination,
                reason: `[Local rule] ${pattern.reason}`,
                confidence: 0.95,
            };
        }
    }

    // Check extension rules
    const rule = EXTENSION_RULES[extension];
    if (rule) {
        logger.info(`Local rule matched (extension): "${fileName}" → ${rule.destination}`);
        return {
            action: ACTIONS.MOVE,
            destination: rule.destination,
            reason: `[Local rule] ${rule.reason}`,
            confidence: 0.95,
        };
    }

    // No local rule matched — caller should use AI
    logger.debug(`No local rule for "${fileName}" (${extension}) — needs AI decision.`);
    return null;
}
