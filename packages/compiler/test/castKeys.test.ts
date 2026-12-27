/**
 * A key the code casts to one of a type's (`'imageUrl' as keyof Known`) and reads data by somewhere else: a const of
 * another module, a prop, a parameter, a member of an object. The type of the key does not name the field, so the read
 * is an error where it is not one of the type's names. A key that is one, cast or not, says nothing.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkEdits, checkProject } from './small-project.ts';

const SDL = `
type Query { account: Account! }
type Account { id: ID! slug: String name: String imageUrl: String }
`;
const KEYS = `export type Known = { slug?: string | null; name?: string | null };
export const key = 'imageUrl' as keyof Known;
export const known = 'slug' as keyof Known;
export const keys = ['imageUrl'] as unknown as (keyof Known)[];
export const knownKeys: (keyof Known)[] = ['slug', 'name'];
export const columns = { image: 'imageUrl' as keyof Known, slug: 'slug' as keyof Known };
export const cells = [{ field: 'imageUrl' as keyof Known }];
export const knownCells: { field: keyof Known }[] = [{ field: 'slug' }];
export { key as renamed };
export default key;
`;
const HEAD = `import * as React from 'react';
import { startQuery } from './graphql';
import standard, { cells, columns, key, keys, known, knownCells, knownKeys, renamed, type Known } from './keys';
import * as all from './keys';
void [standard, cells, columns, key, keys, known, knownCells, knownKeys, renamed, all];
`;
/** \`image(account)\` in a component given the account at a place typed \`Known\`. */
const CALLED = `
function Pic({ account }: { account: Known }) { return <i>{account.name}{image(account)}</i>; }
export function G() { return <Pic account={startQuery().account} />; }
`;
/** \`<Image account={account} />\` with the props the row gives. */
const rendered = (props: string) => `
export function G() { return <Image account={startQuery().account} ${props} />; }
`;

/** The key may be a name the type does not have. */
const SAID: Record<string, string> = {
  imported: `function image(account: Known) { return account[key]; }${CALLED}`,
  importedAs: `function image(account: Known) { return account[renamed]; }${CALLED}`,
  importedDefault: `function image(account: Known) { return account[standard]; }${CALLED}`,
  importedAll: `function image(account: Known) { return account[all.key]; }${CALLED}`,
  importedPattern: `function image(account: Known) { const { [key]: url } = account; return url; }${CALLED}`,
  importedList: `function image(account: Known) { return keys.map((each) => account[each])[0]; }${CALLED}`,
  importedFor: `function image(account: Known) { for (const each of keys) return account[each]; return ''; }${CALLED}`,
  importedCopy: `const mine = key;
function image(account: Known) { return account[mine]; }${CALLED}`,
  importedEither: `function image(account: Known) { return account[account.slug ? known : key]; }${CALLED}`,
  handedOn: `const get = (account: Known, by: keyof Known) => account[by];
function image(account: Known) { return get(account, key); }${CALLED}`,
  member: `function image(account: Known) { return account[columns.image]; }${CALLED}`,
  memberTaken: `const { image: taken } = columns;
function image(account: Known) { return account[taken]; }${CALLED}`,
  memberOfItem: `function image(account: Known) { return cells.map((cell) => account[cell.field])[0]; }${CALLED}`,
  memberOfItemTaken: `function image(account: Known) { return cells.map(({ field }) => account[field])[0]; }${CALLED}`,
  pattern: `const image = ({ account, by }: { account: Known; by: keyof Known }) => account[by];
export function G() { return <i>{image({ account: startQuery().account, by: 'imageUrl' as keyof Known })}</i>; }`,
  props: `function Image(props: { account: Known; by: keyof Known }) { return <i>{props.account[props.by]}</i>; }
${rendered("by={'imageUrl' as keyof Known}")}`,
  propsPattern: `function Image({ account, by }: { account: Known; by: keyof Known }) { return <i>{account[by]}</i>; }
${rendered("by={'imageUrl' as keyof Known}")}`,
  propsRenamed: `function Image({ account, by: field }: { account: Known; by: keyof Known }) { return <i>{account[field]}</i>; }
${rendered('by={key}')}`,
  propsInBody: `function Image(props: { account: Known; by: keyof Known }) { const { account, by } = props; return <i>{account[by]}</i>; }
${rendered('by={key}')}`,
  propsSpread: `function Image({ account, by }: { account: Known; by: keyof Known }) { return <i>{account[by]}</i>; }
${rendered('{...{ by: key }}')}`,
  propsDefault: `function Image({ account, by = key }: { account: Known; by?: keyof Known }) { return <i>{account[by]}</i>; }
${rendered('')}`,
  propsMemo: `const Image = React.memo(function Image({ account, by }: { account: Known; by: keyof Known }) { return <i>{account[by]}</i>; });
${rendered('by={key}')}`,
  propsList: `function Image({ account, by }: { account: Known; by: (keyof Known)[] }) { return <i>{by.map((each) => account[each])}</i>; }
${rendered('by={keys}')}`,
  propsTwice: `function Inner({ account, by }: { account: Known; by: keyof Known }) { return <i>{account[by]}</i>; }
function Image({ account, by }: { account: Known; by: keyof Known }) { return <Inner account={account} by={by} />; }
${rendered('by={key}')}`,
  parameter: `let last: Known = {};
const get = (by: keyof Known) => last[by];
function image(account: Known) { last = account; return get(key); }${CALLED}`,
  handedGeneric: `const get = <T, K extends keyof T>(from: T, by: K) => from[by];
function image(account: Known) { return get(account, key); }${CALLED}`,
  handedGenericProp: `const get = <T, K extends keyof T>(from: T, by: K) => from[by];
function Image({ account, by }: { account: Known; by: keyof Known }) { return <i>{get(account, by)}</i>; }
${rendered('by={key}')}`,
  handedUntyped: `const get: (from: Known, by: keyof Known) => unknown = (from, by) => from[by];
function image(account: Known) { return String(get(account, key)); }${CALLED}`,
  handedBound: `const get = (by: keyof Known) => (account: Known) => account[by];
function image(account: Known) { return get(key)(account); }${CALLED}`,
  state: `function Image({ account }: { account: Known }) { const [by] = React.useState<keyof Known>(key); return <i>{account[by]}</i>; }
${rendered('')}`,
  stateSet: `function Image({ account }: { account: Known }) {
  const [by, setBy] = React.useState<keyof Known>('slug');
  return <input value={account[by] ?? ''} onChange={(event) => setBy(event.target.value as keyof Known)} />;
}
${rendered('')}`,
  entries: `function image(account: Known) { return Object.entries(columns).map(([title, field]) => title + account[field]).join(); }${CALLED}`,
  typedItem: `function image(account: Known) { return keys.map((each: keyof Known) => account[each])[0]; }${CALLED}`,
  returned: `const pick = () => key;
function image(account: Known) { return account[pick()]; }${CALLED}`,
};

