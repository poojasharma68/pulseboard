'use client';

/**
 * Page views and engagement rate over time.
 *
 * DESIGN NOTE — why two stacked charts instead of one dual-axis chart:
 * page views run 70-250 (a count) and engagement rate runs 44-54 (a percentage).
 * Plotting both against two y-scales in one frame lets the axis ranges be chosen
 * to manufacture any apparent correlation, which is the single most common
 * charting mistake. Instead these are small multiples: two panels, one measure
 * each, sharing an aligned x-axis so the reader can still compare shapes
 * date-for-date — honestly.
 *
 * Colours are the validated categorical slots 1 and 2 (see app/globals.css).
 * Each panel has one series, so neither needs a legend — the panel title names
 * the measure.
 */

import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { formatDayLabel, formatNumber, formatPercent } from '@/lib/format';

const SERIES_1 = '#2a78d6'; // page views
const SERIES_2 = '#eb6834'; // engagement rate
const GRID = '#e1e0d9';
const AXIS_TEXT = '#898781';

/** Identical on both panels so the two x-axes line up pixel-for-pixel. */
const CHART_MARGIN = { top: 8, right: 12, bottom: 0, left: 0 };
const Y_AXIS_WIDTH = 48;

const axisTickStyle = { fill: AXIS_TEXT, fontSize: 11 };

function ChartTooltip({ active, payload, label, unit }) {
  if (!active || !payload?.length) return null;

  const value = payload[0].value;
  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] px-3 py-2 shadow-lg">
      <p className="text-xs font-medium text-[var(--text-secondary)]">
        {formatDayLabel(label)}
      </p>
      <p className="tabular mt-0.5 text-sm font-semibold text-[var(--text-primary)]">
        {unit === '%' ? formatPercent(value) : formatNumber(value)}
      </p>
    </div>
  );
}

function EmptyState({ message }) {
  return (
    <div className="flex h-[184px] items-center justify-center rounded-lg border border-dashed border-[var(--axis)] bg-[var(--surface-2)]">
      <p className="px-6 text-center text-sm text-[var(--text-secondary)]">{message}</p>
    </div>
  );
}

function PanelHeading({ title, description, swatch }) {
  return (
    <div className="mb-2 flex items-baseline gap-2">
      <span
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ backgroundColor: swatch }}
        aria-hidden="true"
      />
      <h3 className="text-sm font-semibold text-[var(--text-primary)]">{title}</h3>
      <p className="truncate text-xs text-[var(--text-muted)]">{description}</p>
    </div>
  );
}

export default function EngagementChart({ daily = [], loading }) {
  if (loading) {
    return (
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-5">
        <div className="h-4 w-48 animate-pulse rounded bg-[var(--surface-2)]" />
        <div className="mt-6 h-[184px] animate-pulse rounded-lg bg-[var(--surface-2)]" />
        <div className="mt-6 h-[184px] animate-pulse rounded-lg bg-[var(--surface-2)]" />
      </section>
    );
  }

  const hasData = daily.length > 0;

  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-5 shadow-[0_1px_2px_rgba(11,11,11,0.04)]">
      <header className="mb-5">
        <h2 className="text-base font-semibold tracking-tight text-[var(--text-primary)]">
          Traffic &amp; engagement over time
        </h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Two measures on separate scales — compare the shapes, not the heights.
        </p>
      </header>

      {/* Panel 1 — page views (area) */}
      <div>
        <PanelHeading
          title="Page views"
          description="daily total"
          swatch={SERIES_1}
        />
        {hasData ? (
          <div className="h-[184px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={daily} margin={CHART_MARGIN}>
                <defs>
                  <linearGradient id="pulseboard-pageviews" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={SERIES_1} stopOpacity={0.22} />
                    <stop offset="100%" stopColor={SERIES_1} stopOpacity={0.02} />
                  </linearGradient>
                </defs>

                {/* Horizontal rules only — vertical gridlines add noise without
                    helping read a dense 90-point time series. */}
                <CartesianGrid stroke={GRID} strokeDasharray="0" vertical={false} />
                <XAxis
                  dataKey="date"
                  hide
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis
                  width={Y_AXIS_WIDTH}
                  tick={axisTickStyle}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={formatNumber}
                  allowDecimals={false}
                />
                <Tooltip
                  content={<ChartTooltip unit="count" />}
                  cursor={{ stroke: AXIS_TEXT, strokeWidth: 1, strokeDasharray: '3 3' }}
                />
                <Area
                  type="monotone"
                  dataKey="pageViews"
                  name="Page views"
                  stroke={SERIES_1}
                  strokeWidth={2}
                  fill="url(#pulseboard-pageviews)"
                  dot={false}
                  activeDot={{ r: 4, strokeWidth: 2, stroke: '#fcfcfb' }}
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <EmptyState message="No page views match the current filters." />
        )}
      </div>

      {/* Panel 2 — engagement rate (line), x-axis labels shown once, here */}
      <div className="mt-6">
        <PanelHeading
          title="Engagement rate"
          description="interactions as a share of all events"
          swatch={SERIES_2}
        />
        {hasData ? (
          <div className="h-[184px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={daily} margin={CHART_MARGIN}>
                <CartesianGrid stroke={GRID} strokeDasharray="0" vertical={false} />
                <XAxis
                  dataKey="date"
                  tick={axisTickStyle}
                  tickLine={false}
                  axisLine={{ stroke: GRID }}
                  tickFormatter={formatDayLabel}
                  minTickGap={28}
                  interval="preserveStartEnd"
                />
                <YAxis
                  width={Y_AXIS_WIDTH}
                  tick={axisTickStyle}
                  tickLine={false}
                  axisLine={false}
                  // A percentage that never approaches 0 or 100 — let the domain
                  // breathe around the actual range instead of padding to zero,
                  // which would flatten the series into a straight line.
                  domain={['dataMin - 3', 'dataMax + 3']}
                  tickFormatter={(value) => `${Math.round(value)}%`}
                />
                <Tooltip
                  content={<ChartTooltip unit="%" />}
                  cursor={{ stroke: AXIS_TEXT, strokeWidth: 1, strokeDasharray: '3 3' }}
                />
                <Line
                  type="monotone"
                  dataKey="engagementRate"
                  name="Engagement rate"
                  stroke={SERIES_2}
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 4, strokeWidth: 2, stroke: '#fcfcfb' }}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <EmptyState message="No engagement data matches the current filters." />
        )}
      </div>

      <p className="mt-4 border-t border-[var(--border)] pt-3 text-xs text-[var(--text-muted)]">
        Engagement rate is PulseBoard&apos;s own metric: clicks, video plays and form
        submits as a share of all tracked events. It is not the GA4 metric of the
        same name.
      </p>
    </section>
  );
}
