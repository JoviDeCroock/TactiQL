import { memo } from 'react';
import { Bar, BarChart, Tooltip, type TooltipProps } from 'recharts';
import { startQuery } from '../graphql';

// A component of this project handed to a chart's child as a prop (`<Tooltip content={<Shown />}>`) may be given a row.
// Where its parameter is destructured where it is declared, with no rest element and no `arguments`, it reads only the
// props it names, and only those are looked into. Naming none that can hold a row, it reads none, and the chart's keys
// are selected; otherwise the chart's TACTIQL1352 names it.

type Props = TooltipProps<number, string>;

// 1. Only `active`, a boolean: the chart's key is selected (with a default or not).
function Active({ active }: Props) {
  return active ? <p>shown</p> : null;
}
export function NamesActive() {
  return <BarChart data={startQuery().todos({ limit: 5 })}><Tooltip content={<Active />} /><Bar dataKey="text" /></BarChart>;
}
function ActiveDefault({ active = false }: Props) {
  return active ? <p>shown</p> : null;
}
export function NamesActiveDefault() {
  return <BarChart data={startQuery().todos({ limit: 5 })}><Tooltip content={<ActiveDefault />} /><Bar dataKey="text" /></BarChart>;
}

// 2. Through `memo(...)`: the function inside, which the checker names as the tag's.
const Memoized = memo(function Memoized({ active }: Props) {
  return active ? <p>shown</p> : null;
});
export function MemoNamesActive() {
  return <BarChart data={startQuery().todos({ limit: 5 })}><Tooltip content={<Memoized />} /><Bar dataKey="text" /></BarChart>;
}
