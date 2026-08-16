/**
 * PulseBoard — dashboard filter state.
 *
 * Single source of truth for everything that narrows the dataset. The page
 * serialises this slice into the /api/events query string, so any change here
 * triggers exactly one refetch.
 *
 * Empty string means "no filter" for every dimension — it maps cleanly to an
 * unset query param and to the "All …" option in each <select>.
 */

import { createSlice } from '@reduxjs/toolkit';

const initialState = {
  // Date range. Empty = the full range present in the database.
  from: '',
  to: '',
  /** Which quick-range button is lit: 'all' | '7d' | '30d' | 'custom'. */
  preset: 'all',

  // Dimension filters.
  device: '',
  city: '',
  source: '',
  /** Page URL to drill into, e.g. '/courses/mba'. Named `path`, not `page`,
   *  because `page` below is the events-table page number. */
  path: '',
  eventType: '',

  // Events-table pagination.
  page: 1,
  pageSize: 25,
};

/** Any filter change invalidates the current page of the events table. */
function resetPage(state) {
  state.page = 1;
}

const filtersSlice = createSlice({
  name: 'filters',
  initialState,
  reducers: {
    setDateRange: (state, action) => {
      const { from = '', to = '' } = action.payload ?? {};
      state.from = from;
      state.to = to;
      state.preset = 'custom';
      resetPage(state);
    },

    /**
     * Applies a quick range. Dates are derived from the dataset's own last day
     * (passed in as `latest`) rather than today's date — the synthetic data has
     * a fixed window, so anchoring to the real clock would show empty charts.
     */
    setPreset: (state, action) => {
      const { preset, latest } = action.payload ?? {};

      if (preset === 'all' || !latest) {
        state.preset = 'all';
        state.from = '';
        state.to = '';
        resetPage(state);
        return;
      }

      const days = preset === '7d' ? 7 : preset === '30d' ? 30 : 0;
      if (!days) return;

      const end = new Date(`${latest}T00:00:00Z`);
      const start = new Date(end);
      start.setUTCDate(start.getUTCDate() - (days - 1));

      state.preset = preset;
      state.from = start.toISOString().slice(0, 10);
      state.to = end.toISOString().slice(0, 10);
      resetPage(state);
    },

    setDevice: (state, action) => {
      state.device = action.payload ?? '';
      resetPage(state);
    },
    setCity: (state, action) => {
      state.city = action.payload ?? '';
      resetPage(state);
    },
    setSource: (state, action) => {
      state.source = action.payload ?? '';
      resetPage(state);
    },

    /** Drill into one page. Dispatching the page that's already active clears
     *  it, so clicking the highlighted row in Top pages toggles back out. */
    setPath: (state, action) => {
      const next = action.payload ?? '';
      state.path = state.path === next ? '' : next;
      resetPage(state);
    },
    setEventType: (state, action) => {
      state.eventType = action.payload ?? '';
      resetPage(state);
    },

    setPage: (state, action) => {
      state.page = Math.max(1, Number(action.payload) || 1);
    },
    setPageSize: (state, action) => {
      state.pageSize = Number(action.payload) || 25;
      resetPage(state);
    },

    resetFilters: () => initialState,
  },
});

export const {
  setDateRange,
  setPreset,
  setDevice,
  setCity,
  setSource,
  setPath,
  setEventType,
  setPage,
  setPageSize,
  resetFilters,
} = filtersSlice.actions;

// --- Selectors -------------------------------------------------------------

export const selectFilters = (state) => state.filters;

/** True when anything other than the default view is active — drives the
 *  visibility of the "Clear filters" button. */
export const selectHasActiveFilters = (state) => {
  const { from, to, device, city, source, path, eventType } = state.filters;
  return Boolean(from || to || device || city || source || path || eventType);
};

/**
 * Serialises the slice into the /api/events query string. Empty values are
 * omitted entirely so the API sees an absent param rather than an empty one.
 */
export const selectQueryString = (state) => {
  const { from, to, device, city, source, path, eventType, page, pageSize } =
    state.filters;
  const params = new URLSearchParams();

  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (device) params.set('device', device);
  if (city) params.set('city', city);
  if (source) params.set('source', source);
  if (path) params.set('path', path);
  if (eventType) params.set('eventType', eventType);
  params.set('page', String(page));
  params.set('pageSize', String(pageSize));

  return params.toString();
};

export default filtersSlice.reducer;
