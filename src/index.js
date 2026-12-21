/**
 * VoxOps AI — Enterprise Atlassian Forge Backend (12-Field Jira Intelligence)
 *
 * Powers all three Forge surfaces from one shared, zero-cost backend:
 *   1. Custom UI Resolver (`handler`):
 *        - `getInitialState`
 *        - `listTickets` (supports optional read-only Voice-to-JQL filtering)
 *        - `processVoiceCommand` (12-field creation, compound multi-action, Voice-to-JQL, Shift Briefing)
 *        - `getShiftBriefing` (15-second spoken shift handover summary)
 *        - `commentOrUpdateTicket` (quick card transitions / comments)
 *        - `synthesizeSpeech` (dedicated Google AI Studio Gemini TTS resolver — kept separate for instant UI updates)
 *   2. Rovo Agent Actions (`listOpenTickets`, `createVoiceTicket`, `addVoiceComment`).
 *   3. Rovo MCP Server Tools (`rovo:mcp`), exposing the exact same three actions.
 *
 * Security & Architecture Notes:
 *   - Every Jira REST API v3 request runs with `api.asUser().requestJira(route\`...\`)`
 *     so Jira enforces the signed-in user's own project/issue permissions and reporter attribution.
 *   - Scopes strictly remain: `read:jira-work`, `write:jira-work`, `read:jira-user`.
 *   - External egress strictly remains: `https://generativelanguage.googleapis.com`.
 *   - No paid Forge LLM modules are used.
 */

import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';

// Default Gemini text/JSON intent model with automatic fallback.
const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const FALLBACK_GEMINI_MODEL = 'gemini-2.5-flash';

// Google AI Studio Native TTS models (Free Tier supported) with automatic fallback.
const DEFAULT_GEMINI_TTS_MODEL = 'gemini-3.8-flash-tts';
const FALLBACK_GEMINI_TTS_MODEL = 'gemini-2.5-flash-preview-tts';

// Curated Google AI Studio prebuilt natural studio voices.
const GEMINI_STUDIO_VOICES = ['Kore', 'Aoede', 'Zephyr', 'Puck', 'Charon', 'Fenrir'];

// Full 12-field enterprise Jira field list requested in search and issue reads.
const TICKET_FIELDS = [
  'summary',
  'description',
  'status',
  'priority',
  'issuetype',
  'assignee',
  'reporter',
  'labels',
  'duedate',
  'timetracking',
  'issuelinks',
  'attachment',
  'project',
  'updated',
  'created',
];

// ============================================================================
// UTILITY HELPERS (Sanitization, Date/Duration Parsing, Phonetics, ADF)
// ============================================================================

/**
 * Returns today's ISO date (`YYYY-MM-DD`) and weekday name for accurate relative date resolution.
 *
 * @returns {{ isoDate: string, dayOfWeek: string }}
 */
function getCurrentDateContext() {
  const now = new Date();
  const isoDate = now.toISOString().slice(0, 10);
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const dayOfWeek = days[now.getUTCDay()];
  return { isoDate, dayOfWeek };
}

/**
 * Validates and normalizes a Jira project key to prevent JQL injection.
 *
 * @param {unknown} rawKey
 * @returns {string}
 */
function sanitizeProjectKey(rawKey) {
  if (typeof rawKey !== 'string') {
    return '';
  }
  const trimmed = rawKey.trim().toUpperCase();
  return /^[A-Z][A-Z0-9_]{0,19}$/.test(trimmed) ? trimmed : '';
}

/**
 * Normalizes a spoken or written Jira issue key (e.g., "clsd 6", "CLSD-6", "ticket 4")
 * into a strictly validated Jira issue key such as "CLSD-6".
 *
 * @param {unknown} rawKey
 * @param {string} [defaultProjectKey]
 * @returns {string}
 */
