'use client';

/**
 * Paginated raw event log.
 *
 * Pagination is server-side: LIMIT/OFFSET run in Postgres (lib/queries.js →
 * getEventsPage) and the page number lives in Redux, so the table respects
 * whatever filters are active without ever loading the full ~25k rows.
 *
 * The table scrolls horizontally inside its own container on narrow screens;
 * the page body never scrolls sideways.
 */

import { useDispatch, useSelector } from 'react-redux';

import {
  selectFilters,
  setEventType,
  setPage,
  setPageSize,
} from '@/store/slices/filtersSlice';
import {
  formatDuration,
  formatNumber,
  formatTimestamp,
  humanise,
  shortId,
} from '@/lib/format';

/** Dot colours are drawn from the validated categorical slots plus neutral ink —
 *  identity is still carried by the adjacent text label, never by colour alone. */
const EVENT_DOT = {
  page_view: '#2a78d6',
  click: '#eb6834',
  video_play: '#898781',
  form_submit: '#006300',
};

const PAGE_SIZES = [10, 25, 50, 100];

/** Event-type pills live here rather than in FilterBar: this filter scopes the
 *  log and nothing else, so putting it beside the KPIs made it look broken —
 *  you clicked it and the numbers next to it correctly refused to move. */
const EVENT_TYPES = ['page_view', 'click', 'video_play', 'form_submit'];

const cellClass = 'whitespace-nowrap px-4 py-2.5 text-sm';

function TableSkeleton({ rows = 8 }) {
  return (
    <tbody>
      {Array.from({ length: rows }, (_, i) => (
        <tr key={i} className="border-t border-[var(--border)]">
          {Array.from({ length: 7 }, (__, j) => (
            <td key={j} className={cellClass}>
              <div className="h-3.5 w-full animate-pulse rounded bg-[var(--surface-2)]" />
            </td>
          ))}
        </tr>
      ))}
    </tbody>
  );
}

function EventTypeBadge({ type }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-xs font-medium text-[var(--text-primary)]">
      <span
        className="h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: EVENT_DOT[type] ?? '#898781' }}
        aria-hidden="true"
      />
      {humanise(type)}
    </span>
  );
}

