/**
 * PulseBoard — every SQL statement in the application.
 *
 * Rules this file follows, without exception:
 *
 *  1. No user-supplied value is ever concatenated into SQL. Values travel as
 *     bind parameters ($1, $2, …) built by `buildEventFilters`.
 *  2. The only thing assembled dynamically is the *shape* of the WHERE clause
 *     (which conditions are present), never the values inside it.
 *  3. Aggregation happens in Postgres. The API route reshapes results; it does
 *     not compute metrics in JavaScript.
 *
 * Column-name mapping (see db/schema.sql for why):
 *   events.event_timestamp      -> "timestamp"
 *   daily_summary.summary_date  -> "date"
 */

import { query } from './db';

/**
 * `engagement_rate` — PulseBoard's own metric, not the GA4 one.
 * Share of tracked events that were active interactions (click / video_play /
 * form_submit) rather than passive page views, as a 0-100 percentage.
 *
 * The CHECK constraint on events.event_type guarantees the only four types are
 * page_view + the three interactions, so `<> 'page_view'` is exactly the
 * interaction set. NULLIF guards the empty-result divide-by-zero.
 *
 * Kept identical to the JS formula in scripts/generate-data.js so the
 * pre-aggregated table and live-aggregated queries never disagree.
 */
const ENGAGEMENT_RATE_SQL = `
  ROUND(
    COALESCE(
      100.0 * COUNT(*) FILTER (WHERE event_type <> 'page_view') / NULLIF(COUNT(*), 0),
      0
    ),
    2
  )
`;

/** Group raw timestamps into calendar days in UTC — matching how the dataset
 *  was generated, so results don't drift with the server's timezone. */
const EVENT_DAY_SQL = `(event_timestamp AT TIME ZONE 'UTC')::date`;

// ---------------------------------------------------------------------------
// Filter construction
// ---------------------------------------------------------------------------

/**
 * Turns the validated filter object into a WHERE clause plus its bind params.
 *
 * Note `path` (the page URL) rather than `page` — `page` is already taken by
 * the events-table pagination parameter, and one name for two concepts is how
 * you end up filtering by the number 3.
 *
 * @param {{from?: string, to?: string, device?: string, city?: string,
 *          source?: string, eventType?: string, path?: string}} filters
 * @param {number} startIndex  First placeholder number to use (lets a caller
 *                             append LIMIT/OFFSET params afterwards).
 * @returns {{ where: string, params: unknown[], nextIndex: number }}
 */
export function buildEventFilters(filters = {}, startIndex = 1) {
  const clauses = [];
  const params = [];

  /** Registers a value and returns its placeholder token. */
  const bind = (value) => {
    params.push(value);
    return `$${startIndex + params.length - 1}`;
  };

  if (filters.from) {
    clauses.push(`event_timestamp >= ${bind(filters.from)}::date`);
  }
  if (filters.to) {
    // `to` is inclusive of the whole end day, hence < (to + 1 day).
    clauses.push(`event_timestamp < (${bind(filters.to)}::date + INTERVAL '1 day')`);
  }
  if (filters.device) {
    clauses.push(`device = ${bind(filters.device)}`);
  }
  if (filters.city) {
    clauses.push(`city = ${bind(filters.city)}`);
  }
  if (filters.source) {
    clauses.push(`source = ${bind(filters.source)}`);
  }
  if (filters.path) {
    clauses.push(`page = ${bind(filters.path)}`);
  }
  if (filters.eventType) {
    clauses.push(`event_type = ${bind(filters.eventType)}`);
  }

  return {
    where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
    nextIndex: startIndex + params.length,
  };
}

/** True when a filter narrows by something `daily_summary` cannot express. */
export function hasDimensionFilter(filters = {}) {
  return Boolean(
    filters.device || filters.city || filters.source || filters.path || filters.eventType,
  );
}

// ---------------------------------------------------------------------------
// Result coercion
//
// node-postgres returns BIGINT (COUNT) and NUMERIC as strings to avoid silent
// precision loss. These counts are far below Number.MAX_SAFE_INTEGER, so
// converting is safe — and the UI needs real numbers to do arithmetic.
// ---------------------------------------------------------------------------

const num = (value) => (value === null || value === undefined ? 0 : Number(value));

function toDailyRow(row) {
  return {
    date: row.date,
    pageViews: num(row.page_views),
    clicks: num(row.clicks),
    formSubmits: num(row.form_submits),
    uniqueUsers: num(row.unique_users),
    engagementRate: num(row.engagement_rate),
  };
}