function normalizeIssueKey(rawKey, defaultProjectKey = '') {
  if (typeof rawKey !== 'string') {
    return '';
  }

  const cleaned = rawKey
    .trim()
    .toUpperCase()
    .replace(/^TICKET\s*#?\s*/i, '')
    .replace(/^ISSUE\s*#?\s*/i, '')
    .replace(/[\s_]+/g, '-');

  if (/^[A-Z][A-Z0-9_]+-\d+$/.test(cleaned)) {
    return cleaned;
  }

  const digitsOnly = cleaned.replace(/^#/, '');
  const safeProject = sanitizeProjectKey(defaultProjectKey);
  if (safeProject && /^\d+$/.test(digitsOnly)) {
    return `${safeProject}-${digitsOnly}`;
  }

  return '';
}

/**
 * Converts a Jira issue key like "CLSD-6" or "OPS-104" into phonetic speech
 * ("C L S D 6" or "O P S one-oh-four") ONLY for spokenReply TTS output.
 * Never use this for Jira API payloads!
 *
 * @param {string} issueKey
 * @param {boolean} [includeProjectLetters=true]
 * @returns {string}
 */
function formatPhoneticIssueKey(issueKey, includeProjectLetters = true) {
  if (!issueKey || typeof issueKey !== 'string') {
    return 'that ticket';
  }

  const parts = issueKey.toUpperCase().split('-');
  if (parts.length !== 2) {
    return issueKey;
  }

  const [prefix, numberStr] = parts;
  const digitWords = ['oh', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];

  let spokenNumber = numberStr;
  if (/^\d{3}$/.test(numberStr) && numberStr[1] === '0') {
    spokenNumber = `${digitWords[Number(numberStr[0])]}-oh-${digitWords[Number(numberStr[2])]}`;
  } else if (/^\d{3}$/.test(numberStr) && numberStr[2] !== '0') {
    spokenNumber = `${digitWords[Number(numberStr[0])]} ${Number(numberStr.slice(1))}`;
  }

  if (!includeProjectLetters) {
    return `ticket ${spokenNumber}`;
  }

  const spokenPrefix = prefix.length <= 5 ? prefix.split('').join(' ') : prefix;
  return `${spokenPrefix} ${spokenNumber}`;
}

/**
 * Expands Jira duration shorthand (`45m`, `1h 30m`, `2h`) into natural spoken English
 * (`45 minutes`, `1 hour 30 minutes`, `2 hours`) so TTS engines never pronounce `m` as "meters".
 *
 * @param {string} text
 * @returns {string}
 */
function expandSpokenDurations(text = '') {
  return String(text || '')
    .replace(
      /(^|[\s(+])(\d+)\s*h\s+(\d+)\s*m\b/g,
      (_, prefix, hrs, mins) =>
        `${prefix}${hrs} ${Number(hrs) === 1 ? 'hour' : 'hours'} ${mins} ${Number(mins) === 1 ? 'minute' : 'minutes'}`
    )
    .replace(
      /(^|[\s(+])(\d+)h\b/g,
      (_, prefix, hrs) => `${prefix}${hrs} ${Number(hrs) === 1 ? 'hour' : 'hours'}`
    )
    .replace(
      /(^|[\s(+])(\d+)m\b/g,
      (_, prefix, mins) => `${prefix}${mins} ${Number(mins) === 1 ? 'minute' : 'minutes'}`
    );
}

/**
 * Strips markdown symbols, bullet markers, and extra whitespace from text intended
 * to be read aloud by Gemini Studio Voice, Phonon 31M, or Browser Neural TTS.
 *
 * @param {unknown} text
 * @returns {string}
 */
function sanitizeSpokenReply(text) {
  if (typeof text !== 'string') {
    return '';
  }

  return expandSpokenDurations(
    text
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[*_`~#>]/g, ' ')
      .replace(/\s+-\s+/g, ', ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/**
 * Detects whether a field report describes a safety-critical or urgent operational hazard
 * even when the speaker does not explicitly mention a priority, label, or due date.
 *
 * @param {string} text
 * @returns {boolean}
 */
function detectSafetyCriticalIncident(text = '') {
  const lower = (text || '').toLowerCase();
  return /\b(leaking|leak|fire|smoke|oxygen|icu|gas\s+leak|chemical\s+spill|spill|overheating|overheat|emergency|stat|life[- ]?safety|electrical\s+spark|hazard|contamination|power\s+out|system\s+down|outage|freezer.*fail|freezer.*leak|flood|burst\s+pipe)\b/.test(
    lower
  );
}

/**
 * Extracts concise location/asset context labels (e.g., "icu-bay-4", "belt-3", "freezer")
 * from a natural-language safety report to enrich Auto-Triage labeling.
 *
 * @param {string} text
 * @returns {string[]}
 */
function extractAutoTriageContextLabels(text = '') {
  const found = [];
  const patterns = [
    /\b(icu\s+bay\s+\d+)\b/i,
    /\b(bay\s+\d+)\b/i,
    /\b(ward\s+[a-z0-9]+)\b/i,
    /\b(conveyor\s+belt\s+\d+|belt\s+\d+)\b/i,
    /\b(machine\s+\d+|line\s+\d+|pump\s+\d+|boiler\s+\d+|station\s+\d+)\b/i,
    /\b(oxygen\s+sensor|walk-in\s+freezer|infusion\s+pump|drive\s+motor|gas\s+valve)\b/i,
  ];

  for (const rx of patterns) {
    const m = text.match(rx);
    if (m && m[1]) {
      found.push(m[1]);
    }
  }
  return sanitizeLabels(found).slice(0, 2);
}

/**
 * Normalizes Jira priority across Highest / High / Medium / Low, and auto-infers
 * elevated priority from safety or urgency cues when priority isn't explicitly spoken.
 *
 * @param {unknown} rawPriority
 * @param {string} [contextText='']
 * @returns {'Highest' | 'High' | 'Medium' | 'Low'}
 */
function normalizePriority(rawPriority, contextText = '') {
  if (typeof rawPriority === 'string' && rawPriority.trim()) {
    const lower = rawPriority.trim().toLowerCase();
    if (['highest', 'critical', 'p0', 'p1', 'emergency', 'blocker', 'stat'].includes(lower)) {
      return 'Highest';
    }
    if (['high', 'urgent', 'severe', 'major', 'p2'].includes(lower)) {
      return 'High';
    }
    if (['lowest', 'low', 'minor', 'trivial', 'p4'].includes(lower)) {
      return 'Low';
    }
    if (['medium', 'normal', 'moderate', 'p3'].includes(lower)) {
      return 'Medium';
    }
  }

  // Auto-infer priority from safety/operational urgency keywords in spoken text.
  const combined = (contextText || '').toLowerCase();
  if (detectSafetyCriticalIncident(combined)) {
    return 'Highest';
  }
  if (
    /\b(urgent|broken|jammed|freezer|pump fail|blocked|asap|immediately|safety|alarm)\b/.test(
      combined
    )
  ) {
    return 'High';
  }
  if (/\b(minor|cosmetic|low priority|whenever|non[- ]?urgent)\b/.test(combined)) {
    return 'Low';
  }

  return 'Medium';
}

/**
 * Sanitizes labels into valid Jira labels: lowercase, hyphenated, alphanumeric only, deduplicated.
 * Accepts either an array of strings or a comma/semicolon-separated string (used by Rovo/MCP inputs).
 *
 * @param {unknown} rawLabels
 * @returns {string[]}
 */
function sanitizeLabels(rawLabels) {
  let list = [];
  if (Array.isArray(rawLabels)) {
    list = rawLabels;
  } else if (typeof rawLabels === 'string' && rawLabels.trim()) {
    list = rawLabels.split(/[,;\n]+/);
  } else {
    return [];
  }

  const seen = new Set();
  const cleaned = [];
  for (const item of list) {
    if (typeof item !== 'string') {
      continue;
    }
    const normalized = item
      .trim()
      .toLowerCase()
      .replace(/[\s_]+/g, '-')
      .replace(/[^a-z0-9-]/g, '')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48);

    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      cleaned.push(normalized);
    }
    if (cleaned.length >= 10) {
      break;
    }
  }
  return cleaned;
}

/**
 * Validates and normalizes a due date into strict `YYYY-MM-DD`.
 * Also handles simple relative terms (`today`, `tomorrow`) if passed directly.
 *
 * @param {unknown} rawDate
 * @returns {string} Valid `YYYY-MM-DD` string, or empty string if invalid/absent.
 */
function normalizeDueDate(rawDate) {
  if (typeof rawDate !== 'string' || !rawDate.trim()) {
    return '';
  }

  const trimmed = rawDate.trim();
  const lower = trimmed.toLowerCase();

  if (lower === 'today' || lower === 'tonight') {
    return new Date().toISOString().slice(0, 10);
  }
  if (lower === 'tomorrow') {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  }

  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!isoMatch) {
    return '';
  }

  const candidate = `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  const parsed = Date.parse(`${candidate}T00:00:00Z`);
  if (Number.isNaN(parsed)) {
    return '';
  }
  return candidate;
}

/**
 * Parses natural spoken or Jira duration strings (e.g., "45m", "1h 30m", "40 minutes",
 * "2 hours", "1.5 hours") into integer seconds (>= 60) and a crisp display label.
 *
 * @param {unknown} rawTime
 * @returns {{ seconds: number, display: string } | null}
 */
function parseTimeSpent(rawTime) {
  if (typeof rawTime === 'number' && Number.isFinite(rawTime) && rawTime > 0) {
    const secs = Math.max(60, Math.round(rawTime));
    return { seconds: secs, display: formatSecondsShort(secs) };
  }
  if (typeof rawTime !== 'string' || !rawTime.trim()) {
    return null;
  }

  const text = rawTime.trim().toLowerCase();
  let totalSeconds = 0;

  // Match hours/minutes/days tokens such as "1.5 hours", "45m", "2h 15m", "1d"
  const tokenRegex = /(\d+(?:\.\d+)?)\s*(w|weeks?|d|days?|h|hrs?|hours?|m|mins?|minutes?)\b/gi;
  let match;
  while ((match = tokenRegex.exec(text)) !== null) {
    const value = Number(match[1]);
    const unit = match[2].toLowerCase();
    if (!Number.isFinite(value) || value <= 0) {
      continue;
    }
    if (unit.startsWith('w')) {
      totalSeconds += value * 5 * 8 * 3600;
    } else if (unit.startsWith('d')) {
      totalSeconds += value * 8 * 3600;
    } else if (unit.startsWith('h')) {
      totalSeconds += value * 3600;
    } else if (unit.startsWith('m')) {
      totalSeconds += value * 60;
    }
  }

  // Handle "half an hour" / "an hour"
  if (totalSeconds === 0) {
    if (/\bhalf\s+(?:an\s+)?hour\b/.test(text)) {
      totalSeconds = 1800;
    } else if (/\b(?:an|one)\s+hour\b/.test(text)) {
      totalSeconds = 3600;
    }
  }

  if (totalSeconds <= 0) {
    return null;
  }

  const clampedSeconds = Math.max(60, Math.round(totalSeconds));
  return {
    seconds: clampedSeconds,
    display: formatSecondsShort(clampedSeconds),
  };
}

/**
 * Formats seconds into compact Jira-style duration text (e.g., 2700 -> "45m", 5400 -> "1h 30m").
 *
 * @param {number} totalSeconds
 * @returns {string}
 */
function formatSecondsShort(totalSeconds) {
  const secs = Math.max(0, Math.round(Number(totalSeconds) || 0));
  if (secs === 0) {
    return '';
  }
  const hours = Math.floor(secs / 3600);
  const minutes = Math.round((secs % 3600) / 60);
  if (hours > 0 && minutes > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (hours > 0) {
    return `${hours}h`;
  }
  return `${Math.max(1, minutes)}m`;
}

/**
 * Clamps a Jira summary cleanly to at most 120 characters.
 *
 * @param {string} rawSummary
 * @returns {string}
 */
function clampSummary(rawSummary) {
  const clean = (rawSummary || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= 120) {
    return clean;
  }
  const sliced = clean.slice(0, 117);
  const lastSpace = sliced.lastIndexOf(' ');
  return `${(lastSpace > 80 ? sliced.slice(0, lastSpace) : sliced).trim()}...`;
}

/**
 * Builds a clean plain-paragraph Jira REST API v3 ADF document (used for comments & worklogs).
 *
 * @param {string} plainText
 * @returns {object}
 */
function buildAdfDocument(plainText) {
  const safeText = (plainText || '').trim() || 'Logged via VoxOps AI voice assistant.';
  const paragraphs = safeText
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => ({
      type: 'paragraph',
      content: [{ type: 'text', text: line }],
    }));

  return {
    type: 'doc',
    version: 1,
    content:
      paragraphs.length > 0
        ? paragraphs
        : [{ type: 'paragraph', content: [{ type: 'text', text: safeText }] }],
  };
}

/**
 * Builds a structured enterprise Jira REST API v3 Atlassian Document Format (ADF)
 * description with a concise overview paragraph followed by a `bulletList` for
 * Location/Asset, Symptoms/Details, and Immediate Action/Impact.
 *
 * @param {object} params
 * @param {string} [params.overview]
 * @param {string[]} [params.bullets]
 * @param {string} [params.fallbackText]
 * @returns {object}
 */
function buildStructuredAdfDocument({ overview = '', bullets = [], fallbackText = '' }) {
  const content = [];
  const cleanOverview = (overview || '').trim() || (fallbackText || '').trim();

  if (cleanOverview) {
    content.push({
      type: 'paragraph',
      content: [{ type: 'text', text: cleanOverview }],
    });
  }

  const cleanBullets = Array.isArray(bullets)
    ? bullets.map((b) => (typeof b === 'string' ? b.trim() : '')).filter(Boolean)
    : [];

  if (cleanBullets.length > 0) {
    content.push({
      type: 'bulletList',
      content: cleanBullets.map((item) => {
        // Bold structured key prefixes like "Location/Asset: Conveyor Belt 3"
        const colonIdx = item.indexOf(':');
        const inlineContent =
          colonIdx > 1 && colonIdx < 32
            ? [
                {
                  type: 'text',
                  text: `${item.slice(0, colonIdx + 1)}`,
                  marks: [{ type: 'strong' }],
                },
                {
                  type: 'text',
                  text: item.slice(colonIdx + 1),
                },
              ]
            : [{ type: 'text', text: item }];

        return {
          type: 'listItem',
          content: [
            {
              type: 'paragraph',
              content: inlineContent,
            },
          ],
        };
      }),
    });
  }

  if (content.length === 0) {
    return buildAdfDocument(fallbackText || 'Reported hands-free via VoxOps AI.');
  }

  return {
    type: 'doc',
    version: 1,
    content,
  };
}

/**
 * Recursively extracts plain text preview from a Jira v3 ADF description object.
 *
 * @param {any} adfNode
 * @returns {string}
 */
function extractPlainTextFromAdf(adfNode) {
  if (!adfNode) {
    return '';
  }
  if (typeof adfNode === 'string') {
    return adfNode.trim();
  }
  if (typeof adfNode.text === 'string') {
    return adfNode.text;
  }
  if (Array.isArray(adfNode.content)) {
    return adfNode.content
      .map((child) => extractPlainTextFromAdf(child))
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  return '';
}

/**
 * Safely reads a Jira error response body into a concise human-readable message.
 *
 * @param {import('@forge/api').APIResponse} response
 * @param {string} contextLabel
 * @returns {Promise<string>}
 */
async function formatJiraError(response, contextLabel) {
  let detail = '';
  try {
    const rawText = await response.text();
    if (rawText) {
      try {
        const parsed = JSON.parse(rawText);
        const errorMessages = Array.isArray(parsed.errorMessages) ? parsed.errorMessages : [];
        const fieldErrors =
          parsed.errors && typeof parsed.errors === 'object'
            ? Object.entries(parsed.errors).map(([field, msg]) => `${field}: ${msg}`)
            : [];
        detail = [...errorMessages, ...fieldErrors].join('; ') || rawText.slice(0, 260);
      } catch {
        detail = rawText.slice(0, 260);
      }
    }
  } catch {
    detail = response.statusText || 'Unknown Jira API error';
  }
  return `${contextLabel} failed (HTTP ${response.status}): ${detail || response.statusText}`;
}

/**
 * Maps a raw Jira Cloud REST API v3 issue into our 12-field enterprise DTO
 * shared by the Custom UI TicketCardFeed, Rovo Agent, and MCP tools.
 *
 * @param {any} issue
 * @returns {object}
 */
function formatTicketDto(issue) {
  const fields = issue?.fields || {};
  const descriptionText = extractPlainTextFromAdf(fields.description);
  const statusCategory = fields.status?.statusCategory?.key || 'new';
  const dueDate = typeof fields.duedate === 'string' ? fields.duedate.slice(0, 10) : '';
  const todayIso = getCurrentDateContext().isoDate;
  const isOverdue = Boolean(dueDate && dueDate < todayIso && statusCategory !== 'done');

  const timeSpentSeconds = Number(fields.timetracking?.timeSpentSeconds) || 0;
  const timeSpent =
    fields.timetracking?.timeSpent ||
    (timeSpentSeconds > 0 ? formatSecondsShort(timeSpentSeconds) : '');

  const rawLinks = Array.isArray(fields.issuelinks) ? fields.issuelinks : [];
  const attachmentCount = Array.isArray(fields.attachment) ? fields.attachment.length : 0;
  const issueLinks = rawLinks
    .map((link) => {
      if (link?.outwardIssue?.key) {
        return {
          type: link.type?.name || 'Relates',
          relation: link.type?.outward || 'relates to',
          key: link.outwardIssue.key,
          summary: link.outwardIssue.fields?.summary || '',
          direction: 'outward',
        };
      }
      if (link?.inwardIssue?.key) {
        return {
          type: link.type?.name || 'Relates',
          relation: link.type?.inward || 'is related to',
          key: link.inwardIssue.key,
          summary: link.inwardIssue.fields?.summary || '',
          direction: 'inward',
        };
      }
      return null;
    })
    .filter(Boolean);

  return {
    id: issue?.id || '',
    key: issue?.key || '',
    summary: fields.summary || 'Untitled ticket',
    description: descriptionText.slice(0, 320),
    status: fields.status?.name || 'Open',
    statusCategory,
    priority: fields.priority?.name || 'Medium',
    issueType: fields.issuetype?.name || 'Task',
    assignee: fields.assignee?.displayName || 'Unassigned',
    assigneeAccountId: fields.assignee?.accountId || '',
    reporter: fields.reporter?.displayName || '',
    labels: Array.isArray(fields.labels) ? fields.labels : [],
    dueDate,
    isOverdue,
    timeSpent,
    timeSpentSeconds,
    issueLinks,
    attachmentCount,
    projectKey: fields.project?.key || '',
    projectName: fields.project?.name || '',
    updated: fields.updated || '',
    created: fields.created || '',
  };
}

// ============================================================================
// JIRA CLOUD REST API v3 — 12-FIELD ENTERPRISE DATA & ACTION LAYER
// (All requests use `api.asUser().requestJira(...)` for native auth & reporter)
// ============================================================================

/**
 * Retrieves the currently signed-in Jira user's profile (`read:jira-user`).
 */
async function fetchCurrentUser() {
  try {
    const response = await api.asUser().requestJira(route`/rest/api/3/myself`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      return null;
    }
    const data = await response.json();
    return {
      accountId: data.accountId || '',
      displayName: data.displayName || 'Field Operator',
      avatarUrl: data.avatarUrls?.['48x48'] || '',
    };
  } catch (error) {
    console.warn('VoxOps fetchCurrentUser warning:', error?.message || error);
    return null;
  }
}

/**
 * Lists Jira projects accessible to the current user (`read:jira-work`).
 */
async function fetchAccessibleProjects() {
  try {
    const response = await api.asUser().requestJira(
      route`/rest/api/3/project/search?maxResults=25&orderBy=name`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
      }
    );

    if (!response.ok) {
      console.warn(await formatJiraError(response, 'Fetch projects'));
      return [];
    }

    const data = await response.json();
    const values = Array.isArray(data.values) ? data.values : [];
    return values.map((proj) => ({
      key: proj.key,
      name: proj.name,
      projectTypeKey: proj.projectTypeKey || 'software',
    }));
  } catch (error) {
    console.warn('VoxOps fetchAccessibleProjects warning:', error?.message || error);
    return [];
  }
}

/**
 * Executes a Jira Cloud v3 enhanced JQL search via `POST /rest/api/3/search/jql`.
 */
async function runJqlSearch(jql, maxResults = 15) {
  const boundedMax = Math.max(1, Math.min(Number(maxResults) || 15, 50));

  const response = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      jql,
      maxResults: boundedMax,
      fields: TICKET_FIELDS,
    }),
  });

  if (!response.ok) {
    throw new Error(await formatJiraError(response, 'Jira JQL search'));
  }

  const data = await response.json();
  const issues = Array.isArray(data.issues) ? data.issues : [];
  return issues.map(formatTicketDto);
}

/**
 * Validates, repairs common LLM JQL quirks, and scopes a read-only Voice-to-JQL clause
 * to the active project (if provided).
 *
 * Repairs:
 *  - Strips duplicate `project = ...` clauses so we never emit `project = "CLSD" AND (project = CLSD ...)`.
 *  - Normalizes `status = "Open"` -> `statusCategory != Done` (works across all Jira workflows: To Do, Pending, Open).
 *  - Normalizes `status = "In Progress"` -> `statusCategory = "In Progress"` and `status = "Done"` -> `statusCategory = Done`.
 *  - Upgrades `priority = High` -> `priority in (High, Highest)` when the user asks for "high priority".
 *  - Ensures `statusCategory != Done` when the user asks for open/unassigned/overdue tickets.
 *
 * @param {string} rawJql
 * @param {string} [projectKey='']
 * @param {string} [originalTranscript='']
 * @returns {string}
 */
function buildScopedVoiceJql(rawJql, projectKey = '', originalTranscript = '') {
  let cleaned = (rawJql || '').replace(/[\r\n;]+/g, ' ').trim();
  if (!cleaned || cleaned.length > 420) {
    return '';
  }

  const safeProject = sanitizeProjectKey(projectKey);
  const lowerTranscript = (originalTranscript || '').toLowerCase();

  // Split optional ORDER BY cleanly before normalizing the filter expression.
  const orderIdx = cleaned.search(/\border\s+by\b/i);
  let filterPart = orderIdx >= 0 ? cleaned.slice(0, orderIdx).trim() : cleaned;
  const orderPart =
    orderIdx >= 0 ? cleaned.slice(orderIdx).trim() : 'ORDER BY priority DESC, updated DESC';

  // Strip outer redundant parentheses around the whole filter
  if (filterPart.startsWith('(') && filterPart.endsWith(')')) {
    filterPart = filterPart.slice(1, -1).trim();
  }

  // Strip redundant `project = <KEY>` clauses when we are already scoping to `safeProject`
  if (safeProject) {
    filterPart = filterPart
      .replace(new RegExp(`\\bproject\\s*=\\s*"?${safeProject}"?\\s+AND\\s+`, 'gi'), '')
      .replace(new RegExp(`\\s+AND\\s+project\\s*=\\s*"?${safeProject}"?\\b`, 'gi'), '')
      .replace(new RegExp(`^\\s*project\\s*=\\s*"?${safeProject}"?\\s*$`, 'gi'), '')
      .trim();
  }

  // Normalize workflow-fragile `status = "..."` into portable `statusCategory` clauses
  filterPart = filterPart
    .replace(/\bstatus\s*=\s*"?(?:open|to\s*do|todo)"?/gi, 'statusCategory != Done')
    .replace(/\bstatus\s*!=\s*"?(?:done|closed|resolved)"?/gi, 'statusCategory != Done')
    .replace(/\bstatus\s*=\s*"?in\s*progress"?/gi, 'statusCategory = "In Progress"')
    .replace(/\bstatus\s*=\s*"?(?:done|closed|resolved)"?/gi, 'statusCategory = Done');

  // Upgrade `priority = High` -> `priority in (High, Highest)` unless user explicitly asked for only Highest
  if (!/\bhighest\s+only\b|\bonly\s+high\b/i.test(lowerTranscript)) {
    filterPart = filterPart.replace(
      /\bpriority\s*=\s*"?high"?\b/gi,
      'priority in (High, Highest)'
    );
  }

  // If user asked for open / unassigned / overdue tickets (and not closed/done), enforce `statusCategory != Done`
  const wantsClosed = /\b(closed|done|completed|resolved)\b/i.test(lowerTranscript);
  const impliesOpen =
    !wantsClosed &&
    (/\b(open|unassigned|overdue|pending|active)\b/i.test(lowerTranscript) ||
      !/\bstatuscategory\b|\bstatus\b/i.test(filterPart));
  if (impliesOpen && !/\bstatuscategory\b/i.test(filterPart)) {
    filterPart = filterPart ? `${filterPart} AND statusCategory != Done` : 'statusCategory != Done';
  }

  // Clean up any double ANDs or stray outer parens
  filterPart = filterPart
    .replace(/\bAND\s+AND\b/gi, 'AND')
    .replace(/^\s*AND\s+|\s+AND\s*$/gi, '')
    .trim();

  const hasRemainingProjectClause = /\bproject\s*(=|in)\b/i.test(filterPart);
  if (safeProject && !hasRemainingProjectClause) {
    return filterPart
      ? `project = "${safeProject}" AND ${filterPart} ${orderPart}`
      : `project = "${safeProject}" ${orderPart}`;
  }

  return `${filterPart} ${orderPart}`.trim();
}

/**
 * Fetches open Jira tickets, optionally applying a sanitized Voice-to-JQL filter
 * with graceful fallback to default open tickets if Jira rejects the JQL syntax.
 */
async function fetchOpenTickets({
  projectKey = '',
  assignedToMeOnly = false,
  jqlFilter = '',
  jqlTranscript = '',
  includeClosed = false,
  maxResults = 15,
} = {}) {
  const safeProject = sanitizeProjectKey(projectKey);
  const safeLimit = Math.max(1, Math.min(Number(maxResults) || (includeClosed ? 100 : 35), 100));

  // Voice-to-JQL read-only search path
  if (typeof jqlFilter === 'string' && jqlFilter.trim()) {
    const scopedJql = buildScopedVoiceJql(jqlFilter, safeProject, jqlTranscript);
    if (scopedJql) {
      try {
        const filteredTickets = await runJqlSearch(scopedJql, safeLimit);
        return {
          tickets: filteredTickets,
          scopeLabel: 'filtered',
          projectKey: safeProject,
          activeJql: scopedJql,
          jqlFallbackWarning: '',
        };
      } catch (error) {
        console.warn('VoxOps Voice-to-JQL rejected by Jira, falling back:', error?.message || error);
        const fallback = await fetchOpenTickets({
          projectKey: safeProject,
          assignedToMeOnly,
          includeClosed,
          maxResults: safeLimit,
        });
        return {
          ...fallback,
          activeJql: '',
          jqlFallbackWarning: `Jira rejected the custom filter syntax, so I loaded your open queue instead.`,
        };
      }
    }
  }

  const projectClause = safeProject ? `project = "${safeProject}" AND ` : '';
  // When Kanban / Grid / Blockers / Analytics is active, include recently completed/Done tickets
  // (last 12 weeks / 84d) so Done columns, counters, and contribution tiles populate accurately.
  const statusClause = includeClosed
    ? '(statusCategory != Done OR updated >= -84d)'
    : 'statusCategory != Done';
  const orderClause = includeClosed ? 'ORDER BY updated DESC' : 'ORDER BY priority DESC, updated DESC';

  // Only restrict strictly to `assignee = currentUser()` when explicitly requested.
  // Otherwise, when a Jira project is selected, return the full project queue so newly created
  // unassigned tickets and teammates' tickets always appear consistently across List, Kanban,
  // Grid, Blockers, Analytics, Code Red, and Shift Briefing.
  if (assignedToMeOnly === true) {
    const assignedJql = `${projectClause}assignee = currentUser() AND ${statusClause} ${orderClause}`;
    const assignedTickets = await runJqlSearch(assignedJql, safeLimit);
    return {
      tickets: assignedTickets,
      scopeLabel: 'assigned',
      projectKey: safeProject,
      activeJql: '',
      jqlFallbackWarning: '',
    };
  }

  if (safeProject) {
    const projectQueueJql = `${projectClause}${statusClause} ${orderClause}`;
    const projectTickets = await runJqlSearch(projectQueueJql, safeLimit);
    return {
      tickets: projectTickets,
      scopeLabel: 'workspace',
      projectKey: safeProject,
      activeJql: '',
      jqlFallbackWarning: '',
    };
  }

  const personalOrUnassignedJql = `(assignee = currentUser() OR reporter = currentUser() OR assignee is EMPTY) AND ${statusClause} ${orderClause}`;
  const personalOrUnassignedTickets = await runJqlSearch(personalOrUnassignedJql, safeLimit);

  if (personalOrUnassignedTickets.length > 0) {
    return {
      tickets: personalOrUnassignedTickets,
      scopeLabel: 'workspace',
      projectKey: safeProject,
      activeJql: '',
      jqlFallbackWarning: '',
    };
  }

  const workspaceJql = `${statusClause} ${orderClause}`;
  const workspaceTickets = await runJqlSearch(workspaceJql, safeLimit);

  return {
    tickets: workspaceTickets,
    scopeLabel: 'workspace',
    projectKey: safeProject,
    activeJql: '',
    jqlFallbackWarning: '',
  };
}

/**
 * Fetches a single Jira ticket with all 12 enterprise fields.
 */
async function fetchSingleTicket(issueKey) {
  const safeKey = normalizeIssueKey(issueKey);
  if (!safeKey) {
    return null;
  }

  const fieldsQuery = TICKET_FIELDS.join(',');
  const response = await api.asUser().requestJira(
    route`/rest/api/3/issue/${safeKey}?fields=${fieldsQuery}`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
    }
  );

  if (!response.ok) {
    return null;
  }

  const issue = await response.json();
  return formatTicketDto(issue);
}

/**
 * Field 1 — Dynamic Issue Type Fuzzy Matcher.
 * Queries `/rest/api/3/issue/createmeta/{projectKey}/issuetypes` and fuzzy-matches
 * Gemini's requested issue type (Task, Bug, Incident, Service Request, etc.) against
 * the actual non-subtask issue types available in the target project.
 */
async function resolveProjectAndIssueType(requestedProjectKey = '', requestedIssueType = '') {
  let projectKey = sanitizeProjectKey(requestedProjectKey);

  if (!projectKey) {
    const projects = await fetchAccessibleProjects();
    if (projects.length === 0) {
      throw new Error(
        'No accessible Jira projects found for your account. Please create or join a Jira project first.'
      );
    }
    projectKey = projects[0].key;
  }

  try {
    const metaRes = await api.asUser().requestJira(
      route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
      }
    );

    if (metaRes.ok) {
      const meta = await metaRes.json();
      const rawTypes = Array.isArray(meta.issueTypes)
        ? meta.issueTypes
        : Array.isArray(meta.values)
          ? meta.values
          : [];
      const standardTypes = rawTypes.filter((t) => !t.subtask);

      if (standardTypes.length > 0) {
        const goal = (requestedIssueType || '').trim().toLowerCase();

        if (goal) {
          // 1. Exact case-insensitive match
          const exact = standardTypes.find((t) => t.name?.toLowerCase() === goal);
          if (exact) {
            return { projectKey, issueTypeId: exact.id || null, issueTypeName: exact.name };
          }

          // 2. Substring match (e.g., "[System] Incident" matches "incident", "[System] Service request" matches "service request")
          const contains = standardTypes.find(
            (t) =>
              t.name?.toLowerCase().includes(goal) ||
              goal.includes(t.name?.toLowerCase() || '___')
          );
          if (contains) {
            return { projectKey, issueTypeId: contains.id || null, issueTypeName: contains.name };
          }

          // 3. Synonym match across Jira Software / Jira Service Management naming conventions
          const synonymBuckets = [
            { keys: ['incident', 'outage', 'emergency', 'hazard', 'alert'], targets: ['incident', 'problem', 'bug', 'task'] },
            { keys: ['bug', 'defect', 'fault', 'broken', 'malfunction', 'error'], targets: ['bug', 'incident', 'problem', 'task'] },
            { keys: ['service request', 'request', 'support', 'supply', 'restock'], targets: ['service request', 'request', 'task'] },
            { keys: ['story', 'feature', 'enhancement'], targets: ['story', 'task'] },
            { keys: ['task', 'maintenance', 'inspection', 'chore', 'work'], targets: ['task', 'work item', 'service request'] },
          ];

          const bucket = synonymBuckets.find((b) => b.keys.some((k) => goal.includes(k)));
          if (bucket) {
            for (const target of bucket.targets) {
              const matched = standardTypes.find((t) => t.name?.toLowerCase().includes(target));
              if (matched) {
                return { projectKey, issueTypeId: matched.id || null, issueTypeName: matched.name };
              }
            }
          }
        }

        // Default fallback: Task -> first standard operational type
        const preferredDefaults = ['task', 'work item', 'incident', 'service request', 'bug', 'story'];
        for (const pref of preferredDefaults) {
          const found = standardTypes.find((t) => t.name?.toLowerCase().includes(pref));
          if (found) {
            return { projectKey, issueTypeId: found.id || null, issueTypeName: found.name };
          }
        }

        return {
          projectKey,
          issueTypeId: standardTypes[0].id || null,
          issueTypeName: standardTypes[0].name || 'Task',
        };
      }
    }
  } catch (error) {
    console.warn('VoxOps createmeta lookup fallback:', error?.message || error);
  }

  return {
    projectKey,
    issueTypeId: null,
    issueTypeName: requestedIssueType || 'Task',
  };
}

/**
 * Field 6 — Assignee Resolution (`me` via `/rest/api/3/myself`, named users via
 * `/rest/api/3/user/assignable/search` with fallback to `/rest/api/3/user/search`).
 */
async function resolveAssigneeAccountId(assigneeQuery, projectKey = '') {
  const raw = (assigneeQuery || '').trim();
  if (!raw) {
    return null;
  }

  const lower = raw.toLowerCase();
  if (['me', 'myself', 'self', 'current user', 'i'].includes(lower)) {
    const me = await fetchCurrentUser();
    if (!me?.accountId) {
      throw new Error('Could not resolve your Jira accountId for self-assignment.');
    }
    return { accountId: me.accountId, displayName: me.displayName, assignedToMe: true };
  }

  const safeProject = sanitizeProjectKey(projectKey);
  let candidates = [];

  if (safeProject) {
    const assignableRes = await api.asUser().requestJira(
      route`/rest/api/3/user/assignable/search?project=${safeProject}&query=${raw}&maxResults=10`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
      }
    );
    if (assignableRes.ok) {
      const data = await assignableRes.json();
      if (Array.isArray(data)) {
        candidates = data;
      }
    }
  }

  if (candidates.length === 0) {
    const searchRes = await api.asUser().requestJira(
      route`/rest/api/3/user/search?query=${raw}&maxResults=10`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
      }
    );
    if (searchRes.ok) {
      const data = await searchRes.json();
      if (Array.isArray(data)) {
        candidates = data;
      }
    }
  }

  const activeUsers = candidates.filter((u) => u?.accountId && u.active !== false);
  if (activeUsers.length === 0) {
    return null;
  }

  const exact = activeUsers.find((u) => u.displayName?.toLowerCase() === lower);
  const startsWith = activeUsers.find((u) => u.displayName?.toLowerCase().startsWith(lower));
  const chosen = exact || startsWith || activeUsers[0];

  return {
    accountId: chosen.accountId,
    displayName: chosen.displayName || raw,
    assignedToMe: false,
  };
}

