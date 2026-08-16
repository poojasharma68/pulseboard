'use client';

/**
 * AI-written read on the current view.
 *
 * Posts the visible daily rows to /api/insight, which asks whichever LLM
 * provider is configured for 2-3 sentences on the most notable trend or anomaly.
 *
 * Cost behaviour: the insight is generated automatically on first load, but a
 * filter change does NOT silently fire another model call — it marks the card
 * stale and offers a Regenerate button. Auto-calling on every dropdown change
 * would be a lot of tokens for a dashboard people poke at.
 *
 * Failure behaviour: /api/insight always answers 200 with usable text (it falls
 * back to a computed summary), so the only case handled here is the network
 * request itself failing.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

function SparkIcon(props) {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" {...props}>
      <path
        d="M10 2.5l1.7 4.3 4.3 1.7-4.3 1.7L10 14.5l-1.7-4.3L4 8.5l4.3-1.7L10 2.5Z"
        strokeLinejoin="round"
      />
      <path d="M15.5 13.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8Z" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Cheap fingerprint of "what is currently on screen". Changing filters or the
 * date range changes this; paging through the events table does not, so the
 * insight isn't invalidated by pagination.
 */
function buildSignature(daily, filters) {
  if (!daily?.length) return 'empty';
  const first = daily[0];
  const last = daily[daily.length - 1];
  const totalViews = daily.reduce((sum, row) => sum + row.pageViews, 0);
  return [
    filters.device,
    filters.city,
    filters.source,
    filters.eventType,
    daily.length,
    first.date,
    last.date,
    totalViews,
  ].join('|');
}

function LoadingBody() {
  return (
    <div className="space-y-2.5" role="status" aria-label="Generating insight">
      <div className="h-3.5 w-full animate-pulse rounded bg-[var(--surface-2)]" />
      <div className="h-3.5 w-[92%] animate-pulse rounded bg-[var(--surface-2)]" />
      <div className="h-3.5 w-[68%] animate-pulse rounded bg-[var(--surface-2)]" />
    </div>
  );
}

export default function AiInsightCard({ daily = [], filters = {}, dataLoading }) {
  const [insight, setInsight] = useState(null);
  const [meta, setMeta] = useState(null);
  const [state, setState] = useState('idle'); // idle | loading | ready | error
  const [stale, setStale] = useState(false);

  /** Signature the currently-displayed insight was generated from. */
  const generatedFor = useRef(null);
  const abortRef = useRef(null);

  const signature = buildSignature(daily, filters);

  const generate = useCallback(async () => {
    if (!daily.length) return;

    // Supersede any call still in flight so a fast double-click can't race.
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setState('loading');
    setStale(false);

    try {
      const response = await fetch('/api/insight', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ daily, filters }),
        signal: controller.signal,
      });

      if (!response.ok) throw new Error(`Request failed (${response.status})`);

      const payload = await response.json();
      setInsight(payload.insight);
      setMeta({
        source: payload.source,
        provider: payload.provider,
        note: payload.note,
        model: payload.model,
      });
      setState('ready');
      generatedFor.current = signature;
    } catch (error) {
      if (error.name === 'AbortError') return;
      console.error('[AiInsightCard]', error);
      setState('error');
    }
  }, [daily, filters, signature]);

  // Generate once as soon as real data lands.
  useEffect(() => {
    if (dataLoading || !daily.length) return;
    if (generatedFor.current === null) generate();
    // `generate` intentionally omitted: it changes identity on every data
    // change, and re-running here would defeat the generate-once behaviour.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataLoading, daily.length]);

  // Mark stale when the underlying view moves away from what was summarised.
  useEffect(() => {
    if (generatedFor.current && generatedFor.current !== signature) {
      setStale(true);
    }
  }, [signature]);

  // Cancel any in-flight request on unmount.
  useEffect(() => () => abortRef.current?.abort(), []);

  const isFallback = meta?.source === 'fallback';
  const busy = state === 'loading';

  return (
    <section className="flex h-full flex-col rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-5 shadow-[0_1px_2px_rgba(11,11,11,0.04)]">
      <header className="mb-4 flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
            style={{ backgroundColor: 'rgba(42,120,214,0.10)', color: 'var(--series-1)' }}
            aria-hidden="true"
          >
            <SparkIcon className="h-[17px] w-[17px]" />
          </span>
          <div>
            <h2 className="text-base font-semibold tracking-tight text-[var(--text-primary)]">
              AI Insight
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              {isFallback
                ? 'Computed summary'
                : meta?.provider
                  ? `Written by ${meta.provider}`
                  : 'AI-written'}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={generate}
          disabled={busy || dataLoading || daily.length === 0}
          className="shrink-0 rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors enabled:hover:bg-[var(--surface-2)] enabled:hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          {busy ? 'Generating…' : 'Regenerate'}
        </button>
      </header>

      <div className="flex-1">
        {dataLoading || (busy && !insight) ? (
          <LoadingBody />
        ) : state === 'error' ? (
          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3">
            <p className="text-sm text-[var(--text-primary)]">
              Couldn&apos;t reach the insight service.
            </p>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              The rest of the dashboard is unaffected — the numbers above are live.
            </p>
            <button
              type="button"
              onClick={generate}
              className="mt-2 text-xs font-medium text-[var(--series-1)] hover:underline"
            >
              Try again
            </button>
          </div>
        ) : insight ? (
          <div className={busy ? 'opacity-50 transition-opacity' : 'transition-opacity'}>
            <p className="text-sm leading-relaxed text-[var(--text-primary)]">{insight}</p>
            {meta?.note && (
              <p className="mt-3 rounded-lg bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text-secondary)]">
                {meta.note}
              </p>
            )}
          </div>
        ) : (
          <p className="text-sm text-[var(--text-secondary)]">
            {daily.length === 0
              ? 'No data in range to summarise.'
              : 'Generate a written read on the current view.'}
          </p>
        )}
      </div>

      {stale && insight && !busy && (
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2">
          <p className="flex-1 text-xs text-[var(--text-secondary)]">
            Filters changed since this was written.
          </p>
          <button
            type="button"
            onClick={generate}
            className="text-xs font-medium text-[var(--series-1)] hover:underline"
          >
            Update insight
          </button>
        </div>
      )}

      <p className="mt-4 border-t border-[var(--border)] pt-3 text-xs text-[var(--text-muted)]">
        Generated from synthetic data. Treat it as a demo of the feature, not as
        business intelligence.
      </p>
    </section>
  );
}
