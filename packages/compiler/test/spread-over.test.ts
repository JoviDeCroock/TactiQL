/**
 * Data typed by some of its fields and spread into an object that names more, with those written after the spread
 * (`{ ...plain(todo), avatar: todo.avatar() }`): the object has them from there, not from the data. They were asked of the
 * data too, which refused each of them that takes arguments (TACTIQL1016) and fetched the others for nothing.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { account: Account! todos: [Todo!]! }
type Account { id: ID! slug: String name: String imageUrl: String bio: String avatar(size: Int): String }
type Todo { id: ID! text: String! author: Account! }
`;

/** Each component hands on `account`, typed by its `slug`; `asks` is what the query has beside it. */
const CASES: Record<string, { code: string; asks: string[] }> = {
  WrittenAfter: { code: "image({ ...account, imageUrl: 'x' })", asks: [] },
  Quoted: { code: "image({ ...account, 'imageUrl': 'x' })", asks: [] },
  Within: { code: "image({ ...{ ...account }, imageUrl: 'x' })", asks: [] },
  AnotherAfter: { code: "image({ ...account, slug: 'x' })", asks: ['imageUrl'] },
  WrittenBefore: { code: "image({ imageUrl: 'x', ...account })", asks: ['imageUrl'] },
  Prop: { code: '<Picture {...account} imageUrl="x" />', asks: [] },
  PropBefore: { code: '<Picture imageUrl="x" {...account} />', asks: ['imageUrl'] },
  // Handed on once more: what was written over the data stays so, what was not is read of it.
  Hop: { code: "hop({ ...account, imageUrl: 'x' })", asks: ['bio'] },
  // Written over it on one way there, and not on the other.
  OneWay: { code: "image({ ...account, imageUrl: 'x' }) + image(account)", asks: ['imageUrl'] },
  OtherWay: { code: "image(account) + image({ ...account, imageUrl: 'x' })", asks: ['imageUrl'] },
};

const APP = `import { startQuery, type Account, type Todo } from './graphql';
type Known = { slug?: string | null };
type Pictured = { slug?: string | null; imageUrl?: string | null };
type Told = { imageUrl?: string | null; bio?: string | null };
function image(account: Pictured) { return account.imageUrl ?? account.slug; }
function tell(account: Told) { return account.imageUrl + '' + account.bio; }
function hop(account: Pictured) { return tell(account); }
function Picture(props: Pictured) { return <i>{props.imageUrl}{props.slug}</i>; }
${Object.entries(CASES)
  .map(
    ([name, { code }]) => `function ${name}({ account }: { account: Known }) { return <i>{${code}}</i>; }
export function Has${name}() { return <${name} account={startQuery().account} />; }`,
  )
  .join('\n')}
type Row = { id: string; text: string; author: { name: string | null; avatar: string | null } };
const plainTodo = (todo: Todo): Omit<Row, 'author'> => todo;
const plainAuthor = (author: Account): Omit<Row['author'], 'avatar'> => author;
const row = (todo: Todo): Row => ({ ...plainTodo(todo), author: { ...plainAuthor(todo.author), avatar: todo.author.avatar() } });
function List({ rows }: { rows: Row[] }) { return <p>{rows.map((each) => each.text + each.author.name + each.author.avatar)}</p>; }
export function Adapted() { return <List rows={startQuery().todos.map(row)} />; }
`;

describe.each<BackendName>(['typescript', 'tsrs'])('a field written after a spread of the data, on %s', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    result = await checkProject(SDL, { 'App.tsx': APP }, backend);
  }, compileLimit(5));
  const document = (name: string) => result.operations.find((each) => each.name === `App_${name}Query`)!.document;

  it('is no error', () => {
    expect(result.diagnostics.map((each) => `${each.line}: ${each.code}: ${each.message}`)).toEqual([]);
  });

  it.each(Object.entries(CASES))('%s', (name, { asks }) => {
    expect(document(`Has${name}`).match(/imageUrl|bio/g) ?? []).toEqual(asks);
    expect(document(`Has${name}`)).toContain('slug');
  });

  it('an adapter that takes the plain fields by its type and calls the one with arguments', () => {
    const [query, ...fragments] = document('Adapted').split('\n\n');
    expect(query).toMatch(/\bavatar\b/);
    expect(
      fragments
        .join()
        .replace(/__typename/g, '')
        .replace(/\s+/g, ' '),
    ).not.toMatch(/avatar|author \{/);
    expect(document('Adapted')).toMatch(/\bname\b/);
    expect(document('Adapted')).toMatch(/\btext\b/);
  });
});

/** `{ ...artist, [key]: 'x' }`: TypeScript keeps the name it saw last, and a callback has written another. */
it.each<BackendName>(['typescript', 'tsrs'])(
  'a key that a callback changes hides no field, on %s',
  async (backend) => {
    const { operations, diagnostics } = await checkProject(
      SDL,
      {
        'App.tsx': `import { startQuery } from './graphql';
const show = (a: { slug?: string | null; name?: string | null }) => a.slug ?? '';
export function Changed() {
  const account = startQuery().account;
  let key: 'slug' | 'name' = 'slug';
  ['a'].forEach(() => { key = 'name'; });
  return <i>{show({ ...account, [key]: 'x' })}</i>;
}
export function Fixed() {
  const account = startQuery().account;
  const key = 'slug';
  return <i>{show({ ...account, [key]: 'x' })}</i>;
}`,
      },
      backend,
    );
    expect(diagnostics.map((each) => each.message)).toEqual([]);
    const document = (name: string) => operations.find((each) => each.name === `App_${name}Query`)!.document;
    expect(document('Changed')).toContain('slug');
    expect(document('Fixed')).not.toContain('slug');
  },
  compileLimit(5),
);
