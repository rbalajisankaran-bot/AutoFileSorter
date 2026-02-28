/**
 * API Routes — Express router with search and stats endpoints.
 */

import { Router, Request, Response } from 'express';
import {
    search,
    searchByExtension,
    searchByCategory,
    searchByDateRange,
    getStats,
} from '../services/fileIndex';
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

export default router;
