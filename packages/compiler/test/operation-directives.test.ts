/**
 * The config's `operationDirectives` (fixtures/directives): a directive of the schema declared on
 * operations (`@inContext` on QUERY | MUTATION, `@shop` also on SUBSCRIPTION, with a required `id`)
 * is written on every operation of those kinds, each argument the config names a variable
 * `$<directive>_<argument>` declared after the operation's own. The documents TactiQL writes itself
 * carry them too: feed pages, pages by node(id:), a query by an object's key, a `<Later>` retry.
 * Codegen types their values (`connect({ directives })`); the config is checked against the schema.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSchema, parse, validate } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  Compiler,
  generatedFiles,
  manifestOf,
  renderSnapshot,
  resolveConfig,
  snapshotOf,
  type LinkedOperation,
  type TactiqlConfig,
} from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'directives');
const schema = buildSchema(readFileSync(join(root, 'schema.graphql'), 'utf8'));
const DIRECTIVES = { inContext: ['country', 'language'], shop: ['id'] };
const config = (more: Partial<TactiqlConfig> = {}) =>
  resolveConfig({ root, schema: 'schema.graphql', operationDirectives: DIRECTIVES, ...more });
/** The operation's first line: its variables and directives. */
const head = (document: string) => document.slice(0, document.indexOf(' {'));
const IN_CONTEXT = '$inContext_country: CountryCode, $inContext_language: LanguageCode';
const WRITTEN = '@inContext(country: $inContext_country, language: $inContext_language) @shop(id: $shop_id)';

