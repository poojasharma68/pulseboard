/**
 * PulseBoard — Redux Toolkit store.
 *
 * One slice for now (dashboard filters). Data fetching stays in the page
 * component rather than in Redux: the dashboard reads from a single endpoint,
 * so a thunk/RTK-Query layer would add indirection without buying anything.
 * Filters are the piece of state genuinely shared across FilterBar,
 * SummaryCards, EngagementChart, EventsTable and AiInsightCard.
 */

import { configureStore } from '@reduxjs/toolkit';

import filtersReducer from './slices/filtersSlice';

export function makeStore() {
  return configureStore({
    reducer: {
      filters: filtersReducer,
    },
  });
}

const store = makeStore();

export default store;
