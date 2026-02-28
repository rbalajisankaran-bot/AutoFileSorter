/**
 * Web Server — Express app that serves the search API and dashboard UI.
 * Runs alongside the file sorter agent on a configurable port.
 */

import express from 'express';
import path from 'path';
import http from 'http';
import config from '../config/env';
import logger from '../utils/logger';
import apiRouter from './api';

let server: http.Server | null = null;

/**
 * Start the web server.
 */
export function startServer(): void {
    const app = express();

    // JSON parsing
    app.use(express.json());

    // CORS for local development
    app.use((_req, res, next) => {
        res.header('Access-Control-Allow-Origin', '*');
        res.header('Access-Control-Allow-Headers', 'Content-Type');
        next();
    });

    // Serve static dashboard files
    app.use(express.static(path.join(__dirname, 'public')));

    // Mount API routes
    app.use('/api', apiRouter);

    // Start listening
    server = app.listen(config.apiPort, () => {
        logger.info(`Dashboard running at http://localhost:${config.apiPort}`);
    });

    server.on('error', (err: Error) => {
        logger.error(`Web server error: ${err.message}`);
    });
}

/**
 * Gracefully stop the web server.
 */
export function stopServer(): Promise<void> {
    return new Promise((resolve) => {
        if (server) {
            server.close(() => {
                logger.info('Web server stopped.');
                resolve();
            });
        } else {
            resolve();
        }
    });
}
