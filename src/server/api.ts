/**
 * API Routes — Express router with search, stats, and settings endpoints.
 */

import { Router, Request, Response } from 'express';
import {
    search,
    searchByExtension,
    searchByCategory,
    searchByDateRange,
    getStats,
} from '../services/fileIndex';
import { getSettings, updateSettings } from '../config/settingsManager';
import logger from '../utils/logger';

const router = Router();

/**
 * GET /api/search
 *
 * Query params:
 *   q        — full-text search query
 *   ext      — filter by extension (e.g. .pdf)
 *   category — filter by AI category (e.g. Documents)
 *   from     — ISO date start
 *   to       — ISO date end
 *   limit    — max results (default 50)
 */
router.get('/search', (req: Request, res: Response) => {
    try {
        const { q, ext, category, from, to } = req.query;
        const limit = parseInt(req.query.limit as string, 10) || 50;

        if (ext) {
            const files = searchByExtension(ext as string, limit);
            return res.json({ files, totalCount: files.length, query: `ext:${ext}` });
        }

        if (category) {
            const files = searchByCategory(category as string, limit);
            return res.json({ files, totalCount: files.length, query: `category:${category}` });
        }

        if (from && to) {
            const files = searchByDateRange(from as string, to as string, limit);
            return res.json({ files, totalCount: files.length, query: `${from} to ${to}` });
        }

        const result = search((q as string) || '', limit);
        return res.json(result);
    } catch (err) {
        logger.error(`Search API error: ${(err as Error).message}`);
        return res.status(500).json({ error: 'Search failed' });
    }
});

/**
 * GET /api/stats
 * Returns index statistics.
 */
router.get('/stats', (_req: Request, res: Response) => {
    try {
        const stats = getStats();
        return res.json(stats);
    } catch (err) {
        logger.error(`Stats API error: ${(err as Error).message}`);
        return res.status(500).json({ error: 'Failed to get stats' });
    }
});

/**
 * GET /api/settings
 * Returns current folder settings.
 */
router.get('/settings', (_req: Request, res: Response) => {
    try {
        const settings = getSettings();
        return res.json(settings);
    } catch (err) {
        logger.error(`Settings GET error: ${(err as Error).message}`);
        return res.status(500).json({ error: 'Failed to get settings' });
    }
});

/**
 * POST /api/settings
 * Update folder settings and persist to disk.
 * Body: { watchFolders: string[], sortDestination: string, reviewFolder: string, quarantineFolder: string }
 */
router.post('/settings', async (req: Request, res: Response) => {
    try {
        const { watchFolders, sortDestination, reviewFolder, quarantineFolder } = req.body;

        if (!watchFolders || !sortDestination || !reviewFolder || !quarantineFolder) {
            return res.status(400).json({ error: 'All folder fields are required.' });
        }

        const updated = await updateSettings({
            watchFolders: Array.isArray(watchFolders) ? watchFolders : [watchFolders],
            sortDestination,
            reviewFolder,
            quarantineFolder,
        });

        return res.json({ success: true, settings: updated });
    } catch (err) {
        logger.error(`Settings POST error: ${(err as Error).message}`);
        return res.status(400).json({ error: (err as Error).message });
    }
});

/**
 * GET /api/status
 * Returns agent status (active or standby).
 */
router.get('/status', (_req: Request, res: Response) => {
    try {
        const { isAgentActive } = require('../index');
        const active = isAgentActive();
        return res.json({
            status: active ? 'active' : 'standby',
            message: active
                ? 'Agent is actively watching folders.'
                : 'Agent is in standby — configure folder paths in Settings.',
        });
    } catch (err) {
        return res.json({ status: 'standby', message: 'Agent is starting up...' });
    }
});

export default router;

