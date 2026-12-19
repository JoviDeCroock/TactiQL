import { Component, forwardRef, memo } from 'react';
import { Bar, BarChart, Tooltip, type TooltipProps } from 'recharts';
import { track } from 'any-chart';
import { startQuery } from '../graphql';

// A component of this project handed to a chart's child as a prop, that may be given a row where it reads: the chart's
// TACTIQL1352 names it. A prop it names that can hold one (`payload`, with a default or not, read or handed on), or
// props it does not destructure where it is declared, which are looked into whole.

type Props = TooltipProps<number, string>;

// 2. `payload`, whose items hold the row.
function Payload({ active, payload }: Props) {
  return active && payload ? <p>{String(payload[0]?.value)}</p> : null;
}
export function NamesPayload() {
  return <BarChart data={startQuery().todos({ limit: 5 })}><Tooltip content={<Payload />} /><Bar dataKey="text" /></BarChart>;
}
function PayloadDefault({ payload = [] }: Props) {
  return <p>{payload.length}</p>;
}
export function NamesPayloadDefault() {
  return <BarChart data={startQuery().todos({ limit: 5 })}><Tooltip content={<PayloadDefault />} /><Bar dataKey="text" /></BarChart>;
}

// 3. `payload` handed on whole, to a component of this project or a package.
function Inner({ payload }: { payload: Props['payload'] }) {
  return <p>{String(payload?.[0]?.payload.done)}</p>;
}
function HandsOn({ payload }: Props) {
  return <Inner payload={payload} />;
}
export function NamesPayloadHandedOn() {
  return <BarChart data={startQuery().todos({ limit: 5 })}><Tooltip content={<HandsOn />} /><Bar dataKey="text" /></BarChart>;
}
function Tracks({ payload }: Props) {
  track(payload);
  return null;
}
export function NamesPayloadToPackage() {
  return <BarChart data={startQuery().todos({ limit: 5 })}><Tooltip content={<Tracks />} /><Bar dataKey="text" /></BarChart>;
}

// 4. Props by name, destructured in the body: looked into whole.
function ByName(props: Props) {
  const { active } = props;
  return active ? <p>shown</p> : null;
}
export function PropsByName() {
  return <BarChart data={startQuery().todos({ limit: 5 })}><Tooltip content={<ByName />} /><Bar dataKey="text" /></BarChart>;
}

// 5. A rest element.
function Rest({ active, ...rest }: Props) {
  return active ? <p>{Object.keys(rest).length}</p> : null;
}
export function RestElement() {
  return <BarChart data={startQuery().todos({ limit: 5 })}><Tooltip content={<Rest />} /><Bar dataKey="text" /></BarChart>;
}

// 6. `arguments`.
function Args({ active }: Props) {
  // eslint-disable-next-line prefer-rest-params
  return active ? <p>{String(arguments[0])}</p> : null;
}
export function UsesArguments() {
  return <BarChart data={startQuery().todos({ limit: 5 })}><Tooltip content={<Args />} /><Bar dataKey="text" /></BarChart>;
}

// 7. A class.
class Classed extends Component<Props> {
  render() {
    return this.props.active ? <p>shown</p> : null;
  }
}
export function ClassComponent() {
  return <BarChart data={startQuery().todos({ limit: 5 })}><Tooltip content={<Classed />} /><Bar dataKey="text" /></BarChart>;
}

// 8. Through `memo(...)`, naming `payload`; and `forwardRef(...)`, whose function also takes a `ref`: looked into whole.
const MemoPayload = memo(function MemoPayload({ payload }: Props) {
  return <p>{payload?.length}</p>;
});
export function MemoNamesPayload() {
  return <BarChart data={startQuery().todos({ limit: 5 })}><Tooltip content={<MemoPayload />} /><Bar dataKey="text" /></BarChart>;
}
const Forwarded = forwardRef(function Forwarded({ active }: Props, ref: unknown) {
  return active && ref ? <p>shown</p> : null;
});
export function ForwardRefComponent() {
  return <BarChart data={startQuery().todos({ limit: 5 })}><Tooltip content={<Forwarded />} /><Bar dataKey="text" /></BarChart>;
}

// 9. Made by a wrapper of this project: the function the walk opens takes its props by name.
function wrap<P>(inner: (props: P) => React.JSX.Element | null) {
  return (props: P) => inner(props);
}
const Wrapped = wrap(({ active }: Props) => (active ? <p>shown</p> : null));
export function ProjectWrapper() {
  return <BarChart data={startQuery().todos({ limit: 5 })}><Tooltip content={<Wrapped />} /><Bar dataKey="text" /></BarChart>;
}
