/**
 * POST /api/insight
 *
 * Takes the currently-filtered daily summary rows, asks an LLM for a short
 * written read on the most notable trend or anomaly, and returns it.
 *
 * Provider: whichever one is configured. Everything except Anthropic speaks the
 * OpenAI chat-completions shape, so Groq, OpenRouter, Gemini, OpenAI and a local
 * Ollama all go through the same request — see `PROVIDERS`. The first provider
 * with credentials wins; `INSIGHT_PROVIDER` pins one explicitly.
 *
 * Failure policy: this endpoint always responds 200 with an `insight` string.
 * No API key, a network failure, a rate limit, a refusal — all of them fall
 * through to a deterministic insight computed from the same numbers in
 * `buildFallbackInsight()`. The dashboard card can therefore render its
 * response unconditionally and never break.
 *
 * Request body:
 *   { daily: [{ date, pageViews, clicks, formSubmits, uniqueUsers, engagementRate }],
 *     filters?: { from, to, device, city, source },
 *     overview?: { ... } }
 */

import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/** Thinking is on by default on Claude Opus 5 and `max_tokens` caps thinking
 *  plus visible text together — so this is deliberately well above what 2-3
 *  sentences need, or the answer would truncate mid-thought. */
const ANTHROPIC_MAX_TOKENS = 2000;

/** The OpenAI-compatible path budgets visible text only, so it needs far less. */
const COMPLETION_MAX_TOKENS = 700;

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
// Providers
// ---------------------------------------------------------------------------

/**
 * Resolution order. Anthropic stays first so an existing key keeps its previous
 * behaviour; everything after it is an OpenAI-compatible endpoint reached with
 * plain `fetch`, no SDK.
 *
 * The default models point at each provider's free or cheapest tier. Model
 * catalogues churn faster than this file does, so every entry can be overridden
 * with its `modelVar` — if a call comes back with "model not found", set that
 * variable rather than editing here.
 */
const PROVIDERS = [
  {
    id: 'anthropic',
    label: 'Claude',
    protocol: 'anthropic',
    keyVar: 'ANTHROPIC_API_KEY',
    modelVar: 'ANTHROPIC_MODEL',
    defaultModel: 'claude-opus-5',
  },
  {
    id: 'groq',
    label: 'Groq',
    protocol: 'openai',
    keyVar: 'GROQ_API_KEY',
    modelVar: 'GROQ_MODEL',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    protocol: 'openai',
    keyVar: 'OPENROUTER_API_KEY',
    modelVar: 'OPENROUTER_MODEL',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
    // OpenRouter uses these for attribution on its dashboard; other providers
    // ignore unknown headers.
    headers: { 'X-Title': 'PulseBoard' },
  },
  {
    id: 'gemini',
    label: 'Gemini',
    protocol: 'openai',
    keyVar: 'GEMINI_API_KEY',
    modelVar: 'GEMINI_MODEL',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.0-flash',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    protocol: 'openai',
    keyVar: 'OPENAI_API_KEY',
    modelVar: 'OPENAI_MODEL',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
  },
  {
    // Anything else speaking the same protocol — Together, Fireworks, DeepSeek,
    // a self-hosted vLLM. Needs LLM_BASE_URL and LLM_MODEL alongside the key.
    id: 'custom',
    label: 'Custom',
    protocol: 'openai',
    keyVar: 'LLM_API_KEY',
    modelVar: 'LLM_MODEL',
    baseUrlVar: 'LLM_BASE_URL',
  },
  {
    // Local models have no key to detect, so setting the base URL is the opt-in.
    id: 'ollama',
    label: 'Ollama',
    protocol: 'openai',
    keyless: true,
    modelVar: 'OLLAMA_MODEL',
    baseUrlVar: 'OLLAMA_BASE_URL',
    defaultModel: 'llama3.1',
  },
];

const env = (name) => (name ? process.env[name]?.trim() : undefined);

/** Fills a provider entry in from the environment, or null if it isn't usable. */
function resolve(provider) {
  const apiKey = provider.keyless ? null : env(provider.keyVar);
  if (!provider.keyless && !apiKey) return null;

  // Trailing slashes would produce `//chat/completions` against strict hosts.
  const baseUrl = (provider.baseUrlVar ? env(provider.baseUrlVar) : provider.baseUrl)?.replace(
    /\/+$/,
    '',
  );
  if (provider.protocol === 'openai' && !baseUrl) return null;

  const model = env(provider.modelVar) || provider.defaultModel;
  if (!model) return null;

  return { ...provider, apiKey, baseUrl, model };
}

function resolveProvider() {
  const pinned = env('INSIGHT_PROVIDER')?.toLowerCase();
  const pool = pinned ? PROVIDERS.filter((p) => p.id === pinned) : PROVIDERS;

  for (const provider of pool) {
    const resolved = resolve(provider);
    if (resolved) return resolved;
  }
  return null;
}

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
// OpenAI-compatible call (Groq / OpenRouter / Gemini / OpenAI / Ollama / …)
// ---------------------------------------------------------------------------

