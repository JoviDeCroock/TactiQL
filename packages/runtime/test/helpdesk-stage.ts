/** What the help-desk scenarios (`patch.ts`, `refetch-rule.ts`, `refreshing.ts`) share: the app, the mutator, what they saw. */
import type { Client } from '@urql/core';
import { expect } from 'vitest';
import type { OperationArtifact } from '../src/index.ts';
import { requestLog } from '../src/testing.ts';
import { guardEventLoop } from './optimistic.ts';
import { painted } from './preact-frames.ts';
import { until, type Bindings, type View } from './scenarios.ts';

type Mutate = (artifact: OperationArtifact, field: string, variables: object, options?: object) => Promise<unknown>;
export interface Shown {
  id: string;
  subject?: string;
  status?: string;
  internalNote?: string | null;
  assignee?: { name: string } | null;
  customer?: { name: string };
  timeline_1a2b3c4d?: { text: string }[];
}

/** What a ticket shows of the fields its query selects (the development guard throws on any other). */
export const describeTicket = (ticket: Shown | null | undefined) => {
  if (!ticket) return '-';
  const parts = [ticket.id];
  if ('subject' in ticket) parts.push(ticket.subject!);
  if ('status' in ticket) parts.push(ticket.status!);
  if ('assignee' in ticket) parts.push(ticket.assignee?.name ?? 'nobody');
  if ('internalNote' in ticket) parts.push(`note ${ticket.internalNote}`);
  if ('timeline_1a2b3c4d' in ticket) parts.push(ticket.timeline_1a2b3c4d!.map((event) => event.text).join('/'));
  return parts.join(' ');
};

/** `run`: where the tests' runs count from; @urql/preact keeps suspended queries by request key across clients, so every test has its own. */
export function helpdeskStage(view: Omit<View, 'reset'>, bindings: Bindings, run: number) {
  const { h, Suspense, Boundary } = view;
  const startMutation = bindings.startMutation as () => Mutate;
  const seen = { mutate: undefined as unknown as Mutate, queries: new Map<string, unknown>(), run };
  const app = (client: Client, children: unknown[]) =>
    h(
      bindings.Provider,
      { value: client },
      h(Boundary, null, h(Suspense, { fallback: h('p', null, 'Loading') }, ...children)),
    );

  function Mutator() {
    seen.mutate = startMutation();
    return null;
  }
  guardEventLoop(view);

  const start = (client: Client, ...children: unknown[]) => {
    seen.run++;
    seen.queries.clear();
    view.render(app(client, [...children, h(Mutator, { key: 'mutator' })]));
    return requestLog(client);
  };
  const text = () => view.text();
  /**
   * The screen shows this, and the hooks' effects ran: Preact runs a mount's effects (urql's
   * subscription among them) after the next frame, or at the next render, as a user's click
   * comes after them.
   */
  const shown = async (expected: string) => {
    await until(() => expect(text()).toBe(expected));
    // Preact runs a mount's effects after its frame.
    await painted();
  };
  return { app, seen, Mutator, start, text, shown };
}
