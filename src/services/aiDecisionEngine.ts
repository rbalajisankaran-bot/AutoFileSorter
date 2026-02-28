/**
 * AI Decision Engine — sends file metadata to Google Gemini and receives
 * a structured JSON decision describing how the file should be organized.
 */

import axios, { AxiosError } from 'axios';
import config from '../config/env';
import logger from '../utils/logger';
import { ACTIONS } from '../utils/constants';
import { Decision, FileMetadata, Action } from '../types';

// Gemini REST endpoint (v1beta — supports generateContent with JSON mode)
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${config.geminiModel}:generateContent`;

/**
 * System prompt that instructs Gemini how to behave as a file-sorting agent.
 */
const SYSTEM_PROMPT = `You are an intelligent file organization assistant. Your job is to analyze file metadata and decide how the file should be sorted into a clean folder structure.

RULES:
1. Respond ONLY with a valid JSON object — no markdown, no explanation outside the JSON.
2. Choose an action from: "move", "copy", "review", "quarantine", "skip".
   - "move"       — relocate the file to the suggested destination folder.
   - "copy"       — keep the original and place a copy in the destination.
   - "review"     — you are unsure; send the file to a review folder for the user.
   - "quarantine" — the file looks like a duplicate or is suspicious; isolate it.
   - "skip"       — the file should stay where it is (e.g. system file, config).
3. Provide a "destination" — a relative subfolder path using forward slashes.
   Use clear category names like: "Documents/Reports", "Images/Screenshots",
   "Development/Source", "Media/Music", "Archives", etc.
4. Provide a short "reason" explaining your decision (one sentence).
5. Provide a "confidence" score between 0.0 and 1.0.

EXAMPLES of good responses:
{"action":"move","destination":"Documents/Invoices","reason":"PDF invoice from a vendor based on filename pattern.","confidence":0.92}
{"action":"quarantine","destination":"_Quarantine","reason":"Filename suggests this is a duplicate of an existing file.","confidence":0.75}
{"action":"skip","destination":"","reason":"This is a system configuration file and should not be moved.","confidence":0.95}`;

/**
 * Build the user-facing prompt with the file's metadata.
 */
function buildUserPrompt(metadata: FileMetadata): string {
    return `Analyze this file and decide how it should be organized:

File Name:      ${metadata.fileName}
Extension:      ${metadata.extension}
MIME Type:      ${metadata.mimeType}
Size:           ${metadata.sizeHuman} (${metadata.sizeBytes} bytes)
Created:        ${metadata.createdAt}
Modified:       ${metadata.modifiedAt}
Last Accessed:  ${metadata.accessedAt}
Parent Folder:  ${metadata.parentFolder}
Full Path:      ${metadata.fullPath}

Respond with a JSON object containing: action, destination, reason, confidence.`;
}

/**
 * Parse and validate the AI response, returning a normalized decision object.
 */
function parseAIResponse(raw: string): Decision {
    // Strip markdown code fences if the model wraps them anyway
    let cleaned = raw.trim();
    if (cleaned.startsWith('```')) {
        cleaned = cleaned.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '').trim();
    }

    const decision = JSON.parse(cleaned);

    // Validate required fields
    const validActions = Object.values(ACTIONS) as string[];
    if (!validActions.includes(decision.action)) {
        throw new Error(`Invalid action "${decision.action}". Must be one of: ${validActions.join(', ')}`);
    }
    if (typeof decision.confidence !== 'number' || decision.confidence < 0 || decision.confidence > 1) {
        throw new Error(`Invalid confidence value: ${decision.confidence}`);
    }
    if (typeof decision.reason !== 'string' || decision.reason.length === 0) {
        throw new Error('Missing or empty reason field.');
    }

    return {
        action: decision.action as Action,
        destination: decision.destination || '',
        reason: decision.reason,
        confidence: decision.confidence,
    };
}

// Maximum retry attempts for rate-limited (429) requests
const MAX_RETRIES = 3;

/**
 * Sleep for the given number of milliseconds.
 */
function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Extract the retry delay from a 429 response (seconds), or use a default.
 */
function getRetryDelay(err: AxiosError, attempt: number): number {
    try {
        const data = err.response?.data as Record<string, any> | undefined;
        const details = data?.error?.details;
        if (Array.isArray(details)) {
            const retryInfo = details.find((d: Record<string, any>) => d['@type']?.includes('RetryInfo'));
            if (retryInfo?.retryDelay) {
                const seconds = parseFloat(retryInfo.retryDelay);
                if (!isNaN(seconds)) return seconds * 1000;
            }
        }
    } catch {
        // ignore parse errors
    }
    // Exponential backoff: 5s, 15s, 45s
    return 5000 * Math.pow(3, attempt);
}