/**
 * One chat-completions request. `variant` exists because newer OpenAI-family
 * models reject `max_tokens` and any non-default temperature; `modern` sends
 * the shape they accept instead.
 */
async function postChatCompletion(provider, messages, variant = 'classic') {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response;
  try {
    response = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
        ...(provider.headers ?? {}),
      },
      body: JSON.stringify({
        model: provider.model,
        messages,
        ...(variant === 'classic'
          ? { max_tokens: COMPLETION_MAX_TOKENS, temperature: 0.4 }
          : { max_completion_tokens: COMPLETION_MAX_TOKENS }),
      }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    // Carry the body along: it's what tells the retry below which field the
    // provider objected to, and it's the only useful thing in the server log.
    const detail = await response.text().catch(() => '');
    const error = new Error(detail.slice(0, 300) || response.statusText);
    error.status = response.status;
    error.detail = detail;
    throw error;
  }

  return response.json();
}

async function createCompletion(provider, messages) {
  try {
    return await postChatCompletion(provider, messages);
  } catch (error) {
    if (error?.status === 400 && /max_completion_tokens|temperature/i.test(error.detail ?? '')) {
      console.warn('[api/insight] classic params rejected, retrying:', error.message);
      return postChatCompletion(provider, messages, 'modern');
    }
    throw error;
  }
}

/** Reasoning-tuned open models sometimes emit their scratchpad inline. */
function stripThinking(text) {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

/** `content` is a plain string almost everywhere, but a few hosts send parts. */
function extractCompletionText(payload) {
  const content = payload?.choices?.[0]?.message?.content;

  if (typeof content === 'string') return stripThinking(content);
  if (Array.isArray(content)) {
    return stripThinking(
      content.map((part) => (typeof part === 'string' ? part : (part?.text ?? ''))).join(''),
    );
  }
  return '';
}

// ---------------------------------------------------------------------------
// Anthropic call — only reachable when ANTHROPIC_API_KEY is set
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

/** Imported lazily so projects on an open provider never load the SDK. */
async function generateWithAnthropic(provider, userPrompt) {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const client = new Anthropic({ apiKey: provider.apiKey });

  const message = await createMessage(client, {
    model: provider.model,
    max_tokens: ANTHROPIC_MAX_TOKENS,
    // A short, well-scoped writing task — low effort keeps it fast and cheap.
    output_config: { effort: 'low' },
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: userPrompt }],
  });

  // Check stop_reason before reading content: on a refusal the content array
  // is empty or partial, and indexing into it blindly would throw.
  if (message.stop_reason === 'refusal') {
    console.warn('[api/insight] model declined:', message.stop_details?.category);
    return { refused: true };
  }

  return { text: extractText(message), model: message.model ?? provider.model };
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

const NO_KEY_NOTE =
  'No LLM API key found. Add a free key to .env.local — GROQ_API_KEY or ' +
  'OPENROUTER_API_KEY are the quickest — to enable AI-generated insights. ' +
  'Showing a computed summary instead.';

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
  const provider = resolveProvider();

  if (!provider) {
    return NextResponse.json({
      insight: fallback,
      source: 'fallback',
      reason: 'no_api_key',
      note: NO_KEY_NOTE,
      synthetic: true,
    });
  }

  try {
    const userPrompt = buildUserPrompt(rows, stats, filters);
    let text;
    let model = provider.model;

    if (provider.protocol === 'anthropic') {
      const result = await generateWithAnthropic(provider, userPrompt);
      if (result.refused) {
        return NextResponse.json({
          insight: fallback,
          source: 'fallback',
          reason: 'refusal',
          synthetic: true,
        });
      }
      text = result.text;
      model = result.model;
    } else {
      const payload = await createCompletion(provider, [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userPrompt },
      ]);
      text = extractCompletionText(payload);
      model = payload?.model ?? provider.model;
    }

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
      source: provider.id,
      provider: provider.label,
      model,
      synthetic: true,
    });
  } catch (error) {
    // Never surface a 5xx here — a broken insight must not break the dashboard.
    console.error(
      `[api/insight] ${provider.id} call failed:`,
      error?.status ?? '',
      error?.message,
    );

    const timedOut = error?.name === 'AbortError' || error?.name === 'APIConnectionTimeoutError';
    const reason =
      error?.status === 401 || error?.status === 403
        ? 'invalid_api_key'
        : error?.status === 404
          ? 'unknown_model'
          : error?.status === 429
            ? 'rate_limited'
            : timedOut
              ? 'timeout'
              : 'api_error';

    const notes = {
      invalid_api_key: `The ${provider.label} API key was rejected. Showing a computed summary instead.`,
      unknown_model: `${provider.label} does not recognise the model "${provider.model}". Set ${provider.modelVar} to a model on your account. Showing a computed summary instead.`,
    };

    return NextResponse.json({
      insight: fallback,
      source: 'fallback',
      reason,
      note: notes[reason] ?? 'The AI service was unavailable. Showing a computed summary instead.',
      synthetic: true,
    });
  }
}
