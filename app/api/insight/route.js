/**
 * POST /api/insight
 *
 * Takes the currently-filtered daily summary rows, asks Claude for a short
 * written read on the most notable trend or anomaly, and returns it.
 *
 * Failure policy: this endpoint always responds 200 with an `insight` string.
 * A missing API key, a network failure, a rate limit, a refusal — all of them
 * fall through to a deterministic insight computed from the same numbers in
 * `buildFallbackInsight()`. The dashboard card can therefore render its
 * response unconditionally and never break.
 *
 * Request body:
 *   { daily: [{ date, pageViews, clicks, formSubmits, uniqueUsers, engagementRate }],
 *     filters?: { from, to, device, city, source },
 *     overview?: { ... } }
 */

import Anthropic from '@anthropic-ai/sdk';
import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const MODEL = process.env.ANTHROPIC_MODEL || 'claude-opus-5';

/** Thinking is on by default on Claude Opus 5 and `max_tokens` caps thinking
 *  plus visible text together — so this is deliberately well above what 2-3
 *  sentences need, or the answer would truncate mid-thought. */
const MAX_TOKENS = 2000;

/** Guardrail against an oversized body; 400 days is far more than the UI sends. */
const MAX_ROWS = 400;
const REQUEST_TIMEOUT_MS = 25_000;

const SYSTEM_PROMPT = `You are the analytics narrator for PulseBoard, a web analytics dashboard for a fictional ed-tech platform.

You are given a daily time series of engagement metrics. Write 2-3 sentences identifying the single most notable trend or anomaly in the data.

Guidelines:
- Cite specific numbers and dates from the data to support the claim.
- Prefer one concrete, well-evidenced observation over a list of shallow ones.
- Describe what the data shows. Do not invent causes, campaigns, or outside events that the numbers cannot establish; if you suggest a possible explanation, mark it as a hypothesis.
- If a filter is applied, the numbers describe that slice only — say so when it matters.
- Write plain prose for a product-minded reader. No headings, no bullet points, no preamble, no markdown.
- If a page filter is active, the numbers describe that single page. Name the page and write about it specifically rather than about the site as a whole.
- Respond with the insight text only.`;

// ---------------------------------------------------------------------------
// Input handling
// ---------------------------------------------------------------------------

const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);

/** Keeps only rows that actually look like daily summary records. */
function normaliseRows(daily) {
  if (!Array.isArray(daily)) return [];

  return daily
    .filter(
      (row) =>
        row &&
        typeof row.date === 'string' &&
        isFiniteNumber(row.pageViews) &&
        isFiniteNumber(row.engagementRate),
    )
    .slice(0, MAX_ROWS)
    .map((row) => ({
      date: row.date,
      pageViews: row.pageViews,
      clicks: isFiniteNumber(row.clicks) ? row.clicks : 0,
      formSubmits: isFiniteNumber(row.formSubmits) ? row.formSubmits : 0,
      uniqueUsers: isFiniteNumber(row.uniqueUsers) ? row.uniqueUsers : 0,
      engagementRate: row.engagementRate,
    }));
}

/**
 * Derives the comparisons a human analyst would reach for first, so the model
 * is reasoning over stated facts rather than re-deriving arithmetic from raw
 * rows (which is where LLMs most often slip).
 */