// ── Gemini API request/response shapes ─────────────────────────────

interface GeminiPart {
    text?: string;
    thought?: boolean;
}

interface GeminiCandidate {
    content?: {
        parts?: GeminiPart[];
    };
}

interface GeminiResponse {
    candidates?: GeminiCandidate[];
}

/**
 * Send file metadata to Gemini and return a sorting decision.
 * Retries up to MAX_RETRIES times on 429 (rate limit) errors with backoff.
 */
export async function getDecision(metadata: FileMetadata): Promise<Decision> {
    logger.info(`Requesting AI decision for: ${metadata.fileName}`);

    const requestBody = {
        system_instruction: {
            parts: [{ text: SYSTEM_PROMPT }],
        },
        contents: [
            {
                role: 'user',
                parts: [{ text: buildUserPrompt(metadata) }],
            },
        ],
        generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 1024,
            responseMimeType: 'application/json',
        },
    };

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        try {
            const response = await axios.post<GeminiResponse>(GEMINI_URL, requestBody, {
                params: { key: config.geminiApiKey },
                headers: { 'Content-Type': 'application/json' },
                timeout: 15000,
            });

            // Debug: log raw response structure for troubleshooting
            const candidate = response.data?.candidates?.[0];
            logger.debug(`Raw API response: ${JSON.stringify(response.data, null, 2)}`);

            // Thinking models (gemini-2.5-*) return multiple parts:
            //   parts[0] = thinking content (thought: true, no useful text)
            //   parts[1+] = actual response text
            // Non-thinking models return a single part with the text.
            // We scan all parts and pick the last one that has a text field.
            const parts = candidate?.content?.parts || [];
            let text: string | null = null;
            for (const part of parts) {
                if (part.text) {
                    text = part.text;
                }
            }

            if (!text) {
                throw new Error(`Empty response from Gemini API. Parts received: ${JSON.stringify(parts)}`);
            }

            const decision = parseAIResponse(text);

            logger.info(
                `AI decision for "${metadata.fileName}": ${decision.action} → ${decision.destination} (confidence: ${decision.confidence}) — ${decision.reason}`
            );

            return decision;
        } catch (err) {
            const axiosErr = err as AxiosError;
            const is429 = axiosErr.response?.status === 429;

            // Retry on rate-limit errors
            if (is429 && attempt < MAX_RETRIES) {
                const delay = getRetryDelay(axiosErr, attempt);
                logger.warn(
                    `Rate limited (429). Retrying in ${Math.round(delay / 1000)}s... (attempt ${attempt + 1}/${MAX_RETRIES})`
                );
                await sleep(delay);
                continue;
            }

            // Final failure — log and fall back to review
            if (axiosErr.response) {
                logger.error(`Gemini API error ${axiosErr.response.status}: ${JSON.stringify(axiosErr.response.data)}`);
            } else {
                logger.error(`AI decision engine error: ${(err as Error).message}`);
            }

            logger.warn(`Falling back to "review" action for: ${metadata.fileName}`);
            return {
                action: ACTIONS.REVIEW,
                destination: '_Review',
                reason: 'AI decision engine unavailable — sent to review folder for manual sorting.',
                confidence: 0,
            };
        }
    }

    // TypeScript requires a return — this is unreachable due to the loop logic
    return {
        action: ACTIONS.REVIEW,
        destination: '_Review',
        reason: 'AI decision engine exhausted retries.',
        confidence: 0,
    };
}

// ── Batch mode for bulk file processing ────────────────────────────

// How many files to include per batch API call
const BATCH_SIZE = 10;

/**
 * Build a batch prompt that asks the AI to classify multiple files at once.
 */
function buildBatchPrompt(metadataList: FileMetadata[]): string {
    const fileEntries = metadataList.map((m, i) => {
        return `[File ${i + 1}]
File Name:      ${m.fileName}
Extension:      ${m.extension}
MIME Type:      ${m.mimeType}
Size:           ${m.sizeHuman}
Parent Folder:  ${m.parentFolder}`;
    }).join('\n\n');

    return `Analyze these ${metadataList.length} files and decide how each should be organized.

${fileEntries}

Respond with a JSON array of objects, one per file in the same order.
Each object must contain: action, destination, reason, confidence.`;
}

