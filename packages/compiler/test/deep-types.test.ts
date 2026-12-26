/**
 * Types that name one another without end, or by the thousand, where data is compared with them: the types a codegen
 * writes for another client, and a package's generic types. Followed all the way, the check runs out of stack or does
 * not end.
 */
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { todo: Todo! account: Account! }
type Todo { id: ID! text: String! }
type Account { id: ID! name: String! host: Account parent: Account children: [Account!]! }
`;

/** `count` types in a chain, each linked to the first too, the last one holding `last`. */
const chain = (count: number, last: string) =>
  Array.from(
    { length: count },
    (_, at) =>
      `export type T${at} = { id: string; first?: T0 | null; next?: ${at + 1 < count ? `T${at + 1} | null` : last} };`,
  ).join('\n');

/** A package whose types make ever new ones of themselves, as zod's do (`ZodOptional<ZodNullable<...>>`). */
const WRAPS = ['Optional', 'Nullable', 'Listed', 'Lazy', 'Branded', 'Piped', 'Caught', 'Frozen', 'Defaulted', 'Kept'];
const FLUENT = `export interface Any<Out = unknown> { readonly out: Out; readonly description?: string; ${WRAPS.map((each) => `${each.toLowerCase()}(): ${each}<this>`).join('; ')} }
${WRAPS.map((each) => `export interface ${each}<T extends Any> extends Any<T['out']> { readonly inner: T; unwrap(): T }`).join('\n')}
export interface Text extends Any<string> { min(length: number): this }
export interface Shape<T extends Record<string, Any>> extends Any<{ [K in keyof T]: T[K]['out'] }> { readonly shape: T; partial(): Shape<{ [K in keyof T]: Optional<T[K]> }> }
export declare function text(): Text;
export declare function shape<T extends Record<string, Any>>(of: T): Shape<T>;
export declare function holding<T>(value: T): Any<T>;`;

describe.each<BackendName>(['typescript', 'tsrs'])('types without end, on %s', (backend) => {
  const check = async (modules: Record<string, string>) => {
    const { diagnostics } = await checkProject(SDL, modules, backend);
    return diagnostics.map((each) => `${each.line}: ${each.code}: ${each.message}`);
  };

  it(
    'a value of two thousand linked types may be handed to a place typed any, unless data is in one of them',
    async () => {
      const app = `import { startQuery, type Todo } from './graphql';
import type { T0 } from './types';
declare const other: { t0?: T0 };
function Drawer({ values }: { values?: any }) { return <b>{values?.id}</b>; }
export function App() { return <p>{startQuery().todo.text}<Drawer values={other.t0} /></p>; }`;
      expect(await check({ 'types.ts': chain(2000, 'string'), 'App.tsx': app })).toEqual([]);
      const held = await check({
        'types.ts': `import type { Todo } from './graphql';\n${chain(2000, 'Todo')}`,
        'App.tsx': app,
      });
      expect(held).toHaveLength(1);
      expect(held[0]).toContain('5: TACTIQL1160: "<Drawer>" receives query data at "values.');
    },
    compileLimit(8),
  );

  it(
    "a package's types that wrap one another are compared once each, and data in them is still found",
    async () => {
      const found = await check({
        'fluent.d.ts': FLUENT,
        'App.tsx': `import { startQuery } from './graphql';
import { holding, shape, text, type Any } from './fluent';
const label = (field: Any) => field.description;
const loose = (field: { shape: any }) => String(field.shape);
const form = shape({ name: text().optional(), more: shape({ note: text().nullable().listed() }) });
export const labels = [label(text()), label(form), label(form.partial()), loose(form)];
export function App() { return <p>{startQuery().todo.text}</p>; }
export function Held() {
  const { todo } = startQuery();
  return <p>{loose(shape({ made: holding({ todo }) }))}</p>;
}`,
      });
      expect(found).toEqual([expect.stringContaining('10: TACTIQL1160: "loose" receives query data at "field.shape')]);
    },
    compileLimit(8),
  );

  it(
    'a recursive type that data is handed to is refused at once',
    async () => {
      const names = Array.from({ length: 6 }, (_, at) => `A${at}`);
      const members = ['host', 'parent', 'children'];
      const found = await check({
        'types.ts': names
          .map(
            (name, at) =>
              `export interface ${name} { id: string; ${members.map((member, index) => `${member}?: ${names[(at + index + 1) % 6]}${member === 'children' ? '[]' : ' | null'}`).join('; ')} }`,
          )
          .join('\n'),
        'App.tsx': `import { startQuery } from './graphql';
import type { A0 } from './types';
function Card({ item }: { item: A0 }) { return <b>{item.id}</b>; }
export function App() { return <Card item={startQuery().account} />; }`,
      });
      expect(found).toEqual([
        expect.stringContaining('4: TACTIQL1017: The type "startQuery().account" is passed as nests deeper'),
      ]);
    },
    compileLimit(4),
  );
});