/**
 * Assigns an issue via `PUT /rest/api/3/issue/{key}/assignee`.
 */
async function assignJiraIssue(issueKey, assigneeQuery, projectKey = '') {
  const safeKey = normalizeIssueKey(issueKey, projectKey);
  const derivedProject = sanitizeProjectKey(projectKey) || safeKey.split('-')[0] || '';
  const resolved = await resolveAssigneeAccountId(assigneeQuery, derivedProject);

  if (!resolved) {
    return {
      ok: false,
      skipped: true,
      detail: `No assignable Jira user matched "${assigneeQuery}".`,
    };
  }

  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${safeKey}/assignee`, {
    method: 'PUT',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ accountId: resolved.accountId }),
  });

  if (!res.ok) {
    throw new Error(await formatJiraError(res, `Assign ${safeKey} to ${resolved.displayName}`));
  }

  return {
    ok: true,
    assigneeName: resolved.displayName,
    accountId: resolved.accountId,
    assignedToMe: Boolean(resolved.assignedToMe),
  };
}

/**
 * Field 4 — Status Transition Matcher & Executor.
 */
function findMatchingTransition(transitions, targetStatus) {
  const goal = (targetStatus || '').trim().toLowerCase();
  if (!goal || !Array.isArray(transitions) || transitions.length === 0) {
    return null;
  }

  const exact = transitions.find(
    (tr) => tr.name?.toLowerCase() === goal || tr.to?.name?.toLowerCase() === goal
  );
  if (exact) {
    return exact;
  }

  const partial = transitions.find(
    (tr) =>
      tr.name?.toLowerCase().includes(goal) ||
      tr.to?.name?.toLowerCase().includes(goal) ||
      goal.includes(tr.to?.name?.toLowerCase() || '___')
  );
  if (partial) {
    return partial;
  }

  const wantsDone = /\b(done|complete|completed|close|closed|finish|finished|resolve|resolved|fixed)\b/.test(goal);
  const wantsInProgress = /\b(progress|start|started|working|active|begin|ongoing)\b/.test(goal);
  const wantsTodo = /\b(todo|to do|open|reopen|backlog|new|reset)\b/.test(goal);

  if (wantsDone) {
    return transitions.find((tr) => tr.to?.statusCategory?.key === 'done') || null;
  }
  if (wantsInProgress) {
    return transitions.find((tr) => tr.to?.statusCategory?.key === 'indeterminate') || null;
  }
  if (wantsTodo) {
    return transitions.find((tr) => tr.to?.statusCategory?.key === 'new') || null;
  }

  return null;
}

async function transitionIssueStatus(issueKey, targetStatus) {
  const transRes = await api.asUser().requestJira(
    route`/rest/api/3/issue/${issueKey}/transitions`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
    }
  );

  if (!transRes.ok) {
    throw new Error(await formatJiraError(transRes, `Fetch transitions for ${issueKey}`));
  }

  const transData = await transRes.json();
  const transitions = Array.isArray(transData.transitions) ? transData.transitions : [];
  const availableTransitions = transitions.map((tr) => tr.to?.name || tr.name).filter(Boolean);
  const matched = findMatchingTransition(transitions, targetStatus);

  if (!matched) {
    return {
      ok: false,
      skipped: true,
      availableTransitions,
      detail:
        availableTransitions.length > 0
          ? `Status "${targetStatus}" not available. Options: ${availableTransitions.join(', ')}.`
          : `No workflow transitions available for ${issueKey}.`,
    };
  }

  const applyRes = await api.asUser().requestJira(
    route`/rest/api/3/issue/${issueKey}/transitions`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ transition: { id: matched.id } }),
    }
  );

  if (!applyRes.ok) {
    throw new Error(await formatJiraError(applyRes, `Transition ${issueKey} to ${matched.name}`));
  }

  return {
    ok: true,
    newStatus: matched.to?.name || matched.name,
    availableTransitions,
  };
}

/**
 * Field 8 — Post ADF Comment via `POST /rest/api/3/issue/{key}/comment`.
 */
async function addJiraComment(issueKey, commentText, { voiceAttributed = false } = {}) {
  const clean = (commentText || '').trim();
  if (!clean) {
    return { ok: false, skipped: true, detail: 'Empty comment skipped.' };
  }

  const bodyText = voiceAttributed ? `[VoxOps Voice Note] ${clean}` : clean;
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ body: buildAdfDocument(bodyText) }),
  });

  if (!res.ok) {
    throw new Error(await formatJiraError(res, `Add comment to ${issueKey}`));
  }

  return { ok: true, commentText: clean };
}

/**
 * Fields 5, 9, 10 — Update issue fields (Labels merged, Priority with fallback, Due Date with fallback)
 * via `PUT /rest/api/3/issue/{key}`.
 */
async function updateIssueFieldSafely(issueKey, fieldsPayload, fieldLabel) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}`, {
    method: 'PUT',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields: fieldsPayload }),
  });

  if (!res.ok) {
    const errText = await formatJiraError(res, `Update ${fieldLabel} on ${issueKey}`);
    // Gracefully report hidden-on-screen field errors without aborting compound flows
    if (res.status === 400 && /cannot be set|not on the appropriate screen|unknown/i.test(errText)) {
      return {
        ok: false,
        skipped: true,
        detail: `${fieldLabel} is not exposed on this project's edit screen.`,
      };
    }
    throw new Error(errText);
  }

  return { ok: true };
}

async function addLabelsToIssue(issueKey, rawLabels) {
  const incoming = sanitizeLabels(rawLabels);
  if (incoming.length === 0) {
    return { ok: false, skipped: true, detail: 'No valid labels provided.' };
  }

  const currentTicket = await fetchSingleTicket(issueKey);
  const existing = Array.isArray(currentTicket?.labels) ? currentTicket.labels : [];
  const merged = [...new Set([...existing, ...incoming])];

  const res = await updateIssueFieldSafely(issueKey, { labels: merged }, 'Labels');
  return { ...res, addedLabels: incoming, mergedLabels: merged };
}

async function setPriorityOnIssue(issueKey, rawPriority) {
  const normalized = normalizePriority(rawPriority);
  let res = await updateIssueFieldSafely(issueKey, { priority: { name: normalized } }, 'Priority');
  if (!res.ok && !res.skipped && normalized === 'Highest') {
    res = await updateIssueFieldSafely(issueKey, { priority: { name: 'High' } }, 'Priority');
    if (res.ok) {
      return { ok: true, priority: 'High' };
    }
  }
  return { ...res, priority: normalized };
}

async function setDueDateOnIssue(issueKey, rawDueDate) {
  const isoDate = normalizeDueDate(rawDueDate);
  if (!isoDate) {
    return { ok: false, skipped: true, detail: `Could not parse due date "${rawDueDate}".` };
  }
  const res = await updateIssueFieldSafely(issueKey, { duedate: isoDate }, 'Due date');
  return { ...res, dueDate: isoDate };
}

/**
 * Field 11 — Time Tracking / Worklog (`POST /rest/api/3/issue/{key}/worklog`).
 */
