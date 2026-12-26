/** The generated schema module: executors, definitions, scalars, optimistic values and the names it keeps apart. */
import { describe, expect, it } from 'vitest';
import { SchemaModel, convertedScalarsNote, generateSchemaModule } from '../src/index.ts';

describe('schema module', () => {
  const generate = (sdl: string) =>
    generateSchemaModule(SchemaModel.fromSDL(sdl), { runtime: '@tactiql/runtime/react' });

  it('generates no executors for a query-only schema', () => {
    const code = generate('type Query { hello: String }');
    expect(code).not.toMatch(/Mutation|Subscription/);
    expect(code.split('\n').slice(2, 5).join('\n')).toMatchInlineSnapshot(`
      "import { defineQuery as $defineQuery, definePages as $definePages, connect as $connect } from "@tactiql/runtime";
      import { startQuery as $startQuery, useAction as $useAction, startPages as $startPages, refetch as $refetch, errorsOf as $errorsOf, isStale as $isStale, isRefreshing as $isRefreshing } from "@tactiql/runtime/react";
      import type { FetchOptions as $FetchOptions, WatchState as $WatchState, Watching as $Watching, Pages as $Pages, PreviousPages as $PreviousPages, PagesOptions as $PagesOptions, QueryErrorEntry as $QueryErrorEntry, QueryOptions as $QueryOptions, RefetchOptions as $RefetchOptions, Client as $Client } from "@tactiql/runtime/react";"
    `);
  });

  it('generates startPages and refetch next to startQuery', () => {
    const code = generate('type Query { hello: String }');
    expect(code.slice(code.indexOf('/**\n * Starts a query'))).toMatchInlineSnapshot(`
      "/**
       * Starts a query. Read fields off the returned object like plain data: the tactiql
       * compiler follows what you read and builds the GraphQL operation from it. Given a
       * definition and its argument, runs the definition and returns what its callback returns.
       * Given an object of the schema (\`startQuery(todo)\`), reads it again by its key in a request
       * of its own, sent when the component mounts: what is read from the result is asked there.
       */
      export const startQuery: {
        (options?: $QueryOptions & $ListOptions): Query;
        <R, P extends $Params>(definition: $QueryDefinition<R, P>, ...rest: $Rest<P, $QueryOptions>): R;
        <T extends { readonly __typename: string }>(object: T, options?: $QueryOptions): T;
      } = $startQuery as never;

      /** What \`startPages()\` returns: the pages loaded so far, and how to load the next one. */
      export type Pages<T> = $Pages<T>;

      /**
       * Reads one list page by page. \`page\` reads one page from its query, given the page
       * parameter (the first page gets the parameter's default); \`next\` returns the parameter
       * of the page after a page, or \`null\` or \`undefined\` when there is none. Write both inline.
       * Given schema data first (\`startPages(issue, (issue, after = null) => issue.comments({ first: 10, after }), next)\`),
       * the first page comes with the query that data comes from, and later pages are read through the entity's
       * key: \`node(id:)\`, the config's \`refetch\` field for its type, or \`refetchFrom\`. Given a definition of
       * \`definePages()\` and its argument, reads that list.
       */
      export const startPages: {
        <R, P extends $Params>(definition: $PreviousPagesDefinition<R, P>, ...rest: $Rest<P, $PagesOptions>): $PreviousPages<R>;
        <R, P extends $Params>(definition: $PagesDefinition<R, P>, ...rest: $Rest<P, $PagesOptions>): Pages<R>;
        <F extends (query: Query) => unknown, T extends $Paging<F>>(page: F, next: T, options?: $PagesOptions): $ByDirection<T, Pages<ReturnType<F>>, $PreviousPages<ReturnType<F>>>;
        <S extends object, F extends (source: S) => unknown, T extends $Paging<F>>(source: S, page: F, next: T, options?: $PagesOptions & { refetchFrom?: (query: Query) => S | null | undefined }): $ByDirection<T, Pages<ReturnType<F>>, $PreviousPages<ReturnType<F>>>;
      } = $startPages as never;

      /**
       * Runs what \`startQuery()\` or \`startPages()\` returned again, keeping the data on screen
       * until the fresh data is in. Call it from an event handler or an effect.
       */
      export const refetch: (target: unknown, options?: $RefetchOptions) => globalThis.Promise<void> = $refetch as never;

      /**
       * The GraphQL errors of the result the data of a query (or the pages of a feed) came from, by field
       * names. Only for a query started with \`{ partial: true }\`: without it, a result with errors throws.
       */
      export const errorsOf: (target: unknown) => readonly $QueryErrorEntry[] = $errorsOf as never;

      /** Whether a query started with \`{ keepPrevious: true }\` shows the data of earlier arguments while new data loads. */
      export const isStale: (target: unknown) => boolean = $isStale as never;

      /**
       * Whether the network is being asked again for the arguments a query (or feed) shows, from the request
       * going out until its answer is in: after a mutation, \`refetch()\`, \`cache-and-network\`. Not for a poll,
       * a first load, \`loadMore()\`, nor while \`isStale\` shows data of earlier arguments.
       */
      export const isRefreshing: (target: unknown) => boolean = $isRefreshing as never;

      /** Runs definitions, ad-hoc queries, mutations and subscriptions on a urql client: \`connect(client)\`. */
      export interface $Api {
        readonly client: $Client;
        /**
         * Starts the definition's request unless the cache has it. Resolves when the result is
         * cached; rejects only when \`signal\` aborts. Call it from a loader or an event handler,
         * not while rendering.
         */
        preload<R, P extends $Params>(definition: $QueryDefinition<R, P> | $PagesDefinition<R, P>, ...rest: $Rest<P, Pick<$FetchOptions, 'signal'>>): globalThis.Promise<void>;
        /** Runs the definition (\`network-only\` unless \`requestPolicy\` says otherwise); rejects with \`CombinedError\` on any error, and with \`signal\`'s reason when it aborts. */
        fetch<R, P extends $Params>(definition: $QueryDefinition<R, P>, ...rest: $Rest<P, $FetchOptions>): globalThis.Promise<R>;
        /** An operation of its own, written inline: values it captures are variables, evaluated at the call. */
        query<R>(callback: (query: Query) => R, options?: $FetchOptions): globalThis.Promise<R>;
        /**
         * The pages of a feed definition, one request each (\`network-only\` unless \`requestPolicy\` says otherwise), as
         * \`for await (const page of api.pages(definition, arg))\` reads them. Stops after the last page or when the loop is
         * left; a failed page rejects with \`CombinedError\`, and \`signal\` aborting with its reason.
         */
        pages<R, P extends $Params>(definition: $PagesDefinition<R, P>, ...rest: $Rest<P, $FetchOptions>): globalThis.AsyncIterable<R>;
        /** Calls the listener with \`{ data, loading, error }\` as the definition's result changes; returns what stops it. */
        watch<R, P extends $Params>(definition: $QueryDefinition<R, P>, ...rest: $Listen<P, (state: $WatchState<R>) => void>): $Watching<P extends [] ? undefined : P[0]>;
        /** Applies a mutation result this client did not send (a server action returned it) to what is on screen. */
        accept(result: unknown, options?: { refetch?: readonly string[]; keyFields?: readonly string[]; keys?: Readonly<Record<string, readonly string[] | null>> }): void;
      }
      export type Api = $Api;

      /**
       * Binds definitions and operations to a urql client; the same client gives the same object.
       * Given options (\`connect({ url })\`), it makes the client: one \`<Hydrate>\` can send what it fetched from.
       */
      export const connect: (client: $Client | (typeof $connect extends (client: infer O) => unknown ? Exclude<O, $Client> : never)) => $Api = $connect as never;
      "
    `);
    // A schema type called `Pages` keeps its name.
    const clash = generate('type Query { pages: Pages } type Pages { count: Int }');
    expect(clash).not.toMatch(/export type Pages</);
    expect(clash).toMatch(/export type Pages = \{\n  readonly __typename: 'Pages';/);
    expect(clash).toMatch(/: \$ByDirection<T, \$Pages<ReturnType<F>>, \$PreviousPages<ReturnType<F>>>;/);
  });

  it('exports a type for each custom scalar the config types', () => {
    const code = generateSchemaModule(
      SchemaModel.fromSDL(`
        "A point on the map."
        scalar GeoPoint
        scalar DateTime
        scalar Date
        scalar Loose
        type Query { at: GeoPoint! when: DateTime day: Date loose: Loose id: ID }
      `),
      {
        runtime: '@tactiql/runtime/react',
        scalars: {
          GeoPoint: '{ readonly lat: number; readonly lng: number }',
          DateTime: 'string',
          Date: 'Date',
          ID: 'string',
        },
      },
    );
    expect(code).toContain(
      '/** A point on the map. */\nexport type GeoPoint = { readonly lat: number; readonly lng: number };\n',
    );
    expect(code).toContain('export type DateTime = string;\n');
    // Fields spell the type out, as before.
    expect(code).toContain('readonly when: string | null;');
    // An alias of itself would not compile; a scalar the config leaves out is typed unknown, without a name; built-in scalars keep none.
    expect(code).not.toMatch(/export type (Date|Loose|ID) =/);
  });

  it('notes a custom scalar typed as something JSON does not have', () => {
    const schema = SchemaModel.fromSDL(
      'scalar DateTime scalar Link scalar Json type Query { at: DateTime link: Link json: Json }',
    );
    expect(convertedScalarsNote(schema, { DateTime: 'Date' })).toBe(
      '"scalars" types DateTime as Date, which JSON does not have: a component gets what the server sends (a string, say), and what it does with a Date throws. ' +
        "Type it as sent, scalars: { DateTime: 'string' }, and convert it where it is used (new Date(value)). Right as it is only when an exchange of the app's client converts it.",
    );
    const held = (type: string) => /as ([\w.]+), which/.exec(convertedScalarsNote(schema, { Json: type }) ?? '')?.[1];
    expect(
      [
        'Date | null',
        '{ at: Date }',
        'Date[]',
        'Map<string, number>',
        'ReadonlySet<string>',
        'bigint',
        'Temporal.Instant',
        '{ link: URL }',
      ].map(held),
    ).toEqual(['Date', 'Date', 'Date', 'Map', 'ReadonlySet', 'bigint', 'Temporal.Instant', 'URL']);
    // A name of the project, a key or a text of that name, a scalar the schema does not have.
    expect(
      [
        'string',
        'DateString',
        '{ Date: string; URL?: string }',
        '\'Date\' | "Map"',
        'Record<string, unknown>',
        'Mapped',
      ].map(held),
    ).toEqual(Array(6).fill(undefined));
    expect(convertedScalarsNote(schema, { Gone: 'Date', ID: 'Date' })).toBeUndefined();
    expect(convertedScalarsNote(schema, undefined)).toBeUndefined();
  });

  it('generates definitions and connect without hooks for @tactiql/runtime', () => {
    const code = generateSchemaModule(
      SchemaModel.fromSDL('type Query { hello: String } type Mutation { touch: Int } type Subscription { tick: Int }'),
      { runtime: '@tactiql/runtime' },
    );
    expect(code.split('\n').slice(2, 4).join('\n')).toMatchInlineSnapshot(`
      "import { defineQuery as $defineQuery, definePages as $definePages, connect as $connect } from "@tactiql/runtime";
      import type { FetchOptions as $FetchOptions, WatchState as $WatchState, Watching as $Watching, Client as $Client, MutationOptions as $MutationOptions, EntityRef as $EntityRef, StreamOptions as $StreamOptions } from "@tactiql/runtime";"
    `);
    expect(code).toContain('export const defineQuery');
    expect(code).toContain('export const connect');
    expect(code).not.toMatch(/startQuery|startPages|startMutation|startSubscription|\brefetch\b(?!\?:)/);
    // The view-only exports need a component tree: none of them without a view library.
    expect(code).not.toMatch(/QueryBoundary|useAction|errorsOf|isStale|QueryOptions|PagesOptions/);
  });

  it('generates executors for mutation and subscription roots', () => {
    const code = generate(`
      type Query { hello: String }
      type Todo { id: ID! }
      type Mutation {
        "Adds a todo."
        addTodo(text: String!): Todo!
        clearCompleted: Int
        touch(id: ID): Todo
      }
      type Subscription {
        todoAdded(listId: ID!): Todo!
        tick: Int
        latest(listId: ID): [Todo!]
      }
    `);
    expect(code.split('\n').slice(2, 5).join('\n')).toMatchInlineSnapshot(`
      "import { defineQuery as $defineQuery, definePages as $definePages, connect as $connect } from "@tactiql/runtime";
      import { startQuery as $startQuery, useAction as $useAction, startPages as $startPages, refetch as $refetch, errorsOf as $errorsOf, isStale as $isStale, isRefreshing as $isRefreshing, startMutation as $startMutation, startSubscription as $startSubscription } from "@tactiql/runtime/react";
      import type { FetchOptions as $FetchOptions, WatchState as $WatchState, Watching as $Watching, Pages as $Pages, PreviousPages as $PreviousPages, PagesOptions as $PagesOptions, QueryErrorEntry as $QueryErrorEntry, QueryOptions as $QueryOptions, RefetchOptions as $RefetchOptions, Client as $Client, MutationOptions as $MutationOptions, EntityRef as $EntityRef, SubscriptionOptions as $SubscriptionOptions, StreamOptions as $StreamOptions } from "@tactiql/runtime/react";"
    `);
    expect(code.slice(code.indexOf('export interface $Mutation'))).toMatchInlineSnapshot(`
      "export interface $Mutation {
        /** Adds a todo. */
        addTodo(args: { text: string }, options?: $MutationOptions<$OptimisticTodo, $Typename, $Patch | readonly $Patch[], $Ref>): globalThis.Promise<Todo>;
        clearCompleted(options?: $MutationOptions<$OptimisticPatch | readonly $OptimisticPatch[], $Typename, $Patch | readonly $Patch[], $Ref>): globalThis.Promise<number | null>;
        touch(args?: { id?: string | null }, options?: $MutationOptions<$OptimisticTodo, $Typename, $Patch | readonly $Patch[], $Ref>): globalThis.Promise<Todo | null>;
      }

      /** What \`optimistic\` takes on a mutation that returns a scalar: objects that say their type. */
      type $OptimisticPatch = ($OptimisticTodo & { readonly __typename: 'Todo' });
      /** What \`patch\` takes on any mutation: objects that say their type, and the root's own values. */
      type $Patch = $OptimisticPatch | { readonly __typename: 'Query'; readonly hello?: string | null };
      /** What \`optimistic\` takes per object: its key fields, and the fields to show while the mutation runs. */
      type $OptimisticTodo = { readonly __typename?: 'Todo'; readonly id: string };

      /**
       * Returns the mutation executor. Call it while rendering and run mutations with it
       * later, e.g. in an event handler; every call site is one GraphQL mutation.
       */
      export const startMutation: () => $Mutation = $startMutation as never;

      /**
       * Subscribes while rendering: returns the latest event (\`undefined\` until the first one
       * arrives), or what a reducer folds the events into. Calls follow the rules of hooks.
       */
      export interface $Subscription {
        todoAdded<$R>(args: { listId: string }, reducer: (previous: $R | undefined, event: Todo) => $R, options?: $SubscriptionOptions<$Typename>): $R | undefined;
        todoAdded(args: { listId: string }, options?: $SubscriptionOptions<$Typename>): Todo | undefined;
        tick<$R>(reducer: (previous: $R | undefined, event: number | null) => $R, options?: $SubscriptionOptions<$Typename>): $R | undefined;
        tick(options?: $SubscriptionOptions<$Typename>): number | null | undefined;
        latest<$R>(args: { listId?: string | null } | undefined, reducer: (previous: $R | undefined, event: readonly Todo[] | null) => $R, options?: $SubscriptionOptions<$Typename>): $R | undefined;
        latest(args?: { listId?: string | null }, options?: $SubscriptionOptions<$Typename>): readonly Todo[] | null | undefined;
      }

      /** Returns the subscription executor; every call site is one GraphQL subscription. */
      export const startSubscription: () => $Subscription = $startSubscription as never;

      /**
       * Subscriptions of \`connect(client)\`: each call returns an async iterable of the events;
       * breaking out of \`for await\` unsubscribes. Every call site is one GraphQL subscription.
       */
      export interface $SubscriptionStream {
        todoAdded(args: { listId: string }, options?: $StreamOptions<$Typename>): AsyncIterable<Todo>;
        tick(options?: $StreamOptions<$Typename>): AsyncIterable<number | null>;
        latest(args?: { listId?: string | null }, options?: $StreamOptions<$Typename>): AsyncIterable<readonly Todo[] | null>;
      }
      "
    `);
  });

  it('types optimistic values per mutation: key fields required, the rest optional, scalar lists, a field with arguments as a value or a function of them, but no lists of objects with key fields', () => {
    const code = generateSchemaModule(
      SchemaModel.fromSDL(`
        type Query { hello: String }
        interface Node { id: ID! }
        type Todo implements Node { key: ID!, id: ID!, text: String!, tags: [String!]!, owner: User, comments(first: Int): [String!]!, related: [Todo!]! }
        type User implements Node { key: ID!, id: ID!, name: String }
        type Log { line: String! }
        type Mutation { toggle(id: ID!): Todo!, pin(id: ID!): Node, rename: [Todo!]!, log: Log, count: Int! }
      `),
      { runtime: '@tactiql/runtime/react', keyFields: ['key'] },
    );
    expect(
      code.slice(code.indexOf('export interface $Mutation'), code.indexOf('/**\n * Returns the mutation executor')),
    ).toMatchInlineSnapshot(`
      "export interface $Mutation {
        toggle(args: { id: string }, options?: $MutationOptions<$OptimisticTodo, $Typename, $Patch | readonly $Patch[], $Ref>): globalThis.Promise<Todo>;
        pin(args: { id: string }, options?: $MutationOptions<$OptimisticNode, $Typename, $Patch | readonly $Patch[], $Ref>): globalThis.Promise<Node | null>;
        rename(options?: $MutationOptions<never, $Typename, $Patch | readonly $Patch[], $Ref>): globalThis.Promise<readonly Todo[]>;
        log(options?: $MutationOptions<never, $Typename, $Patch | readonly $Patch[], $Ref>): globalThis.Promise<Log | null>;
        count(options?: $MutationOptions<$OptimisticPatch | readonly $OptimisticPatch[], $Typename, $Patch | readonly $Patch[], $Ref>): globalThis.Promise<number>;
      }

      /** What \`optimistic\` takes on a mutation that returns a scalar: objects that say their type. */
      type $OptimisticPatch = ($OptimisticTodo & { readonly __typename: 'Todo' }) | ($OptimisticUser & { readonly __typename: 'User' });
      /** What \`patch\` takes on any mutation: objects that say their type, and the root's own values. */
      type $Patch = $OptimisticPatch | { readonly __typename: 'Query'; readonly hello?: string | null };
      /** What \`optimistic\` takes per object: its key fields, and the fields to show while the mutation runs. */
      type $OptimisticUser = { readonly __typename?: 'User'; readonly key: string; readonly id?: string; readonly name?: string | null };
      type $OptimisticTodo = { readonly __typename?: 'Todo'; readonly key: string; readonly id?: string; readonly text?: string; readonly tags?: readonly string[]; readonly owner?: $OptimisticUser | null; readonly comments?: readonly string[] | ((args: { first?: number | null }) => readonly string[]) };
      type $OptimisticNode = ($OptimisticTodo & { readonly __typename: 'Todo' }) | ($OptimisticUser & { readonly __typename: 'User' });

      "
    `);
  });

  it('types a non-null field whose arguments are all optional as its value and a method, and others as methods', () => {
    const code = generate(`
      type Query { country(code: ID!): Country }
      type Country { name(lang: String): String!, states(first: Int = 10): [State!]!, note(lang: String): String, flag(size: Int!): String! }
      type State { code: String! }
    `);
    expect(code).toContain('  readonly name: $Field<string, { lang?: string | null }>;');
    expect(code).toContain('  readonly states: $Field<readonly State[], { first?: number | null }>;');
    expect(code).toContain('  note(args?: { lang?: string | null }): string | null;');
    expect(code).toContain('  flag(args: { size: number }): string;');
    expect(code).toContain('type $Field<T, Args> = T & ((args?: Args) => T);');
  });

  it('names generated identifiers so that no schema type can shadow them', () => {
    const code = generate(`
      type Query { hello: String }
      enum R { RED }
      type Promise { id: ID! }
      type Mutation { promise: Promise! }
      type Subscription { stringEnum: R }
    `);
    expect(code).toContain("export type R = 'RED';");
    expect(code).toContain(
      '  promise(options?: $MutationOptions<$OptimisticPromise, $Typename, $Patch | readonly $Patch[], $Ref>): globalThis.Promise<Promise>;',
    );
    expect(code).toContain(
      '  stringEnum<$R>(reducer: (previous: $R | undefined, event: R | null) => $R, options?: $SubscriptionOptions<$Typename>): $R | undefined;',
    );
  });
});