// One checker: what is tested is decided from the config, the schema and the linked operations. The analysis under it is
// compared on both by the feeds, again, later and own-results tests.
describe('operation directives', () => {
  let compiler: Compiler;
  let operations: readonly LinkedOperation[];
  const named = (name: string) => operations.find((operation) => operation.name === name)!;
  beforeAll(async () => {
    compiler = await Compiler.create(config({ backend: 'typescript' }));
    const result = compiler.check();
    expect(result.diagnostics).toEqual([]);
    operations = result.operations;
  }, compileLimit(3));
  afterAll(() => compiler.close());

  it("writes each directive on every operation of the kinds it is declared for, its arguments as variables after the operation's own", () => {
    expect(Object.fromEntries(operations.map((operation) => [operation.name, head(operation.document)]))).toEqual({
      clash_ClashQuery:
        `query clash_ClashQuery($inContext_country: ID!, $inContext_country_2: CountryCode, $inContext_language: LanguageCode, $shop_id: ID!) ` +
        '@inContext(country: $inContext_country_2, language: $inContext_language) @shop(id: $shop_id)',
      // Pages of a feed, and of a nested feed by node(id:): documents TactiQL writes itself.
      feed_Products_feedPagesQuery: `query feed_Products_feedPagesQuery($after: String, ${IN_CONTEXT}, $shop_id: ID!) ${WRITTEN}`,
      questions_Feed_feedPagesQuery: `query questions_Feed_feedPagesQuery($id: ID!, $after: String, ${IN_CONTEXT}, $shop_id: ID!) ${WRITTEN}`,
      questions_QuestionsQuery: `query questions_QuestionsQuery($id: ID!, ${IN_CONTEXT}, $shop_id: ID!) ${WRITTEN}`,
      keyed_RowQuery: `query keyed_RowQuery(${IN_CONTEXT}, $shop_id: ID!) ${WRITTEN}`,
      // An object read again by its key.
      keyed_PriceQuery: `query keyed_PriceQuery($id: ID!, $keyed: Boolean!, ${IN_CONTEXT}, $shop_id: ID!) ${WRITTEN}`,
      page_ProductPageQuery: `query page_ProductPageQuery($id: ID!, ${IN_CONTEXT}, $shop_id: ID!) ${WRITTEN}`,
      writes_rename_renameMutation: `mutation writes_rename_renameMutation($id: ID!, ${IN_CONTEXT}, $shop_id: ID!) ${WRITTEN}`,
      // Only @shop is declared on SUBSCRIPTION.
      writes_Rename_priceChangedSubscription:
        'subscription writes_Rename_priceChangedSubscription($id: ID!, $shop_id: ID!) @shop(id: $shop_id)',
    });
    // Each a valid operation of the schema: the variables' types are the arguments'.
    for (const operation of operations)
      expect(validate(schema, parse(operation.document)).map(String), operation.name).toEqual([]);
  });

  it("keeps the operation's own variables apart: the code gives those, the client the directives'", () => {
    // A variable of the code that has the name a directive's would: the directive's is numbered.
    expect(named('clash_ClashQuery').variables.map((variable) => variable.name)).toEqual(['inContext_country']);
    expect(named('clash_ClashQuery').directiveVariables).toEqual([
      { name: 'inContext_country_2', directive: 'inContext', argument: 'country', type: 'CountryCode' },
      { name: 'inContext_language', directive: 'inContext', argument: 'language', type: 'LanguageCode' },
      { name: 'shop_id', directive: 'shop', argument: 'id', type: 'ID!' },
    ]);
    expect(named('page_ProductPageQuery').variables.map((variable) => variable.name)).toEqual(['id']);
    expect(named('writes_Rename_priceChangedSubscription').directiveVariables).toEqual([
      { name: 'shop_id', directive: 'shop', argument: 'id', type: 'ID!' },
    ]);
  });

  it("a <Later> retry writes them as its query does; its variables of the query are still only its fragment's", () => {
    const [way] = named('page_ProductPageQuery').retries!;
    expect(head(way!.retry!.document)).toBe(
      `query page_ProductPage_Reviews_retry($key: ID!, ${IN_CONTEXT}, $shop_id: ID!) ${WRITTEN}`,
    );
    expect(way!.retry!.variables).toEqual([]);
    expect(validate(schema, parse(way!.retry!.document)).map(String)).toEqual([]);
  });

  it('each compiled artifact names its directive variables for the runtime, the documents TactiQL writes too', () => {
    const IDS = {
      inContext_country: ['inContext', 'country'],
      inContext_language: ['inContext', 'language'],
      shop_id: ['shop', 'id'],
    };
    // `"name":"<operation>","id":"<sha>","directives":{...}` in each module's compiled code.
    const directivesIn = (file: string) =>
      Object.fromEntries(
        [
          ...(compiler.transform(join(root, 'src', 'directives', file))?.code ?? '').matchAll(
            /"name":"(\w+)","id":"[0-9a-f]+"(?:,"directives":(\{[^}]*\}))?/g,
          ),
        ].map(([, name, found]) => [name!, found && JSON.parse(found)]),
      );
    expect(directivesIn('page.tsx')).toEqual({ page_ProductPageQuery: IDS, page_ProductPage_Reviews_retry: IDS });
    expect(directivesIn('feed.tsx')).toEqual({ feed_Products_feedPagesQuery: IDS });
    expect(directivesIn('questions.tsx')).toEqual({
      questions_QuestionsQuery: IDS,
      questions_Feed_feedPagesQuery: IDS,
    });
    expect(directivesIn('keyed.tsx')).toEqual({ keyed_RowQuery: IDS, keyed_PriceQuery: IDS });
    expect(directivesIn('writes.tsx')).toEqual({
      writes_rename_renameMutation: IDS,
      writes_Rename_priceChangedSubscription: { shop_id: ['shop', 'id'] },
    });
    expect(directivesIn('clash.tsx')).toEqual({
      clash_ClashQuery: {
        inContext_country_2: ['inContext', 'country'],
        inContext_language: ['inContext', 'language'],
        shop_id: ['shop', 'id'],
      },
    });
  });

  it('the persisted manifest keeps its shape: id → the document as sent, directives included', () => {
    const manifest = manifestOf(operations);
    for (const [id, document] of Object.entries(manifest)) {
      expect(id).toMatch(/^[0-9a-f]{64}$/);
      expect(typeof document).toBe('string');
    }
    expect(manifest[named('page_ProductPageQuery').id]).toContain(WRITTEN);
    expect(manifest[named('page_ProductPageQuery').retries![0]!.retry!.id]).toContain(WRITTEN);
  });

  it("the snapshot's signature of each operation shows them", () => {
    const lines = renderSnapshot(snapshotOf(compiler, operations)).split('\n');
    expect(lines).toContain(`query page_ProductPageQuery($id: ID!, ${IN_CONTEXT}, $shop_id: ID!) ${WRITTEN} {`);
    expect(lines).toContain(
      'subscription writes_Rename_priceChangedSubscription($id: ID!, $shop_id: ID!) @shop(id: $shop_id) {',
    );
  });
});