/**
 * Parse the batch AI response — expects a JSON array of decision objects.
 */
function parseBatchResponse(raw: string): Decision[] {
    let cleaned = raw.trim();
    if (cleaned.startsWith('```')) {
        cleaned = cleaned.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '').trim();
    }

    const decisions = JSON.parse(cleaned);

    if (!Array.isArray(decisions)) {
        throw new Error('Batch response is not a JSON array.');
    }

    // Validate each decision
    const validActions = Object.values(ACTIONS) as string[];
    return decisions.map((d: Record<string, any>, i: number): Decision => {
        if (!validActions.includes(d.action)) {
            logger.warn(`Batch item ${i + 1}: invalid action "${d.action}", defaulting to review.`);
            return { action: ACTIONS.REVIEW, destination: '_Review', reason: 'Invalid AI response.', confidence: 0 };
        }
        return {
            action: d.action as Action,
            destination: d.destination || '',
            reason: d.reason || 'No reason provided.',
            confidence: typeof d.confidence === 'number' ? d.confidence : 0.5,
        };
    });
}

/**
 * Get AI decisions for multiple files in a single API call.
 * Splits into chunks of BATCH_SIZE and processes each chunk.
 */
export async function getBatchDecisions(metadataList: FileMetadata[]): Promise<Map<string, Decision>> {
    const results = new Map<string, Decision>();

    // Process in chunks
    for (let i = 0; i < metadataList.length; i += BATCH_SIZE) {
        const chunk = metadataList.slice(i, i + BATCH_SIZE);
        const chunkIndex = Math.floor(i / BATCH_SIZE) + 1;
        const totalChunks = Math.ceil(metadataList.length / BATCH_SIZE);

        logger.info(`Batch AI request ${chunkIndex}/${totalChunks}: ${chunk.length} file(s)`);

        const requestBody = {
            system_instruction: {
                parts: [{ text: SYSTEM_PROMPT }],
            },
            contents: [
                {
                    role: 'user',
                    parts: [{ text: buildBatchPrompt(chunk) }],
                },
            ],
            generationConfig: {
                temperature: 0.2,
                maxOutputTokens: 4096,
                responseMimeType: 'application/json',
            },
        };

        for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
            try {
                const response = await axios.post<GeminiResponse>(GEMINI_URL, requestBody, {
                    params: { key: config.geminiApiKey },
                    headers: { 'Content-Type': 'application/json' },
                    timeout: 30000,
                });

                const parts = response.data?.candidates?.[0]?.content?.parts || [];
                let text: string | null = null;
                for (const part of parts) {
                    if (part.text) text = part.text;
                }

                if (!text) throw new Error('Empty batch response from Gemini API.');

                const decisions = parseBatchResponse(text);

                // Map each decision back to its file
                chunk.forEach((meta, idx) => {
                    const decision = decisions[idx] || {
                        action: ACTIONS.REVIEW,
                        destination: '_Review',
                        reason: 'AI did not return a decision for this file.',
                        confidence: 0,
                    };
                    logger.info(
                        `Batch decision for "${meta.fileName}": ${decision.action} → ${decision.destination} (${decision.confidence})`
                    );
                    results.set(meta.fullPath, decision);
                });

                break; // success — exit retry loop
            } catch (err) {
                const axiosErr = err as AxiosError;
                const is429 = axiosErr.response?.status === 429;

                if (is429 && attempt < MAX_RETRIES) {
                    const delay = getRetryDelay(axiosErr, attempt);
                    logger.warn(`Batch rate limited. Retrying in ${Math.round(delay / 1000)}s...`);
                    await sleep(delay);
                    continue;
                }

                // Final failure — fall back to review for all files in this chunk
                if (axiosErr.response) {
                    logger.error(`Batch Gemini API error ${axiosErr.response.status}: ${JSON.stringify(axiosErr.response.data)}`);
                } else {
                    logger.error(`Batch AI error: ${(err as Error).message}`);
                }

                chunk.forEach((meta) => {
                    results.set(meta.fullPath, {
                        action: ACTIONS.REVIEW,
                        destination: '_Review',
                        reason: 'Batch AI decision engine unavailable — sent to review.',
                        confidence: 0,
                    });
                });
                break;
            }
        }
    }

    return results;
}
