'use client';

/**
 * PulseBoard dashboard.
 *
 * Owns exactly one concern: fetching /api/events whenever the Redux filter
 * slice changes, then handing slices of the response to the presentational
 * components. All metrics arrive pre-computed from Postgres.
 *
 * The two breakdown panels (top pages, traffic sources) are rendered here
 * rather than as separate components — they're small, read-only views of the
 * GROUP BY queries and don't carry state of their own.
 */

import { useEffect, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import AiInsightCard from '@/components/dashboard/AiInsightCard';
import EngagementChart from '@/components/dashboard/EngagementChart';
import EventsTable from '@/components/dashboard/EventsTable';
import FilterBar from '@/components/dashboard/FilterBar';
import SummaryCards from '@/components/dashboard/SummaryCards';
import { formatCompact, formatNumber, humanise } from '@/lib/format';
import { selectFilters, selectQueryString, setPath } from '@/store/slices/filtersSlice';

const SERIES_1 = '#2a78d6';

/** Horizontal bar row used by both breakdown panels. One hue throughout: the
 *  category is already named in the label, so colour would encode nothing.
 *
 *  When `onSelect` is passed the whole row becomes a button — that's how the
 *  Top pages panel doubles as page-level navigation. */
function BarRow({ label, value, max, secondary, onSelect, active }) {
  const width = max > 0 ? Math.max(2, (value / max) * 100) : 0;

  const body = (
    <>
      <div className="flex items-baseline justify-between gap-3">
        <span
          className={`truncate text-sm ${
            active
              ? 'font-semibold text-[var(--series-1)]'
              : 'text-[var(--text-primary)]'
          }`}
          title={label}
        >
          {label}
        </span>
        <span className="tabular shrink-0 text-sm font-medium text-[var(--text-primary)]">
          {formatNumber(value)}
        </span>
      </div>
      <div className="mt-1.5 flex items-center gap-2">
        {/* 4px rounded data-end, anchored flush to the baseline at left. */}
        <div className="h-1.5 flex-1 overflow-hidden rounded-l-[1px] bg-[var(--surface-2)]">
          <div
            className="h-full rounded-r-[4px] transition-[width] duration-300"
            style={{
              width: `${width}%`,
              backgroundColor: SERIES_1,
              opacity: active ? 1 : 0.85,
            }}
          />
        </div>
        {secondary && (
          <span className="tabular w-16 shrink-0 text-right text-xs text-[var(--text-muted)]">
            {secondary}
          </span>
        )}
      </div>
    </>
  );

  if (!onSelect) return <li>{body}</li>;

  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={active}
        title={active ? `Clear filter on ${label}` : `View analytics for ${label}`}
        className={`w-full rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-[var(--surface-2)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--series-1)]/40 ${
          active ? 'bg-[var(--series-1)]/8' : ''
        }`}
      >
        {body}
      </button>
    </li>
  );
}

function BreakdownPanel({ title, description, items, loading, emptyMessage }) {
  const max = items.reduce((best, item) => Math.max(best, item.value), 0);

  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-5 shadow-[0_1px_2px_rgba(11,11,11,0.04)]">
      <header className="mb-4">
        <h2 className="text-base font-semibold tracking-tight text-[var(--text-primary)]">
          {title}
        </h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">{description}</p>
      </header>

      {loading ? (
        <ul className="space-y-4">
          {[0, 1, 2, 3, 4].map((i) => (
            <li key={i} className="space-y-2">
              <div className="h-3.5 w-40 animate-pulse rounded bg-[var(--surface-2)]" />
              <div className="h-1.5 w-full animate-pulse rounded bg-[var(--surface-2)]" />
            </li>
          ))}
        </ul>
      ) : items.length === 0 ? (
        <p className="py-8 text-center text-sm text-[var(--text-secondary)]">{emptyMessage}</p>
      ) : (
        <ul className="space-y-3.5">
          {items.map((item) => (
            <BarRow key={item.label} {...item} max={max} />
          ))}
        </ul>
      )}
    </section>
  );
}

function SetupError({ message }) {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-6">
      <h2 className="text-base font-semibold text-[var(--critical)]">
        Couldn&apos;t load the dashboard
      </h2>
      <p className="mt-2 text-sm text-[var(--text-primary)]">{message}</p>
      <div className="mt-4 rounded-lg bg-[var(--surface-2)] p-4">
        <p className="text-xs font-medium text-[var(--text-secondary)]">
          First-time setup:
        </p>
        <pre className="mt-2 overflow-x-auto text-xs leading-relaxed text-[var(--text-primary)]">
{`cp .env.example .env.local   # add your DATABASE_URL
npm run generate:data
npm run db:migrate
npm run db:seed`}
        </pre>
      </div>
    </div>
  );
}