async function logWorkOnIssue(issueKey, rawTimeSpent, worklogComment = '') {
  const parsed = parseTimeSpent(rawTimeSpent);
  if (!parsed) {
    return {
      ok: false,
      skipped: true,
      detail: `Could not understand duration "${rawTimeSpent}".`,
    };
  }

  const payload = {
    timeSpentSeconds: parsed.seconds,
    comment: buildAdfDocument(
      (worklogComment || '').trim() || `Logged ${parsed.display} via VoxOps AI voice command.`
    ),
  };

  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/worklog`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await formatJiraError(res, `Log work on ${issueKey}`);
    if (res.status === 400 || res.status === 403) {
      return { ok: false, skipped: true, detail: errText };
    }
    throw new Error(errText);
  }

  return {
    ok: true,
    timeSpent: parsed.display,
    timeSpentSeconds: parsed.seconds,
  };
}

/**
 * Field 12 — Issue Linking (`GET /rest/api/3/issueLinkType` + `POST /rest/api/3/issueLink`).
 * Resolves link types dynamically and maps Jira Cloud POST /issueLink directionality accurately:
 *   - outward ("A blocks B"):        inwardIssue = A, outwardIssue = B (shows "blocks B" on A)
 *   - inward  ("A is blocked by B"): inwardIssue = B, outwardIssue = A (shows "is blocked by B" on A)
 */
async function linkJiraIssues({
  sourceIssueKey,
  linkedIssueKey,
  linkType = 'Relates',
  linkDirection = 'outward',
  defaultProjectKey = '',
}) {
  const sourceKey = normalizeIssueKey(sourceIssueKey, defaultProjectKey);
  const targetKey = normalizeIssueKey(linkedIssueKey, defaultProjectKey || sourceKey.split('-')[0]);

  if (!sourceKey || !targetKey) {
    return {
      ok: false,
      skipped: true,
      detail: 'Both source and target Jira issue keys are required to link issues.',
    };
  }
  if (sourceKey === targetKey) {
    return { ok: false, skipped: true, detail: `Cannot link ${sourceKey} to itself.` };
  }

  // Fetch actual link types configured on this Jira Cloud instance
  const typesRes = await api.asUser().requestJira(route`/rest/api/3/issueLinkType`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });

  let linkTypes = [];
  if (typesRes.ok) {
    const data = await typesRes.json();
    linkTypes = Array.isArray(data.issueLinkTypes) ? data.issueLinkTypes : [];
  }

  const goal = (linkType || 'Relates').trim().toLowerCase();
  let chosenType =
    linkTypes.find(
      (lt) =>
        lt.name?.toLowerCase() === goal ||
        lt.outward?.toLowerCase() === goal ||
        lt.inward?.toLowerCase() === goal
    ) ||
    linkTypes.find(
      (lt) =>
        lt.name?.toLowerCase().includes(goal) ||
        lt.outward?.toLowerCase().includes(goal) ||
        lt.inward?.toLowerCase().includes(goal)
    );

  // Synonym fallback (e.g., "blocking" -> Blocks, "dup" -> Duplicate, "related" -> Relates)
  if (!chosenType && linkTypes.length > 0) {
    if (/block|depend/.test(goal)) {
      chosenType = linkTypes.find((lt) => /block/i.test(`${lt.name} ${lt.outward}`));
    } else if (/dup/.test(goal)) {
      chosenType = linkTypes.find((lt) => /dup/i.test(`${lt.name} ${lt.outward}`));
    } else if (/relat|connect|link/.test(goal)) {
      chosenType = linkTypes.find((lt) => /relat/i.test(`${lt.name} ${lt.outward}`));
    }
    chosenType = chosenType || linkTypes[0];
  }

  const resolvedTypeName = chosenType?.name || (goal.includes('block') ? 'Blocks' : goal.includes('dup') ? 'Duplicate' : 'Relates');

  // Auto-detect inward phrasing if caller passed "is blocked by" or "blocked by"
  const isInward =
    linkDirection === 'inward' ||
    /\b(blocked by|duplicated by|is blocked|depends on)\b/i.test(goal);

  // Jira Cloud POST /rest/api/3/issueLink creates the outward verb ("blocks") from inwardIssue -> outwardIssue
  const inwardIssue = isInward ? { key: targetKey } : { key: sourceKey };
  const outwardIssue = isInward ? { key: sourceKey } : { key: targetKey };

  const createRes = await api.asUser().requestJira(route`/rest/api/3/issueLink`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      type: { name: resolvedTypeName },
      outwardIssue,
      inwardIssue,
    }),
  });

  if (!createRes.ok) {
    const errText = await formatJiraError(createRes, `Link ${sourceKey} and ${targetKey}`);
    if (createRes.status === 400 || createRes.status === 404) {
      return { ok: false, skipped: true, detail: errText };
    }
    throw new Error(errText);
  }

  const relationLabel = isInward
    ? chosenType?.inward || `is linked from`
    : chosenType?.outward || resolvedTypeName.toLowerCase();

  return {
    ok: true,
    linkTypeName: resolvedTypeName,
    relationLabel,
    sourceKey,
    targetKey,
    direction: isInward ? 'inward' : 'outward',
  };
}

/**
 * Full 12-Field Ticket Creation (`POST /rest/api/3/issue` + safe field retry + assignee attribution).
 * Automatically strips unsupported screen fields (such as `priority`, `duedate`, or `labels`)
 * and retries cleanly if the target Jira project hides them, reporting every applied/skipped field.
 */
async function createJiraTicket({
  summary,
  description = '',
  descriptionOverview = '',
  descriptionBullets = [],
  issueType = '',
  priority = '',
  assigneeQuery = '',
  labels = [],
  dueDate = '',
  projectKey = '',
  sourceTranscript = '',
  autoTriagedSafety = false,
}) {
  const cleanSummary = clampSummary(summary);
  if (!cleanSummary) {
    throw new Error('A ticket summary is required to create a Jira issue.');
  }

  const combinedContext = `${cleanSummary} ${description} ${descriptionOverview} ${sourceTranscript}`;
  const isAutoTriagedSafety = Boolean(autoTriagedSafety || detectSafetyCriticalIncident(combinedContext));

  // Auto-Triage Safety escalation: ensure safety incidents default to Incident, Highest, safety-critical label, and today's due date
  const effectiveIssueType = issueType || (isAutoTriagedSafety ? 'Incident' : '');
  const resolved = await resolveProjectAndIssueType(projectKey, effectiveIssueType);

  const inferredPriority = isAutoTriagedSafety
    ? 'Highest'
    : normalizePriority(priority, combinedContext);

  const autoContextLabels = isAutoTriagedSafety
    ? ['safety-critical', ...extractAutoTriageContextLabels(combinedContext)]
    : [];
  const cleanLabels = sanitizeLabels([
    ...(Array.isArray(labels) ? labels : sanitizeLabels(labels)),
    ...autoContextLabels,
  ]);

  const cleanDueDate =
    normalizeDueDate(dueDate) || (isAutoTriagedSafety ? getCurrentDateContext().isoDate : '');

  const effectiveBullets =
    Array.isArray(descriptionBullets) && descriptionBullets.length > 0
      ? descriptionBullets
      : isAutoTriagedSafety
        ? [
            `Symptom/Details: ${cleanSummary}`,
            `Urgency: Auto-triaged as safety-critical (${inferredPriority} priority, due ${cleanDueDate})`,
            `Source: Reported hands-free via VoxOps AI`,
          ]
        : [];

  const adfDescription =
    descriptionOverview || effectiveBullets.length > 0
      ? buildStructuredAdfDocument({
          overview: descriptionOverview || description || `Hands-free field report: ${cleanSummary}`,
          bullets: effectiveBullets,
          fallbackText: `Reported hands-free via VoxOps AI: ${cleanSummary}`,
        })
      : buildAdfDocument(description || `Reported hands-free via VoxOps AI: ${cleanSummary}`);

  const issueTypeField = resolved.issueTypeId
    ? { id: resolved.issueTypeId }
    : { name: resolved.issueTypeName };

  const fields = {
    project: { key: resolved.projectKey },
    summary: cleanSummary,
    description: adfDescription,
    issuetype: issueTypeField,
    priority: { name: inferredPriority },
  };

  if (cleanLabels.length > 0) {
    fields.labels = cleanLabels;
  }
  if (cleanDueDate) {
    fields.duedate = cleanDueDate;
  }

  const skippedFields = [];
  let response = null;
  let lastError = '';

  // Resilient create loop: gracefully drop screen-hidden fields (priority / duedate / labels) or downgrade Highest -> High
  for (let attempt = 0; attempt < 4; attempt += 1) {
    response = await api.asUser().requestJira(route`/rest/api/3/issue`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fields }),
    });

    if (response.ok) {
      break;
    }

    lastError = await formatJiraError(response, 'Create Jira issue');
    if (response.status !== 400) {
      throw new Error(lastError);
    }

    const lowerErr = lastError.toLowerCase();
    let adjusted = false;

    if (fields.priority?.name === 'Highest' && lowerErr.includes('priority') && !lowerErr.includes('screen')) {
      fields.priority = { name: 'High' };
      adjusted = true;
    } else if (fields.priority && lowerErr.includes('priority')) {
      delete fields.priority;
      skippedFields.push('priority');
      adjusted = true;
    }

    if (fields.duedate && (lowerErr.includes('duedate') || lowerErr.includes('due date'))) {
      delete fields.duedate;
      skippedFields.push('dueDate');
      adjusted = true;
    }

    if (fields.labels && lowerErr.includes('labels')) {
      delete fields.labels;
      skippedFields.push('labels');
      adjusted = true;
    }

    if (!adjusted) {
      throw new Error(lastError);
    }
  }

  if (!response || !response.ok) {
    throw new Error(lastError || 'Create Jira issue failed.');
  }

  const created = await response.json();
  const createdKey = created.key;

  // Apply Assignee via dedicated `/assignee` endpoint (works reliably even when hidden from Create screen)
  let assignedTo = '';
  let assignedToMe = false;
  if (assigneeQuery && assigneeQuery.trim()) {
    try {
      const assignRes = await assignJiraIssue(createdKey, assigneeQuery, resolved.projectKey);
      if (assignRes.ok) {
        assignedTo = assignRes.assigneeName;
        assignedToMe = Boolean(assignRes.assignedToMe);
      } else {
        skippedFields.push(`assignee (${assignRes.detail})`);
      }
    } catch (err) {
      skippedFields.push(`assignee (${err?.message || 'failed'})`);
    }
  }

  const fullTicket = (await fetchSingleTicket(createdKey)) || {
    id: created.id || '',
    key: createdKey,
    summary: cleanSummary,
    description: descriptionOverview || description || cleanSummary,
    status: 'To Do',
    statusCategory: 'new',
    priority: fields.priority?.name || inferredPriority,
    issueType: resolved.issueTypeName,
    assignee: assignedTo || 'Unassigned',
    reporter: '',
    labels: fields.labels || [],
    dueDate: fields.duedate || '',
    isOverdue: false,
    timeSpent: '',
    timeSpentSeconds: 0,
    issueLinks: [],
    attachmentCount: 0,
    projectKey: resolved.projectKey,
    projectName: resolved.projectKey,
    updated: new Date().toISOString(),
    created: new Date().toISOString(),
  };

  return {
    ticket: fullTicket,
    appliedPriority: fields.priority?.name || null,
    appliedDueDate: fields.duedate || null,
    appliedLabels: fields.labels || [],
    assignedTo,
    assignedToMe,
    autoTriagedSafety: isAutoTriagedSafety,
    skippedFields,
  };
}

// ============================================================================
// COMPOUND MULTI-ACTION SEQUENTIAL EXECUTOR
// ============================================================================

/**
 * Executes an ordered array of Jira sub-actions (LOG_WORK, COMMENT, ADD_LABELS,
 * SET_PRIORITY, SET_DUE_DATE, ASSIGN, TRANSITION, LINK_ISSUE) sequentially,
 * collecting structured confirmation badges and succeeded/skipped details.
 *
 * @param {object} params
 * @param {Array<object>} params.actions
 * @param {string} [params.defaultIssueKey]
 * @param {string} [params.defaultProjectKey]
 * @param {boolean} [params.voiceAttributed=true]
 * @returns {Promise<{ actionSummary: Array<object>, badges: string[], primaryIssueKey: string, highlightType: string }>}
 */
async function executeCompoundActions({
  actions = [],
  defaultIssueKey = '',
  defaultProjectKey = '',
  voiceAttributed = true,
}) {
  const actionSummary = [];
  const badges = [];
  let primaryIssueKey = normalizeIssueKey(defaultIssueKey, defaultProjectKey);
  let highlightType = 'commented';
  let loggedWorkSucceeded = false;
  let movedToDoneSucceeded = false;
  let assignedToMe = false;

  for (const act of actions) {
    if (!act || typeof act !== 'object') {
      continue;
    }

    const type = String(act.type || '').toUpperCase().trim();
    const issueKey = normalizeIssueKey(act.issueKey || primaryIssueKey, defaultProjectKey);

    if (!issueKey) {
      actionSummary.push({
        type,
        status: 'skipped',
        badge: 'MISSING KEY',
        detail: 'No valid Jira issue key was resolved for this action.',
        issueKey: '',
      });
      continue;
    }

    if (!primaryIssueKey) {
      primaryIssueKey = issueKey;
    }

    try {
      if (type === 'LOG_WORK') {
        const res = await logWorkOnIssue(issueKey, act.timeSpent, act.worklogComment || act.commentText);
        if (res.ok) {
          loggedWorkSucceeded = true;
          const badge = `+${res.timeSpent} LOGGED`;
          badges.push(badge);
          actionSummary.push({
            type,
            status: 'succeeded',
            badge,
            detail: `Logged ${res.timeSpent} on ${issueKey}`,
            spokenStep: `logged ${expandSpokenDurations(res.timeSpent)}`,
            issueKey,
          });
        } else {
          actionSummary.push({ type, status: 'skipped', badge: 'WORKLOG SKIPPED', detail: res.detail, issueKey });
        }
      } else if (type === 'COMMENT') {
        const res = await addJiraComment(issueKey, act.commentText, { voiceAttributed });
        if (res.ok) {
          const badge = 'COMMENTED';
          badges.push(badge);
          actionSummary.push({
            type,
            status: 'succeeded',
            badge,
            detail: `Added comment to ${issueKey}`,
            spokenStep: 'added your comment',
            issueKey,
          });
        } else {
          actionSummary.push({ type, status: 'skipped', badge: 'COMMENT SKIPPED', detail: res.detail, issueKey });
        }
      } else if (type === 'ADD_LABELS') {
        const res = await addLabelsToIssue(issueKey, act.labels);
        if (res.ok) {
          const badge = `TAGGED: ${res.addedLabels.slice(0, 2).join(', ')}`;
          badges.push(badge);
          actionSummary.push({
            type,
            status: 'succeeded',
            badge,
            detail: `Tagged ${issueKey} with ${res.addedLabels.join(', ')}`,
            spokenStep: `tagged it ${res.addedLabels.join(' and ')}`,
            issueKey,
          });
        } else {
          actionSummary.push({ type, status: 'skipped', badge: 'LABELS SKIPPED', detail: res.detail, issueKey });
        }
      } else if (type === 'ASSIGN') {
        const res = await assignJiraIssue(issueKey, act.assigneeQuery, defaultProjectKey);
        if (res.ok) {
          if (res.assignedToMe) {
            assignedToMe = true;
          }
          const badge = res.assignedToMe ? 'ASSIGNED TO YOU' : `ASSIGNED: ${res.assigneeName}`;
          badges.push(badge);
          actionSummary.push({
            type,
            status: 'succeeded',
            badge,
            detail: `Assigned ${issueKey} to ${res.assigneeName}`,
            spokenStep: res.assignedToMe ? 'assigned it to you' : `assigned it to ${res.assigneeName}`,
            issueKey,
          });
        } else {
          actionSummary.push({ type, status: 'skipped', badge: 'ASSIGN SKIPPED', detail: res.detail, issueKey });
        }
      } else if (type === 'SET_PRIORITY') {
        const res = await setPriorityOnIssue(issueKey, act.priority);
        if (res.ok) {
          const badge = `PRIORITY: ${res.priority.toUpperCase()}`;
          badges.push(badge);
          actionSummary.push({
            type,
            status: 'succeeded',
            badge,
            detail: `Set ${issueKey} priority to ${res.priority}`,
            spokenStep: `set priority to ${res.priority}`,
            issueKey,
          });
        } else {
          actionSummary.push({ type, status: 'skipped', badge: 'PRIORITY SKIPPED', detail: res.detail, issueKey });
        }
      } else if (type === 'SET_DUE_DATE') {
        const res = await setDueDateOnIssue(issueKey, act.dueDate);
        if (res.ok) {
          const badge = `DUE ${res.dueDate}`;
          badges.push(badge);
          actionSummary.push({
            type,
            status: 'succeeded',
            badge,
            detail: `Set ${issueKey} due date to ${res.dueDate}`,
            spokenStep: `set the due date to ${res.dueDate}`,
            issueKey,
          });
        } else {
          actionSummary.push({ type, status: 'skipped', badge: 'DUE DATE SKIPPED', detail: res.detail, issueKey });
        }
      } else if (type === 'TRANSITION') {
        const res = await transitionIssueStatus(issueKey, act.targetStatus);
        if (res.ok) {
          highlightType = 'status';
          if (/\b(done|closed|resolved|complete|completed)\b/i.test(res.newStatus || '')) {
            movedToDoneSucceeded = true;
          }
          const badge = `MOVED -> ${res.newStatus.toUpperCase()}`;
          badges.push(badge);
          actionSummary.push({
            type,
            status: 'succeeded',
            badge,
            detail: `Moved ${issueKey} to ${res.newStatus}`,
            spokenStep: `moved it to ${res.newStatus}`,
            issueKey,
          });
        } else {
          actionSummary.push({ type, status: 'skipped', badge: 'STATUS SKIPPED', detail: res.detail, issueKey });
        }
      } else if (type === 'LINK_ISSUE') {
        const res = await linkJiraIssues({
          sourceIssueKey: issueKey,
          linkedIssueKey: act.linkedIssueKey,
          linkType: act.linkType || 'Relates',
          linkDirection: act.linkDirection || 'outward',
          defaultProjectKey,
        });
        if (res.ok) {
          const badge = `LINKED -> ${res.targetKey}`;
          badges.push(badge);
          actionSummary.push({
            type,
            status: 'succeeded',
            badge,
            detail: `Linked ${res.sourceKey} (${res.relationLabel}) ${res.targetKey}`,
            spokenStep: `linked it as ${res.relationLabel} ${formatPhoneticIssueKey(res.targetKey)}`,
            issueKey,
          });
        } else {
          actionSummary.push({ type, status: 'skipped', badge: 'LINK SKIPPED', detail: res.detail, issueKey });
        }
      }
    } catch (error) {
      console.error(`VoxOps multi-action step ${type} on ${issueKey} failed:`, error);
      actionSummary.push({
        type,
        status: 'failed',
        badge: `${type} ERROR`,
        detail: error?.message || `Failed to execute ${type}.`,
        issueKey,
      });
    }
  }

  const succeededCount = actionSummary.filter((s) => s.status === 'succeeded').length;
  const clicksSaved = succeededCount > 0 ? succeededCount * 3 : 0;
  const markedDoneWithoutWorklog = movedToDoneSucceeded && !loggedWorkSucceeded;

  return {
    actionSummary,
    badges: [...new Set(badges)],
    primaryIssueKey,
    highlightType,
    assignedToMe,
    markedDoneWithoutWorklog,
    clicksSaved,
  };
}

// ============================================================================
// VOICE SHIFT BRIEFING GENERATOR
// ============================================================================

/**
 * Inspects open Jira tickets and generates a crisp ~15-second spoken shift handover
 * summarizing Highest/High priority items, overdue deadlines, In Progress work,
 * and blocked tickets — ending with an actionable voice follow-up question.
 *
 * @param {Array<object>} tickets
 * @returns {{ spokenReply: string, stats: object, topIssueKey: string }}
 */
function buildShiftBriefing(tickets = []) {
  const highPriority = tickets.filter((t) => /^(highest|high|urgent|critical)$/i.test(t.priority));
  const overdue = tickets.filter((t) => t.isOverdue);
  const inProgress = tickets.filter(
    (t) => t.statusCategory === 'indeterminate' || /progress/i.test(t.status)
  );
  const blocked = tickets.filter(
    (t) =>
      (Array.isArray(t.issueLinks) &&
        t.issueLinks.some((l) => /blocked\s*by/i.test(l.relation || ''))) ||
      (Array.isArray(t.labels) && t.labels.some((lbl) => /^blocked$/i.test(lbl)))
  );

  const urgentFocus = overdue[0] || highPriority[0] || inProgress[0] || tickets[0] || null;

  const stats = {
    totalOpen: tickets.length,
    highPriorityCount: highPriority.length,
    overdueCount: overdue.length,
    inProgressCount: inProgress.length,
    blockedCount: blocked.length,
    topIssueKey: urgentFocus?.key || '',
    topIssueSummary: urgentFocus?.summary || '',
    topIssueStatus: urgentFocus?.status || '',
    topIssuePriority: urgentFocus?.priority || '',
  };

  if (tickets.length === 0) {
    return {
      spokenReply: 'Shift briefing clear. Zero open tickets right now. Tell me if anything comes up.',
      stats,
      topIssueKey: '',
    };
  }

  // Keep Shift Briefing ultra-crisp (<= ~35 words) for rapid Gemini & on-device TTS playback
  const sentences = [];
  sentences.push(
    `Shift briefing: ${tickets.length} open, ${highPriority.length} high priority, ${inProgress.length} active, ${overdue.length} overdue${blocked.length > 0 ? `, ${blocked.length} blocked` : ''}.`
  );

  if (urgentFocus) {
    const keySpoken = formatPhoneticIssueKey(urgentFocus.key);
    const shortSummary =
      urgentFocus.summary.length > 52
        ? `${urgentFocus.summary.slice(0, 49).trim()}...`
        : urgentFocus.summary;
    const followUp =
      urgentFocus.statusCategory === 'indeterminate'
        ? `Want to log time or update ${keySpoken}?`
        : `Want me to assign ${keySpoken} to you and start it?`;
    sentences.push(`Top focus is ${keySpoken}, ${shortSummary}. ${followUp}`);
  }

  return {
    spokenReply: sanitizeSpokenReply(sentences.join(' ')),
    stats,
    topIssueKey: urgentFocus?.key || '',
  };
}

// ============================================================================
// GEMINI REST API — 12-FIELD INTENT PARSING & NATIVE STUDIO TTS
// ============================================================================

/**
 * Builds the upgraded Gemini system prompt for 12-field enterprise Jira extraction,
 * compound multi-action planning, Voice-to-JQL, and Shift Briefing.
 */
function buildGeminiSystemPrompt({ industry, defaultProjectKey, currentDateISO, currentDayOfWeek }) {
  return [
    'You are VoxOps AI, an enterprise hands-free Jira voice intelligence assistant for factory technicians, hospital nurses, and commercial kitchen teams.',
    `Current UTC Date: ${currentDateISO} (${currentDayOfWeek}).`,
    `Active Industry Preset: ${industry || 'Factory Floor'}.`,
    defaultProjectKey ? `Active Jira Project Key: ${defaultProjectKey}.` : '',
    '',
    'Analyze the user voice transcript and the provided openTicketsSnapshot, then output ONLY a valid JSON object matching this exact schema:',
    '{',
    '  "intent": "CREATE_TICKET" | "MULTI_ACTION" | "SEARCH_JQL" | "SHIFT_BRIEFING" | "LIST_TICKETS" | "UPLOAD_IMAGE" | "SWITCH_VIEW" | "HELP",',
    '  "autoTriagedSafety": false,',
    '  "targetIssueKey": "string | null",',
    '  "viewMode": "list | github_grid | focus | kanban | blocker_map | analytics | code_red | null",',
    '  "focusIssueKey": "string | null (resolved ticket key when entering focus mode)",',
    '  "gridFilter": "all | open | in_progress | done | high_priority | null",',
    '  "createPayload": {',
    '    "issueType": "string | null (Incident, Bug, Task, Service Request)",',
    '    "summary": "string | null (crisp headline <= 120 chars)",',
    '    "descriptionOverview": "string | null (1 short context sentence)",',
    '    "descriptionBullets": ["Location: ...", "Symptom: ...", "Urgency: ..."],',
    '    "priority": "Highest | High | Medium | Low | null",',
    '    "assigneeQuery": "me | string | null",',
    '    "labels": ["lowercase-hyphenated"],',
    '    "dueDate": "YYYY-MM-DD | null"',
    '  },',
    '  "actions": [',
    '    {',
    '      "type": "LOG_WORK | COMMENT | TRANSITION | ASSIGN | ADD_LABELS | SET_PRIORITY | SET_DUE_DATE | LINK_ISSUE",',
    '      "issueKey": "string | null",',
    '      "timeSpent": "string | null (e.g. 45m, 1h 30m, 2h)",',
    '      "worklogComment": "string | null",',
    '      "commentText": "string | null",',
    '      "targetStatus": "string | null",',
    '      "assigneeQuery": "me | string | null",',
    '      "labels": ["string"],',
    '      "priority": "Highest | High | Medium | Low | null",',
    '      "dueDate": "YYYY-MM-DD | null",',
    '      "linkType": "Blocks | Duplicate | Relates | null",',
    '      "linkedIssueKey": "string | null",',
    '      "linkDirection": "outward | inward | null"',
    '    }',
    '  ],',
    '  "jqlQuery": "string | null",',
    '  "spokenReply": "string"',
    '}',
    '',
    'CRITICAL EXTRACTION RULES:',
    '1. Intent selection:',
    '   - CREATE_TICKET: Creating a new issue OR reporting a live field problem/hazard even without saying "create ticket" (for example, "Oxygen sensor in ICU Bay 4 is leaking."). You may also attach follow-up actions in `actions` with `issueKey: null`.',
    '   - MULTI_ACTION: One or more updates to an existing ticket (worklog, comment, status transition, assign, labels, due date, priority, or issue link). Emit one object per operation in `actions` in execution order. If the user ALSO asks to open a view (e.g. "Link CLSD-28 as blocking CLSD-27 and show blocker map"), keep intent="MULTI_ACTION", include the LINK_ISSUE action in `actions`, AND set viewMode="blocker_map".',
    '   - SEARCH_JQL: Natural filtering queries like "Show me all high priority open tickets", "Show me all unassigned high priority tickets", "Which tickets are overdue?", or "Show safety critical tickets in progress". Put a valid read-only Jira Cloud JQL clause in `jqlQuery` WITHOUT any `project = ...` prefix (the backend scopes project automatically). STRICT JQL RULES: (a) for "open" ALWAYS use `statusCategory != Done` (NEVER `status = "Open"`), (b) for "in progress" ALWAYS use `statusCategory = "In Progress"`, (c) for "done"/"closed" ALWAYS use `statusCategory = Done`, (d) for "high priority" ALWAYS use `priority in (High, Highest)`, (e) for "unassigned" ALWAYS use `assignee is EMPTY`, (f) for "overdue" ALWAYS use `duedate < startOfDay() AND statusCategory != Done ORDER BY duedate ASC`.',
    '   - SHIFT_BRIEFING: "Give me my shift briefing", "Start shift handover", or asking for urgent/overdue status overview.',
    '   - LIST_TICKETS: General "read my open tickets" or "list tickets" request.',
    '   - UPLOAD_IMAGE: User wants to upload, attach, add, or take a photo/picture/image for a ticket (e.g. "Upload a photo to CLSD-6", "Attach an image to the overheating ticket", "I need to add a picture to ticket one", "Take a photo for CLSD-4"). Resolve `targetIssueKey` from explicit keys or `openTicketsSnapshot` (summary or ordinal); if no ticket is named, set `targetIssueKey` to the most recent open ticket or null. Return a crisp 10 to 15 word `spokenReply` like "Ready. Drop or take your photo for C L S D 6 now."',
    '   - SWITCH_VIEW: User wants to switch the workspace view mode:',
    '       * viewMode="github_grid": "Show my work in GitHub grid view", "Open the activity grid", "Show open and closed tickets in grid style" (set optional gridFilter).',
    '       * viewMode="focus": "Focus on CLSD-6", "Open War Room for CLSD-5", "Start working on CLSD-6" (set focusIssueKey to the exact resolved Jira key, e.g. "CLSD-6").',
    '       * viewMode="kanban": "Show Kanban board", "Open board view".',
    '       * viewMode="blocker_map": "Show blocker map", "What is blocking what?", "Show dependencies".',
    '       * viewMode="analytics": "Show shift analytics", "Show team workload", "Show workload pulse".',
    '       * viewMode="code_red": "Code Red mode", "Show emergencies only", "Safety alert mode".',
    '       * viewMode="list": "Exit Code Red", "Switch back to list view", "Normal mode", "Exit focus".',
    '       Keep spokenReply crisp (10 to 16 words).',
    '   - HELP: General Q&A about visible tickets or assistant usage.',
    '2. Auto-Triage Safety (VERY IMPORTANT):',
    '   - If the report describes leaking, fire, smoke, overheating, oxygen, ICU, emergency, down, broken, spill, contamination, or safety hazard:',
    `     Set "autoTriagedSafety": true, priority: "Highest", issueType: "Incident", dueDate: "${currentDateISO}" (unless another date is stated), and include "safety-critical" plus location/asset tags in labels (e.g. ["safety-critical", "icu-bay-4"]).`,
    '3. Pronouns & Ticket Matching:',
    '   - Resolve "ticket one", "the top ticket", "the overheating issue", or follow-up confirmations like "Yes, assign it to me and start it" against `openTicketsSnapshot` / `lastBriefingTopIssueKey` into the EXACT Jira key (e.g. "CLSD-6").',
    '4. Relative Dates:',
    `   - Convert relative dates ("today", "tomorrow", "next Friday") into strict YYYY-MM-DD using ${currentDateISO} (${currentDayOfWeek}).`,
    '5. Link Directionality:',
    '   - If "A blocks B" or "A duplicates B", set linkDirection="outward", issueKey=A, linkedIssueKey=B.',
    '   - If "A is blocked by B", set linkDirection="inward", issueKey=A, linkedIssueKey=B.',
    '6. spokenReply (ULTRA-CRISP FOR LOW-LATENCY TTS):',
    '   - Keep routine confirmations to 10 to 18 words max (1 short natural sentence); keep Shift Briefings under 35 words max.',
    '   - Markdown-free, warm, human-sounding speech suitable for instant on-device WASM and Studio TTS.',
    '   - Spell issue keys phonetically ONLY in `spokenReply` (e.g., "C L S D 6"), NEVER in targetIssueKey, actions, or jqlQuery.',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Calls Google Gemini REST API (`gemini-3.5-flash-lite` -> fallback `gemini-2.5-flash`)
 * with JSON mode enabled to parse voice transcripts into our 12-field intent contract.
 */
async function parseVoiceIntentWithGemini({
  transcript,
  openTickets,
  defaultProjectKey,
  industry,
  lastBriefingTopIssueKey = '',
  activeViewMode = 'list',
  activeFocusIssueKey = '',
  focusElapsedSeconds = 0,
}) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY_MISSING');
  }

  const { isoDate: currentDateISO, dayOfWeek: currentDayOfWeek } = getCurrentDateContext();

  const compactTickets = (openTickets || []).slice(0, 15).map((t) => ({
    key: t.key,
    summary: t.summary,
    issueType: t.issueType,
    status: t.status,
    priority: t.priority,
    assignee: t.assignee,
    labels: t.labels,
    dueDate: t.dueDate || null,
    isOverdue: Boolean(t.isOverdue),
    timeSpent: t.timeSpent || null,
  }));

  const userPrompt = JSON.stringify({
    currentDateISO,
    currentDayOfWeek,
    activeProjectKey: defaultProjectKey || null,
    activeIndustryPreset: industry || 'Factory Floor',
    lastBriefingTopIssueKey: lastBriefingTopIssueKey || null,
    activeViewMode: activeViewMode || 'list',
    activeFocusIssueKey: activeFocusIssueKey || null,
    focusElapsedSeconds: Number(focusElapsedSeconds) || 0,
    voiceTranscript: transcript,
    openTicketsSnapshot: compactTickets,
  });

  const preferredModel = (process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim();
  const candidateModels = [...new Set([preferredModel, FALLBACK_GEMINI_MODEL])];

  let lastError = null;

  for (const model of candidateModels) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    const requestBody = {
      systemInstruction: {
        parts: [
          {
            text: buildGeminiSystemPrompt({
              industry,
              defaultProjectKey,
              currentDateISO,
              currentDayOfWeek,
            }),
          },
        ],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: userPrompt }],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.15,
        maxOutputTokens: 1024,
      },
    };

    const response = await api.fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(requestBody),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => response.statusText);
      lastError = new Error(
        `Gemini API (${model}) returned HTTP ${response.status}: ${errText.slice(0, 240)}`
      );
      if (response.status === 404 || response.status === 400) {
        continue;
      }
      throw lastError;
    }

    const data = await response.json();
    const rawText = data?.candidates?.[0]?.content?.parts
      ?.map((part) => part.text || '')
      .join('')
      .trim();

    if (!rawText) {
      throw new Error(`Gemini API (${model}) returned an empty response.`);
    }

    const cleanedJson = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    const parsedJson = JSON.parse(cleanedJson);

    const allowedIntents = [
      'CREATE_TICKET',
      'UPDATE_TICKET',
      'MULTI_ACTION',
      'SEARCH_JQL',
      'SHIFT_BRIEFING',
      'LIST_TICKETS',
      'UPLOAD_IMAGE',
      'SWITCH_VIEW',
      'HELP',
    ];

    const rawIntent = String(parsedJson.intent || 'HELP').toUpperCase();
    const intent = allowedIntents.includes(rawIntent)
      ? rawIntent === 'UPDATE_TICKET'
        ? 'MULTI_ACTION'
        : rawIntent
      : rawIntent === 'ADD_COMMENT'
        ? 'MULTI_ACTION'
        : 'HELP';

    const createPayload =
      parsedJson.createPayload && typeof parsedJson.createPayload === 'object'
        ? {
            issueType:
              typeof parsedJson.createPayload.issueType === 'string'
                ? parsedJson.createPayload.issueType.trim()
                : null,
            summary:
              typeof parsedJson.createPayload.summary === 'string'
                ? parsedJson.createPayload.summary.trim()
                : null,
            descriptionOverview:
              typeof parsedJson.createPayload.descriptionOverview === 'string'
                ? parsedJson.createPayload.descriptionOverview.trim()
                : null,
            descriptionBullets: Array.isArray(parsedJson.createPayload.descriptionBullets)
              ? parsedJson.createPayload.descriptionBullets.filter((b) => typeof b === 'string')
              : [],
            priority:
              typeof parsedJson.createPayload.priority === 'string'
                ? parsedJson.createPayload.priority.trim()
                : null,
            assigneeQuery:
              typeof parsedJson.createPayload.assigneeQuery === 'string'
                ? parsedJson.createPayload.assigneeQuery.trim()
                : null,
            labels: sanitizeLabels(parsedJson.createPayload.labels),
            dueDate: normalizeDueDate(parsedJson.createPayload.dueDate) || null,
          }
        : null;

    const actions = Array.isArray(parsedJson.actions) ? parsedJson.actions : [];
    const rawViewMode = typeof parsedJson.viewMode === 'string' ? parsedJson.viewMode.trim().toLowerCase() : '';
    const allowedViewModes = [
      'list',
      'github_grid',
      'focus',
      'kanban',
      'blocker_map',
      'analytics',
      'code_red',
    ];
    const viewMode = allowedViewModes.includes(rawViewMode) ? rawViewMode : null;
    const focusIssueKey =
      typeof parsedJson.focusIssueKey === 'string' && parsedJson.focusIssueKey.trim()
        ? parsedJson.focusIssueKey.trim()
        : null;
    const rawGridFilter =
      typeof parsedJson.gridFilter === 'string' ? parsedJson.gridFilter.trim().toLowerCase() : '';
    const allowedGridFilters = ['all', 'open', 'in_progress', 'done', 'high_priority'];
    const gridFilter = allowedGridFilters.includes(rawGridFilter) ? rawGridFilter : null;

    return {
      modelUsed: model,
      parsed: {
        intent,
        autoTriagedSafety: Boolean(parsedJson.autoTriagedSafety),
        targetIssueKey:
          typeof parsedJson.targetIssueKey === 'string' ? parsedJson.targetIssueKey.trim() : null,
        viewMode,
        focusIssueKey,
        gridFilter,
        createPayload,
        actions,
        jqlQuery: typeof parsedJson.jqlQuery === 'string' ? parsedJson.jqlQuery.trim() : null,
        spokenReply: sanitizeSpokenReply(parsedJson.spokenReply || ''),
      },
    };
  }

  throw lastError || new Error('Unable to reach Gemini API.');
}

/**
 * Generates studio-quality natural human speech using Google AI Studio's native Gemini TTS
 * (`gemini-3.8-flash-tts` with automatic fallback to `gemini-2.5-flash-preview-tts`).
 * Strictly preserved on the exact same `GEMINI_API_KEY` and `generativelanguage.googleapis.com` egress.
 */
async function synthesizeSpeechWithGemini({ text, voiceName = 'Kore' }) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY_MISSING');
  }

  const cleanText = sanitizeSpokenReply(text).slice(0, 650);
  if (!cleanText) {
    throw new Error('No text provided for speech synthesis.');
  }

  const safeVoice = GEMINI_STUDIO_VOICES.includes(voiceName) ? voiceName : 'Kore';
  const preferredTtsModel = (process.env.GEMINI_TTS_MODEL || DEFAULT_GEMINI_TTS_MODEL).trim();
  const candidateModels = [...new Set([preferredTtsModel, FALLBACK_GEMINI_TTS_MODEL])];

  let lastError = null;

  for (const model of candidateModels) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    const requestBody = {
      contents: [
        {
          role: 'user',
          parts: [{ text: cleanText }],
        },
      ],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: safeVoice,
            },
          },
        },
      },
    };

    const response = await api.fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(requestBody),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => response.statusText);
      lastError = new Error(
        `Gemini TTS (${model}) returned HTTP ${response.status}: ${errText.slice(0, 240)}`
      );
      if ([400, 404, 429, 500, 503].includes(response.status)) {
        continue;
      }
      throw lastError;
    }

    const data = await response.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const audioPart = parts.find((p) => p?.inlineData?.data);

    if (!audioPart?.inlineData?.data) {
      lastError = new Error(`Gemini TTS (${model}) did not return audio inlineData.`);
      continue;
    }

    return {
      audioBase64: audioPart.inlineData.data,
      mimeType: audioPart.inlineData.mimeType || 'audio/L16;codec=pcm;rate=24000',
      voiceName: safeVoice,
      ttsModel: model,
    };
  }

  throw lastError || new Error('Unable to synthesize audio with Gemini TTS.');
}

/**
 * Deterministic local fallback parser used ONLY when `GEMINI_API_KEY` is missing or temporarily unreachable.
 * Supports Shift Briefing, basic Voice-to-JQL, ticket creation, and multi-action updates.
 */
function fallbackParseTranscript(transcript, openTickets = [], defaultProjectKey = '') {
  const text = (transcript || '').trim();
  const lower = text.toLowerCase();

  // Extract all explicit Jira keys mentioned (first = target, second = linked)
  const keyMatches = [...text.matchAll(/\b([A-Z]{2,10})[-\s](\d+)\b/gi)].map(
    (m) => `${m[1].toUpperCase()}-${m[2]}`
  );
  const numMatch = text.match(/\bticket\s+#?(\d+)\b/i);
  let targetIssueKey = keyMatches[0] || '';
  if (!targetIssueKey && numMatch) {
    const found = openTickets.find((t) => t.key.endsWith(`-${numMatch[1]}`));
    targetIssueKey = found ? found.key : normalizeIssueKey(numMatch[1], defaultProjectKey);
  }

  // Voice-triggered 7-mode Dynamic UI View Switcher
  if (
    /\b(code\s*red|emergencies\s*only|safety\s*alert\s*mode|emergency\s*mode|red\s*alert)\b/i.test(
      lower
    ) &&
    !/\b(exit|leave|stop|close|off)\b/i.test(lower)
  ) {
    return {
      intent: 'SWITCH_VIEW',
      autoTriagedSafety: false,
      targetIssueKey: null,
      viewMode: 'code_red',
      focusIssueKey: null,
      gridFilter: null,
      createPayload: null,
      actions: [],
      jqlQuery: null,
      spokenReply: 'Code Red active. Filtering exclusively for critical safety emergencies.',
    };
  }

  if (/\b(kanban|board\s*view|open\s*board|show\s*board)\b/i.test(lower)) {
    return {
      intent: 'SWITCH_VIEW',
      autoTriagedSafety: false,
      targetIssueKey: null,
      viewMode: 'kanban',
      focusIssueKey: null,
      gridFilter: null,
      createPayload: null,
      actions: [],
      jqlQuery: null,
      spokenReply: 'Switched to Voice Kanban Board with To Do, In Progress, and Done columns.',
    };
  }

  if (
    /\b(blocker\s*map|blocking\s*what|what\s+is\s+blocking|dependencies|dependency\s*map|bottlenecks?)\b/i.test(
      lower
    ) &&
    !(keyMatches.length >= 2 && /\b(link|blocking|blocks|blocked\s+by|duplicate)\b/i.test(lower))
  ) {
    return {
      intent: 'SWITCH_VIEW',
      autoTriagedSafety: false,
      targetIssueKey: null,
      viewMode: 'blocker_map',
      focusIssueKey: null,
      gridFilter: null,
      createPayload: null,
      actions: [],
      jqlQuery: null,
      spokenReply: 'Opened the Visual Blocker Map showing active dependencies and bottlenecks.',
    };
  }

  if (/\b(shift\s*analytics|team\s*workload|workload\s*pulse|analytics\s*view|show\s*analytics)\b/i.test(lower)) {
    return {
      intent: 'SWITCH_VIEW',
      autoTriagedSafety: false,
      targetIssueKey: null,
      viewMode: 'analytics',
      focusIssueKey: null,
      gridFilter: null,
      createPayload: null,
      actions: [],
      jqlQuery: null,
      spokenReply: 'Opened Shift Analytics and Team Workload Pulse.',
    };
  }

  if (
    /\b(focus\s+on|war\s*room|focus\s*mode|start\s+working\s+on)\b/i.test(lower) &&
    !/\b(exit|leave|stop|close)\b/i.test(lower) &&
    !/\bassign\b/i.test(lower)
  ) {
    const resolvedFocusKey = targetIssueKey || openTickets[0]?.key || null;
    return {
      intent: 'SWITCH_VIEW',
      autoTriagedSafety: false,
      targetIssueKey: resolvedFocusKey,
      viewMode: 'focus',
      focusIssueKey: resolvedFocusKey,
      gridFilter: null,
      createPayload: null,
      actions: [],
      jqlQuery: null,
      spokenReply: resolvedFocusKey
        ? `Opened Focus War Room for ${formatPhoneticIssueKey(resolvedFocusKey)}. Live timer started.`
        : 'Opened Focus War Room. Select a ticket to start your timer.',
    };
  }

  if (
    /\b(github\s*grid|grid\s*view|activity\s*grid|heatmap|heat\s*map|bento\s*grid|grid\s*style|contribution\s*grid)\b/i.test(
      lower
    )
  ) {
    let gridFilter = 'all';
    if (/\b(closed|done|completed)\b/i.test(lower) && !/\bopen\b/i.test(lower)) {
      gridFilter = 'done';
    } else if (/\b(high\s*priority|critical|urgent)\b/i.test(lower)) {
      gridFilter = 'high_priority';
    } else if (/\bin\s*progress\b/i.test(lower)) {
      gridFilter = 'in_progress';
    } else if (/\bopen\b/i.test(lower) && !/\b(closed|done|completed)\b/i.test(lower)) {
      gridFilter = 'open';
    }

    return {
      intent: 'SWITCH_VIEW',
      autoTriagedSafety: false,
      targetIssueKey: null,
      viewMode: 'github_grid',
      focusIssueKey: null,
      gridFilter,
      createPayload: null,
      actions: [],
      jqlQuery: null,
      spokenReply:
        'Switched to GitHub Grid View showing open, in progress, and completed tickets.',
    };
  }

  if (
    /\b(list\s*view|normal\s*feed|normal\s*view|normal\s*mode|standard\s*view|back\s+to\s+list|exit\s+code\s*red|exit\s+focus|leave\s+code\s*red)\b/i.test(
      lower
    )
  ) {
    return {
      intent: 'SWITCH_VIEW',
      autoTriagedSafety: false,
      targetIssueKey: null,
      viewMode: 'list',
      focusIssueKey: null,
      gridFilter: null,
      createPayload: null,
      actions: [],
      jqlQuery: null,
      spokenReply: 'Switched back to the standard Jira list view.',
    };
  }

  // Voice-triggered photo/image attachment workflow
  if (
    /\b(upload|attach|add|take|snap|capture|send)\b.*\b(photo|picture|image|pic|snapshot|camera)\b|\b(photo|picture|image|pic)\b.*\b(to|for|on)\b/i.test(
      lower
    )
  ) {
    let resolvedPhotoKey = targetIssueKey;
    if (!resolvedPhotoKey && /\b(ticket\s+one|first\s+ticket|top\s+ticket)\b/i.test(lower)) {
      resolvedPhotoKey = openTickets[0]?.key || '';
    }
    if (!resolvedPhotoKey && openTickets.length > 0) {
      // Match against visible ticket summaries by meaningful keyword overlap
      const queryWords = lower
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(
          (w) =>
            w.length >= 4 &&
            !['upload', 'attach', 'photo', 'picture', 'image', 'ticket', 'need', 'take', 'this', 'that'].includes(w)
        );
      if (queryWords.length > 0) {
        const matched = openTickets.find((t) => {
          const sum = (t.summary || '').toLowerCase();
          return queryWords.some((word) => sum.includes(word));
        });
        if (matched) {
          resolvedPhotoKey = matched.key;
        }
      }
    }
    if (!resolvedPhotoKey) {
      resolvedPhotoKey = openTickets[0]?.key || '';
    }

    return {
      intent: 'UPLOAD_IMAGE',
      autoTriagedSafety: false,
      targetIssueKey: resolvedPhotoKey || null,
      createPayload: null,
      actions: [],
      jqlQuery: null,
      spokenReply: resolvedPhotoKey
        ? `Ready. Drop or take your photo for ${formatPhoneticIssueKey(resolvedPhotoKey)} now.`
        : 'Ready. Select a ticket and drop or take your photo now.',
    };
  }

  // Shift Briefing
  if (/\b(shift briefing|briefing|handover|status summary|urgent attention)\b/i.test(lower)) {
    return {
      intent: 'SHIFT_BRIEFING',
      targetIssueKey: null,
      createPayload: null,
      actions: [],
      jqlQuery: null,
      spokenReply: 'Preparing your shift briefing now.',
    };
  }

  // Voice-to-JQL filters
  if (/\b(overdue|past due)\b/i.test(lower)) {
    return {
      intent: 'SEARCH_JQL',
      autoTriagedSafety: false,
      targetIssueKey: null,
      createPayload: null,
      actions: [],
      jqlQuery: 'duedate < startOfDay() AND statusCategory != Done ORDER BY duedate ASC',
      spokenReply: 'Filtering for overdue Jira tickets.',
    };
  }
  if (/\bunassigned\b/i.test(lower) && /\b(high|urgent|priority)\b/i.test(lower)) {
    return {
      intent: 'SEARCH_JQL',
      autoTriagedSafety: false,
      targetIssueKey: null,
      createPayload: null,
      actions: [],
      jqlQuery:
        'priority in (High, Highest) AND statusCategory != Done AND assignee is EMPTY ORDER BY priority DESC, updated DESC',
      spokenReply: 'Showing unassigned high priority open tickets.',
    };
  }
  if (/\b(high\s*priority|highest|critical|urgent)\b/i.test(lower) && /\b(show|find|list|filter|which|open|tickets?)\b/i.test(lower)) {
    return {
      intent: 'SEARCH_JQL',
      autoTriagedSafety: false,
      targetIssueKey: null,
      createPayload: null,
      actions: [],
      jqlQuery: 'priority in (High, Highest) AND statusCategory != Done ORDER BY priority DESC, updated DESC',
      spokenReply: 'Showing high priority open tickets.',
    };
  }
  if (/\bsafety[- ]?critical\b/i.test(lower) && /\b(show|find|list|filter|which)\b/i.test(lower)) {
    const inProgClause = /\bin progress\b/i.test(lower) ? ' AND statusCategory = "In Progress"' : ' AND statusCategory != Done';
    return {
      intent: 'SEARCH_JQL',
      autoTriagedSafety: false,
      targetIssueKey: null,
      createPayload: null,
      actions: [],
      jqlQuery: `labels = "safety-critical"${inProgClause} ORDER BY priority DESC, updated DESC`,
      spokenReply: 'Showing safety critical tickets.',
    };
  }
  const labelFilterMatch = text.match(/\blabeled?\s+([a-z0-9-_]+)/i);
  if (labelFilterMatch && /\b(show|find|list|filter|which)\b/i.test(lower)) {
    const cleanLabel = sanitizeLabels([labelFilterMatch[1]])[0];
    if (cleanLabel) {
      return {
        intent: 'SEARCH_JQL',
        autoTriagedSafety: false,
        targetIssueKey: null,
        createPayload: null,
        actions: [],
        jqlQuery: `labels = "${cleanLabel}" AND statusCategory != Done ORDER BY updated DESC`,
        spokenReply: `Showing open tickets labeled ${cleanLabel}.`,
      };
    }
  }

  // List tickets
  if (/\b(list|read|show|check|what are|my open|assigned)\b.*\b(ticket|tickets|issue|issues|task|tasks|queue)\b/i.test(lower)) {
    return {
      intent: 'LIST_TICKETS',
      autoTriagedSafety: false,
      targetIssueKey: null,
      createPayload: null,
      actions: [],
      jqlQuery: null,
      spokenReply: 'Checking your open Jira tickets right now.',
    };
  }

  // Create ticket (explicit OR shorthand safety-critical incident report without saying "create ticket")
  const explicitCreate = /\b(create|open|log|file|new|report)\b.*\b(ticket|issue|bug|task|incident|request)\b/i.test(lower);
  const safetyReportShorthand = !targetIssueKey && detectSafetyCriticalIncident(text) && !/\b(show|find|list|filter|which)\b/i.test(lower);

  if (explicitCreate || safetyReportShorthand) {
    const cleanedSummary = clampSummary(
      text
        .replace(
          /^(please\s+)?(create|open|log|file|report)\s+(a\s+)?(new\s+)?(highest|high|medium|low|urgent|critical)?\s*(priority\s+)?(jira\s+)?(ticket|issue|bug|task|incident|service request)\s*(for|about|saying|:)?\s*/i,
          ''
        )
        .trim() || text
    );
    const isSafety = detectSafetyCriticalIncident(text);
    const issueType = isSafety || /\bincident\b/i.test(lower)
      ? 'Incident'
      : /\bbug\b/i.test(lower)
        ? 'Bug'
        : /\bservice request\b/i.test(lower)
          ? 'Service Request'
          : 'Task';
    const assigneeQuery = /\bassign\s+(?:it\s+)?to\s+me\b/i.test(lower) ? 'me' : null;
    const dueDate = /\btomorrow\b/i.test(lower)
      ? normalizeDueDate('tomorrow')
      : /\btoday\b/i.test(lower) || isSafety
        ? normalizeDueDate('today')
        : null;

    return {
      intent: 'CREATE_TICKET',
      autoTriagedSafety: isSafety,
      targetIssueKey: null,
      createPayload: {
        issueType,
        summary: cleanedSummary,
        descriptionOverview: `Voice field report: ${text}`,
        descriptionBullets: [
          `Symptom: ${cleanedSummary}`,
          ...(isSafety ? ['Urgency: Auto-triaged as safety-critical'] : []),
        ],
        priority: isSafety ? 'Highest' : normalizePriority('', text),
        assigneeQuery,
        labels: isSafety ? ['safety-critical', ...extractAutoTriageContextLabels(text)] : [],
        dueDate,
      },
      actions: [],
      jqlQuery: null,
      spokenReply: 'Creating that Jira ticket for you now.',
    };
  }

  // Compound or single update actions
  const actions = [];
  const resolvedKey = targetIssueKey || openTickets[0]?.key || '';

  const workMatch = text.match(/\b(?:spent|log(?:ged)?)\s+(\d+(?:\.\d+)?\s*(?:h|hrs?|hours?|m|mins?|minutes?)(?:\s+\d+\s*(?:m|mins?|minutes?))?)/i);
  if (workMatch) {
    actions.push({ type: 'LOG_WORK', issueKey: resolvedKey, timeSpent: workMatch[1] });
  }

  const commentMatch = text.match(/\b(?:comment|note)\s+(?:that|saying|:)?\s*([^,.]+)/i);
  if (commentMatch) {
    actions.push({ type: 'COMMENT', issueKey: resolvedKey, commentText: commentMatch[1].trim() });
  }

  const tagMatch = text.match(/\b(?:tag|label)\s+(?:it\s+|as\s+)?([a-z0-9-_]+)/i);
  if (tagMatch) {
    actions.push({ type: 'ADD_LABELS', issueKey: resolvedKey, labels: [tagMatch[1]] });
  }

  if (/\bassign\s+(?:[\w-]+\s+)?to\s+me\b/i.test(lower)) {
    actions.push({ type: 'ASSIGN', issueKey: resolvedKey, assigneeQuery: 'me' });
  } else {
    const namedAssign = text.match(/\bassign\s+(?:[A-Z]{2,10}[-\s]\d+\s+|it\s+|this\s+)?to\s+([A-Za-z][A-Za-z\s]{1,28}?)(?=\s+(?:and|then|with)\b|[,.]|$)/i);
    if (namedAssign && namedAssign[1]) {
      actions.push({ type: 'ASSIGN', issueKey: resolvedKey, assigneeQuery: namedAssign[1].trim() });
    }
  }

  if (/\b(in progress|started|start working|start it)\b/i.test(lower)) {
    actions.push({ type: 'TRANSITION', issueKey: resolvedKey, targetStatus: 'In Progress' });
  } else if (/\b(done|complete|completed|close|closed|finish|finished|resolved)\b/i.test(lower)) {
    actions.push({ type: 'TRANSITION', issueKey: resolvedKey, targetStatus: 'Done' });
  }

  if (keyMatches.length >= 2 && /\b(block|blocking|duplicate|relat)/i.test(lower)) {
    const linkType = /\bblock/i.test(lower)
      ? 'Blocks'
      : /\bdup/i.test(lower)
        ? 'Duplicate'
        : 'Relates';
    actions.push({
      type: 'LINK_ISSUE',
      issueKey: keyMatches[0],
      linkedIssueKey: keyMatches[1],
      linkType,
      linkDirection: /\bblocked by\b/i.test(lower) ? 'inward' : 'outward',
    });
  }

  if (actions.length > 0 && resolvedKey) {
    return {
      intent: 'MULTI_ACTION',
      autoTriagedSafety: false,
      targetIssueKey: resolvedKey,
      createPayload: null,
      actions,
      jqlQuery: null,
      spokenReply: 'Applying your updates in Jira now.',
    };
  }

  return {
    intent: 'HELP',
    autoTriagedSafety: false,
    targetIssueKey: null,
    createPayload: null,
    actions: [],
    jqlQuery: null,
    spokenReply:
      'I heard you. Ask me for a shift briefing, read your open tickets, create an incident, or update an existing Jira ticket.',
  };
}

/**
 * Generates a natural 1-2 sentence spoken summary of open/filtered tickets grounded in live Jira data.
 */
function buildSpokenTicketSummary(tickets, scopeLabel) {
  if (!tickets || tickets.length === 0) {
    return scopeLabel === 'filtered'
      ? 'No open Jira tickets matched that filter right now.'
      : 'You have no open Jira tickets right now. Everything is clear.';
  }

  const countWord = tickets.length === 1 ? 'one ticket' : `${tickets.length} tickets`;
  const scopeIntro =
    scopeLabel === 'filtered'
      ? `I found ${countWord} matching your filter.`
      : scopeLabel === 'assigned'
        ? `You have ${countWord} assigned to you.`
        : `There are ${countWord} open in your queue.`;

  const top = tickets[0];
  const topKeySpoken = formatPhoneticIssueKey(top.key);

  if (tickets.length === 1) {
    return `${scopeIntro} It is ${topKeySpoken}, ${top.summary}, ${top.priority} priority and ${top.status}.`;
  }

  const second = tickets[1];
  const secondKeySpoken = formatPhoneticIssueKey(second.key);
  return `${scopeIntro} Top priority is ${topKeySpoken}, ${top.summary}, followed by ${secondKeySpoken}, ${second.summary}.`;
}

// ============================================================================
// CUSTOM UI RESOLVER (`jira:globalPage` -> `voxops-resolver`)
// ============================================================================

const resolver = new Resolver();

/**
 * `getInitialState` — Loads user profile, projects, 12-field open ticket feed, and Gemini readiness.
 */
resolver.define('getInitialState', async () => {
  try {
    const [user, projects] = await Promise.all([
      fetchCurrentUser(),
      fetchAccessibleProjects(),
    ]);

    const defaultProjectKey = projects[0]?.key || '';
    const ticketResult = await fetchOpenTickets({
      projectKey: defaultProjectKey,
      maxResults: 35,
    });

    return {
      ok: true,
      user,
      projects,
      defaultProjectKey: defaultProjectKey || ticketResult.tickets[0]?.projectKey || '',
      tickets: ticketResult.tickets,
      scopeLabel: ticketResult.scopeLabel,
      activeJql: '',
      geminiConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
    };
  } catch (error) {
    console.error('VoxOps getInitialState error:', error);
    return {
      ok: false,
      error: error?.message || 'Failed to load Jira workspace context.',
      user: null,
      projects: [],
      defaultProjectKey: '',
      tickets: [],
      scopeLabel: 'assigned',
      activeJql: '',
      geminiConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
    };
  }
});

/**
 * `listTickets` — Refreshes the 12-field Jira Ticket Card Feed (with optional JQL filter).
 */
resolver.define('listTickets', async ({ payload }) => {
  try {
    const includeClosed = Boolean(payload?.includeClosed);
    const result = await fetchOpenTickets({
      projectKey: payload?.projectKey || '',
      assignedToMeOnly: Boolean(payload?.assignedToMeOnly),
      jqlFilter: payload?.jqlFilter || '',
      includeClosed,
      maxResults: payload?.maxResults || (includeClosed ? 100 : 35),
    });

    return {
      ok: true,
      tickets: result.tickets,
      scopeLabel: result.scopeLabel,
      activeJql: result.activeJql || '',
      warning: result.jqlFallbackWarning || '',
    };
  } catch (error) {
    console.error('VoxOps listTickets error:', error);
    return {
      ok: false,
      error: error?.message || 'Unable to fetch open Jira tickets.',
      tickets: [],
    };
  }
});

/**
 * `getShiftBriefing` — Dedicated 1-click cockpit resolver for a 15-second spoken shift handover.
 */
resolver.define('getShiftBriefing', async ({ payload }) => {
  try {
    const projectKey = sanitizeProjectKey(payload?.projectKey || '');
    const includeClosed = Boolean(payload?.includeClosed);
    const listResult = await fetchOpenTickets({
      projectKey,
      includeClosed,
      maxResults: includeClosed ? 100 : 35,
    });
    const openForBriefing = listResult.tickets.filter(
      (t) => t.statusCategory !== 'done' && !/done|closed|resolved/i.test(t.status || '')
    );
    const briefing = buildShiftBriefing(openForBriefing);

    return {
      ok: true,
      intent: 'SHIFT_BRIEFING',
      spokenReply: briefing.spokenReply,
      briefingStats: briefing.stats,
      clicksSaved: Math.max(4, openForBriefing.length * 2),
      tickets: listResult.tickets,
      scopeLabel: listResult.scopeLabel,
      highlightedIssueKey: briefing.topIssueKey,
      highlightType: 'listed',
      actionBadge: 'SHIFT BRIEFING',
      actionBadges: [
        `${briefing.stats.highPriorityCount} HIGH`,
        `${briefing.stats.overdueCount} OVERDUE`,
        `${briefing.stats.inProgressCount} ACTIVE`,
      ],
    };
  } catch (error) {
    console.error('VoxOps getShiftBriefing error:', error);
    return {
      ok: false,
      error: error?.message || 'Could not generate shift briefing.',
      spokenReply: 'Sorry, I could not pull your Jira tickets for the shift briefing.',
    };
  }
});

/**
 * `processVoiceCommand` — Main 12-Field Enterprise Voice Intelligence pipeline.
 * Supports CREATE_TICKET, UPDATE_TICKET, MULTI_ACTION, SEARCH_JQL, SHIFT_BRIEFING, LIST_TICKETS, HELP.
 */
resolver.define('processVoiceCommand', async ({ payload }) => {
  const transcript = typeof payload?.transcript === 'string' ? payload.transcript.trim() : '';
  const projectKey = sanitizeProjectKey(payload?.projectKey || '');
  const industry = typeof payload?.industry === 'string' ? payload.industry : 'Factory Floor';
  const recentTickets = Array.isArray(payload?.recentTickets) ? payload.recentTickets : [];
  const lastBriefingTopIssueKey =
    typeof payload?.lastBriefingTopIssueKey === 'string' ? payload.lastBriefingTopIssueKey.trim() : '';
  const activeViewMode =
    typeof payload?.activeViewMode === 'string' ? payload.activeViewMode.trim().toLowerCase() : 'list';
  const activeFocusIssueKey = normalizeIssueKey(payload?.activeFocusIssueKey || '', projectKey);
  const focusElapsedSeconds = Math.max(0, Number(payload?.focusElapsedSeconds) || 0);
  const fullHistoryViews = new Set(['github_grid', 'kanban', 'blocker_map', 'analytics']);

  if (!transcript) {
    return {
      ok: false,
      error: 'No voice transcript received.',
      spokenReply: 'I did not catch that. Please tap the orb and try again.',
    };
  }

  // Deterministic Focus War Room completion shortcut ("I'm done", "Finish this ticket", "Complete focus task")
  if (
    activeFocusIssueKey &&
    /^(?:i(?:'m|\s+am)\s+done|finish(?:\s+this)?(?:\s+ticket|\s+task|\s+focus)?|complete(?:\s+this)?(?:\s+ticket|\s+task|\s+focus\s+task)?|done\s+with\s+(?:this|it|focus))(?:\b[\s,.:;-]*(.*))?$/i.test(
      transcript
    )
  ) {
    try {
      const finishMatch = transcript.match(
        /^(?:i(?:'m|\s+am)\s+done|finish(?:\s+this)?(?:\s+ticket|\s+task|\s+focus)?|complete(?:\s+this)?(?:\s+ticket|\s+task|\s+focus\s+task)?|done\s+with\s+(?:this|it|focus))(?:\b[\s,.:;-]*(.*))?$/i
      );
      const trailingNote = (finishMatch?.[1] || '')
        .replace(/^(?:and\s+)?(?:add\s+(?:a\s+)?comment|comment|note|saying|with\s+note)\s*:?\s*/i, '')
        .trim();

      // Always round up to at least 1m so short live demos pass Jira's minimum worklog validation
      const minutes = Math.max(1, Math.ceil(focusElapsedSeconds / 60));
      const durationStr = `${minutes}m`;

      const focusActions = [
        {
          type: 'LOG_WORK',
          issueKey: activeFocusIssueKey,
          timeSpent: durationStr,
          worklogComment:
            trailingNote || 'Logged automatically from VoxOps Focus War Room timer.',
        },
        {
          type: 'TRANSITION',
          issueKey: activeFocusIssueKey,
          targetStatus: 'Done',
        },
      ];
      if (trailingNote) {
        focusActions.push({
          type: 'COMMENT',
          issueKey: activeFocusIssueKey,
          commentText: trailingNote,
        });
      }

      const execResult = await executeCompoundActions({
        actions: focusActions,
        defaultIssueKey: activeFocusIssueKey,
        defaultProjectKey: projectKey || activeFocusIssueKey.split('-')[0],
      });

      const refreshedTicket = await fetchSingleTicket(activeFocusIssueKey);
      const listResult = await fetchOpenTickets({
        projectKey,
        includeClosed: true,
        maxResults: 50,
      });
      const mergedTickets = refreshedTicket
        ? [
            refreshedTicket,
            ...listResult.tickets.filter((t) => t.key !== refreshedTicket.key),
          ]
        : listResult.tickets;

      const cardBadges = [...execResult.badges, `${execResult.clicksSaved || 6} CLICKS SAVED`];
      const spokenKey = formatPhoneticIssueKey(activeFocusIssueKey);
      const spokenReply = sanitizeSpokenReply(
        `Logged ${minutes} minute${minutes === 1 ? '' : 's'} on ${spokenKey} and marked it Done.`
      );

      return {
        ok: true,
        intent: 'MULTI_ACTION',
        clearFocusMode: true,
        viewMode: 'list',
        actionSummary: execResult.actionSummary,
        actionsExecuted: execResult.actionSummary,
        clicksSaved: execResult.clicksSaved || 6,
        needsWorklogPrompt: false,
        spokenReply,
        tickets: mergedTickets,
        updatedTickets: refreshedTicket ? [refreshedTicket] : [],
        scopeLabel: listResult.scopeLabel,
        activeJql: '',
        highlightedIssueKey: activeFocusIssueKey,
        highlightType: 'status',
        actionBadge: `${activeFocusIssueKey} · DONE (+${durationStr})`,
        actionBadges: [...new Set(cardBadges)],
        aiEngine: 'gemini',
      };
    } catch (error) {
      console.error('VoxOps Focus auto-complete error:', error);
      return {
        ok: false,
        error: error?.message || `Failed to complete ${activeFocusIssueKey}.`,
        spokenReply: `Sorry, I could not finish ${formatPhoneticIssueKey(activeFocusIssueKey)} right now.`,
      };
    }
  }

  let parsed;
  let aiEngine = 'gemini';
  let modelUsed = '';
  let warning = '';

  // Step 1: Parse intent & structured 12-field entities via Gemini (with safe fallback)
  try {
    const geminiResult = await parseVoiceIntentWithGemini({
      transcript,
      openTickets: recentTickets,
      defaultProjectKey: projectKey,
      industry,
      lastBriefingTopIssueKey,
      activeViewMode,
      activeFocusIssueKey,
      focusElapsedSeconds,
    });
    parsed = geminiResult.parsed;
    modelUsed = geminiResult.modelUsed;
  } catch (error) {
    console.warn('VoxOps Gemini parsing fallback triggered:', error?.message || error);
    aiEngine = 'fallback';
    warning =
      error?.message === 'GEMINI_API_KEY_MISSING'
        ? 'Voice AI engine is running in built-in command mode.'
        : 'Voice AI switched to built-in command mode for this request.';
    parsed = fallbackParseTranscript(transcript, recentTickets, projectKey);
  }

  // Step 2: Execute resolved intent against live Jira Cloud REST API v3
  try {
    const transcriptWantsBlockerMap =
      parsed.viewMode === 'blocker_map' ||
      /\b(blocker\s*map|blockers?|dependencies|dependency\s*map)\b/i.test(transcript);

    // Extract explicit two-key link command directly from transcript if Gemini classified compound link+view as SWITCH_VIEW
    const transcriptKeys = [...transcript.matchAll(/\b([A-Z]{2,10})[-\s](\d+)\b/gi)].map(
      (m) => `${m[1].toUpperCase()}-${m[2]}`
    );
    const hasCompoundLinkInTranscript =
      transcriptKeys.length >= 2 &&
      /\b(link|blocking|blocks|blocked\s+by|duplicate|relates)\b/i.test(transcript);

    // --- VOICE-TRIGGERED 7-MODE DYNAMIC UI SWITCH ---
    if (parsed.intent === 'SWITCH_VIEW') {
      const targetViewMode = parsed.viewMode || 'list';
      const targetGridFilter =
        targetViewMode === 'github_grid' ? parsed.gridFilter || 'all' : 'all';
      const includeClosed = fullHistoryViews.has(targetViewMode);

      let resolvedFocusKey = '';
      let autoStartedBadge = '';
      let linkedExecResult = null;
      const freshLinkedTickets = [];

      // Compound Link + Blocker Map safety net: execute LINK_ISSUE first before opening Blocker Map
      if (
        targetViewMode === 'blocker_map' &&
        ((Array.isArray(parsed.actions) && parsed.actions.length > 0) || hasCompoundLinkInTranscript)
      ) {
        const linkActions =
          Array.isArray(parsed.actions) && parsed.actions.length > 0
            ? parsed.actions
            : [
                {
                  type: 'LINK_ISSUE',
                  issueKey: transcriptKeys[0],
                  linkedIssueKey: transcriptKeys[1],
                  linkType: /dup/i.test(transcript)
                    ? 'Duplicate'
                    : /relat/i.test(transcript)
                      ? 'Relates'
                      : 'Blocks',
                  linkDirection: /blocked\s+by/i.test(transcript) ? 'inward' : 'outward',
                },
              ];

        linkedExecResult = await executeCompoundActions({
          actions: linkActions,
          defaultIssueKey: linkActions[0]?.issueKey || transcriptKeys[0] || '',
          defaultProjectKey: projectKey,
        });

        // Directly fetch both linked tickets so fresh `issuelinks` are immediately present
        const keysToFetch = [
          ...new Set(
            [
              linkedExecResult.primaryIssueKey,
              linkActions[0]?.issueKey,
              linkActions[0]?.linkedIssueKey,
            ].filter(Boolean)
          ),
        ];
        for (const k of keysToFetch) {
          const fresh = await fetchSingleTicket(k);
          if (fresh) {
            freshLinkedTickets.push(fresh);
          }
        }
      }

      if (targetViewMode === 'focus') {
        resolvedFocusKey =
          normalizeIssueKey(parsed.focusIssueKey || parsed.targetIssueKey || '', projectKey) ||
          activeFocusIssueKey ||
          recentTickets[0]?.key ||
          '';

        // If entering Focus War Room on a "To Do" ticket, automatically transition it to "In Progress"
        if (resolvedFocusKey) {
          const cachedTicket = recentTickets.find((t) => t.key === resolvedFocusKey);
          const currentTicket = cachedTicket || (await fetchSingleTicket(resolvedFocusKey));
          if (currentTicket && currentTicket.statusCategory === 'new') {
            try {
              const moved = await transitionJiraIssue(resolvedFocusKey, 'In Progress');
              if (moved.ok) {
                autoStartedBadge = `MOVED -> ${moved.transitionedTo.toUpperCase()}`;
              }
            } catch (moveErr) {
              console.warn('VoxOps Focus auto-start skipped:', moveErr?.message || moveErr);
            }
          }
        }
      }

      const listResult = await fetchOpenTickets({
        projectKey,
        includeClosed,
        maxResults: includeClosed ? 100 : targetViewMode === 'code_red' ? 50 : 35,
      });

      let finalTickets = listResult.tickets;
      if (freshLinkedTickets.length > 0) {
        const freshKeySet = new Set(freshLinkedTickets.map((t) => t.key));
        finalTickets = [
          ...freshLinkedTickets,
          ...finalTickets.filter((t) => !freshKeySet.has(t.key)),
        ];
      }
      const freshViewTickets = [...freshLinkedTickets];
      if (resolvedFocusKey) {
        const freshFocus = await fetchSingleTicket(resolvedFocusKey);
        if (freshFocus) {
          freshViewTickets.push(freshFocus);
          finalTickets = [
            freshFocus,
            ...finalTickets.filter((t) => t.key !== freshFocus.key),
          ];
        }
      }

      const viewBadgeMap = {
        list: 'LIST VIEW',
        github_grid: 'GITHUB GRID VIEW',
        focus: resolvedFocusKey ? `FOCUS WAR ROOM · ${resolvedFocusKey}` : 'FOCUS WAR ROOM',
        kanban: 'VOICE KANBAN BOARD',
        blocker_map: 'VISUAL BLOCKER MAP',
        analytics: 'SHIFT ANALYTICS',
        code_red: 'CODE RED EMERGENCY',
      };

      const defaultReplyMap = {
        list: 'Switched back to the standard Jira list view.',
        github_grid:
          'Switched to GitHub Grid View showing open, in progress, and completed tickets.',
        focus: resolvedFocusKey
          ? `Opened Focus War Room for ${formatPhoneticIssueKey(resolvedFocusKey)}. Live timer started.`
          : 'Opened Focus War Room. Select a ticket to start your timer.',
        kanban: 'Switched to the Voice Kanban Board with To Do, In Progress, and Done columns.',
        blocker_map: linkedExecResult?.actionSummary?.some((s) => s.status === 'succeeded')
          ? `Linked ${formatPhoneticIssueKey(transcriptKeys[0] || '')} as blocking ${formatPhoneticIssueKey(transcriptKeys[1] || '')} and opened the Blocker Map.`
          : 'Opened the Visual Blocker Map showing dependencies and bottlenecks.',
        analytics: 'Opened Shift Analytics and Team Workload Pulse.',
        code_red: 'Code Red active. Displaying critical safety emergencies only.',
      };

      const badges = [
        ...(linkedExecResult?.badges || []),
        viewBadgeMap[targetViewMode] || 'VIEW SWITCHED',
      ];
      if (autoStartedBadge) {
        badges.push(autoStartedBadge);
      }
      const totalSaved = (linkedExecResult?.clicksSaved || 0) + (autoStartedBadge ? 5 : 3);
      badges.push(`${totalSaved} CLICKS SAVED`);

      return {
        ok: true,
        intent: 'SWITCH_VIEW',
        viewMode: targetViewMode,
        gridFilter: targetGridFilter,
        focusIssueKey: resolvedFocusKey || null,
        clearFocusMode: targetViewMode !== 'focus',
        actionsExecuted: linkedExecResult?.actionSummary,
        tickets: finalTickets,
        updatedTickets: freshViewTickets,
        scopeLabel: listResult.scopeLabel,
        activeJql: '',
        highlightedIssueKey: linkedExecResult?.primaryIssueKey || resolvedFocusKey || '',
        highlightType: resolvedFocusKey || linkedExecResult ? 'status' : '',
        clicksSaved: totalSaved,
        spokenReply: sanitizeSpokenReply(
          linkedExecResult?.actionSummary?.some((s) => s.status === 'succeeded')
            ? defaultReplyMap.blocker_map
            : parsed.spokenReply || defaultReplyMap[targetViewMode] || 'View updated.'
        ),
        actionBadge: viewBadgeMap[targetViewMode] || 'VIEW SWITCHED',
        actionBadges: [...new Set(badges)],
        aiEngine,
        modelUsed,
        warning,
      };
    }

    // --- VOICE-TRIGGERED IMAGE / CAMERA ATTACHMENT ---
    if (parsed.intent === 'UPLOAD_IMAGE') {
      const explicitTarget = normalizeIssueKey(parsed.targetIssueKey || '', projectKey);
      const resolvedKey = explicitTarget || recentTickets[0]?.key || '';
      const spokenReply = sanitizeSpokenReply(
        parsed.spokenReply ||
          (resolvedKey
            ? `Ready. Drop or take your photo for ${formatPhoneticIssueKey(resolvedKey)} now.`
            : 'Ready. Select a ticket and drop or take your photo now.')
      );

      return {
        ok: true,
        intent: 'UPLOAD_IMAGE',
        targetIssueKey: resolvedKey || null,
        highlightedIssueKey: resolvedKey,
        highlightType: resolvedKey ? 'listed' : '',
        spokenReply,
        actionBadge: resolvedKey ? `PHOTO UPLOAD · ${resolvedKey}` : 'PHOTO UPLOAD',
        actionBadges: [resolvedKey ? `READY FOR PHOTO · ${resolvedKey}` : 'READY FOR PHOTO'],
        aiEngine,
        modelUsed,
        warning,
      };
    }

    // --- SHIFT BRIEFING ---
    if (parsed.intent === 'SHIFT_BRIEFING') {
      const keepClosed = fullHistoryViews.has(activeViewMode);
      const listResult = await fetchOpenTickets({
        projectKey,
        includeClosed: keepClosed,
        maxResults: keepClosed ? 100 : 35,
      });
      const openForBriefing = listResult.tickets.filter(
        (t) => t.statusCategory !== 'done' && !/done|closed|resolved/i.test(t.status || '')
      );
      const briefing = buildShiftBriefing(openForBriefing);

      return {
        ok: true,
        intent: 'SHIFT_BRIEFING',
        parsed,
        spokenReply: briefing.spokenReply,
        briefingStats: briefing.stats,
        clicksSaved: Math.max(4, openForBriefing.length * 2),
        tickets: listResult.tickets,
        scopeLabel: listResult.scopeLabel,
        activeJql: '',
        highlightedIssueKey: briefing.topIssueKey,
        highlightType: 'listed',
        actionBadge: 'SHIFT BRIEFING',
        actionBadges: [
          `${briefing.stats.highPriorityCount} HIGH`,
          `${briefing.stats.overdueCount} OVERDUE`,
          `${briefing.stats.inProgressCount} ACTIVE`,
        ],
        aiEngine,
        modelUsed,
        warning,
      };
    }

    // --- VOICE-TO-JQL SEARCH (Always switches cleanly to List View so ACTIVE JQL bar & matches shine) ---
    if (parsed.intent === 'SEARCH_JQL') {
      const listResult = await fetchOpenTickets({
        projectKey,
        jqlFilter: parsed.jqlQuery || '',
        jqlTranscript: transcript,
        maxResults: 25,
      });

      const combinedWarning = [warning, listResult.jqlFallbackWarning].filter(Boolean).join(' ');
      const groundedReply = buildSpokenTicketSummary(listResult.tickets, listResult.scopeLabel);

      return {
        ok: true,
        intent: 'SEARCH_JQL',
        viewMode: 'list',
        clearFocusMode: true,
        parsed,
        spokenReply: sanitizeSpokenReply(groundedReply),
        clicksSaved: 5,
        tickets: listResult.tickets,
        scopeLabel: listResult.scopeLabel,
        activeJql: listResult.activeJql || '',
        highlightedIssueKey: listResult.tickets[0]?.key || '',
        highlightType: 'listed',
        actionBadge: `JQL: ${listResult.tickets.length} MATCH${listResult.tickets.length === 1 ? '' : 'ES'}`,
        actionBadges: listResult.activeJql ? ['VOICE JQL FILTER', '5 CLICKS SAVED'] : [],
        aiEngine,
        modelUsed,
        warning: combinedWarning,
      };
    }

    // --- LIST OPEN TICKETS ---
    if (parsed.intent === 'LIST_TICKETS') {
      const keepClosed = fullHistoryViews.has(activeViewMode);
      const listResult = await fetchOpenTickets({
        projectKey,
        includeClosed: keepClosed,
        maxResults: keepClosed ? 100 : 35,
      });
      const openTickets = listResult.tickets.filter(
        (t) => t.statusCategory !== 'done' && !/done|closed|resolved/i.test(t.status || '')
      );
      const groundedReply = buildSpokenTicketSummary(openTickets, listResult.scopeLabel);

      return {
        ok: true,
        intent: 'LIST_TICKETS',
        parsed,
        spokenReply: sanitizeSpokenReply(groundedReply),
        clicksSaved: 3,
        tickets: listResult.tickets,
        scopeLabel: listResult.scopeLabel,
        activeJql: '',
        highlightedIssueKey: openTickets[0]?.key || listResult.tickets[0]?.key || '',
        highlightType: 'listed',
        actionBadge: `LISTED ${openTickets.length} TICKET${openTickets.length === 1 ? '' : 'S'}`,
        aiEngine,
        modelUsed,
        warning,
      };
    }

    // --- CREATE TICKET (+ Auto-Triage Safety + optional follow-up compound actions) ---
    if (parsed.intent === 'CREATE_TICKET') {
      const cp = parsed.createPayload || {};
      const created = await createJiraTicket({
        summary: cp.summary || transcript,
        descriptionOverview: cp.descriptionOverview || '',
        descriptionBullets: cp.descriptionBullets || [],
        issueType: cp.issueType || '',
        priority: cp.priority || '',
        assigneeQuery: cp.assigneeQuery || '',
        labels: cp.labels || [],
        dueDate: cp.dueDate || '',
        projectKey,
        sourceTranscript: transcript,
        autoTriagedSafety: Boolean(parsed.autoTriagedSafety),
      });

      const cardBadges = [];
      if (created.autoTriagedSafety) {
        cardBadges.push('AUTO-TRIAGED: SAFETY CRITICAL');
      } else {
        cardBadges.push('CREATED BY VOICE');
      }
      if (created.assignedTo) {
        cardBadges.push(created.assignedToMe ? 'ASSIGNED TO YOU' : `ASSIGNED: ${created.assignedTo}`);
      }
      if (created.appliedDueDate) {
        cardBadges.push(`DUE ${created.appliedDueDate}`);
      }

      let actionSummary = [];
      let followUpClicks = 0;
      let latestTicket = created.ticket;

      if (Array.isArray(parsed.actions) && parsed.actions.length > 0) {
        const followUp = await executeCompoundActions({
          actions: parsed.actions.map((a) => ({
            ...a,
            issueKey: a.issueKey || created.ticket.key,
          })),
          defaultIssueKey: created.ticket.key,
          defaultProjectKey: created.ticket.projectKey || projectKey,
        });
        actionSummary = followUp.actionSummary;
        followUpClicks = followUp.clicksSaved;
        cardBadges.push(...followUp.badges);
        latestTicket = (await fetchSingleTicket(created.ticket.key)) || created.ticket;
      }

      const populatedFieldCount =
        3 +
        (created.appliedPriority ? 1 : 0) +
        (created.assignedTo ? 1 : 0) +
        (created.appliedLabels.length > 0 ? 1 : 0) +
        (created.appliedDueDate ? 1 : 0);
      const clicksSaved = Math.max(6, populatedFieldCount * 2) + followUpClicks;
      cardBadges.push(`${clicksSaved} CLICKS SAVED`);

      const nextViewMode = created.autoTriagedSafety
        ? 'list'
        : activeViewMode === 'kanban' || activeViewMode === 'github_grid'
          ? activeViewMode
          : 'list';
      const keepClosed = fullHistoryViews.has(nextViewMode);
      const listResult = await fetchOpenTickets({
        projectKey,
        includeClosed: keepClosed,
        maxResults: keepClosed ? 100 : 35,
      });
      const mergedTickets = [
        latestTicket,
        ...listResult.tickets.filter((t) => t.key !== latestTicket.key),
      ];

      const spokenKey = formatPhoneticIssueKey(latestTicket.key);
      const extras = [];
      if (created.assignedTo) {
        extras.push(created.assignedToMe ? 'assigned to you' : `assigned to ${created.assignedTo}`);
      }
      if (created.appliedDueDate) {
        extras.push(`due ${created.appliedDueDate}`);
      }
      for (const step of actionSummary) {
        if (step.status === 'succeeded' && step.spokenStep) {
          extras.push(step.spokenStep);
        }
      }

      const priorityLabel = (created.appliedPriority || latestTicket.priority || 'Medium').toLowerCase();
      const extraClause = extras.length > 0 ? `, ${extras.join(', ')}` : '';
      const prefix = created.autoTriagedSafety
        ? `Auto-triaged as safety critical. I created ${priorityLabel} priority ${latestTicket.issueType.toLowerCase()} ${spokenKey}`
        : `Done. I created ${priorityLabel} priority ${latestTicket.issueType.toLowerCase()} ${spokenKey}`;
      const spokenReply = sanitizeSpokenReply(
        `${prefix} for ${latestTicket.summary}${extraClause}.`
      );

      const skippedNote =
        created.skippedFields.length > 0
          ? `Note: ${created.skippedFields.join(', ')} could not be set on this project's screen.`
          : '';

      return {
        ok: true,
        intent: 'CREATE_TICKET',
        viewMode: nextViewMode,
        clearFocusMode: true,
        parsed,
        autoTriagedSafety: created.autoTriagedSafety,
        createdTicket: latestTicket,
        updatedTickets: [latestTicket],
        actionSummary,
        actionsExecuted: actionSummary,
        clicksSaved,
        spokenReply,
        tickets: mergedTickets,
        scopeLabel: listResult.scopeLabel,
        activeJql: '',
        highlightedIssueKey: latestTicket.key,
        highlightType: 'created',
        actionBadge: created.autoTriagedSafety
          ? `AUTO-TRIAGED ${latestTicket.key}`
          : `CREATED ${latestTicket.key}`,
        actionBadges: [...new Set(cardBadges)],
        aiEngine,
        modelUsed,
        warning: [warning, skippedNote].filter(Boolean).join(' '),
      };
    }

    // --- MULTI_ACTION / UPDATE_TICKET (Compound Sequential Execution + Forgotten-Worklog Nudge) ---
    if (parsed.intent === 'UPDATE_TICKET' || parsed.intent === 'MULTI_ACTION') {
      const targetKey =
        normalizeIssueKey(parsed.targetIssueKey, projectKey) ||
        normalizeIssueKey(parsed.actions?.[0]?.issueKey, projectKey) ||
        normalizeIssueKey(lastBriefingTopIssueKey, projectKey) ||
        recentTickets[0]?.key ||
        '';

      if (!targetKey) {
        return {
          ok: true,
          intent: parsed.intent,
          parsed,
          spokenReply:
            'Which ticket should I update? Say the ticket key or ask me to read your open tickets first.',
          tickets: recentTickets,
          actionBadge: 'NEEDS TICKET KEY',
          aiEngine,
          modelUsed,
          warning,
        };
      }

      const actionsToRun =
        Array.isArray(parsed.actions) && parsed.actions.length > 0
          ? parsed.actions
          : [{ type: 'COMMENT', issueKey: targetKey, commentText: transcript }];

      const execResult = await executeCompoundActions({
        actions: actionsToRun,
        defaultIssueKey: targetKey,
        defaultProjectKey: projectKey || targetKey.split('-')[0],
      });

      const resolvedPrimaryKey = execResult.primaryIssueKey || targetKey;
      const hasLinkAction = actionsToRun.some((a) => String(a?.type || '').toUpperCase() === 'LINK_ISSUE');
      const openBlockerMapAfter =
        parsed.viewMode === 'blocker_map' || (hasLinkAction && transcriptWantsBlockerMap);
      const nextViewMode = openBlockerMapAfter ? 'blocker_map' : parsed.viewMode || null;

      // Directly fetch primary + linked issues so fresh `issuelinks` appear immediately even if JQL index lags
      const directFetchKeys = [
        ...new Set(
          [
            resolvedPrimaryKey,
            ...actionsToRun.map((a) => normalizeIssueKey(a?.linkedIssueKey || '', projectKey)),
          ].filter(Boolean)
        ),
      ];
      const freshDirectTickets = [];
      for (const key of directFetchKeys) {
        const fresh = await fetchSingleTicket(key);
        if (fresh) {
          freshDirectTickets.push(fresh);
        }
      }

      const keepClosed =
        fullHistoryViews.has(activeViewMode) ||
        openBlockerMapAfter ||
        (nextViewMode ? fullHistoryViews.has(nextViewMode) : false);
      const listResult = await fetchOpenTickets({
        projectKey,
        includeClosed: keepClosed,
        maxResults: keepClosed ? 100 : 35,
      });

      const freshKeySet = new Set(freshDirectTickets.map((t) => t.key));
      const mergedTickets =
        freshDirectTickets.length > 0
          ? [
              ...freshDirectTickets,
              ...listResult.tickets.filter((t) => !freshKeySet.has(t.key)),
            ]
          : listResult.tickets;

      const succeededSteps = execResult.actionSummary.filter((s) => s.status === 'succeeded');
      const skippedOrFailed = execResult.actionSummary.filter((s) => s.status !== 'succeeded');

      const spokenKey = formatPhoneticIssueKey(resolvedPrimaryKey);
      let spokenReply = '';
      if (succeededSteps.length > 0) {
        if (execResult.markedDoneWithoutWorklog && succeededSteps.length === 1) {
          spokenReply = `${spokenKey} is now Done. Want to log how many minutes you spent on it?`;
        } else {
          const spokenList = succeededSteps
            .map((s) => s.spokenStep)
            .filter(Boolean)
            .join(', ');
          spokenReply = `Done on ${spokenKey}. I ${spokenList}.${
            openBlockerMapAfter ? ' Opening the Blocker Map now.' : ''
          }`;
          if (execResult.markedDoneWithoutWorklog) {
            spokenReply += ' Want to log how many minutes you spent on it?';
          }
        }
        if (skippedOrFailed.length > 0) {
          spokenReply += ` One note: ${skippedOrFailed[0].detail}`;
        }
      } else {
        spokenReply =
          skippedOrFailed[0]?.detail || `I could not apply those updates to ${spokenKey}.`;
      }

      const cardBadges = [...execResult.badges];
      if (openBlockerMapAfter) {
        cardBadges.push('VISUAL BLOCKER MAP');
      }
      if (execResult.clicksSaved > 0) {
        cardBadges.push(`${execResult.clicksSaved} CLICKS SAVED`);
      }

      const actionBadge =
        succeededSteps.length > 1
          ? `${resolvedPrimaryKey}: ${succeededSteps.length} ACTIONS`
          : execResult.badges[0]
            ? `${resolvedPrimaryKey} · ${execResult.badges[0]}`
            : `UPDATED ${resolvedPrimaryKey}`;

      const skipWarning =
        skippedOrFailed.length > 0
          ? skippedOrFailed.map((s) => s.detail).join(' ')
          : '';

      return {
        ok: true,
        intent: 'MULTI_ACTION',
        viewMode: nextViewMode,
        parsed,
        actionSummary: execResult.actionSummary,
        actionsExecuted: execResult.actionSummary,
        clicksSaved: execResult.clicksSaved,
        needsWorklogPrompt: execResult.markedDoneWithoutWorklog,
        worklogPromptIssueKey: execResult.markedDoneWithoutWorklog ? resolvedPrimaryKey : '',
        spokenReply: sanitizeSpokenReply(spokenReply),
        tickets: mergedTickets,
        updatedTickets: freshDirectTickets,
        scopeLabel: listResult.scopeLabel,
        activeJql: '',
        highlightedIssueKey: resolvedPrimaryKey,
        highlightType: execResult.highlightType,
        actionBadge,
        actionBadges: [...new Set(cardBadges)],
        aiEngine,
        modelUsed,
        warning: [warning, skipWarning].filter(Boolean).join(' '),
      };
    }

    // --- HELP / GENERAL Q&A ---
    const qaReply =
      parsed.spokenReply ||
      'I am ready. Ask me for a shift briefing, filter open tickets, create a ticket, or log time and update an existing issue.';

    return {
      ok: true,
      intent: 'HELP',
      parsed,
      spokenReply: sanitizeSpokenReply(qaReply),
      tickets: recentTickets,
      actionBadge: 'VOICE REPLY',
      aiEngine,
      modelUsed,
      warning,
    };
  } catch (error) {
    console.error('VoxOps processVoiceCommand execution error:', error);
    return {
      ok: false,
      intent: parsed.intent,
      error: error?.message || 'Jira operation failed.',
      spokenReply: sanitizeSpokenReply(
        `Sorry, Jira returned an error while running that command. ${error?.message || ''}`.slice(0, 220)
      ),
      tickets: recentTickets,
      actionBadge: 'ACTION ERROR',
      aiEngine,
      modelUsed,
      warning,
    };
  }
});