/** The key is one of the type's names. */
const NOTHING: Record<string, string> = {
  importedKnown: `function image(account: Known) { return account[known]; }${CALLED}`,
  importedListKnown: `function image(account: Known) { return knownKeys.map((each) => account[each])[0]; }${CALLED}`,
  memberKnown: `function image(account: Known) { return account[columns.slug]; }${CALLED}`,
  memberOfItemKnown: `function image(account: Known) { return knownCells.map((cell) => account[cell.field])[0]; }${CALLED}`,
  propsKnown: `function Image({ account, by }: { account: Known; by: keyof Known }) { return <i>{account[by]}</i>; }
${rendered('by="slug"')}`,
  propsListKnown: `function Image({ account, by }: { account: Known; by: (keyof Known)[] }) { return <i>{by.map((each) => account[each])}</i>; }
${rendered('by={knownKeys}')}`,
  propsObjectKeys: `function Cell({ account, by }: { account: Known; by: keyof Known }) { return <i>{account[by]}</i>; }
function Image({ account }: { account: Known }) { return <>{(Object.keys(account) as (keyof Known)[]).map((each) => <Cell key={each} account={account} by={each} />)}</>; }
${rendered('')}`,
  propsAround: `function Image({ account, by, deep }: { account: Known; by: keyof Known; deep: number }): React.ReactNode { return deep ? <Image account={account} by={by} deep={deep - 1} /> : account[by]; }
${rendered('by="slug" deep={2}')}`,
  // The data is cast by the caller, and the key is not.
  dataCast: `declare function label(from: Known, by: 'slug' | 'name'): string;
function Image({ account }: { account: Known }) { return <i>{label(account, 'slug')}</i>; }
export function G() { return <Image account={startQuery().account as Known} />; }`,
  // Another prop of the component is cast, not the key.
  propsOther: `function Image({ account, by, title }: { account: Known; by: keyof Known; title: keyof Known }) { return <i title={title}>{account[by]}</i>; }
${rendered('by="slug" title={key}')}`,
};

describe.each<BackendName>(['typescript', 'tsrs'])('a key cast somewhere else, on %s', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    const modules = Object.entries({ ...SAID, ...NOTHING }).map(([name, code]) => [`${name}.tsx`, HEAD + code]);
    result = await checkProject(SDL, { 'keys.ts': KEYS, ...Object.fromEntries(modules) }, backend);
  }, compileLimit(5));
  const errors = (name: string) =>
    result.diagnostics
      .filter((each) => each.severity === 'error' && each.file.endsWith(`/${name}.tsx`))
      .map((each) => each.code);
  const document = (name: string) =>
    result.operations.find((each) => each.name.toLowerCase() === `${name.toLowerCase()}_gquery`)!.document;

  it.each(Object.keys(SAID))('%s is an error', (name) => {
    expect(errors(name)).toContain('TACTIQL1013');
  });

  it.each(Object.keys(NOTHING))('%s reads the fields of the type', (name) => {
    expect(errors(name)).toEqual([]);
    expect(document(name)).toContain('slug');
    expect(document(name)).not.toContain('imageUrl');
  });

  it(
    'is looked at again when the module that makes the key, or one that hands it, changes',
    async () => {
      const own = (field: string) => `import type { Known } from './known';
export const key = '${field}' as keyof Known;
`;
      const page = (by: string) => `import { startQuery } from './graphql';
import { Image } from './image';
import { key } from './key';
void key;
export function G() { return <Image account={startQuery().account} by={${by}} />; }
`;
      const modules = {
        'known.ts': 'export type Known = { slug?: string | null; name?: string | null };\n',
        'key.ts': own('slug'),
        'image.tsx': `import type { Known } from './known';
export function Image({ account, by }: { account: Known; by: keyof Known }) { return <i>{account[by]}</i>; }
`,
        'page.tsx': page('key'),
      };
      const edits = [
        { 'key.ts': own('imageUrl') },
        { 'page.tsx': page("'slug'") },
        { 'page.tsx': page("'imageUrl' as 'slug'") },
        { 'page.tsx': page('key'), 'key.ts': own('name') },
      ];
      const said = (await checkEdits(SDL, modules, edits, backend)).map((each) =>
        each.diagnostics.filter(({ severity }) => severity === 'error').map(({ code }) => code),
      );
      expect(said).toEqual([[], ['TACTIQL1013'], [], ['TACTIQL1013'], []]);
    },
    compileLimit(1),
  );
});
