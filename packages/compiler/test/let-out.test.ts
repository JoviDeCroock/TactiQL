/**
 * Data at a place typed by some of its fields (`{ slug?, name? }`), and given the type any further on: `(account as
 * any).isPrivate` reads a field no type names. It has to be asked for, or be an error, also one call, const or member
 * further than the function handed the data: the field is missing at run time otherwise, and nothing says so.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { operationFields, readIndex, type BackendName, type CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { account: Account! one(id: ID!): Account }
type Account { id: ID! slug: String name: String isPrivate: Boolean }
`;

const HELPERS = `export type Known = { slug?: string | null; name?: string | null };
export type Wider = Known & { isPrivate?: boolean | null };
export const cast = (account: Known) => String((account as any).isPrivate);
export const viaCall = (account: Known) => cast(account);
export const viaTest = (account: Known) => tested(account);
export const tested = (account: Known) => ('isPrivate' in account ? String(account.isPrivate) : '');
export const viaKey = (account: Known) => keyed(account);
export const keyed = (account: Known) => String(account['isPrivate' as keyof Known]);
export const viaReflect = (account: Known) => reflected(account);
export const reflected = (account: Known) => String(Reflect.get(account, 'isPrivate'));
export const anyObject = (account: object) => String(Reflect.get(account, 'isPrivate'));
export const index = (account: Known, key: string) => String((account as Record<string, unknown>)[key]);
export const viaIndex = (account: Known) => indexed(account);
export const indexed = (account: Known) => String((account as Record<string, unknown>)['isPrivate']);
export const viaRecord = (account: Known) => record(account);
export const record = (account: Record<string, unknown>) => String(account['isPrivate']);
export const viaObject = (account: Known) => String((account as object as { isPrivate: boolean }).isPrivate);
export const viaHeld = (account: Known) => held(account);
export const held = (account: Known) => { const loose: any = account; return String(loose.isPrivate); };
export const viaConst = (account: Known) => { const other = account; return String((other as any).isPrivate); };
export const viaMember = (options: { account: Known }) => String((options.account as any).isPrivate);
export const viaHolder = (options: { account: Known }) => String((options as any).account.isPrivate);
export const viaList = (accounts: readonly Known[]) => accounts.map(cast).join();
export const viaItems = (accounts: readonly Known[]) => accounts.map((each) => String((each as any).isPrivate)).join();
export function Loose({ account }: { account: Known }) { return <i>{String((account as any).isPrivate)}</i>; }
export function ViaElement({ account }: { account: Known }) { return <Loose account={account} />; }
/** Handed on by its type beside the cast: the cast is what lets it out, not the call. */
export const plain = (account: Known | null) => account?.name;
export function Both({ account }: { account: Known }) { return <i>{plain(account)}{String((account as Wider).isPrivate)}</i>; }
/** An object made here with a type of the same fields is not the data. */
export const other = (account: Known) => { const own: Known = { name: 'own' }; console.log(own as any); return account.slug; };
`;

const READS: Record<string, string> = {
  Cast: 'cast(account)',
  Call: 'viaCall(account)',
  Test: 'viaTest(account)',
  Key: 'viaKey(account)',
  Reflect: 'viaReflect(account)',
  Object: 'anyObject(account)',
  Held: 'viaHeld(account)',
  Given: "index(account, 'isPrivate')",
  Index: 'viaIndex(account)',
  Record: 'viaRecord(account)',
  AsObject: 'viaObject(account)',
  Const: 'viaConst(account)',
  Member: 'viaMember({ account })',
  Holder: 'viaHolder({ account })',
  List: 'viaList([account])',
  Items: 'viaItems([account])',
  Element: '<ViaElement account={account} />',
  Both: '<Both account={account} />',
};

/** What lets the data go where no field is named: an error, wherever it is. */
const LOST: Record<string, string> = {
  Written: 'JSON.stringify(known as any)',
  Untyped: 'untyped(known)',
  Again: "again(known, 'slug')",
};

describe.each<BackendName>(['typescript', 'tsrs'])('data let out of its type further on, on %s', (backend) => {
  const unexplained: string[] = [];
  let [followed, lost]: CheckResult[] = [];
  beforeAll(async () => {
    const reads = Object.entries(READS).map(
      ([name, code]) => `export function ${name}_() { const { account } = startQuery(); return <i>{${code}}</i>; }`,
    );
    followed = await checkProject(
      SDL,
      {
        'helpers.tsx': HELPERS,
        'App.tsx': `import { startQuery } from './graphql';
import { anyObject, Both, cast, index, other, viaCall, viaConst, ViaElement, viaHeld, viaHolder, viaIndex, viaItems, viaKey, viaList, viaMember, viaObject, viaRecord, viaReflect, viaTest } from './helpers';
${reads.join('\n')}
export function Direct_() { return <i>{cast(startQuery().account)}</i>; }
export function DirectCall_() { return <i>{cast(startQuery().one({ id: '1' })!)}</i>; }
export function DirectElement_() { return <ViaElement account={startQuery().account} />; }
export function Other_() { const { account } = startQuery(); return <i>{other(account)}</i>; }`,
      },
      backend,
      (compiler, { operations }) => {
        const index = readIndex(compiler);
        for (const operation of operations) {
          for (const row of operationFields(compiler, operation, index).rows) {
            if (!row.because.length) unexplained.push(`${operation.name} ${row.path}`);
          }
        }
      },
    );
    const loses = Object.entries(LOST).map(
      ([name, code]) => `const lose${name} = (known: Known) => ${code};
const via${name} = (known: Known) => lose${name}(known);
export function ${name}() { return <i>{via${name}(startQuery().account)}</i>; }`,
    );
    lost = await checkProject(
      SDL,
      {
        'App.tsx': `import { startQuery } from './graphql';
type Known = { slug?: string | null; name?: string | null };
const untyped = (value: any) => String(value.isPrivate);
/** Runs itself with another key than the one its caller gives. */
const again = (known: Known, key: string): string => (key === 'isPrivate' ? '' : again(known, 'isPrivate')) + String((known as Record<string, unknown>)[key]);
export function Twice() { return <i>{again(startQuery().account, 'slug')}</i>; }
${loses.join('\n')}`,
      },
      backend,
    );
  }, compileLimit(8));
  const document = (name: string) => followed!.operations.find((each) => each.name === `App_${name}_Query`)!.document;

  it('is no error where each read names its field', () => {
    expect(followed!.diagnostics.map((each) => `${each.line}: ${each.code}: ${each.message}`)).toEqual([]);
  });

  it('has a reason for every field (tactiql print --fields)', () => {
    expect(unexplained).toEqual([]);
  });

  it.each([...Object.keys(READS), 'Direct', 'DirectCall', 'DirectElement'])('%s asks for the field', (name) => {
    expect(document(name)).toContain('isPrivate');
  });

  it('an object of the same type made there asks for nothing and is no error', () => {
    expect(document('Other')).not.toContain('isPrivate');
  });

  it('is an error where the field cannot be told, naming the function that loses it', () => {
    expect(lost!.diagnostics.map((each) => each.code)).toEqual([
      'TACTIQL1013',
      'TACTIQL1351',
      'TACTIQL1007',
      'TACTIQL1013',
    ]);
    expect(lost!.diagnostics[1]!.message).toContain('"loseWritten" hands it whole to JSON.stringify()');
    expect(lost!.diagnostics[2]!.message).toContain('in "loseUntyped" it is handed to a function');
  });
});