export default function DashboardPage() {
  const dispatch = useDispatch();
  const queryString = useSelector(selectQueryString);
  const filters = useSelector(selectFilters);

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);

    (async () => {
      try {
        const response = await fetch(`/api/events?${queryString}`, {
          signal: controller.signal,
        });
        const payload = await response.json();

        if (!response.ok) {
          throw new Error(payload.detail || payload.error || 'Request failed');
        }

        setData(payload);
        setError(null);
      } catch (err) {
        if (err.name === 'AbortError') return;
        console.error('[dashboard]', err);
        setError(err.message);
      } finally {
        // An aborted request has been superseded — leaving `loading` true lets
        // the replacement request own the spinner without a flicker.
        if (!controller.signal.aborted) setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [queryString]);

  const daily = data?.daily ?? [];
  const dateRangeLabel =
    daily.length > 0 ? `${daily[0].date} → ${daily[daily.length - 1].date}` : '—';

  const topPageItems = (data?.topPages ?? []).map((row) => ({
    label: row.page,
    value: row.views,
    secondary: `${formatCompact(row.uniqueUsers)} users`,
    active: filters.path === row.page,
    onSelect: () => dispatch(setPath(row.page)),
  }));

  const sourceItems = (data?.sourceBreakdown ?? []).map((row) => ({
    label: humanise(row.source),
    value: row.pageViews,
    secondary: `${formatNumber(row.formSubmits)} subs`,
  }));

  return (
    <div className="min-h-screen">
      {/* ---------------------------------------------------------------- */}
      {/* Header                                                            */}
      {/* ---------------------------------------------------------------- */}
      <header className="border-b border-[var(--border)] bg-[var(--surface-1)]">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <span
              className="flex h-9 w-9 items-center justify-center rounded-lg"
              style={{ backgroundColor: SERIES_1 }}
              aria-hidden="true"
            >
              <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="#fff" strokeWidth="2">
                <path d="M2 13.5l4-5 3.5 3L14 5l4 3.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <div>
              <h1 className="text-lg font-semibold leading-tight tracking-tight text-[var(--text-primary)]">
                PulseBoard
              </h1>
              <p className="text-xs text-[var(--text-muted)]">
                Analytics for a fictional ed-tech platform
              </p>
            </div>
          </div>

          <div className="tabular text-right text-xs text-[var(--text-secondary)]">
            <p className="font-medium text-[var(--text-primary)]">{dateRangeLabel}</p>
            <p className="text-[var(--text-muted)]">
              {loading ? 'Loading…' : `${daily.length} days`}
            </p>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1400px] space-y-5 px-4 py-6 sm:px-6 lg:px-8">
        {error ? (
          <SetupError message={error} />
        ) : (
          <>
            <FilterBar
              facets={data?.facets}
              dateBounds={data?.meta?.dateBounds}
              loading={loading}
            />

            {/* Drill-down banner. Everything below scopes to one page, so say
                so unmistakably — otherwise the KPIs look like they've silently
                collapsed. */}
            {filters.path && (
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[var(--series-1)]/30 bg-[var(--series-1)]/8 px-4 py-3">
                <span className="text-xs font-medium uppercase tracking-wide text-[var(--series-1)]">
                  Viewing page
                </span>
                <code className="rounded bg-[var(--surface-1)] px-2 py-0.5 text-sm font-semibold text-[var(--text-primary)]">
                  {filters.path}
                </code>
                <span className="text-xs text-[var(--text-secondary)]">
                  Metrics, chart, sources and event log below are scoped to this
                  page.
                </span>
                <button
                  type="button"
                  onClick={() => dispatch(setPath(''))}
                  className="ml-auto rounded-lg border border-[var(--border)] bg-[var(--surface-1)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                >
                  Back to all pages
                </button>
              </div>
            )}

            <SummaryCards overview={data?.overview} daily={daily} loading={loading} />

            {/* Chart takes two thirds; the insight card sits beside it and
                matches its height on desktop. */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
              <div className="lg:col-span-2">
                <EngagementChart daily={daily} loading={loading} />
              </div>
              <div className="lg:col-span-1">
                <AiInsightCard
                  daily={daily}
                  filters={filters}
                  dataLoading={loading}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <BreakdownPanel
                title="Top pages"
                description="Most-viewed pages in the current range"
                items={topPageItems}
                loading={loading}
                emptyMessage="No page views match the current filters."
              />
              <BreakdownPanel
                title="Traffic sources"
                description="Page views by acquisition channel"
                items={sourceItems}
                loading={loading}
                emptyMessage="No traffic matches the current filters."
              />
            </div>

            <EventsTable events={data?.events} loading={loading} />
          </>
        )}
      </main>

      <footer className="mt-4 border-t border-[var(--border)] bg-[var(--surface-1)]">
        <div className="mx-auto max-w-[1400px] px-4 py-5 text-xs text-[var(--text-muted)] sm:px-6 lg:px-8">
          <p>
            PulseBoard — Next.js + PostgreSQL (raw SQL via <code>pg</code>) + Redux
            Toolkit + Recharts, with insights from the Claude API.
          </p>
          <p className="mt-1">
            Synthetic dataset generated with Faker.js
            {data?.meta?.dailySource && (
              <>
                {' · '}daily series served from{' '}
                <code>{data.meta.dailySource}</code>
              </>
            )}
          </p>
        </div>
      </footer>
    </div>
  );
}
