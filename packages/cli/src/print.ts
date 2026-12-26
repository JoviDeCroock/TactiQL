/**
 * `tactiql print`: the operations the compiler writes, with their documents, variables and what asks them again, and
 * `--fixture` for a component's test data.
 */
import { existsSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { mutationAsks, convertedScalarsNote, laterMount, laterMountLine, retryLine, patchAsks, patchLines, patchReaches, keptLines, refetchLines, eventLines, afterMutationLines, compactPlaces, Compiler, fixturesOf, screenFixtureOf, printFragment, rootFieldsOf, SchemaModel, skipCondition, didYouMean, ambientText, companionPath, fieldModules, operationFields, queryOpportunities, readIndex, inProjectOrder, noteProjectScope, operationsIncluding, operationsNamed, modulesNamingOperations, during, questionScope, type LinkedOperation, type ScreenFixture, nearestNames, nearestTypeNames, swapDistance } from '@tactiql/compiler';
import { UsageError } from './errors.ts';
import { Context, ownerOf, routesOf, feedOperations, directiveSource, expressionsOf } from './context.ts';
import { modules } from './project.ts';
import { ignoredGuardLine, fieldJson } from './why.ts';

/** After the queries a mutation's result asks again, what the code can do about them. */
export function askFewer(rows: readonly { readonly outcome: string }[]): string[] {
  return rows.some((row) => row.outcome === 'asked')
    ? ["# to ask fewer: carry in the result what they read, put what the call adds into its list with insert ({ into }), or give the call refetch: false (asks none) or refetch: ['Type'] (only the queries that can hold those types): tactiql agents mutations"]
    : [];
}

/**
 * The operation name a mistyped part of one most likely meant: the one with a stretch of its name
 * fewest edits away (`IssueLst` → `IssueListQuery`, one edit from `IssueList`; a swap of two neighbouring
 * letters is one edit, `swapDistance`), case aside; none further than a third of what was typed.
 */
export function nearestName(typed: string, names: readonly string[]): string | undefined {
  const want = typed.toLowerCase();
  let best: { name: string; edits: number } | undefined;
  for (const name of names) {
    const lower = name.toLowerCase();
    for (let length = Math.max(1, want.length - 2); length <= want.length + 2; length++) {
      for (let start = 0; start + length <= lower.length; start++) {
        const edits = swapDistance(want, lower.slice(start, start + length));
        if (!best || edits < best.edits) best = { name, edits };
      }
    }
  }
  return best && best.edits <= Math.max(1, Math.floor(want.length / 3)) ? best.name : undefined;
}

/** Above this many types, an interface or union every one of whose types an operation holds is named, not listed. */
const LISTED = 12;

/**
 * An operation's typenames as `print` says them: an interface or union all of whose types it can
 * hold, when they are many (`node(id:)` holds every Node), as `any Node (290 types)`, the largest
 * first; the others by name. `--json` lists every one.
 */
export function typenamesText(schema: SchemaModel, typenames: readonly string[], operation: string): string {
  if (typenames.length <= LISTED) return typenames.join(', ');
  const left = new Set(typenames);
  const held = new Set(typenames);
  const groups = Object.values(schema.schema.getTypeMap())
    .filter((type) => !type.name.startsWith('__') && schema.isAbstract(type.name))
    .map((type) => ({ name: type.name, types: schema.possibleTypes(type.name) }))
    .filter(({ types }) => types.length > LISTED && types.every((type) => held.has(type)))
    .sort((a, b) => b.types.length - a.types.length || (a.name < b.name ? -1 : 1));
  const named: string[] = [];
  for (const group of groups) {
    if (!group.types.some((type) => left.has(type))) continue;
    named.push(`any ${group.name} (${group.types.length} types)`);
    for (const type of group.types) left.delete(type);
  }
  if (!named.length) return typenames.join(', ');
  return `${[...named, ...left].join(', ')}; every one: tactiql print ${operation} --json`;
}

/**
 * The functions `print --fixture` prints, for the nearest to a name none has: those whose parameters receive schema data
 * or that read a live query (the owners of the fragments of the modules looked in).
 */
function fixtureNames(compiler: Compiler, paths: ReadonlySet<string> | undefined): string[] {
  const names = new Set<string>();
  for (const file of paths ?? compiler.sourceFiles()) {
    const analysis = compiler.analyze(file);
    for (const fragment of analysis?.fragments.values() ?? []) {
      const owner = analysis!.ownerOf(fragment);
      if (owner.function && !owner.calledBy) names.add(owner.function);
    }
  }
  return [...names];
}

/**
 * `print --fixture <Component>`: a `mock()` call per parameter of the component that
 * receives schema data, a `mockLive()` call per live query it reads (with what the components
 * it renders read of it themselves); for a function that
 * starts a query (there or in what it renders), the `mockClient({ ... })` call that answers
 * them all. Files given narrow where the function is looked for.
 */
export function printFixture(context: Context, compiler: Compiler, component: string, type: string | undefined, files: readonly string[]): number {
  const paths = files.length ? new Set(modules(context, compiler, files)) : undefined;
  const fixtures = fixturesOf(compiler, component, { type }).filter((fixture) => !paths || paths.has(fixture.file));
  // A component that receives data is printed as it is in its module: its screen is that module's.
  const screen = screenFixtureOf(compiler, component, { type, files: paths ? [...paths] : fixtures.length ? [...new Set(fixtures.map((fixture) => fixture.file))] : undefined });
  if (!fixtures.length && !screen) {
    const nearest = nearestNames(component, fixtureNames(compiler, paths));
    const what = 'a component whose parameter has a schema type, that reads a live query, or that starts a query (there or in a component it renders).';
    throw new UsageError(
      `No function named "${component}"${paths ? ` in ${files.join(', ')}` : ''} receives schema data or starts a query` +
        (nearest.length ? `.${didYouMean(nearest)} Name ${what}` : `: name ${what}`),
      'usage', undefined, nearest,
    );
  }
  const types = [...new Set([...fixtures.flatMap((fixture) => fixture.types ?? []), ...(screen?.types ?? [])])];
  if (type !== undefined && !types.includes(type)) {
    const nearest = nearestTypeNames(type, types);
    throw new UsageError(
      types.length
        ? `--type ${type}: no interface or union value ${component} reads can be a ${type}.${didYouMean(nearest)} It can be: ${types.join(', ')}.`
        : `--type ${type}: ${component} reads no value of an interface or union, so there is no type to choose.`,
      'usage', undefined, nearest,
    );
  }
  if (context.json) {
    context.emit({
      ok: true,
      diagnostics: [],
      fixtures: fixtures.map((fixture) => ({ ...fixture, file: context.display(fixture.file) })),
      ...(screen ? {
        screen: {
          ...screen,
          file: context.display(screen.file),
          import: importOfTesting(context, compiler, screen.file),
          // Kept in a const, `satisfies` keeps its literal types (`status: 'OPEN'`), which a const alone widens.
          const: constFixture(screen.code),
          ...(screen.others ? { others: screen.others.map((file) => context.display(file)) } : {}),
          ...(screen.clients ? { clients: screen.clients.map((client) => ({ ...client, file: context.display(client.file), declaredIn: context.display(client.declaredIn) })) } : {}),
        },
      } : {}),
      scope: questionScope(compiler),
    });
    return 0;
  }
  const parts = fixtures.map((fixture) => {
    const prop = fixture.parameter?.property ?? `parameter ${(fixture.parameter?.index ?? 0) + 1}`;
    // A list prop takes a list: the code is one, and the header says so.
    const list = fixture.list ? `, ${prop} is a list${fixture.list > 1 ? ` of ${fixture.list} levels` : ''}` : '';
    const needs = (fixture.needs ?? []).map((need) => `\n// needs a value: ${need}`).join('');
    // What the components it renders read of the same live query themselves is in it too.
    const readers = fixture.readers?.length
      ? `, with what ${fixture.readers.map((reader) => `${reader.component} (${context.display(reader.file)})`).join(', ')} read${fixture.readers.length > 1 ? '' : 's'} of it itself`
      : '';
    return `// ${fixture.fragment} in ${context.display(fixture.file)}${list}${readers}\n${fixture.code}${needs}`;
  });
  if (screen) {
    const needs = (screen.needs ?? []).map((need) => `\n// needs a value: ${need}`).join('');
    parts.push(
      `// ${component} in ${context.display(screen.file)} starts ${screen.operations.join(', ')}: ` +
        `${/^[A-Z]/.test(component) ? `<Provider value={mockClient(fixture)}><${component}${propsText(screen.props ?? [])} /></Provider>, or ` : ''}connect(mockClient(fixture)) where it gets its api\n` +
        propsHint(screen.props ?? []) +
        (screen.others ? `// also a screen of this name in ${screen.others.map((file) => context.display(file)).join(', ')}: name the module to print it\n` : '') +
        clientHint(context, screen.file, screen.clients ?? []) +
        `// ${importOfTesting(context, compiler, screen.file, true)}\n${constFixture(screen.code)}${needs}`,
    );
  }
  // A `new Date()` in it is what the config says, not what a server sends.
  const converted = convertedScalarsNote(compiler.schema, compiler.config.scalars);
  if (converted && /\bnew (Date|URL|RegExp|Map|Set)\(|\b0n\b/.test(parts.join())) parts.push(`// ${converted}`);
  console.log(parts.join('\n\n'));
  return 0;
}

/** The props a screen is rendered with: ` filter={{}}`, `undefined as never` for one the compiler has no value of. */
function propsText(props: NonNullable<ScreenFixture['props']>): string {
  return props.map((prop) => ` ${prop.name}={${prop.value ?? 'undefined as never'}}`).join('');
}

/** A line per prop that sends a variable (which the fixture answers whatever it is) or has no value written for it (which the test provides). */
function propsHint(props: NonNullable<ScreenFixture['props']>): string {
  return props.filter((prop) => prop.variables || prop.value === undefined).map((prop) =>
    `// ${prop.name}: ${prop.type}${prop.value === undefined ? ', which the test provides' : ''}` +
      (prop.variables ? `; sent as ${prop.variables.join(', ')}: the fixture's answer is the same for every value, unless its function reads it\n` : '\n'),
  ).join('');
}

/**
 * For a module-level `connect(client)` the screen's operations run on (a live query, a preload:
 * no Provider reaches them): the test sets the client's signal to the fixture client, as code;
 * a client that is no signal is made one first; a computed one, the test cannot set.
 */
function clientHint(context: Context, screen: string, clients: NonNullable<ScreenFixture['clients']>): string {
  return clients.map((client) => {
    let path = relative(dirname(screen), client.declaredIn).replaceAll('\\', '/').replace(/\.[cm]?tsx?$/, '');
    if (!path.startsWith('.')) path = `./${path}`;
    const set = `// import { ${client.client} } from '${path}';\n// ${client.client}.value = mockClient(fixture);\n`;
    const runs = `// ${context.display(client.file)} runs on ${client.api} = connect(${client.client})`;
    if (client.holds === 'signal') return `${runs}, a signal of the client: the test sets it\n${set}`;
    if (client.holds === 'computed') {
      return `${runs}, computed from other signals, which a test cannot set: the test sets what ${client.client} computes from, ` +
        `or ${client.client} becomes a signal it sets\n`;
    }
    return `${runs}, made once, which no Provider reaches: hold the client in a signal ` +
      `(in ${context.display(client.declaredIn)}: export const ${client.client} = signal(new Client({ ... }))), and the test sets it\n${set}`;
  }).join('');
}

/** The import of the generated `graphql.testing.ts`'s `mockClient` (and `ClientFixture`), from a module next to `file`. */
function importOfTesting(context: Context, compiler: Compiler, file: string, type = false): string {
  const testing = companionPath(compiler.config.output, 'testing');
  let path = relative(dirname(file), testing).replaceAll('\\', '/').replace(/\.[cm]?tsx?$/, '');
  if (!path.startsWith('.')) path = `./${path}`;
  return `import { mockClient${type ? ', type ClientFixture' : ''} } from '${path}';`;
}

/** `mockClient({ ... })` as a const to hand to it: `const fixture = { ... } satisfies ClientFixture;`. */
function constFixture(code: string): string {
  return `const fixture = ${code.slice('mockClient('.length, -1)} satisfies ClientFixture;`;
}

/**
 * Where the first page of a list that comes with its parent is sent, and how later pages
 * read the entity again: `page one comes with IssueQuery; Issue through node(id:)`.
 */
function feedLine(feed: NonNullable<LinkedOperation['feed']>, operations: () => readonly LinkedOperation[]): string {
  // The operations that can be or include the parent, in the order of the project's (see `feedOperations`).
  const all = operations();
  const parents = all.some((operation) => operation.name === feed.parent)
    ? [feed.parent]
    : all.filter((operation) => operation.fragments.some((fragment) => fragment.name === feed.parent || fragment.into?.includes(feed.parent))).map((operation) => operation.name);
  const comes = `page one comes with ${parents.length ? parents.join(', ') : feed.parent}`;
  if (feed.via === 'root') return `${comes}; later pages from the query root`;
  if (feed.via === 'path') return feed.path ? `${comes}; ${feed.type} through the path ${feed.path}` : `later pages read ${feed.type} again by the path each query that selects page one took to it`;
  const how = feed.via === 'node' ? 'node(id:)' : feed.via === 'refetchFrom' ? 'refetchFrom' : `Query.${feed.via.replace(/^config:/, '')} (the config's refetch)`;
  return `${comes}; ${feed.type} through ${how}`;
}

export function print(context: Context, compiler: Compiler, args: readonly string[], withFields: boolean, withOpportunities: boolean): number {
  // An operation's name is a GraphQL name: anything else is a path, from here or from the project's root (see `modules`).
  const isName = (arg: string) => /^[_A-Za-z][_0-9A-Za-z]*$/.test(arg);
  const files = args.filter((arg) => existsSync(resolve(context.cwd, arg)) || (!isName(arg) && existsSync(resolve(compiler.config.root, arg))));
  const names = args.filter((arg) => !files.includes(arg));
  const missing = names.find((name) => !isName(name));
  if (missing) throw new UsageError(`${missing}: no such file. "tactiql print" takes modules of the project, or operation names (a part of one is enough).`);
  const paths = modules(context, compiler, files);
  // Operations asked for by name are found in the modules whose text can make the name (see
  // scope.ts); only when none can is the whole project analysed for them.
  const named = names.length ? operationsNamed(compiler, names) : undefined;
  // A feed read again by each parent's path, asked for by name: never sent, so not among `named` (see `unsent`).
  const unsentFiles = names.length ? modulesNamingOperations(compiler, names).filter((file) =>
    compiler.analyze(file)?.operations.some((operation) => operation.derived && names.some((name) => operation.name.includes(name)))) : [];
  let looked: string | undefined;
  if (names.length && !named && !unsentFiles.length) {
    looked = `No module's text makes an operation name containing ${names.map((name) => `"${name}"`).join(', ')}: analysed the whole project to find one.`;
    noteProjectScope(compiler, looked);
  }
  // Only modules were asked for, or operations found by name: their analysis and what they spread is enough.
  const result = compiler.check(!args.length || (names.length && !named && !unsentFiles.length) ? undefined : [...paths, ...new Set([...(named ?? []).map((operation) => operation.file), ...unsentFiles])]);
  const ok = context.report(result.diagnostics);
  const canonical = new Set(paths.map((path) => compiler.analyze(path)!.file));
  const matching = result.operations.filter(
    (operation) =>
      !args.length || canonical.has(operation.file) || names.some((name) => operation.name.includes(name)),
  );
  // In the order the whole project lists them, as when names were looked for in all of it.
  const selected = names.length ? inProjectOrder(compiler, matching) : matching;
  const unsent = result.unsent.filter((operation) => !args.length || canonical.has(operation.file) || names.some((name) => operation.name.includes(name)));
  // A name no operation's contains is a usage error, as a path that is not there: a typo would
  // otherwise print nothing and exit 0. The diagnostics are reported first: a module that does
  // not compile has no operations.
  const unmatched = names.filter((name) => ![...selected, ...unsent].some((operation) => operation.name.includes(name)));
  if (unmatched.length) {
    const all = compiler.check();
    const known = [...all.operations, ...all.unsent].map((operation) => operation.name);
    const nearest = [...new Set(unmatched.flatMap((name) => nearestName(name, known) ?? []))];
    const listed = !known.length ? ' The project has no operations.' : known.length <= 20 ? ` The operations: ${known.join(', ')}.` : ` The project has ${known.length} operations: tactiql print --json lists them.`;
    throw new UsageError(
      `No operation's name contains ${unmatched.map((name) => `"${name}"`).join(' or ')}.${didYouMean(nearest)}${listed} ` +
        '"tactiql print" takes modules of the project, or operation names (a part of one is enough), and with none prints every operation.',
      'usage', undefined, nearest,
    );
  }
  if (looked && !context.json) context.log(looked);
  const fragments = printedFragments(context, compiler, canonical);

  // Why each field is there: from the reads of the modules the operations are built from,
  // where they land in operations of these names (the index is by name).
  const built = fieldModules(selected);
  const sameNames = () => inProjectOrder(compiler, [...selected, ...(operationsNamed(compiler, [...new Set(selected.map((operation) => operation.name))], true) ?? [])]);
  const reads = !context.json || withFields || withOpportunities ? readIndex(compiler, built, { operations: sameNames() }) : undefined;
  const fieldsOf = (operation: LinkedOperation) => operationFields(compiler, operation, reads!);
  // After a mutation: what each query of the project that can hold its types does (see refetch-rule.ts).
  let queries: readonly LinkedOperation[] | undefined;
  const afterOf = (operation: LinkedOperation) => {
    if (operation.kind !== 'mutation') return undefined;
    queries ??= compiler.check().operations.filter((each) => each.kind === 'query');
    const { cache, rows } = compiler.afterMutation(operation, queries);
    return rows.length ? { cache, rows, others: queries.length - rows.length } : undefined;
  };
  // The types a query of the project can hold, by its name: what `refetch: ['Type']` asks.
  const typenamesOf = (name: string) => {
    queries ??= compiler.check().operations.filter((each) => each.kind === 'query');
    return queries.find((query) => query.name === name)?.typenames ?? [];
  };
  // A mutation call's `patch`: each field it writes, and the queries of the project that read it.
  const patchOf = (operation: LinkedOperation) => {
    if (!operation.patch) return undefined;
    queries ??= compiler.check().operations.filter((each) => each.kind === 'query');
    return patchReaches(compiler.schema, operation.patch, operation.entities, queries);
  };
  const queriesOf = () => (queries ??= compiler.check().operations.filter((each) => each.kind === 'query'));
  const asksOf = (operation: LinkedOperation) => mutationAsks(operation, queriesOf(), patchOf(operation) ?? [], compiler.afterMutation(operation, queriesOf()));
  // A call with its own `refetch`: what queries it leaves alone show that its result does not have.
  const keptOf = (operation: LinkedOperation) => (operation.kind === 'mutation' && operation.refetch ? compiler.keptAfter(operation, queriesOf(), asksOf(operation)) : []);
  // A mutation: what makes a cached result from before it older, per type and per field of `patch`.
  const laterOf = (operation: LinkedOperation) => (operation.kind === 'mutation' ? laterMount(operation.entities, operation, patchOf(operation) ?? []) : undefined);
  // With --fields, the answer is about the operations asked for: it holds when they compiled,
  // whatever errors other modules have (counted in `errors`). It fails when a module given or
  // one they are built from (theirs, their fragments') has an error. Nothing to print is no error:
  // an app or module without operations answers with empty lists, as without --fields.
  const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
  const answered = withFields ? !errors.some((diagnostic) => built.includes(diagnostic.file) || canonical.has(diagnostic.file)) : ok;
  const advice = withOpportunities && answered ? queryOpportunities(compiler, selected, reads!) : undefined;
  // Join on the response path, including aliases. A child read can belong to a different
  // function from the one that selects the list. Show the list itself and how it got here.
  const opportunities = advice && {
    ...advice,
    readerLists: advice.readerLists.map(list => {
      const reasons = reads!.get(list.operation)?.get(list.path) ?? [];
      const sites = reasons.flatMap(reason => {
        if (!('via' in reason) || !reason.via[0] || !list.readBy.includes(reason.via[0])) return [];
        const { file, line, column, via, kind } = reason;
        return [{ file: context.display(file), line, column, via, kind, function: reason.function }];
      });
      return { ...list, sites };
    }),
  };
  if (context.json) {
    context.emit({
      ok: answered,
      ...(opportunities ? { opportunities } : {}),
      ...(withFields ? { errors: errors.length } : {}),
      diagnostics: context.diagnostics(result.diagnostics),
      operations: [...selected.map((operation) => during({ task: 'printing', operation: operation.name, file: operation.file }, () => {
        const after = afterOf(operation);
        return {
          ...context.operation(operation, compiler),
          // A query: the keyed types it can hold, open to other objects or anchored by its arguments.
          ...(operation.places ? compactPlaces(operation.places) : {}),
          // A mutation: what the project's cache asks again after it, per query that can hold its types.
          ...(after ? { afterMutation: { cache: after.cache, queries: after.rows, others: after.others } } : {}),
          // A mutation call's `refetch` as the compiler reads it, and its `patch`: the fields it
          // writes, the queries that read each, and whether each is asked again.
          ...(operation.refetch ? { refetch: operation.refetch } : {}),
          // The types of the objects its `remove` takes out of lists: a query that holds one is asked again.
          ...(operation.removes ? { removes: operation.removes } : {}),
          // A subscription: what queries read of the objects its event holds that the event cannot bring.
          ...(operation.unbrought ? { unbrought: operation.unbrought } : {}),
          // A mutation: per query of the project, whether it is asked again once the call succeeds (the project's cache).
          ...(operation.kind === 'mutation' ? { asks: asksOf(operation) } : {}),
          // A call with its own `refetch`: per query it leaves alone, the fields it shows that the result does not have.
          ...(operation.kind === 'mutation' && keptOf(operation).length ? { kept: keptOf(operation) } : {}),
          ...(operation.patch ? { patch: patchOf(operation)!.map((reach) => ({ ...reach, asks: patchAsks(reach, operation, typenamesOf) })) } : {}),
          // A mutation: what makes a cached result from before it older (a query that mounts later with one asks once).
          ...(laterOf(operation) ? { laterMount: laterOf(operation) } : {}),
          ...(withFields ? { fields: fieldsOf(operation).rows.map((row) => fieldJson(context, row)) } : {}),
          // A query with parts: what a `<Later>`'s retry of each asks, the part alone (its operation, persisted with this one) or the whole query.
          ...(operation.retries?.length ? {
            retries: operation.retries.map((way) => (way.retry
              ? { label: way.label, alone: { operation: way.retry.name, id: way.retry.id, by: way.retry.by, document: way.retry.document } }
              : { label: way.label, whole: way.whole })),
          } : {}),
        };
      })), ...unsent.map((operation) => context.unsent(operation, compiler))],
      fragments,
      // 'project' when a question needed the whole project analysed (see scope.ts).
      scope: questionScope(compiler),
    });
    return answered ? 0 : 1;
  }

  for (const operation of selected) during({ task: 'printing', operation: operation.name, file: operation.file }, () => {
    const lines = [`# ${operation.name} (${operation.kind}) in ${context.display(operation.file)}`, `# id: ${operation.id}`, ...variableLines(context, operation)];
    if (operation.typenames.length) lines.push(`# typenames: ${typenamesText(compiler.schema, operation.typenames, operation.name)}`);
    if (operation.skip) lines.push(`# not sent when ${skipCondition(operation.skip, expressionsOf(operation))}`);
    if (operation.direction === 'previous') {
      lines.push('# a feed read from its end ({ previous }): page one is the newest, loadPrevious() asks the page before the first loaded');
    }
    if (operation.feed) lines.push(`# ${feedLine(operation.feed, () => feedOperations(compiler, operation))}`);
    for (const fragment of operation.fragments) {
      const owner = ownerOf(compiler, fragment);
      const via = owner.readsFrom
        ? owner.context
          ? `, read through ${owner.readsFrom}`
          : `, what it reads from ${owner.live ? `${owner.live}, a live query of the definition ${owner.readsFrom}` : owner.signal ? `the signal ${owner.readsFrom}` : owner.definition ? `the definition ${owner.readsFrom}` : `${owner.readsFrom}()`}`
        : owner.calledBy ? `, what ${owner.calledBy.function} passes to ${owner.calledBy.as}` : '';
      const who = owner.function ? ` (${owner.function}${via})` : '';
      // A caller's reads of a hook's data, and a callback's reads of what it is called
      // with, are merged into the selection, not spread.
      const into = fragment.merged ? ` into ${fragment.into?.length ? fragment.into.join(', ') : operation.name}` : '';
      lines.push(`# ${fragment.merged ? 'merges' : 'includes'} ${fragment.name} from ${context.display(fragment.file)}${who}${into}`);
    }
    if (operation.test) lines.push('# only tests start it: not in the persisted manifest');
    for (const fragment of operation.leftOut ?? []) {
      const owner = ownerOf(compiler, fragment);
      const who = owner.function && owner.function !== '(anonymous)' ? ` (${owner.function})` : '';
      lines.push(`# leaves out ${fragment.name} from ${context.display(fragment.file)}${who}: a test reads what the app fetches and adds nothing (the config's "tests")`);
    }
    // Why a field no read selected is there is commented (never sent).
    const fields = fieldsOf(operation);
    const ignored = fields.ignoredGuards
      ? `# ${fields.ignoredGuards} field${fields.ignoredGuards === 1 ? ' is' : 's are'} fetched whatever their guard says:\n` +
        fields.guards.map(({ guard, paths }) => `#   ${ignoredGuardLine(context, guard)}: ${paths.length === 1 ? paths[0] : `${paths.length} fields`}\n`).join('')
      : '';
    const after = afterOf(operation);
    const mutationField = rootFieldsOf(operation.document)[0]?.field ?? operation.name;
    const patched = patchOf(operation);
    // A call that gives `refetch` says what is asked again, in place of the cache's rule.
    const refetched = operation.kind === 'mutation' && operation.refetch
      ? refetchLines(mutationField, operation, (queries ??= compiler.check().operations.filter((each) => each.kind === 'query')), after?.rows ?? [])
      : undefined;
    // A call that gives `remove` without `refetch`: the queries that hold a removed object are asked again too.
    const removed = operation.kind === 'mutation' && operation.removes?.length && !operation.refetch
      ? `# the call removes ${operation.removes.join(', ')}: a query that holds the removed object is asked again (request log: '${operation.removes[0]} removed')\n`
      : '';
    const later = laterMountLine(laterOf(operation));
    // A subscription whose events go into a list, or out of the lists: what each event does there.
    const events = operation.kind === 'subscription' ? eventLines(mutationField, operation) : [];
    // A query with parts: what a `<Later>`'s retry of each asks.
    const retries = (operation.retries ?? []).map((way) => `# ${retryLine(way)}\n`).join('');
    const asked = (refetched ? `${[...refetched, ...keptLines(keptOf(operation))].join('\n')}\n` : after ? `${[...afterMutationLines(mutationField, after.rows, after.others, after.cache), ...askFewer(after.rows)].join('\n')}\n` : '') + removed +
      events.map((line) => `${line}\n`).join('') +
      (patched?.length ? `${patchLines(mutationField, patched, operation, typenamesOf).join('\n')}\n` : '') + later.map((line) => `${line}\n`).join('') + retries;
    console.log(`${lines.join('\n')}\n${fields.annotated.trimEnd()}\n${ignored}# why each field: tactiql print ${operation.name} --json --fields\n${asked}`);
    if (operation.optimized || operation.names) {
      console.log(`# sent ${[
        ...(operation.optimized ? ['after query optimization'] : []),
        ...(operation.names ? ['with a key for each type of a field that types return differently (the code reads it by its name)'] : []),
      ].join(', ')}\n${operation.sent}\n`);
    }
    // With `fragmentArguments: 'native'` the persisted document differs from what the client sends.
    if (operation.persistedDocument !== operation.sent) {
      console.log(`# persisted (fragment arguments)\n${operation.persistedDocument}`);
    }
  });
  for (const operation of unsent) {
    // Never sent: each query that selects page one has a pages operation of its own.
    const routes = routesOf(compiler, operation);
    const lines = [`# ${operation.name} (${operation.kind}) in ${context.display(operation.file)}`, '# never sent', ...variableLines(context, operation)];
    lines.push(`# ${feedLine(operation.feed, () => feedOperations(compiler, operation))}`);
    lines.push(routes.length ? `# its pages operations: ${routes.join(', ')}` : '# no query selects its page one');
    console.log(`${lines.join('\n')}\n`);
  }
  printFragments(fragments);
  if (opportunities) {
    for (const { field, operations } of opportunities.sharedRoots) {
      console.log(`# ${operations.join(', ')} ask for ${field}. Consider sharing a definition if the values, timing, cache policy and error boundaries agree.`);
    }
    for (const { operation, field, readBy, otherReaders, sites } of opportunities.readerLists) {
      console.log(`# ${operation} fetches ${field} for ${otherReaders.join(', ')} because ${readBy.join(', ')} ${readBy.length === 1 ? 'reads' : 'read'} it. Consider separate definitions if the list is expensive.`);
      for (const { file, line, column, via, kind } of sites) {
        console.log(`#   ${file}:${line}:${column}  ${kind} via ${via.join(' -> ')}`);
      }
    }
    if (!opportunities.sharedRoots.length && !opportunities.readerLists.length) console.log('# No matching roots or lists specific to some readers among the selected queries.');
  }
  if (!selected.length && !unsent.length && !fragments.length) context.log('No operations or fragments match.');
  if (withFields && answered && errors.length) context.log(`${errors.length} error(s) in modules these operations are not built from: tactiql check`);
  return answered ? 0 : 1;
}

/** For `print`: the fragments of the modules asked for, as each is written and as the operations that include it send it. */
function printedFragments(context: Context, compiler: Compiler, canonical: ReadonlySet<string>) {
  // What a module fetches without starting a query is its fragments.
  // Not those no operation can include: a callback's whose reads the compiler follows where
  // it is passed (`pages.flatMap((page) => page.list)`) are in the selection it is called with.
  const written = [...canonical].flatMap((file) => [...compiler.analyze(file)!.fragments.values()]).filter((fragment) => compiler.spreadable(fragment));
  // The operations that include them, for what is sent: a fragment that spreads others
  // is sent with those merged into it, and one with arguments as its specializations.
  // Found by walking up from their modules (see scope.ts), in project order.
  const including = written.length ? operationsIncluding(compiler, written) : [];
  return written.map((fragment) => {
    const owner = ownerOf(compiler, fragment);
    const uses = including.flatMap((operation) =>
      operation.fragments.filter((used) => used.name === fragment.name && used.file === fragment.file).map((used) => ({ operation, used })));
    const sent = new Map<string, string[]>();
    const inlinedIn: string[] = [];
    for (const { operation } of uses) {
      const definitions = sentDefinitions(operation.optimized || operation.names ? operation.sent : operation.document, fragment.name);
      if (operation.optimized && definitions.length < sentDefinitions(operation.document, fragment.name).length) inlinedIn.push(operation.name);
      for (const definition of definitions) {
        sent.set(definition, [...(sent.get(definition) ?? []), operation.name]);
      }
    }
    // Each root the fields landed in, with the operations where it did.
    const landed = new Map<string, string[]>();
    for (const { operation, used } of uses) {
      for (const root of used.into ?? []) landed.set(root, [...(landed.get(root) ?? []), operation.name]);
    }
    const into = [...landed].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([root, operations]) =>
      (operations.length === 1 && operations[0] === root ? root : `${root} (in ${operations.join(', ')})`));
    return {
      name: fragment.name,
      on: fragment.on,
      file: context.display(fragment.file),
      arguments: fragment.arguments.map((arg) => ({ name: arg.name, type: arg.type, use: arg.use })),
      // As written; `sent` holds it as the operations that include it send it.
      document: printFragment(fragment, { keyFields: (type) => compiler.keyFieldsOf(type), keyFragments: (type) => compiler.keyFragmentsOf(type) }),
      sent: [...sent].map(([document, operations]) => ({ document, operations })),
      ...(inlinedIn.length ? { inlinedIn } : {}),
      // What a call reads of a hook's data: merged into the hook's query, not spread.
      ...(fragment.consumer ? { mergedInto: owner.readsFrom ?? fragment.consumer } : {}),
      // The query merged into is a definition's (`defineQuery()`), not a function's.
      ...(fragment.consumer && owner.definition ? { definition: true } : {}),
      // What a component reads from a context: merged into the query of every provider.
      ...(fragment.consumer && owner.context ? { context: fragment.consumer } : {}),
      // What is read from a live query (`api.live(definition)`): merged into the definition's query.
      ...(owner.live ? { live: owner.live } : {}),
      // What is read from a computed signal of another module: merged into the query its function reads from.
      ...(owner.signal ? { signal: true } : {}),
      // What a callback reads of the data it is called with: merged where it is called.
      ...(owner.calledBy ? { calledBy: owner.calledBy } : {}),
      // Where a merged fragment's fields are: the operation, or the fragment as sent.
      ...(into.length ? { into } : {}),
    };
  });
}

/** For `print`: each fragment as it is written or sent, and where a merged one's fields are. */
function printFragments(fragments: ReturnType<typeof printedFragments>): void {
  for (const fragment of fragments) {
    const into = fragment.into ? `: its fields are in ${fragment.into.join(', ')}` : '';
    const merged = fragment.mergedInto
      ? fragment.context
        ? ` (read through ${fragment.context}, merged into the query of every provider${into}; not sent as a fragment)`
        : fragment.signal
          ? ` (read from the signal ${fragment.mergedInto}, merged into the query it reads from${into}; not sent as a fragment)`
          : ` (merged into the query of ${fragment.definition ? `the definition ${fragment.mergedInto}` : `${fragment.mergedInto}()`}${fragment.live ? `, read from the live query ${fragment.live}` : ''}${into}; not sent as a fragment)`
      : fragment.calledBy
        ? ` (merged where ${fragment.calledBy.function} calls ${fragment.calledBy.as}${into}; not sent as a fragment)`
        : fragment.into ? ` (merged where it is spread${into}; not sent as a fragment)` : '';
    if (fragment.inlinedIn) {
      console.log(`# ${fragment.name} in ${fragment.file}, inlined in ${fragment.inlinedIn.join(', ')} (as written)\n${fragment.document}\n`);
      if (!fragment.sent.length) continue;
    }
    if (merged || !fragment.sent.length) {
      const unused = merged ? '' : ' (no operation includes it yet; as written)';
      console.log(`# ${fragment.name} in ${fragment.file}${merged}${unused}\n${fragment.document}\n`);
      continue;
    }
    for (const { document, operations } of fragment.sent) {
      console.log(`# ${fragment.name} in ${fragment.file}, as ${operations.join(', ')} send${operations.length > 1 ? '' : 's'} it\n${document}\n`);
    }
  }
}

/** An operation's variables, as `print` comments them: its own, then those of the config's operation directives. */
function variableLines(context: Context, operation: Pick<LinkedOperation, 'variables' | 'directiveVariables'>): string[] {
  const directives = (operation.directiveVariables ?? []).map((variable) =>
    `# $${variable.name}: ${variable.type} = ${directiveSource(variable)}, from connect({ directives }) (the config's operationDirectives)`);
  return [...ownVariableLines(context, operation.variables), ...directives];
}

function ownVariableLines(context: Context, variables: LinkedOperation['variables']): string[] {
  return variables.map((variable) => {
    // An ambient value: computed where the query starts, read where the fragment is.
    // Printed as the query computes it, by the names its modules export; the reader's own text, when it differs, too.
    const computed = variable.ambient ? ambientText(variable.ambient) : variable.expr;
    const as = computed !== variable.expr ? ` as \`${variable.expr}\`` : '';
    const ambient = variable.ambient ? ` (ambient, read${as} in ${context.display(variable.ambient.file)})` : '';
    return `# $${variable.name}: ${variable.type} = ${computed}${ambient}`;
  });
}

/**
 * The definitions of a fragment in an operation's document: itself, or its
 * specializations (`Name_<hash>`) when it takes arguments.
 */
function sentDefinitions(document: string, name: string): string[] {
  const escaped = name.replace(/[$]/g, '\\$&');
  const head = new RegExp(`^fragment ${escaped}(?:_[0-9a-f]{8,})? on `);
  return document.split(/\n+(?=fragment )/).filter((part) => head.test(part)).map((part) => part.trimEnd());
}
