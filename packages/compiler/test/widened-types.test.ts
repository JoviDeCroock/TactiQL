/**
 * Data at a place typed by some of its fields (`{ slug?, name? }`) and handed on to one that names more of them as
 * optional members (`image(account: { slug?, imageUrl? })`): TypeScript takes it, `image` reads `imageUrl`, so the query
 * asks for it. It did not, and nothing said so: the page showed the fallback.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { account: Account! accounts: [Account!]! page: Page! }
type Account { id: ID! slug: String name: String imageUrl: String bio: String host: Account avatar(size: Int!): String }
type Page { id: ID! owner: Account! title: String }
`;

const IMAGE = `export type Pictured = { slug?: string | null; imageUrl?: string | null };
export function image(account: Pictured) { return account.imageUrl ?? '/generated/' + account.slug + '.png'; }
export const viaConst = (account: { slug?: string | null }) => { const wide: Pictured = account; return wide.imageUrl; };
export function viaHop(account: { slug?: string | null }) { return image(account); }
export function viaReturn(account: { slug?: string | null }): Pictured { return account; }
export function show(options: { account: Pictured; size?: number }) { return image(options.account) + options.size; }
export function hosted(account: { host?: { slug?: string | null; bio?: string | null } | null }) { return account.host?.bio; }
export function Picture(props: { account: Pictured; alt?: string }) { return <img src={image(props.account)} alt={props.alt} />; }
export function plain(account: { slug?: string | null }) { return account.slug; }
export function generic<T extends Pictured>(account: T) { return account.imageUrl; }
export function genericOption<T extends Pictured>(options: { account: T }) { return options.account.imageUrl; }
export function GenericPicture<T extends Pictured>({ account }: { account: T }) { return <i>{account.imageUrl}</i>; }
export function cast(account: unknown) { return (account as Pictured).imageUrl; }
export function castHop(account: unknown) { return cast(account); }
export function castObject(options: { account: object }) { const wide = options.account as Pictured; return wide.imageUrl; }
export function castNothing(account: unknown) { return (account as { slug?: string }).slug; }
const isPictured = (value: unknown): value is Pictured => !!value;
export function guarded(account: unknown) { return isPictured(account) ? account.imageUrl : ''; }
export function tested(account: object) { return 'imageUrl' in account ? String(account.imageUrl) : ''; }
export function pair<T>(one: T): [T] { return [one]; }
export function looseSlug(account: unknown) { return typeof account === 'object' ? String(account) : ''; }
export function testedMember(options: { account: object }) { return 'imageUrl' in options.account ? String(options.account.imageUrl) : ''; }
export function sized(account: { slug?: string | null; avatar?: string }) { return account.avatar; }
`;

/** Each component is given \`account\` typed by \`slug\` and \`name\`, and reads more only through what it hands it to. */
const HANDS: Record<string, { code: string; more: string[] }> = {
  Direct: { code: 'image(account)', more: ['imageUrl'] },
  Conditional: { code: "account.name ? image(account) : ''", more: ['imageUrl'] },
  Const: { code: 'viaConst(account)', more: ['imageUrl'] },
  Hop: { code: 'viaHop(account)', more: ['imageUrl'] },
  Returned: { code: 'viaReturn(account).imageUrl', more: ['imageUrl'] },
  Member: { code: 'show({ account })', more: ['imageUrl'] },
  Copied: { code: 'image({ ...account })', more: ['imageUrl'] },
  Listed: { code: '[account].map(image)', more: ['imageUrl'] },
  Callback: { code: '[account].map((each) => image(each))', more: ['imageUrl'] },
  Annotated: { code: '[account].map((each: Pictured) => each.imageUrl)', more: ['imageUrl'] },
  Element: { code: '<Picture account={account} />', more: ['imageUrl'] },
  Spread: { code: '<Picture {...{ account }} />', more: ['imageUrl'] },
  Generic: { code: 'generic(account)', more: ['imageUrl'] },
  GenericMember: { code: 'genericOption({ account })', more: ['imageUrl'] },
  GenericElement: { code: '<GenericPicture account={account} />', more: ['imageUrl'] },
  Cast: { code: 'cast(account)', more: ['imageUrl'] },
  CastHop: { code: 'castHop(account)', more: ['imageUrl'] },
  CastObject: { code: 'castObject({ account })', more: ['imageUrl'] },
  Guarded: { code: 'guarded(account)', more: ['imageUrl'] },
  Tested: { code: 'tested(account)', more: ['imageUrl'] },
  TestedMember: { code: 'testedMember({ account })', more: ['imageUrl'] },
  AppliedList: { code: 'image.apply(null, pair(account))', more: ['imageUrl'] },
  Called: { code: 'image.call(null, account)', more: ['imageUrl'] },
  Applied: { code: 'image.apply(null, [account])', more: ['imageUrl'] },
  Bound: { code: 'image.bind(null, account)()', more: ['imageUrl'] },
  Reflected: { code: 'Reflect.apply(image, null, [account])', more: ['imageUrl'] },
  LoosePlain: { code: 'looseSlug(account)', more: [] },
  Plain: { code: 'plain(account)', more: [] },
  CastNothing: { code: 'castNothing(account)', more: [] },
  Unrelated: { code: "image({ slug: 'a' }) + account.name", more: [] },
};