/**
 * `commentOrUpdateTicket` — Direct quick-action resolver for TicketCard buttons,
 * 1-tap quick-worklog pills (+15m / +30m / +1h), and Shift Handover "Assign & Start".
 */
resolver.define('commentOrUpdateTicket', async ({ payload }) => {
  try {
    const issueKey = normalizeIssueKey(payload?.issueKey || '', payload?.projectKey || '');
    const actions = [];
    if (payload?.timeSpent) {
      actions.push({
        type: 'LOG_WORK',
        issueKey,
        timeSpent: payload.timeSpent,
        worklogComment: payload?.worklogComment || `Quick-logged ${payload.timeSpent} via VoxOps AI.`,
      });
    }
    if (payload?.assigneeQuery) {
      actions.push({ type: 'ASSIGN', issueKey, assigneeQuery: payload.assigneeQuery });
    }
    if (payload?.comment) {
      actions.push({ type: 'COMMENT', issueKey, commentText: payload.comment });
    }
    if (payload?.targetStatus) {
      actions.push({ type: 'TRANSITION', issueKey, targetStatus: payload.targetStatus });
    }

    const execResult = await executeCompoundActions({
      actions,
      defaultIssueKey: issueKey,
      defaultProjectKey: payload?.projectKey || '',
      voiceAttributed: false,
    });

    const refreshedTicket = await fetchSingleTicket(issueKey);
    const keepClosed = Boolean(payload?.includeClosed);
    const listResult = await fetchOpenTickets({
      projectKey: payload?.projectKey || '',
      includeClosed: keepClosed,
      maxResults: keepClosed ? 100 : 35,
    });

    const mergedTickets = refreshedTicket
      ? [
          refreshedTicket,
          ...listResult.tickets.filter((t) => t.key !== refreshedTicket.key),
        ]
      : listResult.tickets;

    const succeeded = execResult.actionSummary.filter((s) => s.status === 'succeeded');
    const spokenKey = formatPhoneticIssueKey(issueKey);
    let spokenReply = '';
    if (execResult.markedDoneWithoutWorklog && succeeded.length === 1) {
      spokenReply = `${spokenKey} is now Done. Want to log how many minutes you spent on it?`;
    } else if (succeeded.length > 0) {
      spokenReply = `Done on ${spokenKey}. I ${succeeded.map((s) => s.spokenStep).join(', ')}.`;
      if (execResult.markedDoneWithoutWorklog) {
        spokenReply += ' Want to log how many minutes you spent on it?';
      }
    } else {
      spokenReply = execResult.actionSummary[0]?.detail || `Updated ${spokenKey}.`;
    }

    const cardBadges = [...execResult.badges];
    if (execResult.clicksSaved > 0) {
      cardBadges.push(`${execResult.clicksSaved} CLICKS SAVED`);
    }

    return {
      ok: true,
      tickets: mergedTickets,
      updatedTicket: refreshedTicket || undefined,
      actionsExecuted: execResult.actionSummary,
      clicksSaved: execResult.clicksSaved,
      needsWorklogPrompt: execResult.markedDoneWithoutWorklog,
      worklogPromptIssueKey: execResult.markedDoneWithoutWorklog ? issueKey : '',
      highlightedIssueKey: issueKey,
      highlightType: execResult.highlightType,
      actionBadges: [...new Set(cardBadges)],
      spokenReply: sanitizeSpokenReply(spokenReply),
    };
  } catch (error) {
    console.error('VoxOps commentOrUpdateTicket error:', error);
    return {
      ok: false,
      error: error?.message || 'Unable to update ticket.',
    };
  }
});