describe("the config's operationDirectives", () => {
  it(
    'without it, no operation has a directive of its own',
    async () => {
      const plain = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql' }));
      try {
        const { operations } = plain.check();
        expect(operations.map((operation) => head(operation.document)).filter((line) => line.includes('@'))).toEqual(
          [],
        );
        expect(operations.some((operation) => operation.directiveVariables)).toBe(false);
      } finally {
        plain.close();
      }
    },
    compileLimit(3),
  );

  it('codegen types the values connect takes: an argument the schema requires is required, a directive with one too', () => {
    const code = generatedFiles(config())[0]!.code;
    expect(code).toContain(
      'export interface $Directives {\n' +
        '  readonly inContext?: { readonly country?: CountryCode | null; readonly language?: LanguageCode | null };\n' +
        '  readonly shop: { readonly id: string };\n' +
        '}\nexport type Directives = $Directives;\n',
    );
    expect(code).toContain('Exclude<O, $Client> & { directives: $Directives } : never)');
    // Only optional arguments: `directives` may be left out.
    const optional = generatedFiles(
      config({ operationDirectives: { inContext: ['country'], shop: ['id', 'preview'] } }),
    )[0]!.code;
    expect(optional).toContain('  readonly shop: { readonly id: string; readonly preview?: boolean | null };\n');
    expect(generatedFiles(config({ operationDirectives: { inContext: ['country'] } }))[0]!.code).toContain(
      'Exclude<O, $Client> & { directives?: $Directives } : never)',
    );
    // The api's type carries them, for <Hydrate api> to require `directives` (in the types only).
    expect(code).toContain("  readonly '~directives'?: $Directives;\n");
    // A client the app made itself is given them with it: connect(client, { directives }).
    expect(code).toContain('  (client: $Client, options: { directives: $Directives }): $Api;\n');
    // api.setDirectives(values) takes the same values as connect.
    expect(code).toContain('  setDirectives(values: $Directives): void;\n}\n');
    // One call's own values (startQuery(..., { directives })): any of the arguments, each optional.
    expect(code).toContain(
      'export type $DirectivesFor = { readonly [D in keyof $Directives]?: { readonly [A in keyof NonNullable<$Directives[D]>]?: NonNullable<$Directives[D]>[A] } };\n',
    );
    expect(code).toContain('QueryOptions as $QueryOptionsOf');
    expect(code).toContain('type $QueryOptions = $WithDirectives<$QueryOptionsOf>;\n');
    expect(code).toContain(
      'type $MutationOptions<O = never, T extends string = string, P = never, R extends $EntityRef<T> = $EntityRef<T>> = $WithDirectives<$MutationOptionsOf<O, T, P, R>>;\n',
    );
    expect(code).toContain(
      'type $SubscriptionOptions<T extends string = string> = $WithDirectives<$SubscriptionOptionsOf<T>>;\n',
    );
    const live = generatedFiles(config({ signals: true }))[0]!.code;
    expect(live).toContain('LiveOptions as $LiveOptionsOf');
    expect(live).toContain('type $LiveOptions = $WithDirectives<$LiveOptionsOf>;\n');
    // mockClient(fixture, { directives }) takes the same values.
    const testing = generatedFiles(config()).find((file) => file.path.endsWith('.testing.ts'))!.code;
    expect(testing).toContain("$Directives } from './graphql.js';\n");
    expect(testing).toContain('export const mockClient = bindMockClient<ClientFixture, $Directives>(table);\n');
    expect(code).toContain("$Rest<P, Pick<$FetchOptions, 'signal' | 'directives'>>): globalThis.Promise<void>;\n");
    // Without the config, nothing.
    const plain = generatedFiles(resolveConfig({ root, schema: 'schema.graphql' }))[0]!.code;
    expect(plain).not.toMatch(/directives/i);
    expect(plain).toContain("$Rest<P, Pick<$FetchOptions, 'signal'>>): globalThis.Promise<void>;\n");
    expect(
      generatedFiles(resolveConfig({ root, schema: 'schema.graphql' })).find((file) =>
        file.path.endsWith('.testing.ts'),
      )!.code,
    ).not.toContain('Directives');
  });

  it('is checked against the schema, each error saying what the schema has', () => {
    const fails = (operationDirectives: Record<string, string[]>) => () =>
      generatedFiles(config({ operationDirectives }));
    const declared =
      "The schema's operation directives: @inContext (QUERY, MUTATION), @shop (QUERY, MUTATION, SUBSCRIPTION).";
    expect(fails({ inContxt: ['country'] })).toThrow(
      `tactiql: the config's operationDirectives names @inContxt, which the schema does not declare (the nearest is "inContext"). ${declared}`,
    );
    expect(fails({ costs: ['weight'] })).toThrow(
      `tactiql: the config's operationDirectives names @costs, which the schema does not declare. ${declared}`,
    );
    expect(fails({ cost: ['weight'] })).toThrow(
      `tactiql: the config's operationDirectives names @cost, which the schema declares on FIELD_DEFINITION, not on an operation. ${declared}`,
    );
    expect(fails({ inContext: ['currency'] })).toThrow(
      'tactiql: the config\'s operationDirectives.inContext names "currency", which @inContext does not take. Its arguments: country: CountryCode, language: LanguageCode, region: String.',
    );
    expect(fails({ inContext: ['countyr'] })).toThrow(
      'tactiql: the config\'s operationDirectives.inContext names "countyr", which @inContext does not take (the nearest is "country"). Its arguments: country: CountryCode, language: LanguageCode, region: String.',
    );
    expect(fails({ shop: ['preview'] })).toThrow(
      "tactiql: @shop requires id (ID!), which the config's operationDirectives.shop does not name: an operation without it is invalid. Name it: operationDirectives: { shop: ['preview', 'id'] }.",
    );
    // The shape, when the config is read.
    expect(() =>
      resolveConfig({ root, schema: 'schema.graphql', operationDirectives: { '@inContext': ['country'] } }),
    ).toThrow(
      'tactiql: "operationDirectives" names "@inContext". Name the directive without "@": operationDirectives: { inContext: [...] }.',
    );
    expect(() =>
      resolveConfig({ root, schema: 'schema.graphql', operationDirectives: { inContext: 'country' as never } }),
    ).toThrow(
      'tactiql: "operationDirectives" gives inContext "country". Give it the names of the arguments to send, [] for none: operationDirectives: { inContext: [\'country\', \'language\'] }.',
    );
    expect(() =>
      resolveConfig({ root, schema: 'schema.graphql', operationDirectives: ['inContext'] as never }),
    ).toThrow(
      'tactiql: "operationDirectives" is ["inContext"]. It names directives of the schema with the arguments to send: operationDirectives: { inContext: [\'country\', \'language\'] }.',
    );
  });
});
