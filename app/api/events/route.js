/**
 * GET /api/events
 *
 * The dashboard's single read endpoint. Everything the UI renders comes from
 * one round trip: overview stats, the daily series, GROUP BY breakdowns, a
 * page of raw events, and the filter dropdown options.
 *
 * Query params (all optional):
 *   from       YYYY-MM-DD   inclusive start date
 *   to         YYYY-MM-DD   inclusive end date
 *   device     desktop | mobile | tablet
 *   city       e.g. Mumbai
 *   source     google | direct | instagram | linkedin | referral | email
 *   eventType  page_view | click | video_play | form_submit
 *   page       1-based page number for the events table
 *   pageSize   rows per page (max 100)
 *
 * All aggregation runs in Postgres — see lib/queries.js. This handler
 * validates input and reshapes results; it computes no metrics itself.
 */

import { NextResponse } from 'next/server';

import {
  getDailySeriesFromEvents,
  getDailySummaryRange,
  getDateBounds,
  getEventsPage,
  getFilterFacets,
  getOverviewStats,
  getSourceBreakdown,
  getTopPages,
  hasDimensionFilter,
} from '@/lib/queries';

// `pg` needs the Node runtime, and results must never be statically cached.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEVICES = ['desktop', 'mobile', 'tablet'];
const SOURCES = ['google', 'direct', 'instagram', 'linkedin', 'referral', 'email'];
const EVENT_TYPES = ['page_view', 'click', 'video_play', 'form_submit'];

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 25;

/**
 * Accepts a date only if it is well-formed *and* real — the regex alone would
 * happily pass 2026-02-31, which Postgres would then reject at query time.
 */
function parseDate(value) {
  if (!value || !DATE_PATTERN.test(value)) return undefined;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString().slice(0, 10) === value ? value : undefined;
}

/** Values are bound as query parameters regardless; the allow-lists are
 *  defence in depth and give callers a clear 400 instead of empty results. */
function parseEnum(value, allowed) {
  return value && allowed.includes(value) ? value : undefined;
}

function parseCity(value) {
  if (!value) return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= 80 ? trimmed : undefined;
}

/** Page paths are matched exactly, so they just need to look like a path. */
function parsePath(value) {
  if (!value) return undefined;
  const trimmed = value.trim();
  return trimmed.startsWith('/') && trimmed.length <= 200 ? trimmed : undefined;
}

function parseInteger(value, fallback, { min, max }) {
  const parsed = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);

  let from = parseDate(searchParams.get('from'));
  let to = parseDate(searchParams.get('to'));

  // Tolerate a reversed range rather than returning a confusing empty chart.
  if (from && to && from > to) [from, to] = [to, from];

  const filters = {
    from,
    to,
    device: parseEnum(searchParams.get('device'), DEVICES),
    city: parseCity(searchParams.get('city')),
    source: parseEnum(searchParams.get('source'), SOURCES),
    // `path` is the page URL. Named to avoid colliding with `page`, which is
    // the events-table page number.
    path: parsePath(searchParams.get('path')),
    eventType: parseEnum(searchParams.get('eventType'), EVENT_TYPES),
  };

  const pagination = {
    page: parseInteger(searchParams.get('page'), 1, { min: 1, max: 100_000 }),
    pageSize: parseInteger(searchParams.get('pageSize'), DEFAULT_PAGE_SIZE, {
      min: 1,
      max: MAX_PAGE_SIZE,
    }),
  };

  try {
    /**
     * `eventType` scopes the raw event log only — it is deliberately excluded
     * from the metric queries.
     *
     * Applying it to the aggregates produces numbers that are technically
     * correct but useless: filtering to `form_submit` would report 0 page views
     * and a 100% engagement rate, because the denominator has been filtered
     * away. Page views, engagement rate and the breakdowns always describe the
     * full traffic for the selected date range and dimensions.
     */
    const { eventType, ...metricFilters } = filters;

    /**
     * Top pages deliberately ignores `path` as well. When you drill into a
     * single page, this list is the navigation back out — filtering it would
     * collapse it to the row you just clicked and strand you there.
     */
    const { path, ...navFilters } = metricFilters;

    // The pre-aggregated daily_summary table has no device/city/source/page
    // columns, so it can only serve the unfiltered view. Any dimension filter
    // falls back to aggregating `events` directly — same shape either way.
    const usePreAggregated = !hasDimensionFilter(metricFilters);

    const [overview, daily, topPages, sourceBreakdown, events, facets, bounds] =
      await Promise.all([
        getOverviewStats(metricFilters),
        usePreAggregated
          ? getDailySummaryRange(metricFilters)
          : getDailySeriesFromEvents(metricFilters),
        // Navigation list: every page, so you can switch between them.
        getTopPages(navFilters, 5),
        // Scoped: "where does traffic to THIS page come from?" is the useful
        // question once you've drilled in.
        getSourceBreakdown(metricFilters),
        // The log alone honours every filter, eventType included.
        getEventsPage(filters, pagination),
        getFilterFacets(),
        getDateBounds(),
      ]);

    return NextResponse.json({
      meta: {
        // Restated on every payload so the disclaimer can never drift out of
        // sync with the numbers it describes.
        synthetic: true,
        disclaimer:
          'All figures are synthetic, generated with Faker.js for a fictional ed-tech platform. They do not describe any real website, traffic or people.',
        dailySource: usePreAggregated ? 'daily_summary' : 'events',
        appliedFilters: filters,
        dateBounds: bounds,
        generatedAt: new Date().toISOString(),
      },
      overview,
      daily,
      topPages,
      sourceBreakdown,
      events,
      facets,
    });
  } catch (error) {
    console.error('[api/events] query failed:', error);

    const missingTable = error?.code === '42P01';
    const noConnection = /DATABASE_URL is not set/.test(error?.message ?? '');

    return NextResponse.json(
      {
        error: 'Could not load analytics data.',
        detail: noConnection
          ? 'DATABASE_URL is not set. Copy .env.example to .env.local and add your Postgres connection string.'
          : missingTable
            ? 'The events / daily_summary tables do not exist yet. Run `npm run db:migrate && npm run db:seed`.'
            : 'The database query failed. Check the server logs and your DATABASE_URL.',
      },
      { status: 500 },
    );
  }
}