function summarise(rows) {
  const total = (key) => rows.reduce((sum, row) => sum + row[key], 0);
  const mean = (key) => (rows.length ? total(key) / rows.length : 0);

  const peak = rows.reduce((best, row) => (row.pageViews > best.pageViews ? row : best), rows[0]);
  const trough = rows.reduce((worst, row) => (row.pageViews < worst.pageViews ? row : worst), rows[0]);

  // Compare the trailing and leading thirds — steadier than first-day vs last-day.
  const window = Math.max(1, Math.floor(rows.length / 3));
  const head = rows.slice(0, window);
  const tail = rows.slice(-window);
  const avgOf = (slice, key) => slice.reduce((s, r) => s + r[key], 0) / slice.length;

  const firstAvg = avgOf(head, 'pageViews');
  const lastAvg = avgOf(tail, 'pageViews');

  return {
    days: rows.length,
    from: rows[0].date,
    to: rows[rows.length - 1].date,
    totalPageViews: total('pageViews'),
    totalFormSubmits: total('formSubmits'),
    avgPageViewsPerDay: Math.round(mean('pageViews')),
    avgEngagementRate: Number(mean('engagementRate').toFixed(2)),
    peak: { date: peak.date, pageViews: peak.pageViews },
    trough: { date: trough.date, pageViews: trough.pageViews },
    windowDays: window,
    firstWindowAvg: Math.round(firstAvg),
    lastWindowAvg: Math.round(lastAvg),
    changePct: firstAvg === 0 ? 0 : Number((((lastAvg - firstAvg) / firstAvg) * 100).toFixed(1)),
  };
}

function describeFilters(filters = {}) {
  const parts = [];
  // Page first — when a drill-down is active it's the dominant context, and
  // the insight should read as being about that page.
  if (filters.path) parts.push(`page = ${filters.path}`);
  if (filters.device) parts.push(`device = ${filters.device}`);
  if (filters.city) parts.push(`city = ${filters.city}`);
  if (filters.source) parts.push(`source = ${filters.source}`);
  return parts.length ? parts.join(', ') : 'none (all traffic)';
}

function buildUserPrompt(rows, stats, filters) {
  // Compact CSV rather than JSON — same information, far fewer tokens, and the
  // column header keeps it unambiguous.
  const csv = rows
    .map(
      (r) =>
        `${r.date},${r.pageViews},${r.clicks},${r.formSubmits},${r.uniqueUsers},${r.engagementRate}`,
    )
    .join('\n');

  return `Active filters: ${describeFilters(filters)}
Date range: ${stats.from} to ${stats.to} (${stats.days} days)

Pre-computed context:
- Total page views: ${stats.totalPageViews}
- Total form submits: ${stats.totalFormSubmits}
- Average page views per day: ${stats.avgPageViewsPerDay}
- Average engagement rate: ${stats.avgEngagementRate}%
- Busiest day: ${stats.peak.date} (${stats.peak.pageViews} page views)
- Quietest day: ${stats.trough.date} (${stats.trough.pageViews} page views)
- First ${pluraliseDays(stats.windowDays)} averaged ${stats.firstWindowAvg} page views/day; last ${pluraliseDays(stats.windowDays)} averaged ${stats.lastWindowAvg} (${stats.changePct >= 0 ? '+' : ''}${stats.changePct}%)

Daily data (date,pageViews,clicks,formSubmits,uniqueUsers,engagementRate):
${csv}

Write the 2-3 sentence insight.`;
}

// ---------------------------------------------------------------------------
// Deterministic fallback — used whenever the model call cannot be completed
// ---------------------------------------------------------------------------

/** "1 day" / "4 days" — short ranges otherwise read as "the first 1 days". */
function pluraliseDays(count) {
  return count === 1 ? '1 day' : `${count} days`;
}

function buildFallbackInsight(stats, filters) {
  const scope =
    describeFilters(filters) === 'none (all traffic)'
      ? 'Across all traffic'
      : `For the current filter (${describeFilters(filters)})`;

  const direction =
    stats.changePct > 5 ? 'rose' : stats.changePct < -5 ? 'fell' : 'held roughly flat';
  const magnitude =
    Math.abs(stats.changePct) > 5 ? ` by ${Math.abs(stats.changePct)}%` : '';

  const window = pluraliseDays(stats.windowDays);

  return (
    `${scope}, traffic ${direction}${magnitude} over ${pluraliseDays(stats.days)} — ` +
    `the first ${window} averaged ${stats.firstWindowAvg} page views per day ` +
    `versus ${stats.lastWindowAvg} in the last ${window}. ` +
    `${stats.peak.date} was the busiest day at ${stats.peak.pageViews} page views ` +
    `(against a ${stats.avgPageViewsPerDay}/day average), while ${stats.trough.date} was quietest at ${stats.trough.pageViews}. ` +
    `Engagement rate averaged ${stats.avgEngagementRate}% and the period drew ${stats.totalFormSubmits} form submits.`
  );
}

