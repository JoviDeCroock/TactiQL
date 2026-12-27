/**
 * Data a hook keeps (`const a = useMemo(() => q.account, [])`) may be of an earlier render, whose query asked for what it showed
 * then. Handed on, to a component, a helper, a context's readers or a hook's callers, what is read of it is asked for under no
 * condition: a prop or a context as it is now says nothing of that render. The same readers of the query's own data keep their conditions.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkEdits, checkProject } from './small-project.ts';

const SDL = `
type Query { account: Account! accounts: [Account!]! }
type Account { id: ID! name: String imageUrl: String owner: Account }
`;
const A = "import('./graphql').Account";
const CHILD = `const Child = ({ a, n }: { a: ${A}; n: boolean }) => <i>{n && a.imageUrl}</i>;`;
const ON = 'const on = React.useContext(Flag);';
/** Renders `Child` with what `Outer` reads of a context, or tests that itself. */
const outer = (body: string, before = '') => `${CHILD} const Outer = ({ a }: { a: ${A} }) => { ${before} ${body} };`;

/** What reads `a.imageUrl` under a condition: beside the component, and what it shows of `a`. */
const READERS: Record<string, readonly [declared: string, shown: string]> = {
  prop: [CHILD, '<Child a={a} n={n} />'],
  helper: [`const say = (a: ${A}, n: boolean) => n ? a.imageUrl : null;`, '{say(a, n)}'],
  early: [
    `const Child = ({ a, n }: { a: ${A}; n: boolean }) => { if (!n) return null; return <i>{a.imageUrl}</i>; };`,
    '<Child a={a} n={n} />',
  ],
  object: [
    `const Child = ({ a, o }: { a: ${A}; o: { n: boolean } }) => <i>{o.n && a.imageUrl}</i>;`,
    '<Child a={a} o={{ n }} />',
  ],
  twoDown: [
    `${CHILD} const Outer = ({ a, n }: { a: ${A}; n: boolean }) => <Child a={a} n={n} />;`,
    '<Outer a={a} n={n} />',
  ],
  context: [outer('return <i>{on && a.imageUrl}</i>;', ON), '<Outer a={a} />'],
  contextTwoDown: [outer('return <Child a={a} n={on} />;', ON), '<Outer a={a} />'],
  contextAround: [outer('return <>{on && <Child a={a} n />}</>;', ON), '<Outer a={a} />'],
  provided: [
    `const Data = React.createContext<${A} | null>(null);
const Reader = () => { const a = React.useContext(Data); ${ON} return <i>{on && a?.imageUrl}</i>; };`,
    '<Data.Provider value={a}><Reader /></Data.Provider>',
  ],
};
const KEPT = 'React.useMemo(() => q.account, [])';
const component = (declared: string, a: string, shown: string) => `import * as React from 'react';
import { startQuery } from './graphql';
const Flag = React.createContext(false);
${declared}
export function G({ n }: { n: boolean }) { const q = startQuery(); const a = ${a}; void n; return <b>${shown}</b>; }
void [React, Flag];
`;
const caller = (a: string) => `import * as React from 'react';
import { startQuery } from './graphql';
const Flag = React.createContext(false);
const useAccount = () => { const q = startQuery(); return ${a}; };
export const G = () => { const a = useAccount(); ${ON} return <i>{on && a.imageUrl}</i>; };
`;

/** Ways to keep it, each read by `prop`. */
const WAYS: Record<string, readonly [declared: string, a: string]> = {
  deferred: ['', 'React.useDeferredValue(q.account)'],
  hook: [`const useKept = (a: ${A}) => React.useMemo(() => a, []);`, 'useKept(q.account)'],
  row: ['', 'React.useMemo(() => [...q.accounts], [])[0]!'],
  partOf: ['', `(${KEPT}).owner!`],
};

const modules: Record<string, string> = {
  'kept_caller.tsx': caller(KEPT),
  'plain_caller.tsx': caller('q.account'),
  // Kept inside the child, which hands it on.
  'kept_inside.tsx': component(
    outer('const kept = React.useMemo(() => a, []); return <Child a={kept} n={on} />;', ON),
    'q.account',
    '<Outer a={a} />',
  ),
  // One child, given both: one fragment, so one answer.
  'kept_both.tsx': component(CHILD, KEPT, '<Child a={q.account} n={n} /><Child a={a} n={n} />'),
};
for (const [name, [declared, shown]] of Object.entries(READERS)) {
  modules[`kept_${name}.tsx`] = component(declared, KEPT, shown);
  modules[`plain_${name}.tsx`] = component(declared, 'q.account', shown);
}
for (const [name, [declared, a]] of Object.entries(WAYS)) {
  modules[`kept_${name}.tsx`] = component(`${CHILD} ${declared}`, a, READERS.prop![1]);
}
const named = (start: string) =>
  Object.keys(modules)
    .filter((file) => file.startsWith(start))
    .map((file) => file.slice(0, -4));

describe.each<BackendName>(['typescript', 'tsrs'])('data a hook keeps, handed on, on %s', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    result = await checkProject(SDL, modules, backend);
  }, compileLimit(5));
  const asked = (from: CheckResult, name: string) => {
    expect(from.diagnostics.filter((each) => each.severity === 'error' && each.file.endsWith(`/${name}.tsx`))).toEqual(
      [],
    );
    const text = from.operations.filter((each) => each.name.startsWith(`${name}_`)).map((each) => each.document);
    expect(text.join('\n')).toContain('imageUrl');
    return text.join('\n');
  };

  it.each(named('kept_'))('%s: asked for under no condition', (name) => {
    expect(asked(result, name)).not.toContain('@include');
  });
  it.each(named('plain_'))('%s: asked for where it is shown', (name) => {
    expect(asked(result, name)).toContain('@include');
  });

  it('an edit that keeps it, or no longer does, links the query again', { timeout: compileLimit(5) }, async () => {
    const [declared, shown] = READERS.contextTwoDown!;
    const plain = { 'kept.tsx': component(declared, 'q.account', shown) };
    const kept = { 'kept.tsx': component(declared, KEPT, shown) };
    const checks = await checkEdits(SDL, plain, [kept, plain], backend);
    expect(checks.map((each) => asked(each, 'kept').includes('@include'))).toEqual([true, false, true]);
  });
});
