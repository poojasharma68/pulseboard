'use client';

/**
 * Client boundary for the Redux store.
 *
 * app/layout.js stays a server component; this wraps its children so any
 * client component below can call useSelector / useDispatch.
 *
 * The store is created once per browser session via useRef — creating it
 * inline would hand every render a fresh store and wipe the filter state.
 */

import { useRef } from 'react';
import { Provider } from 'react-redux';

import { makeStore } from './store';

export default function Providers({ children }) {
  const storeRef = useRef(null);
  if (!storeRef.current) {
    storeRef.current = makeStore();
  }

  return <Provider store={storeRef.current}>{children}</Provider>;
}