// ---------------------------------------------------------------------------
// Claude call
// ---------------------------------------------------------------------------

/**
 * Calls Claude, opting into server-side refusal fallbacks. If the beta
 * parameters aren't accepted (older SDK, account without the beta), the 400
 * is caught and the request is retried on the standard endpoint rather than
 * failing the feature.
 */
async function createMessage(client, payload) {
  try {
    return await client.beta.messages.create(
      {
        ...payload,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      },
      { timeout: REQUEST_TIMEOUT_MS, maxRetries: 1 },
    );
  } catch (error) {
    if (error?.status === 400) {
      console.warn('[api/insight] beta fallbacks rejected, retrying without:', error.message);
      return client.messages.create(payload, {
        timeout: REQUEST_TIMEOUT_MS,
        maxRetries: 1,
      });
    }
    throw error;
  }
}

/** Pulls the text out of the response, tolerating thinking blocks arriving first. */
function extractText(message) {
  return (message?.content ?? [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('')
    .trim();
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Request body must be valid JSON.' }, { status: 400 });
  }

  const rows = normaliseRows(body?.daily);
  const filters = body?.filters ?? {};

  if (rows.length === 0) {
    return NextResponse.json({
      insight:
        'There is no data in the selected range, so there is no trend to report. Try widening the date range or clearing a filter.',
      source: 'empty',
      synthetic: true,
    });
  }

  const stats = summarise(rows);
  const fallback = buildFallbackInsight(stats, filters);

  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({
      insight: fallback,
      source: 'fallback',
      reason: 'no_api_key',
      note: 'Add ANTHROPIC_API_KEY to .env.local to enable AI-generated insights. Showing a computed summary instead.',
      synthetic: true,
    });
  }

  try {
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

    const message = await createMessage(client, {
      model: MODEL,
      max_tokens: MAX_TOKENS,
      // A short, well-scoped writing task — low effort keeps it fast and cheap.
      output_config: { effort: 'low' },
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: buildUserPrompt(rows, stats, filters) }],
    });

    // Check stop_reason before reading content: on a refusal the content array
    // is empty or partial, and indexing into it blindly would throw.
    if (message.stop_reason === 'refusal') {
      console.warn('[api/insight] model declined:', message.stop_details?.category);
      return NextResponse.json({
        insight: fallback,
        source: 'fallback',
        reason: 'refusal',
        synthetic: true,
      });
    }

    const text = extractText(message);
    if (!text) {
      return NextResponse.json({
        insight: fallback,
        source: 'fallback',
        reason: 'empty_response',
        synthetic: true,
      });
    }

    return NextResponse.json({
      insight: text,
      source: 'claude',
      model: message.model ?? MODEL,
      synthetic: true,
    });
  } catch (error) {
    // Never surface a 5xx here — a broken insight must not break the dashboard.
    console.error('[api/insight] Claude call failed:', error?.status ?? '', error?.message);

    const reason =
      error?.status === 401
        ? 'invalid_api_key'
        : error?.status === 429
          ? 'rate_limited'
          : error?.name === 'APIConnectionTimeoutError'
            ? 'timeout'
            : 'api_error';

    return NextResponse.json({
      insight: fallback,
      source: 'fallback',
      reason,
      note:
        reason === 'invalid_api_key'
          ? 'The Anthropic API key was rejected. Showing a computed summary instead.'
          : 'The AI service was unavailable. Showing a computed summary instead.',
      synthetic: true,
    });
  }
}