const APP = `import { startQuery, type Account } from './graphql';
import {
  cast, castHop, castNothing, castObject, generic, genericOption, GenericPicture, guarded, hosted, image, looseSlug, pair, Picture, plain, show, tested, testedMember, viaConst, viaHop, viaReturn, type Pictured,
} from './image';
type Known = { slug?: string | null; name?: string | null };
${Object.entries(HANDS)
  .map(
    ([name, { code }]) => `function ${name}({ account }: { account: Known }) { return <i>{account.name}{${code}}</i>; }
export function Has${name}() { return <${name} account={startQuery().account} />; }`,
  )
  .join('\n')}
function Row(props: { account: Known }) { return <Picture {...props} />; }
export function HasProps() { return <Row account={startQuery().account} />; }
function Rows({ accounts }: { accounts: readonly Known[] }) { return <i>{accounts.map(image)}</i>; }
export function HasRows() { return <Rows accounts={startQuery().accounts} />; }
function Below({ page }: { page: { owner: Known } }) { return <i>{image(page.owner)}</i>; }
export function HasBelow() { return <Below page={startQuery().page} />; }
function Nested({ account }: { account: { slug?: string | null; host?: { slug?: string | null } | null } }) { return <i>{hosted(account)}</i>; }
export function HasNested() { return <Nested account={startQuery().account} />; }
export function Here() { const known: Known = startQuery().account; return <i>{image(known)}</i>; }
function Typed({ account }: { account: Account }) { return <i>{image(account)}</i>; }
export function HasTyped() { return <Typed account={startQuery().account} />; }
`;

describe.each<BackendName>(['typescript', 'tsrs'])(
  'data handed on to a place that names more of it, on %s',
  (backend) => {
    let result: CheckResult;
    beforeAll(async () => {
      result = await checkProject(SDL, { 'image.tsx': IMAGE, 'App.tsx': APP }, backend);
    }, compileLimit(6));
    /** What the query selects, without what every query has. */
    const fields = (name: string) =>
      result.operations
        .find((each) => each.name === `App_${name}Query`)!
        .document.replace(/#.*|__typename/g, '')
        .replace(/\s+/g, ' ')
        .trim();

    it('is no error', () => {
      expect(result.diagnostics.map((each) => `${each.line}: ${each.code}: ${each.message}`)).toEqual([]);
    });

    it.each(Object.entries(HANDS))('%s', (name, { more }) => {
      const asked = fields(`Has${name}`);
      expect(asked.match(/imageUrl|bio|host/g) ?? []).toEqual(more);
      expect(asked).toContain('name');
    });

    it('the props spread whole, the items of a list, an object below, a member of it', () => {
      expect(fields('HasProps')).toContain('imageUrl');
      expect(fields('HasRows')).toContain('imageUrl');
      expect(fields('HasBelow')).toMatch(/owner \{[^}]*imageUrl/);
      expect(fields('HasNested')).toMatch(/host \{[^}]*bio/);
    });

    it('kept in a const of the component that starts the query', () => {
      expect(fields('Here')).toContain('imageUrl');
    });
  },
);
