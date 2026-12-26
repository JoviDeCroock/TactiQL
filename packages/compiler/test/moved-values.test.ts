/**
 * An argument that can throw moves to where the query starts, so nothing that runs before it may throw, and it may not
 * run a getter that throws: a getter read by a key, the field initializers `new` runs, and a bigint divisor that is zero
 * in any notation are errors (TACTIQL1015) as their plainer forms are.
 */
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { todos(limit: Int!): [Todo!]! }
type Todo { id: ID! text: String! }
`;

const MODULE = `import { startQuery } from './graphql';
class Box {
  get count(): number { throw new Error('getter'); }
  get size(): number { return 1; }
  plain = 2;
}
const box = new Box();
class Parsed { v: unknown = JSON.parse('nope'); constructor(readonly n: number) {} }
class Base { v: unknown = JSON.parse('nope'); }
class Sub extends Base { constructor() { super(); } }
class Implicit extends Base { own = 1; }
class Quiet { static s: unknown = JSON.parse('1'); f = () => JSON.parse('nope'); own = 1; constructor(readonly n: number) {} }
export function useNamed() { const q = startQuery(); for (let i = 0; i < 1; i++) return q.todos({ limit: box.count }).length; return 0; }
export function useKey() { const q = startQuery(); for (let i = 0; i < 1; i++) return q.todos({ limit: box['count'] }).length; return 0; }
export function useQuietKey() { const q = startQuery(); for (let i = 0; i < 1; i++) return q.todos({ limit: box['size'] + box['plain'] }).length; return 0; }
export function useField(n: bigint) { const q = startQuery(); new Parsed(1); return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length; }
export function useBase(n: bigint) { const q = startQuery(); new Sub(); return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length; }
export function useImplicit(n: bigint) { const q = startQuery(); new Implicit(); return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length; }
export function useQuiet(n: bigint) { const q = startQuery(); new Quiet(1); return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length; }
const quietTag = (parts: TemplateStringsArray) => parts.length;
const loudTag = (parts: TemplateStringsArray) => JSON.parse(parts[0]!) as number;
export function useQuietTag(n: bigint) { const q = startQuery(); quietTag\`a\`; return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length; }
export function useLoudTag(n: bigint) { const q = startQuery(); loudTag\`a\`; return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length; }
export function useZero(n: bigint) { const q = startQuery(); for (let i = 0; i < 1; i++) return q.todos({ limit: n / 0n > 0n ? 1 : 2 }).length; return 0; }
export function useHexZero(n: bigint) { const q = startQuery(); for (let i = 0; i < 1; i++) return q.todos({ limit: n / 0x0n > 0n ? 1 : 2 }).length; return 0; }
export function useBinaryZero(n: bigint) { const q = startQuery(); for (let i = 0; i < 1; i++) return q.todos({ limit: n % (0b0_0n) > 0n ? 1 : 2 }).length; return 0; }
export function useHex(n: bigint) { const q = startQuery(); for (let i = 0; i < 1; i++) return q.todos({ limit: n / 0x10n > 0n ? 1 : 2 }).length; return 0; }
`;

describe.each<BackendName>(['typescript', 'tsrs'])('a value moved to where the query starts on %s', (backend) => {
  it(
    'is refused where a getter by key, a field initializer or a zero divisor may throw',
    async () => {
      const { diagnostics } = await checkProject(SDL, { 'moved.ts': MODULE }, backend);
      const lines = MODULE.split('\n');
      const refused = diagnostics
        .filter((each) => each.severity === 'error')
        .map((each) => `${/function (\w+)/.exec(lines[each.line - 1]!)?.[1]} ${each.code}`);
      expect(refused).toEqual(
        [
          'useNamed',
          'useKey',
          'useField',
          'useBase',
          'useImplicit',
          'useLoudTag',
          'useZero',
          'useHexZero',
          'useBinaryZero',
        ].map((name) => `${name} TACTIQL1015`),
      );
    },
    compileLimit(3),
  );
});
