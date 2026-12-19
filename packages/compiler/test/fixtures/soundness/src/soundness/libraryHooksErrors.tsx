import { createContext, use, useMemo, useState } from 'react';
import { startQuery } from '../graphql';
declare function useRef<T>(initial: T): { current: T }; // a hook declared without code, not React's
// What a library hook runs during the call may throw, as may `use()` (it suspends), a hook that is not the library's
// (a project's of the same name, or one declared as a global), and a hook whose function the compiler cannot follow.
export function MemoThrows({ seed, divisor }: { seed: string; divisor: bigint }) {
  const query = startQuery();
  const value = useMemo(() => JSON.parse(seed) as number, [seed]);
  return <p>{value}{query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length}</p>;
}

function parse(seed: string) {
  return JSON.parse(seed) as number;
}

export function StateInitializer({ seed, divisor }: { seed: string; divisor: bigint }) {
  const query = startQuery();
  const [value] = useState(() => parse(seed));
  return <p>{value}{query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length}</p>;
}

export function StateGivenFunction({ make, divisor }: { make: () => number; divisor: bigint }) {
  const query = startQuery();
  const [value] = useState(make);
  return <p>{value}{query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length}</p>;
}

const Theme = createContext('light');

export function Used({ divisor }: { divisor: bigint }) {
  const query = startQuery();
  const theme = use(Theme);
  return <p>{theme}{query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length}</p>;
}

function useCounter(seed: string) {
  return JSON.parse(seed) as number;
}

export function ProjectHook({ seed, divisor }: { seed: string; divisor: bigint }) {
  const query = startQuery();
  const value = useCounter(seed);
  return <p>{value}{query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length}</p>;
}

export function GlobalHook({ divisor }: { divisor: bigint }) {
  const query = startQuery();
  const ref = useRef(1);
  return <p>{ref.current}{query.todos({ limit: 1n / divisor > 0n ? 1 : 2 }).length}</p>;
}
