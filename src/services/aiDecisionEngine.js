/**
 * AI Decision Engine — sends file metadata to Google Gemini and receives
 * a structured JSON decision describing how the file should be organized.
 *
 * Expected response shape from the AI:
 * {
 *   "action":      "move" | "copy" | "review" | "quarantine" | "skip",
 *   "destination":  "CategoryFolder",     // e.g. "Documents/Reports"
 *   "reason":       "Short human-readable explanation",
 *   "confidence":   0.0 – 1.0
 * }
 *
 * If the AI returns confidence < 0.6 the orchestrator should route the
 * file to the Review folder instead of acting on the suggestion directly.
 */

const axios = require('axios');
const config = require('../config/env');
const logger = require('../utils/logger');
const { ACTIONS } = require('../utils/constants');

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
function buildUserPrompt(metadata) {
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
function parseAIResponse(raw) {
  // Strip markdown code fences if the model wraps them anyway
  let cleaned = raw.trim();
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '').trim();
  }

  const decision = JSON.parse(cleaned);

  // Validate required fields
  const validActions = Object.values(ACTIONS);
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
    action: decision.action,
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
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Extract the retry delay from a 429 response (seconds), or use a default.
 */
function getRetryDelay(err, attempt) {
  try {
    const details = err.response?.data?.error?.details;
    if (Array.isArray(details)) {
      const retryInfo = details.find((d) => d['@type']?.includes('RetryInfo'));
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

/**
 * Send file metadata to Gemini and return a sorting decision.
 * Retries up to MAX_RETRIES times on 429 (rate limit) errors with backoff.
 *
 * @param {object} metadata  Output from fileAnalyzer.analyzeFile()
 * @returns {Promise<object>} Validated decision object.
 */
async function getDecision(metadata) {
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
      temperature: 0.2,       // low temperature for deterministic sorting
      maxOutputTokens: 1024,  // thinking models need headroom for internal reasoning
      responseMimeType: 'application/json',
    },
  };

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await axios.post(GEMINI_URL, requestBody, {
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
      let text = null;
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
      const is429 = err.response?.status === 429;

      // Retry on rate-limit errors
      if (is429 && attempt < MAX_RETRIES) {
        const delay = getRetryDelay(err, attempt);
        logger.warn(
          `Rate limited (429). Retrying in ${Math.round(delay / 1000)}s... (attempt ${attempt + 1}/${MAX_RETRIES})`
        );
        await sleep(delay);
        continue;
      }

      // Final failure — log and fall back to review
      if (err.response) {
        logger.error(`Gemini API error ${err.response.status}: ${JSON.stringify(err.response.data)}`);
      } else {
        logger.error(`AI decision engine error: ${err.message}`);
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
}

module.exports = { getDecision };