/**
 * `synthesizeSpeech` — Dedicated Google AI Studio Gemini Native TTS resolver.
 * Kept separate from Jira mutation resolvers so the UI updates tickets immediately
 * while studio audio streams right behind it.
 */
resolver.define('synthesizeSpeech', async ({ payload }) => {
  try {
    const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
    const voiceName = typeof payload?.voiceName === 'string' ? payload.voiceName.trim() : 'Kore';

    const audio = await synthesizeSpeechWithGemini({ text, voiceName });
    return {
      ok: true,
      ...audio,
    };
  } catch (error) {
    console.warn('VoxOps synthesizeSpeech fallback notice:', error?.message || error);
    return {
      ok: false,
      error: error?.message || 'Gemini TTS unavailable.',
    };
  }
});

/**
 * Uploads a compressed or raw image attachment to an existing Jira issue using
 * `POST /rest/api/3/issue/{issueKey}/attachments` with a manually constructed,
 * RFC 7578-compliant `multipart/form-data` Buffer (avoiding Forge fetch `FormData` quirks).
 * Requires only the existing `write:jira-work` scope.
 */
resolver.define('uploadTicketImage', async ({ payload }) => {
  try {
    const rawKey = typeof payload?.issueKey === 'string' ? payload.issueKey.trim() : '';
    const issueKey = normalizeIssueKey(rawKey);
    const projectKey = sanitizeProjectKey(payload?.projectKey || issueKey.split('-')[0] || '');

    if (!issueKey || !/^[A-Z][A-Z0-9_]{1,15}-\d+$/.test(issueKey)) {
      return {
        ok: false,
        error: 'Please select a valid Jira issue key before uploading a photo.',
      };
    }

    const rawBase64 = typeof payload?.base64Data === 'string' ? payload.base64Data.trim() : '';
    const cleanBase64 = rawBase64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
    if (!cleanBase64) {
      return {
        ok: false,
        error: 'No image data was received. Please choose or take a photo again.',
      };
    }

    const fileBuffer = Buffer.from(cleanBase64, 'base64');
    const MAX_IMAGE_BYTES = Math.floor(3.5 * 1024 * 1024);
    if (!fileBuffer || fileBuffer.length === 0) {
      return {
        ok: false,
        error: 'Could not decode the selected image. Please try another photo.',
      };
    }
    if (fileBuffer.length > MAX_IMAGE_BYTES) {
      const sizeMb = (fileBuffer.length / (1024 * 1024)).toFixed(2);
      return {
        ok: false,
        error: `Image is ${sizeMb} MB, which exceeds the 3.5 MB upload limit. Please select a smaller photo.`,
      };
    }

    // Sanitize filename and MIME type to prevent header injection in multipart headers
    const rawMime = typeof payload?.mimeType === 'string' ? payload.mimeType.trim().toLowerCase() : '';
    const allowedMimes = new Set([
      'image/jpeg',
      'image/jpg',
      'image/png',
      'image/webp',
      'image/gif',
      'image/heic',
      'image/heif',
    ]);
    const safeMimeType = allowedMimes.has(rawMime)
      ? rawMime === 'image/jpg'
        ? 'image/jpeg'
        : rawMime
      : 'image/jpeg';

    const rawFileName = typeof payload?.fileName === 'string' ? payload.fileName.trim() : '';
    const baseNameOnly = rawFileName.split(/[\\/]/).pop() || '';
    let safeFileName = baseNameOnly
      .replace(/[\r\n"';<>]/g, '')
      .replace(/[^a-zA-Z0-9._-]/g, '-')
      .replace(/-+/g, '-')
      .slice(0, 80);

    if (!safeFileName || !/\.(jpe?g|png|webp|gif|heic|heif)$/i.test(safeFileName)) {
      const ext =
        safeMimeType === 'image/png'
          ? 'png'
          : safeMimeType === 'image/webp'
            ? 'webp'
            : safeMimeType === 'image/gif'
              ? 'gif'
              : 'jpg';
      safeFileName = `voxops-photo-${Date.now().toString(36)}.${ext}`;
    }

    // Build an RFC-compliant multipart/form-data payload as a raw Node.js Buffer
    const boundary = `----VoxOpsBoundary${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    const preamble = Buffer.from(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="file"; filename="${safeFileName}"\r\n` +
        `Content-Type: ${safeMimeType}\r\n\r\n`,
      'utf8'
    );
    const epilogue = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    const multipartBody = Buffer.concat([preamble, fileBuffer, epilogue]);

    // Upload directly as the signed-in Jira user (uses existing write:jira-work scope)
    const uploadRes = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${issueKey}/attachments`, {
        method: 'POST',
        headers: {
          'X-Atlassian-Token': 'no-check',
          Accept: 'application/json',
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
        },
        body: multipartBody,
      });

    if (!uploadRes.ok) {
      const errDetail = await formatJiraError(uploadRes, `Attach image to ${issueKey}`);
      return {
        ok: false,
        error: errDetail,
      };
    }

    const uploadedJson = await uploadRes.json().catch(() => []);
    const firstAttachment = Array.isArray(uploadedJson) ? uploadedJson[0] : uploadedJson;
    const attachmentId = String(firstAttachment?.id || '');
    const attachedFileName = firstAttachment?.filename || safeFileName;

    // Refresh tickets AND directly fetch the target issue so attachmentCount updates immediately
    // even if Jira's JQL search index lags by a second (while preserving Done cards on Kanban/Grid).
    const keepClosed = Boolean(payload?.includeClosed);
    let refreshedTicket = null;
    let refreshedTickets;
    let refreshedScopeLabel;
    try {
      const [singleTicket, listResult] = await Promise.all([
        fetchSingleTicket(issueKey),
        fetchOpenTickets({
          projectKey,
          includeClosed: keepClosed,
          maxResults: keepClosed ? 100 : 35,
        }),
      ]);
      refreshedTicket = singleTicket;
      refreshedTickets = singleTicket
        ? [
            singleTicket,
            ...listResult.tickets.filter((t) => t.key !== singleTicket.key),
          ]
        : listResult.tickets;
      refreshedScopeLabel = listResult.scopeLabel;
    } catch (refreshError) {
      console.warn('VoxOps post-upload ticket refresh skipped:', refreshError?.message || refreshError);
    }

    return {
      ok: true,
      issueKey,
      attachmentId,
      fileName: attachedFileName,
      clicksSaved: 4,
      tickets: refreshedTickets,
      updatedTicket: refreshedTicket || undefined,
      scopeLabel: refreshedScopeLabel,
      highlightedIssueKey: issueKey,
      highlightType: 'commented',
      actionBadge: `PHOTO ATTACHED · ${issueKey}`,
      actionBadges: ['PHOTO ATTACHED', '4 CLICKS SAVED'],
      spokenReply: sanitizeSpokenReply(`Photo attached to ${formatPhoneticIssueKey(issueKey)}.`),
    };
  } catch (error) {
    console.error('VoxOps uploadTicketImage resolver error:', error);
    return {
      ok: false,
      error: error?.message || 'Failed to upload image to Jira.',
    };
  }
});

/**
 * Exported Forge Custom UI resolver handler referenced by `manifest.yml` (`index.handler`).
 */
export const handler = resolver.getDefinitions();

// ============================================================================
// ROVO AGENT & ROVO MCP SERVER ACTION HANDLERS (12-Field Enterprise Sync)
// ============================================================================

/**
 * Rovo Action & MCP Tool: `list-open-tickets`
 * Returns full 12-field enterprise ticket metadata and supports read-only `jqlFilter`.
 */
export async function listOpenTickets(payload = {}) {
  try {
    const projectKey = sanitizeProjectKey(payload?.projectKey || '');
    const assignedToMeOnly = Boolean(payload?.assignedToMeOnly);
    const jqlFilter = typeof payload?.jqlFilter === 'string' ? payload.jqlFilter.trim() : '';
    const maxResults = Math.max(1, Math.min(Number(payload?.maxResults) || 12, 25));

    const result = await fetchOpenTickets({
      projectKey,
      assignedToMeOnly,
      jqlFilter,
      maxResults,
    });

    const briefing = buildShiftBriefing(result.tickets);

    return {
      success: true,
      scope: result.scopeLabel,
      activeJql: result.activeJql || '',
      count: result.tickets.length,
      briefingStats: briefing.stats,
      spokenSummary: buildSpokenTicketSummary(result.tickets, result.scopeLabel),
      warning: result.jqlFallbackWarning || '',
      tickets: result.tickets,
    };
  } catch (error) {
    console.error('VoxOps Rovo/MCP listOpenTickets error:', error);
    return {
      success: false,
      error: error?.message || 'Failed to retrieve open Jira tickets.',
    };
  }
}

/**
 * Rovo Action & MCP Tool: `create-voice-ticket`
 * Creates a Jira issue with full support for Issue Type, Priority, Assignee, Labels, Due Date, and structured ADF.
 */
export async function createVoiceTicket(payload = {}) {
  try {
    const summary = typeof payload?.summary === 'string' ? payload.summary.trim() : '';
    if (!summary) {
      return {
        success: false,
        error: 'Missing required input: summary.',
      };
    }

    const description =
      typeof payload?.description === 'string' && payload.description.trim()
        ? payload.description.trim()
        : `Created via VoxOps Field Assistant: ${summary}`;

    const created = await createJiraTicket({
      summary,
      description,
      issueType: typeof payload?.issueType === 'string' ? payload.issueType : '',
      priority: typeof payload?.priority === 'string' ? payload.priority : '',
      assigneeQuery: typeof payload?.assignee === 'string' ? payload.assignee : '',
      labels: payload?.labels,
      dueDate: typeof payload?.dueDate === 'string' ? payload.dueDate : '',
      projectKey: sanitizeProjectKey(payload?.projectKey || ''),
    });

    return {
      success: true,
      issueKey: created.ticket.key,
      issueType: created.ticket.issueType,
      priority: created.ticket.priority,
      autoTriagedSafety: created.autoTriagedSafety,
      assignedTo: created.assignedTo || created.ticket.assignee,
      labels: created.appliedLabels,
      dueDate: created.appliedDueDate || '',
      skippedFields: created.skippedFields,
      spokenConfirmation: sanitizeSpokenReply(
        `${created.autoTriagedSafety ? 'Auto-triaged as safety critical. ' : ''}Created ${created.ticket.priority.toLowerCase()} priority ${created.ticket.issueType.toLowerCase()} ${formatPhoneticIssueKey(created.ticket.key)} for ${created.ticket.summary}.`
      ),
      ticket: created.ticket,
    };
  } catch (error) {
    console.error('VoxOps Rovo/MCP createVoiceTicket error:', error);
    return {
      success: false,
      error: error?.message || 'Failed to create Jira ticket.',
    };
  }
}

/**
 * Rovo Action & MCP Tool: `add-voice-comment`
 * Supports single or compound updates across Comments, Status Transitions, Assignee,
 * Labels, Priority, Due Date, Worklog Time Tracking, and Issue Linking.
 */
export async function addVoiceComment(payload = {}) {
  try {
    const rawIssueKey = payload?.issueKey || payload?.context?.jira?.issueKey || '';
    const issueKey = normalizeIssueKey(rawIssueKey);

    if (!issueKey) {
      return {
        success: false,
        error: 'Missing required input: issueKey (for example, CLSD-6).',
      };
    }

    const actions = [];

    if (typeof payload?.timeSpent === 'string' && payload.timeSpent.trim()) {
      actions.push({
        type: 'LOG_WORK',
        issueKey,
        timeSpent: payload.timeSpent.trim(),
        worklogComment:
          (typeof payload?.worklogComment === 'string' && payload.worklogComment.trim()) ||
          (typeof payload?.comment === 'string' && payload.comment.trim()) ||
          '',
      });
    }
    if (typeof payload?.comment === 'string' && payload.comment.trim()) {
      actions.push({
        type: 'COMMENT',
        issueKey,
        commentText: payload.comment.trim(),
      });
    }
    if (payload?.labels) {
      const cleaned = sanitizeLabels(payload.labels);
      if (cleaned.length > 0) {
        actions.push({ type: 'ADD_LABELS', issueKey, labels: cleaned });
      }
    }
    if (typeof payload?.assignee === 'string' && payload.assignee.trim()) {
      actions.push({ type: 'ASSIGN', issueKey, assigneeQuery: payload.assignee.trim() });
    }
    if (typeof payload?.priority === 'string' && payload.priority.trim()) {
      actions.push({ type: 'SET_PRIORITY', issueKey, priority: payload.priority.trim() });
    }
    if (typeof payload?.dueDate === 'string' && payload.dueDate.trim()) {
      actions.push({ type: 'SET_DUE_DATE', issueKey, dueDate: payload.dueDate.trim() });
    }
    if (typeof payload?.targetStatus === 'string' && payload.targetStatus.trim()) {
      actions.push({ type: 'TRANSITION', issueKey, targetStatus: payload.targetStatus.trim() });
    }
    if (typeof payload?.linkedIssueKey === 'string' && payload.linkedIssueKey.trim()) {
      actions.push({
        type: 'LINK_ISSUE',
        issueKey,
        linkedIssueKey: payload.linkedIssueKey.trim(),
        linkType: typeof payload?.linkType === 'string' ? payload.linkType.trim() : 'Relates',
        linkDirection: typeof payload?.linkDirection === 'string' ? payload.linkDirection.trim() : 'outward',
      });
    }

    if (actions.length === 0) {
      return {
        success: false,
        error:
          'Provide at least one update field (comment, targetStatus, assignee, labels, priority, dueDate, timeSpent, or linkedIssueKey).',
      };
    }

    const execResult = await executeCompoundActions({
      actions,
      defaultIssueKey: issueKey,
      defaultProjectKey: issueKey.split('-')[0],
      voiceAttributed: false,
    });

    const refreshedTicket = await fetchSingleTicket(issueKey);

    return {
      success: execResult.actionSummary.some((s) => s.status === 'succeeded'),
      issueKey,
      appliedBadges: execResult.badges,
      actionSummary: execResult.actionSummary,
      ticket: refreshedTicket,
    };
  } catch (error) {
    console.error('VoxOps Rovo/MCP addVoiceComment error:', error);
    return {
      success: false,
      error: error?.message || 'Failed to update Jira ticket.',
    };
  }
}
