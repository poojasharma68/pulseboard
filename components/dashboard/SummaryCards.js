'use client';

/**
 * The four headline metrics.
 *
 * Every value here is computed by Postgres (see lib/queries.js →
 * getOverviewStats); this component only formats and lays them out.
 *
 * Per the stat-tile spec: the value carries no series colour — it stays in
 * primary ink, and the tinted icon square provides the visual anchor. Values
 * use proportional figures at display size; the supporting line is muted.
 */

import {
  formatCompact,
  formatNumber,
  formatPercent,
} from '@/lib/format';

/* Icons kept inline — five small glyphs don't justify an icon dependency. */

function EyeIcon(props) {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" {...props}>
      <path d="M1.5 10S4.6 4.5 10 4.5 18.5 10 18.5 10 15.4 15.5 10 15.5 1.5 10 1.5 10Z" strokeLinejoin="round" />
      <circle cx="10" cy="10" r="2.5" />
    </svg>
  );
}

function InboxIcon(props) {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" {...props}>
      <path d="M2.5 11.5V5.5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v6" strokeLinecap="round" />
      <path d="M2.5 11.5h4l1.2 2h4.6l1.2-2h4v3a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-3Z" strokeLinejoin="round" />
    </svg>
  );
}

function PulseIcon(props) {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" {...props}>
      <path d="M1.5 10h3.2l2-5 3 10 2.3-5h6.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function UsersIcon(props) {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" {...props}>
      <circle cx="7.5" cy="7" r="2.8" />
      <path d="M2 16.5c0-2.5 2.5-4.2 5.5-4.2s5.5 1.7 5.5 4.2" strokeLinecap="round" />
      <path d="M13.5 4.6a2.8 2.8 0 0 1 0 5.3M14.5 12.6c2.1.4 3.5 1.9 3.5 3.9" strokeLinecap="round" />
    </svg>
  );
}

function SkeletonCard() {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 space-y-3">
          <div className="h-3 w-24 animate-pulse rounded bg-[var(--surface-2)]" />
          <div className="h-8 w-28 animate-pulse rounded bg-[var(--surface-2)]" />
          <div className="h-3 w-32 animate-pulse rounded bg-[var(--surface-2)]" />
        </div>
        <div className="h-9 w-9 animate-pulse rounded-lg bg-[var(--surface-2)]" />
      </div>
    </div>
  );
}

function StatCard({ label, value, support, icon: Icon, tint }) {
  return (
    <div className="group rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-5 shadow-[0_1px_2px_rgba(11,11,11,0.04)] transition-shadow hover:shadow-[0_2px_8px_rgba(11,11,11,0.07)]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">
            {label}
          </p>
          <p className="mt-2 text-3xl font-semibold leading-none tracking-tight text-[var(--text-primary)]">
            {value}
          </p>
          <p className="mt-2 truncate text-xs text-[var(--text-secondary)]">{support}</p>
        </div>

        <span
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
          style={{ backgroundColor: tint.bg, color: tint.fg }}
          aria-hidden="true"
        >
          <Icon className="h-[18px] w-[18px]" />
        </span>
      </div>
    </div>
  );
}

export default function SummaryCards({ overview, daily = [], loading }) {
  if (loading || !overview) {
    return (
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <SkeletonCard key={i} />
        ))}
      </div>
    );
  }

  const days = daily.length;
  const perDay = days > 0 ? Math.round(overview.totalPageViews / days) : 0;
  const conversion =
    overview.totalPageViews > 0
      ? (overview.totalFormSubmits / overview.totalPageViews) * 100
      : 0;

  const cards = [
    {
      label: 'Page Views',
      value: formatNumber(overview.totalPageViews),
      support: days ? `${formatNumber(perDay)} per day across ${days} days` : 'No data in range',
      icon: EyeIcon,
      tint: { bg: 'rgba(42,120,214,0.10)', fg: 'var(--series-1)' },
    },
    {
      label: 'Form Submits',
      value: formatNumber(overview.totalFormSubmits),
      support: `${formatPercent(conversion, 2)} of page views converted`,
      icon: InboxIcon,
      tint: { bg: 'rgba(235,104,52,0.10)', fg: 'var(--series-2)' },
    },
    {
      label: 'Engagement Rate',
      value: formatPercent(overview.avgEngagementRate),
      support: `${formatCompact(overview.totalClicks + overview.totalVideoPlays + overview.totalFormSubmits)} interactions of ${formatCompact(overview.totalEvents)} events`,
      icon: PulseIcon,
      tint: { bg: 'rgba(0,99,0,0.10)', fg: 'var(--good)' },
    },
    {
      label: 'Unique Users',
      value: formatNumber(overview.totalUniqueUsers),
      support: `${formatCompact(overview.totalEvents)} total events tracked`,
      icon: UsersIcon,
      tint: { bg: 'rgba(11,11,11,0.06)', fg: 'var(--text-secondary)' },
    },
  ];

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map((card) => (
        <StatCard key={card.label} {...card} />
      ))}
    </div>
  );
}
