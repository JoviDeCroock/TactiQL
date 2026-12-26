/**
 * `api.query()` computes its variables when it is called, before its callback runs: a name the callback changes before it
 * reads it is no variable (an argument is TACTIQL1004, a guard's field is fetched whatever it answers), one it changes
 * afterwards is. A const that reads itself, as half-written code does, is an error of the type checker's only.
 */
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL =
  'type Query { todos(limit: Int!): [Todo!]! viewer: User } type Todo { id: ID! text: String! } type User { id: ID! name: String! }';

/** What a callback changes, by whether the change can come before the read. */
const ARGUMENTS: Record<string, string> = {
  assigned: 'let n = 1; return api.query((query) => { n = 3; return query.todos({ limit: n }).length; });',
  counted: 'let n = 1; return api.query((query) => { n++; return query.todos({ limit: n }).length; });',
  pattern: 'let n = 1; return api.query((query) => { [n] = [3]; return query.todos({ limit: n }).length; });',
  throughConst:
    'let n = 1; return api.query((query) => { n = 3; const m = n; return query.todos({ limit: m }).length; });',
  byArrow:
    'let n = 1; const set = () => { n = 3; }; return api.query((query) => { set(); return query.todos({ limit: n }).length; });',
  byDeclaration:
    'let n = 1; function set() { n = 3; } return api.query((query) => { set(); return query.todos({ limit: n }).length; });',
  hoisted:
    'let n = 1; return api.query((query) => { set(); return query.todos({ limit: n }).length; function set() { n = 3; } });',
  afterwards:
    'let n = 1; return api.query((query) => { const { length } = query.todos({ limit: n }); n = 3; return length; });',
  outside:
    'let n = 1; const set = () => { n = 3; }; const sent = api.query((query) => query.todos({ limit: n }).length); set(); return sent;',
};
const SENT = ['afterwards', 'outside'];
const GUARDS: Record<string, string> = {
  assignedGuard: 'let on = false; return api.query((query) => { on = true; return on ? query.viewer?.name : null; });',
  countedGuard:
    "let i = 0; return api.query((query) => query.todos({ limit: 5 }).map((todo) => { i++; return i > 3 ? todo.text : ''; }));",
  later:
    "let i = 0; return api.query((query) => query.todos({ limit: 5 }).map((todo) => { const text = i > 3 ? todo.text : ''; i++; return text; }));",
  kept: 'let on = false; return api.query((query) => { const name = on ? query.viewer?.name : null; on = true; return name; });',
};
const HALF_WRITTEN: Record<string, string> = {
  itself: 'return api.query((query) => { const n = n; return n ? query.viewer?.name : null; });',
  destructured: 'return api.query((query) => { const { on } = on; return on ? query.viewer?.name : null; });',
  eachOther: 'return api.query((query) => { const a = b, b = a; return a ? query.viewer?.name : null; });',
  handedOn:
    'const s: { nested?: { on: boolean } } = {}; return api.query((query) => { let k = s.nested ?? { on: false }; const n = n && k; return n.on ? query.viewer?.name : null; });',
};

const module = (bodies: Record<string, string>) =>
  `import { connect } from './graphql';\nconst api = connect({} as never);\n${Object.entries(bodies)
    .map(([name, body]) => `export function ${name}() { ${body} }`)
    .join('\n')}\n`;

describe.each<BackendName>(['typescript', 'tsrs'])('names an api.query() callback reads on %s', (backend) => {
  const check = (bodies: Record<string, string>) => checkProject(SDL, { 'calls.ts': module(bodies) }, backend);
  const documents = (operations: readonly { name: string; document: string }[], bodies: Record<string, string>) =>
    Object.fromEntries(
      Object.keys(bodies).map((name) => [
        name,
        operations.find((each) => each.name.startsWith(`calls_${name}`))?.document,
      ]),
    );

  it(
    'an argument the callback changes first is an error, one it changes afterwards a variable',
    async () => {
      const { diagnostics, operations } = await check(ARGUMENTS);
      const names = Object.keys(ARGUMENTS);
      expect(diagnostics.map((each) => `${names[each.line - 3]} ${each.code}`)).toEqual(
        names.filter((name) => !SENT.includes(name)).map((name) => `${name} TACTIQL1004`),
      );
      expect(diagnostics[0]!.message).toContain('changes "n" before it reads it');
      const sent = documents(operations, ARGUMENTS);
      for (const name of SENT) expect(sent[name], name).toMatch(/\(\$n: Int!\)/);
    },
    compileLimit(3),
  );

  it(
    'a field behind a guard the callback changes first is fetched whatever the guard was',
    async () => {
      const { diagnostics, operations } = await check(GUARDS);
      expect(diagnostics).toEqual([]);
      const sent = documents(operations, GUARDS);
      for (const name of ['assignedGuard', 'countedGuard', 'later']) expect(sent[name], name).not.toContain('@include');
      expect(sent.kept).toContain('@include');
    },
    compileLimit(3),
  );

  it(
    'a const that reads itself, as half-written code does, does not end the compiler',
    async () => {
      const { operations } = await check(HALF_WRITTEN);
      for (const [name, document] of Object.entries(documents(operations, HALF_WRITTEN)))
        expect(document, name).toContain('name');
    },
    compileLimit(3),
  );
});