export default function EventsTable({ events, loading }) {
  const dispatch = useDispatch();
  const { page, pageSize } = useSelector(selectFilters);

  const { eventType } = useSelector(selectFilters);

  const rows = events?.rows ?? [];
  const total = events?.total ?? 0;
  const totalPages = events?.totalPages ?? 1;

  const firstRow = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const lastRow = Math.min(page * pageSize, total);

  const canPrev = page > 1 && !loading;
  const canNext = page < totalPages && !loading;

  const navButton =
    'rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-medium transition-colors ' +
    'enabled:hover:bg-[var(--surface-2)] enabled:hover:text-[var(--text-primary)] ' +
    'disabled:cursor-not-allowed disabled:opacity-40 text-[var(--text-secondary)]';

  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(11,11,11,0.04)]">
      <header className="flex flex-wrap items-center justify-between gap-3 p-5 pb-4">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-[var(--text-primary)]">
            Event log
          </h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            {loading
              ? 'Loading events…'
              : total === 0
                ? 'No events match the current filters.'
                : `Showing ${formatNumber(firstRow)}–${formatNumber(lastRow)} of ${formatNumber(total)} events`}
          </p>
        </div>

        <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
          Rows
          <select
            className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--series-1)] focus:ring-2 focus:ring-[var(--series-1)]/20"
            value={pageSize}
            onChange={(event) => dispatch(setPageSize(Number(event.target.value)))}
          >
            {PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
      </header>

      {/* Event-type filter — sits inside this card so its effect (the table
          directly below) is visible the moment you click. */}
      <div
        className="flex flex-wrap items-center gap-1.5 px-5 pb-4"
        role="group"
        aria-label="Filter event log by type"
      >
        <button
          type="button"
          onClick={() => dispatch(setEventType(''))}
          aria-pressed={eventType === ''}
          className={`rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
            eventType === ''
              ? 'border-[var(--series-1)] bg-[var(--series-1)]/10 text-[var(--series-1)]'
              : 'border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-2)]'
          }`}
        >
          All events
        </button>

        {EVENT_TYPES.map((type) => {
          const active = eventType === type;
          return (
            <button
              key={type}
              type="button"
              onClick={() => dispatch(setEventType(active ? '' : type))}
              aria-pressed={active}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                active
                  ? 'border-[var(--series-1)] bg-[var(--series-1)]/10 text-[var(--series-1)]'
                  : 'border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-2)]'
              }`}
            >
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: EVENT_DOT[type] }}
                aria-hidden="true"
              />
              {humanise(type)}
            </button>
          );
        })}

        {eventType && (
          <span className="ml-1 text-xs text-[var(--text-muted)]">
            Showing {humanise(eventType).toLowerCase()} events only — the metrics
            above still cover all traffic.
          </span>
        )}
      </div>

      {/* Wide content scrolls inside its own container, not the page body. */}
      <div className="overflow-x-auto border-t border-[var(--border)]">
        <table className="w-full min-w-[820px] border-collapse text-left">
          <thead>
            <tr className="bg-[var(--surface-2)]">
              {['Time', 'Event', 'Page', 'Device', 'City', 'Source', 'Duration', 'User'].map(
                (heading) => (
                  <th
                    key={heading}
                    scope="col"
                    className="whitespace-nowrap px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]"
                  >
                    {heading}
                  </th>
                ),
              )}
            </tr>
          </thead>

          {loading ? (
            <TableSkeleton rows={Math.min(pageSize, 8)} />
          ) : rows.length === 0 ? (
            <tbody>
              <tr className="border-t border-[var(--border)]">
                <td colSpan={8} className="px-4 py-12 text-center text-sm text-[var(--text-secondary)]">
                  Nothing to show. Try widening the date range or clearing a filter.
                </td>
              </tr>
            </tbody>
          ) : (
            <tbody>
              {rows.map((event) => (
                <tr
                  key={event.eventId}
                  className="border-t border-[var(--border)] transition-colors hover:bg-[var(--surface-2)]/60"
                >
                  <td className={`${cellClass} tabular text-[var(--text-secondary)]`}>
                    {formatTimestamp(event.timestamp)}
                  </td>
                  <td className={cellClass}>
                    <EventTypeBadge type={event.eventType} />
                  </td>
                  <td className={`${cellClass} font-medium text-[var(--text-primary)]`}>
                    {event.page}
                  </td>
                  <td className={`${cellClass} text-[var(--text-secondary)]`}>
                    {humanise(event.device)}
                  </td>
                  <td className={`${cellClass} text-[var(--text-secondary)]`}>{event.city}</td>
                  <td className={`${cellClass} text-[var(--text-secondary)]`}>
                    {humanise(event.source)}
                  </td>
                  <td className={`${cellClass} tabular text-[var(--text-secondary)]`}>
                    {formatDuration(event.durationSeconds)}
                  </td>
                  <td className={`${cellClass} tabular text-[var(--text-muted)]`}>
                    {shortId(event.userId)}
                  </td>
                </tr>
              ))}
            </tbody>
          )}
        </table>
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] p-4">
        <p className="tabular text-xs text-[var(--text-muted)]">
          Page {formatNumber(page)} of {formatNumber(totalPages)}
        </p>

        <div className="flex items-center gap-2">
          <button
            type="button"
            className={navButton}
            onClick={() => dispatch(setPage(1))}
            disabled={!canPrev}
          >
            First
          </button>
          <button
            type="button"
            className={navButton}
            onClick={() => dispatch(setPage(page - 1))}
            disabled={!canPrev}
          >
            Previous
          </button>
          <button
            type="button"
            className={navButton}
            onClick={() => dispatch(setPage(page + 1))}
            disabled={!canNext}
          >
            Next
          </button>
          <button
            type="button"
            className={navButton}
            onClick={() => dispatch(setPage(totalPages))}
            disabled={!canNext}
          >
            Last
          </button>
        </div>
      </footer>
    </section>
  );
}
