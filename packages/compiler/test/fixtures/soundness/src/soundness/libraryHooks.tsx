import * as React from 'react';
import { useMemo, useRef, useState as useLocalState, useReducer, useId, useSyncExternalStore } from 'react';
import { useMemo as usePreactMemo } from 'preact/hooks';
import { startQuery } from '../graphql';

// React's and Preact's own hooks that do not suspend throw only outside a render, where the program is broken either way
// (QA13 #6): quiet when their arguments are, the value hoisted past them. What one runs during the call is walked as a
// call: useMemo's function, useState's initializer, useReducer's init, useSyncExternalStore's snapshot.
export function Memo({ divisor }: { divisor: bigint }) {
  const query = startQuery();
  const value = useMemo(() => 1, []);
  return <p>{value}{query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length}</p>;
}

export function State({ divisor }: { divisor: bigint }) {
  const query = startQuery();
  const [value] = useLocalState(1);
  const ref = useRef(1);
  const id = useId();
  return <p id={id}>{value}{ref.current}{query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length}</p>;
}

export function Namespaced({ divisor }: { divisor: bigint }) {
  const query = startQuery();
  const value = React.useMemo(() => 1, []);
  const [count] = useReducer((state: number) => state, 0, (initial) => initial + 1);
  const preact = usePreactMemo(() => 2, []);
  return <p>{value}{count}{preact}{query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length}</p>;
}

const store = { subscribe: (_change: () => void) => () => {}, get: () => 1 };

export function Store({ divisor }: { divisor: bigint }) {
  const query = startQuery();
  const value = useSyncExternalStore(store.subscribe, store.get);
  return <p>{value}{query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length}</p>;
}