// ---------------------------------------------------------------------------
// Daily series
// ---------------------------------------------------------------------------

/**
 * Fast path: read the pre-aggregated table. Only valid when no dimension
 * filter is active, because daily_summary has no device/city/source columns.
 * ~90 rows instead of a ~25k-row scan.
 */
export async function getDailySummaryRange({ from, to }) {
  const clauses = [];
  const params = [];
  if (from) {
    params.push(from);
    clauses.push(`summary_date >= $${params.length}::date`);
  }
  if (to) {
    params.push(to);
    clauses.push(`summary_date <= $${params.length}::date`);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

  const { rows } = await query(
    `SELECT TO_CHAR(summary_date, 'YYYY-MM-DD') AS date,
            page_views,
            clicks,
            form_submits,
            unique_users,
            engagement_rate
       FROM daily_summary
       ${where}
      ORDER BY summary_date ASC`,
    params,
  );

  return rows.map(toDailyRow);
}

/**
 * Filtered path: rebuild the same daily shape straight from `events`, so a
 * device/city/source filter produces a correct series rather than reusing
 * all-traffic totals.
 */
export async function getDailySeriesFromEvents(filters) {
  const { where, params } = buildEventFilters(filters);

  const { rows } = await query(
    `SELECT TO_CHAR(${EVENT_DAY_SQL}, 'YYYY-MM-DD')                  AS date,
            COUNT(*) FILTER (WHERE event_type = 'page_view')         AS page_views,
            COUNT(*) FILTER (WHERE event_type = 'click')             AS clicks,
            COUNT(*) FILTER (WHERE event_type = 'form_submit')       AS form_submits,
            COUNT(DISTINCT user_id)                                  AS unique_users,
            ${ENGAGEMENT_RATE_SQL}                                   AS engagement_rate
       FROM events
       ${where}
      GROUP BY ${EVENT_DAY_SQL}
      ORDER BY ${EVENT_DAY_SQL} ASC`,
    params,
  );

  return rows.map(toDailyRow);
}

// ---------------------------------------------------------------------------
// Overview stats — all four headline numbers computed by Postgres
// ---------------------------------------------------------------------------

/**
 * Note on avgEngagementRate: this is the *pooled* rate across the whole
 * filtered window (all interactions / all events), not the mean of the daily
 * rates. Pooling weights each day by its traffic, so one quiet day with an odd
 * ratio can't distort the headline number.
 *
 * totalUniqueUsers is a true COUNT(DISTINCT user_id) over the window — it
 * deliberately cannot be derived by summing daily_summary.unique_users, since
 * the same visitor returns on many days.
 */
export async function getOverviewStats(filters) {
  const { where, params } = buildEventFilters(filters);

  const { rows } = await query(
    `SELECT COUNT(*) FILTER (WHERE event_type = 'page_view')    AS total_page_views,
            COUNT(*) FILTER (WHERE event_type = 'form_submit')  AS total_form_submits,
            COUNT(*) FILTER (WHERE event_type = 'click')        AS total_clicks,
            COUNT(*) FILTER (WHERE event_type = 'video_play')   AS total_video_plays,
            COUNT(*)                                            AS total_events,
            COUNT(DISTINCT user_id)                             AS total_unique_users,
            COALESCE(ROUND(AVG(duration_seconds)::numeric, 1), 0) AS avg_duration_seconds,
            ${ENGAGEMENT_RATE_SQL}                              AS avg_engagement_rate
       FROM events
       ${where}`,
    params,
  );

  const row = rows[0] ?? {};
  return {
    totalPageViews: num(row.total_page_views),
    totalFormSubmits: num(row.total_form_submits),
    totalClicks: num(row.total_clicks),
    totalVideoPlays: num(row.total_video_plays),
    totalEvents: num(row.total_events),
    totalUniqueUsers: num(row.total_unique_users),
    avgDurationSeconds: num(row.avg_duration_seconds),
    avgEngagementRate: num(row.avg_engagement_rate),
  };
}

// ---------------------------------------------------------------------------
// GROUP BY breakdowns
// ---------------------------------------------------------------------------

/**
 * Top pages by view count — the spec's required GROUP BY + aggregate query.
 * `limit` is bound as a parameter like everything else.
 *
 * The caller strips `path` before calling this: when you drill into a single
 * page, this list has to keep showing every page so it can act as navigation
 * between them. Filtering it would collapse it to the one row you already
 * selected, leaving no way back out.
 */
export async function getTopPages(filters, limit = 5) {
  const { where, params, nextIndex } = buildEventFilters(
    { ...filters, eventType: 'page_view' },
    1,
  );
  params.push(limit);

  const { rows } = await query(
    `SELECT page,
            COUNT(*)                AS views,
            COUNT(DISTINCT user_id) AS unique_users
       FROM events
       ${where}
      GROUP BY page
      ORDER BY views DESC, page ASC
      LIMIT $${nextIndex}`,
    params,
  );

  return rows.map((row) => ({
    page: row.page,
    views: num(row.views),
    uniqueUsers: num(row.unique_users),
  }));
}

/** Traffic split by acquisition channel — second GROUP BY, drives the UI's
 *  source breakdown bars. */
export async function getSourceBreakdown(filters) {
  const { where, params } = buildEventFilters(filters);

  const { rows } = await query(
    `SELECT source,
            COUNT(*) FILTER (WHERE event_type = 'page_view')   AS page_views,
            COUNT(*) FILTER (WHERE event_type = 'form_submit') AS form_submits,
            COUNT(DISTINCT user_id)                            AS unique_users
       FROM events
       ${where}
      GROUP BY source
      ORDER BY page_views DESC, source ASC`,
    params,
  );

  return rows.map((row) => ({
    source: row.source,
    pageViews: num(row.page_views),
    formSubmits: num(row.form_submits),
    uniqueUsers: num(row.unique_users),
  }));
}

// ---------------------------------------------------------------------------
// Paginated raw events
// ---------------------------------------------------------------------------

export async function getEventsPage(filters, { page = 1, pageSize = 25 } = {}) {
  const offset = (page - 1) * pageSize;

  const { where, params, nextIndex } = buildEventFilters(filters, 1);
  const pagedParams = [...params, pageSize, offset];

  const [rowsResult, countResult] = await Promise.all([
    query(
      `SELECT event_id,
              user_id,
              event_type,
              page,
              device,
              city,
              source,
              event_timestamp AS "timestamp",
              duration_seconds
         FROM events
         ${where}
        ORDER BY event_timestamp DESC, event_id DESC
        LIMIT $${nextIndex} OFFSET $${nextIndex + 1}`,
      pagedParams,
    ),
    query(`SELECT COUNT(*) AS total FROM events ${where}`, params),
  ]);

  const total = num(countResult.rows[0]?.total);

  return {
    rows: rowsResult.rows.map((row) => ({
      eventId: row.event_id,
      userId: row.user_id,
      eventType: row.event_type,
      page: row.page,
      device: row.device,
      city: row.city,
      source: row.source,
      // TIMESTAMPTZ arrives as a JS Date; send ISO so the client formats it.
      timestamp:
        row.timestamp instanceof Date ? row.timestamp.toISOString() : row.timestamp,
      durationSeconds: num(row.duration_seconds),
    })),
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

// ---------------------------------------------------------------------------
// Filter facets + dataset bounds (populate the dropdowns / default date range)
// ---------------------------------------------------------------------------

/** Distinct values per dimension, unfiltered, so choosing one filter never
 *  empties the other dropdowns. */
export async function getFilterFacets() {
  const { rows } = await query(
    `  SELECT 'city'   AS dimension, city   AS value FROM events GROUP BY city
     UNION ALL
       SELECT 'device' AS dimension, device AS value FROM events GROUP BY device
     UNION ALL
       SELECT 'source' AS dimension, source AS value FROM events GROUP BY source
     UNION ALL
       SELECT 'path'   AS dimension, page   AS value FROM events GROUP BY page
      ORDER BY 1, 2`,
  );

  const facets = { city: [], device: [], source: [], path: [] };
  for (const row of rows) {
    if (facets[row.dimension]) facets[row.dimension].push(row.value);
  }
  return facets;
}

/** Earliest / latest day present, used to seed the default date range. */
export async function getDateBounds() {
  const { rows } = await query(
    `SELECT TO_CHAR(MIN(summary_date), 'YYYY-MM-DD') AS min_date,
            TO_CHAR(MAX(summary_date), 'YYYY-MM-DD') AS max_date
       FROM daily_summary`,
  );
  return {
    minDate: rows[0]?.min_date ?? null,
    maxDate: rows[0]?.max_date ?? null,
  };
}
