'use client';

/**
 * Dashboard filter controls.
 *
 * Reads and writes the Redux `filters` slice only — it never fetches. The page
 * subscribes to that slice and refetches when it changes, so every control here
 * stays a one-line dispatch.
 *
 * Layout follows the filter-composition rule: one row above the charts on
 * desktop, wrapping to a stacked grid on small screens.
 */

import { useDispatch, useSelector } from 'react-redux';

import {
  resetFilters,
  selectFilters,
  selectHasActiveFilters,
  setCity,
  setDateRange,
  setDevice,
  setPreset,
  setSource,
} from '@/store/slices/filtersSlice';
import { humanise } from '@/lib/format';

const PRESETS = [
  { id: 'all', label: 'All 90 days' },
  { id: '30d', label: 'Last 30' },
  { id: '7d', label: 'Last 7' },
];

const fieldClass =
  'w-full rounded-lg border border-[var(--border)] bg-[var(--surface-1)] px-3 py-2 text-sm ' +
  'text-[var(--text-primary)] shadow-[0_1px_1px_rgba(11,11,11,0.03)] outline-none ' +
  'transition-colors focus:border-[var(--series-1)] focus:ring-2 focus:ring-[var(--series-1)]/20 ' +
  'disabled:cursor-not-allowed disabled:opacity-50';

const labelClass =
  'mb-1.5 block text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]';

function SelectField({ label, value, onChange, options, allLabel, disabled }) {
  return (
    <div className="min-w-0">
      <label className={labelClass}>
        {label}
        <select
          className={`${fieldClass} mt-1.5`}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
        >
          <option value="">{allLabel}</option>
          {options.map((option) => (
            <option key={option} value={option}>
              {humanise(option)}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

export default function FilterBar({ facets, dateBounds, loading }) {
  const dispatch = useDispatch();
  const filters = useSelector(selectFilters);
  const hasActiveFilters = useSelector(selectHasActiveFilters);

  const cities = facets?.city ?? [];
  const devices = facets?.device ?? [];
  const sources = facets?.source ?? [];

  // Presets are anchored to the dataset's last day, not today's date — the
  // synthetic window is fixed, so "last 7 days" from the real clock could be
  // entirely outside it.
  const latest = dateBounds?.maxDate ?? '';

  const applyPreset = (preset) => dispatch(setPreset({ preset, latest }));

  const changeDate = (key, value) =>
    dispatch(
      setDateRange({
        from: key === 'from' ? value : filters.from,
        to: key === 'to' ? value : filters.to,
      }),
    );

  return (
    <section
      className="rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-4 shadow-[0_1px_2px_rgba(11,11,11,0.04)] sm:p-5"
      aria-label="Dashboard filters"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">Filters</h2>
          {loading && (
            <span className="text-xs text-[var(--text-muted)]" role="status">
              updating…
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Quick ranges */}
          <div
            className="inline-flex rounded-lg border border-[var(--border)] p-0.5"
            role="group"
            aria-label="Quick date range"
          >
            {PRESETS.map((preset) => {
              const active = filters.preset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(preset.id)}
                  aria-pressed={active}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    active
                      ? 'bg-[var(--series-1)] text-white'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--surface-2)]'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => dispatch(resetFilters())}
              className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]"
            >
              Clear all
            </button>
          )}
        </div>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {/* Custom date range */}
        <div className="min-w-0">
          <span className={labelClass}>From</span>
          <input
            type="date"
            className={fieldClass}
            value={filters.from}
            min={dateBounds?.minDate || undefined}
            max={filters.to || dateBounds?.maxDate || undefined}
            onChange={(event) => changeDate('from', event.target.value)}
            aria-label="Start date"
          />
        </div>

        <div className="min-w-0">
          <span className={labelClass}>To</span>
          <input
            type="date"
            className={fieldClass}
            value={filters.to}
            min={filters.from || dateBounds?.minDate || undefined}
            max={dateBounds?.maxDate || undefined}
            onChange={(event) => changeDate('to', event.target.value)}
            aria-label="End date"
          />
        </div>

        <SelectField
          label="Device"
          allLabel="All devices"
          value={filters.device}
          options={devices}
          onChange={(value) => dispatch(setDevice(value))}
          disabled={devices.length === 0}
        />

        <SelectField
          label="City"
          allLabel="All cities"
          value={filters.city}
          options={cities}
          onChange={(value) => dispatch(setCity(value))}
          disabled={cities.length === 0}
        />

        <SelectField
          label="Source"
          allLabel="All sources"
          value={filters.source}
          options={sources}
          onChange={(value) => dispatch(setSource(value))}
          disabled={sources.length === 0}
        />
      </div>

      {/* NOTE: the event-type control deliberately does NOT live here.
          It only scopes the raw event log, so it sits in the Event log card's
          own header instead — a control belongs next to the thing it changes.
          Placed up here it looked broken: you click it, the cards and chart
          beside it don't move, and the effect is off-screen below. */}
    </section>
  );
}
