/**
 * The operation of `startPages`, and the paths its next pages are refetched from.
 */
import { getNamedType } from 'graphql';
import { askedAgain } from '../../link/again.ts';
import type { KeyedQuery } from '../analysis-results.ts';
import type { CallLike, ExecutorMeta, FnNode, KeyedMeta, NestedMeta, NestedPath, PagesMeta, Target } from '../analysis-types.ts';
import { constant, responsePath, shortHash } from '../analyze-functions.ts';
import { IS_TEMPORARY_BINDING, REPORTED } from '../analyze-tables.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { START_PAGES, START_QUERY } from '../../schema/codegen.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { createSelectionSet, type Argument, type JsLiteral, type OperationIR, type RootIR, type SelectionSet } from '../../ir.ts';
import { graphqlName } from '../../project/module-names.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { printArguments } from '../../shared/print.ts';
import { refetchProblem } from '../../schema/schema.ts';
import { StartPlaces } from './start-places.ts';

export abstract class PagesOperations extends StartPlaces {
  /** Functions of `startPages()` rejected for their shape (TACTIQL1063), by node key. */
  protected rejectedPages = new Set<string>();
  /** A `startQuery(todo)` compiles to the runtime's `again` (see `againDeclarations`). */
  protected usesAgain = false;
  protected collected:
    | { accesses: Ast.Node[]; bindings: Ast.BindingElement[]; stores: Ast.BinaryExpression[]; calls: CallLike[]; tags: Ast.TaggedTemplateExpression[]; flows: Ast.Node[]; casts: Ast.Node[]; tests: Ast.Node[] }
    | undefined;
  protected preparing = false;
  /** Collects what `run` works through and creates operations in source order, so that their names do not depend on which module asks for something first. */
  protected abstract prepare(): NonNullable<ModuleAnalysis['collected']>;
  /** Selects field `fieldName` (with the arguments of its call or of `known`) in each target that may be one of `typenames`, and gives the targets below it (in `Selections`). */
  protected abstract selectField(targets: readonly Target[], typenames: readonly string[], fieldName: string, access: Ast.Node, known?: { readonly args: readonly Argument[]; readonly key: string }, structural?: Sync.Symbol): readonly Target[];
  protected abstract operationFor(call: Ast.CallExpression): OperationIR | undefined;
  protected abstract createOperation(call: Ast.CallExpression, type: OperationIR['operation'], suffix: string, rootType: string, executor?: ExecutorMeta, named?: string): OperationIR;
  /** The `startPages()` operation a function is the page function (0) or second function (1) of (in `DefinitionOperations`). */
  protected abstract pagesOf(fn: Ast.Node): { operation: OperationIR; meta: PagesMeta; role: 0 | 1 } | undefined;

  /**
   * `startPages(page, next)`: one query operation, run once per page. Named after the
   * binding it is assigned to (`const feed = ...` in `Feed` is `Feed_feedPagesQuery`),
   * so that two lists in one component get names of their own.
   */
  protected pagesOperation(call: Ast.CallExpression): OperationIR | undefined {
    const k = this.kind;
    const all = call.arguments.map((arg) => this.skipOuter(arg));
    // `startPages(issue, (issue, after = null) => ..., next)`: schema data first, then the two functions.
    const source = all[0] && all[0].kind !== k.SpreadElement && !this.isFunctionLiteral(all[0]) && all[1] && this.isFunctionLiteral(all[1])
      ? call.arguments[0]!
      : undefined;
    const [page, then, options] = source ? all.slice(1) : all;
    const chain = this.pagingOf(then, START_PAGES);
    if (!chain) return undefined;
    const next = chain.fn;
    const plain = !options || (options.kind !== this.kind.SpreadElement && !this.isFunctionLiteral(options));
    if (call.arguments.length > (source ? 4 : 3) || !plain || !page || !next || !this.isFunctionLiteral(page) || !this.isFunctionLiteral(next)) {
      this.report('error', codes.pagesCallbacks, call,
        `${START_PAGES}() takes two functions written inline: the page, (query, after = null) => query.field({ ..., after }), ` +
        'and the parameter of the page after one, (page, after) => ... or undefined (or { previous: (page, before) => ... } for a list ' +
        'read from its end). The compiler builds the query from the first one ' +
        'and computes its variables per page, so it has to see both. For a list that belongs to an entity, its data comes first: ' +
        `${START_PAGES}(issue, (issue, after = null) => issue.comments({ first: 10, after }), next).`);
      return undefined;
    }
    const shape = (fn: Ast.ArrowFunction | Ast.FunctionExpression, what: string): boolean => {
      const flags = fn.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword) || (fn as Ast.FunctionExpression).asteriskToken;
      const rest = fn.parameters.find((parameter) => parameter.dotDotDotToken);
      if (!flags && !rest && fn.parameters.length <= 2) return true;
      this.rejectedPages.add(keyOf(fn));
      this.report('error', codes.pagesShape, rest ?? fn,
        `The ${what} of ${START_PAGES}() must be a plain function of at most two parameters, (query, after) for the page and ` +
        '(page, after) for the next parameter, without rest parameters, async or function*: it runs while rendering, once per page.');
      return false;
    };
    if (!shape(page, 'page function') || !shape(next, 'second function')) return undefined;
    // A source that may be missing has no first page to read: it is narrowed first, where a hook may still run.
    if (source && this.nullishPart(this.typeAt(source))) {
      this.rejectedPages.add(keyOf(page)).add(keyOf(next));
      const text = this.text(source);
      const type = this.withoutNullish(this.typeAt(source));
      const typeName = this.checker.typeToString(type);
      const prop = /^[A-Z]\w*$/.test(typeName) ? `${typeName[0]!.toLowerCase()}${typeName.slice(1)}` : 'item';
      this.report('error', codes.pagesSourceNullable, source,
        `"${text}" may be ${this.nullishPart(this.typeAt(source))} (its type is ${this.checker.typeToString(this.typeAt(source))}), and ${START_PAGES}() ` +
        `reads the list's first page from it and later pages by its key: while it is missing there is no list. Start the feed in a component ` +
        `rendered once it is there, {${text} && <Feed ${prop}={${text}} />}, calling ${START_PAGES}(${prop}, (${prop}, after = null) => ...) in Feed ` +
        `with the prop typed ${typeName}.`);
      return undefined;
    }

    let holder: Ast.Node = call;
    while (holder.parent && (holder.parent.kind === k.ParenthesizedExpression || holder.parent.kind === k.AsExpression ||
      holder.parent.kind === k.SatisfiesExpression || holder.parent.kind === k.NonNullExpression)) holder = holder.parent;
    const declaration = holder.parent?.kind === k.VariableDeclaration ? (holder.parent as Ast.VariableDeclaration) : undefined;
    const binding = declaration?.name.kind === k.Identifier ? `_${graphqlName((declaration.name as Ast.Identifier).text)}` : '';
    const operation = this.createOperation(call, 'query', `${binding}PagesQuery`, this.schema.queryType!);
    const nested = source ? { source, refetchFrom: this.refetchFromIn(options) } : undefined;
    this.operationMeta.get(operation)!.pages = { kind: 'pages', page, next, param: page.parameters[1], nested, stableUnder: this.stableUnderIn(options), ...(chain.previous ? { previous: true } : {}) };
    return operation;
  }

  /**
   * The second argument of `startPages()` and `definePages()`: the function itself, or an object
   * `{ next }` or `{ previous }` holding it (a list read from its end). Undefined once reported:
   * both together (TACTIQL1295), a feed pages one way for now.
   */
  protected pagingOf(then: Ast.Node | undefined, entry: string): { fn: Ast.Node | undefined; previous: boolean } | undefined {
    const k = this.kind;
    if (!then || then.kind !== k.ObjectLiteralExpression) return { fn: then, previous: false };
    const properties = (then as Ast.ObjectLiteralExpression).properties;
    const named = (name: string) => properties.find((property) =>
      property.kind === k.PropertyAssignment && this.nameOfProperty((property as Ast.PropertyAssignment).name) === name) as Ast.PropertyAssignment | undefined;
    const next = named('next');
    const previous = named('previous');
    if (next && previous) {
      this.report('error', codes.pagesBothWays, then,
        `A feed pages one way for now: ${entry}() takes { next } or { previous }, not both. { previous } reads a list from its end ` +
        '(a chat, a log: it opens at the newest entries and loadPrevious() reads older ones); { next } reads it from its start. For both ' +
        'directions around an entry in the middle, start two feeds from its cursor, one with { previous } and one with { next }.',
        { recipe: 'one-direction' });
      return undefined;
    }
    const chosen = properties.length === 1 ? previous ?? next : undefined;
    // Anything else (another property, a method) is not a function the compiler sees: reported as one.
    return { fn: chosen ? this.skipOuter(chosen.initializer) : undefined, previous: !!previous && chosen === previous };
  }

  /** A `startPages()` options' `stableUnder`, as `PagesMeta` has it. */
  protected stableUnderIn(options: Ast.Node | undefined): readonly string[] | 'none' | 'unknown' {
    const k = this.kind;
    if (!options) return 'none';
    if (options.kind !== k.ObjectLiteralExpression) return 'unknown';
    let found: readonly string[] | 'none' | 'unknown' = 'none';
    for (const property of (options as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.SpreadAssignment) return 'unknown';
      if (property.kind === k.ShorthandPropertyAssignment && this.nameOfProperty((property as Ast.ShorthandPropertyAssignment).name) === 'stableUnder') return 'unknown';
      if (property.kind !== k.PropertyAssignment) continue;
      const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
      if (name === undefined) return 'unknown';
      if (name !== 'stableUnder') continue;
      const value = this.skipOuter((property as Ast.PropertyAssignment).initializer);
      if (value.kind !== k.ArrayLiteralExpression) return 'unknown';
      const fields: string[] = [];
      for (const element of (value as Ast.ArrayLiteralExpression).elements) {
        const item = this.skipOuter(element);
        if (item.kind !== k.StringLiteral && item.kind !== k.NoSubstitutionTemplateLiteral) return 'unknown';
        fields.push((item as Ast.StringLiteral).text);
      }
      found = fields;
    }
    return found;
  }

  /** The `refetchFrom` function literal of a nested feed's options object. */
  private refetchFromIn(options: Ast.Node | undefined): Ast.ArrowFunction | Ast.FunctionExpression | undefined {
    const k = this.kind;
    if (!options || options.kind !== k.ObjectLiteralExpression) return undefined;
    for (const property of (options as Ast.ObjectLiteralExpression).properties) {
      if (property.kind !== k.PropertyAssignment || this.nameOfProperty((property as Ast.PropertyAssignment).name) !== 'refetchFrom') continue;
      const value = this.skipOuter((property as Ast.PropertyAssignment).initializer);
      return this.isFunctionLiteral(value) ? (value as Ast.ArrowFunction) : undefined;
    }
    return undefined;
  }

  /** The `refetchFrom` property of a nested feed's options, when it is not a function written there (reported). */
  private refetchFromProperty(options: Ast.Node | undefined): Ast.PropertyAssignment | undefined {
    const k = this.kind;
    if (!options || options.kind !== k.ObjectLiteralExpression) return undefined;
    return (options as Ast.ObjectLiteralExpression).properties.find((property) =>
      (property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment) &&
      this.nameOfProperty((property as Ast.PropertyAssignment).name) === 'refetchFrom') as Ast.PropertyAssignment | undefined;
  }

  /**
   * The refetch path of a nested feed, built once: none for the query root itself; the
   * call's `refetchFrom`; the config's `refetch` field for the type; `node(id:)` for a type
   * that implements Node. Reported at the call when there is none.
   */
  protected nestedPath(operation: OperationIR, meta: PagesMeta): NestedPath | undefined {
    const nested = meta.nested!;
    if (nested.path !== undefined) return nested.path ?? undefined;
    nested.path = null;
    const built = this.buildNestedPath(operation, meta, nested);
    nested.path = built ?? null;
    if (built) {
      const parent = this.resolve(nested.source).targets[0]?.root.name ?? '';
      operation.feed = { path: built.path, keys: built.keys, type: built.type, via: built.via, parent };
    }
    return built;
  }

  /** An expression's text as the object of a member access (`${text}.id`): in parentheses unless a name or a member. */
  private memberBase(node: Ast.Node, text: string): string {
    const k = this.kind;
    const kind = node.kind;
    return kind === k.Identifier || kind === k.PropertyAccessExpression || kind === k.ElementAccessExpression || kind === k.ParenthesizedExpression || kind === k.ThisKeyword
      ? text
      : `(${text})`;
  }

  /** `startQuery(x)` where `x` is typed as an object of the schema (not options, not a definition). */
  protected isKeyedSource(arg: Ast.Node): boolean {
    const k = this.kind;
    const node = this.skipOuter(arg);
    if (node.kind === k.SpreadElement || node.kind === k.ObjectLiteralExpression) return false;
    const carried = this.carriedAt(arg);
    return carried.length > 0 && !carried.includes(this.schema.queryType!);
  }

  /**
   * How `startQuery(todo)` reads `todo` again: its key fields become the variables of a root
   * field that takes them, the config's `refetch` field for the type or `node(id:)`, as later
   * pages of `startPages(author, ...)` are read (see `buildNestedPath`). Reported at the call
   * when there is no way. The root field is under `@include` of a variable that says every key is
   * one the server gave (not `temporaryId()`'s): with one that is not, nothing is sent.
   */
  protected keyedPath(operation: OperationIR): NestedPath | undefined {
    const meta = this.operationMeta.get(operation)!;
    const keyed = meta.keyed!;
    if (keyed.path !== undefined) return keyed.path ?? undefined;
    keyed.path = null;
    const built = this.buildKeyedPath(operation, meta.call, keyed);
    keyed.path = built ?? null;
    return built;
  }

  /** The `startQuery(todo)` calls of this module that compile (see `keyedPath`). */
  keyedQueries(): KeyedQuery[] {
    const out: KeyedQuery[] = [];
    for (const operation of this.operations) {
      const meta = this.operationMeta.get(operation);
      const path = meta?.keyed && this.keyedPath(operation);
      if (!meta?.keyed || !path) continue;
      const fn = this.functionOf(meta.call);
      out.push({
        operation,
        component: (fn && this.functionName(fn as FnNode)) ?? operation.name,
        text: this.text(meta.keyed.source),
        fragments: meta.keyed.fragments ?? [],
        keys: path.keys,
      });
    }
    return out;
  }

  private buildKeyedPath(operation: OperationIR, call: Ast.CallExpression, keyed: KeyedMeta): NestedPath | undefined {
    const { source } = keyed;
    const queryType = this.schema.queryType!;
    const text = this.text(source);
    const fn = this.functionOf(call);
    const own = (fn && this.functionName(fn as FnNode)) ?? 'this component';
    // In a list's callback, one call per item: a hook in a loop.
    if (fn && this.isArrayCallback(fn)) {
      this.report('error', codes.keyedNotHere, call,
        `${START_QUERY}(${text}) runs once per item here, in a callback of the list, and ${START_QUERY}() is a hook, which runs the same ` +
        `number of times on every render. Render each item with a component of its own and call ${START_QUERY}(${text.split('.').pop()}) in it: ` +
        `{items.map((item) => <Row key={item.id} item={item} />)}.`, { recipe: 'row-component' });
      return undefined;
    }
    const value = this.resolve(source);
    const typenames = this.carriedAt(source);
    keyed.fragments = [...new Set(value.targets.flatMap((target) => (target.root.kind === 'fragment' ? [target.root.name] : [])))];
    if (!value.targets.length) {
      if (value.why === REPORTED) return undefined;
      this.report('error', codes.keyedNotHere, source,
        `${START_QUERY}(${text}) reads "${text}" again by its key, and the compiler cannot tell where "${text}" comes from, so not which key ` +
        `to send. Pass schema data ${own} was given: a prop or parameter typed with a schema type (todo: Todo).` + (value.why ? ` (${value.why})` : ''), { recipe: 'given-object' });
      return undefined;
    }
    if (!this.canHoist(source, operation)) {
      this.report('error', codes.keyedNotHere, source,
        `"${text}" must be known where ${START_QUERY}() is called, because its key is what the query sends: pass a prop or parameter of ` +
        `${own}, or a const read from data before the call, without calling functions.`, { recipe: 'given-object' });
      return undefined;
    }
    const type = typenames.length === 1 ? typenames[0]! : this.schema.typeConditionFor(typenames);
    if (!type) {
      this.report('error', codes.keyedNotHere, source, `No GraphQL type covers ${typenames.join(' | ')}, the types "${text}" may be: ` +
        `pass one object of one type.`, { recipe: 'given-object' });
      return undefined;
    }
    const keyless = typenames.find((one) => this.host.keyless(one));
    if (keyless !== undefined) {
      this.report('error', codes.keyedNotHere, call,
        `${START_QUERY}(${text}) reads ${keyless} again by its key, and the config says ${keyless} has none (keys: { ${keyless}: null }), so ` +
        `nothing says which ${keyless} to ask for. Read what ${own} shows from "${text}" itself: it comes with the query of the component ` +
        `that renders ${own}, in the same request.`, { recipe: 'read-with-parent' });
      return undefined;
    }
    // (In parentheses unless a name or a member: `(primary ?? secondary).id`, not `primary ?? secondary.id`.)
    // Anything but a plain name is evaluated once, as the source does: the key variables read the object's binding (see `queryEdit`).
    if (this.skipOuter(source).kind !== this.kind.Identifier) keyed.once ??= this.binding('$tactiql_object');
    const sourceText = keyed.once ?? this.memberBase(source, this.hoistText(source));
    // `members`: a union's (or an interface's without the key), each of which node(id:) can ask: the keys are selected on each.
    const byKey = (name: string, via: string, members?: readonly string[]): NestedPath | undefined => {
      const field = this.schema.field(queryType, name)!;
      const keys = field.args.map((arg) => arg.name);
      const identity = this.host.identityOf(type);
      const missing = members ? [] : keys.filter((key) => !this.schema.field(type, key) && !(key === 'id' && identity.includes('id')));
      if (!keys.length || missing.length) {
        this.report('error', codes.keyedNotHere, call,
          `${START_QUERY}(${text}) reads ${type} again by its key, and ${name}(...) takes ${keys.length ? keys.join(', ') : 'no argument'}, ` +
          `${missing.length ? `which ${type} has no field for (${missing.join(', ')})` : 'so nothing says which one'}. ` +
          `Name a Query field that takes ${type}'s key fields in the config: refetch: { ${type}: '<field>' }.`, { recipe: 'config-refetch' });
        return undefined;
      }
      const args: Argument[] = field.args.map((arg) => ({
        name: arg.name,
        value: { kind: 'variable', name: this.addVariable(operation, arg.name, String(arg.type), `${sourceText}.${arg.name}`, source) },
      }));
      const key = `${name}_${shortHash(printArguments(args))}`;
      const real = keys.map((key) => `!${this.binding(IS_TEMPORARY_BINDING)}(${sourceText}.${key})`).join(' && ');
      this.guardNames.set(real, 'keyed');
      this.usesAgain = true;
      const node = { key, name, args, set: createSelectionSet(this.schema.compositeFieldType(field)!), cond: new Set([real]), note: `how ${operation.name} finds its entity` };
      operation.set.fields.set(key, node);
      let entity = node.set!;
      if (entity.type !== type) {
        let inline = entity.inline.get(type);
        if (!inline) entity.inline.set(type, (inline = createSelectionSet(type)));
        entity = inline;
      }
      for (const name of keys) {
        this.selectField(value.targets, typenames, name, source);
        for (const member of members ?? [undefined]) {
          let set = entity;
          if (member !== undefined) {
            let inline = entity.inline.get(member);
            if (!inline) entity.inline.set(member, (inline = createSelectionSet(member)));
            set = inline;
          }
          if (!set.fields.has(name)) set.fields.set(name, { key: name, name, args: [], set: undefined, cond: null, note: `how ${operation.name} finds its entity` });
        }
      }
      return { entity, path: [key], keys, type, via };
    };
    const configured = this.host.refetchFieldOf(type);
    if (configured !== undefined) {
      const problem = refetchProblem(this.schema, type, configured);
      if (problem) {
        this.report('error', codes.refetchConfig, call, `The config's refetch: { ${type}: '${configured}' } does not fit the schema: ${problem}`);
        return undefined;
      }
      return byKey(configured, `config:${configured}`);
    }
    const node = this.schema.field(queryType, 'node');
    if (node && !refetchProblem(this.schema, type, 'node') && this.schema.possibleTypes(getNamedType(node.type).name).includes(typenames[0]!)) {
      return byKey('node', 'node');
    }
    // A union (no fields of its own): node(id:) with a fragment per member, when every member can be asked so.
    if (node && this.schema.isAbstract(type) && refetchProblem(this.schema, type, 'node')) {
      const nodeType = getNamedType(node.type).name;
      const members = this.schema.possibleTypes(type);
      const problemOf = (member: string) => this.schema.possibleTypes(nodeType).includes(member)
        ? refetchProblem(this.schema, member, 'node')
        : `${member} does not implement ${nodeType}.`;
      const stuck = members.find((member) => problemOf(member) !== undefined);
      if (stuck === undefined) return byKey('node', 'node', members);
      this.report('error', codes.keyedNotHere, call,
        `${START_QUERY}(${text}) reads ${type} again by its key, through node(id:) as each of its members, and ${stuck}, one of them, cannot be ` +
        `asked so: ${problemOf(stuck)} Make ${stuck} implement ${nodeType} with an id, or read what ${own} shows from "${text}" itself: it comes ` +
        `with the query of the component that renders ${own}, in the same request.`, { recipe: 'read-with-parent' });
      return undefined;
    }
    // What the config could name (a Query field that returns the type and takes only fields of it), or nothing at all.
    const way = askedAgain(this.schema, type, undefined);
    if ('none' in way && !this.host.identityOf(type).length) {
      this.report('error', codes.keyedNotHere, call,
        `${START_QUERY}(${text}) reads ${type} again by its key, and ${type} has none: no id, and no Query field takes fields of it as ` +
        `arguments, so nothing says which ${type} to ask for. Read what ${own} shows from "${text}" itself: it comes with the query ` +
        `of the component that renders ${own}, in the same request.`, { recipe: 'read-with-parent' });
      return undefined;
    }
    const line = 'config' in way ? way.config : `refetch: { ${type}: '${graphqlName(type[0]!.toLowerCase() + type.slice(1))}' }`;
    this.report('error', codes.keyedNotHere, call,
      `${START_QUERY}(${text}) reads ${type} again by its key, and the compiler finds no way to: ${type} does not implement Node with a ` +
      `node(id:) query field, and the config names no field for it. Add one to tactiql.config.ts, ${line} ` +
      `(a Query field that returns ${type} and takes its key fields as arguments).`, { recipe: 'config-refetch' });
    return undefined;
  }

  private buildNestedPath(operation: OperationIR, meta: PagesMeta, nested: NestedMeta): NestedPath | undefined {
    const { source } = nested;
    const { call } = this.operationMeta.get(operation)!;
    const queryType = this.schema.queryType!;
    const value = this.resolve(source);
    const typenames = this.carriedAt(source);
    const text = this.text(source);
    const own = this.functionName(this.functionOf(call) as FnNode) ?? 'this function';
    if (!value.targets.length || !typenames.length) {
      if (value.why === REPORTED) return undefined;
      this.report('error', codes.pagesSource, source,
        `"${text}" is not schema data ${own} received, so ${START_PAGES}() cannot read its first page from the query it comes from. ` +
        `Pass a parameter or prop typed with a schema type (issue: Issue), data from ${START_QUERY}() in ${own}, or the query root; ` +
        `for a list of its own, leave it out: ${START_PAGES}((query, after = null) => query.field({ ..., after }), next).` +
        (value.why ? ` (${value.why})` : ''));
      return undefined;
    }
    // Its key becomes a variable of every later page: it must be known when the list starts.
    if (!this.canHoist(source, operation)) {
      this.report('error', codes.pagesSource, source,
        `"${text}" must be known where ${START_PAGES}() is called, because later pages are asked for with its key: pass a parameter ` +
        `of ${own}, or a const read from data before the call, without calling functions.`);
      return undefined;
    }
    if (value.targets.every((target) => target.root.kind === 'operation' && target.set === target.root.set && target.set.type === queryType)) {
      return { entity: operation.set, path: [], keys: [], type: queryType, via: 'root' };
    }
    const type = typenames.length === 1 ? typenames[0]! : this.schema.typeConditionFor(typenames);
    if (!type) {
      this.report('error', codes.pagesSource, source, `No GraphQL type covers ${typenames.join(' | ')}, the types "${text}" may be.`);
      return undefined;
    }
    // (In parentheses unless a name or a member: `(primary ?? secondary).id`, not `primary ?? secondary.id`.)
    const sourceText = this.memberBase(source, this.hoistText(source));
    const entityIn = (set: SelectionSet): SelectionSet => {
      if (set.type === type) return set;
      let inline = set.inline.get(type);
      if (!inline) set.inline.set(type, (inline = createSelectionSet(type)));
      return inline;
    };
    const selectKeys = (keys: readonly string[], entity: SelectionSet) => {
      for (const key of keys) {
        this.selectField(value.targets, typenames, key, source);
        if (!entity.fields.has(key)) entity.fields.set(key, { key, name: key, args: [], set: undefined, cond: null, note: `how ${operation.name} finds its entity` });
      }
    };
    /** A root field taking the entity's key fields: `node(id: $id)`, `issue(number: $number)`. */
    const byKey = (name: string, via: string): NestedPath => {
      const field = this.schema.field(queryType, name)!;
      const args: Argument[] = field.args.map((arg) => ({
        name: arg.name,
        value: { kind: 'variable', name: this.addVariable(operation, arg.name, String(arg.type), `${sourceText}.${arg.name}`, source) },
      }));
      const key = args.length ? `${name}_${shortHash(printArguments(args))}` : name;
      let node = operation.set.fields.get(key);
      if (!node) operation.set.fields.set(key, (node = { key, name, args, set: createSelectionSet(this.schema.compositeFieldType(field)!), cond: null, note: `how ${operation.name} finds its entity` }));
      const entity = entityIn(node.set!);
      const keys = field.args.map((arg) => arg.name);
      selectKeys(keys, entity);
      return { entity, path: [key], keys, type, via };
    };

    if (nested.refetchFrom) return this.refetchFromPath(operation, nested.refetchFrom, type, entityIn, selectKeys);
    const property = this.refetchFromProperty(call.arguments[3]);
    if (property) {
      this.report('error', codes.refetchFromType, property,
        `Write refetchFrom as a function in the call, refetchFrom: (query) => query.field({ ... }), so the compiler can build the query of ` +
        'later pages from it.');
      return undefined;
    }
    const configured = this.host.refetchFieldOf(type);
    if (configured !== undefined) {
      const problem = refetchProblem(this.schema, type, configured);
      if (problem) {
        this.report('error', codes.refetchConfig, call, `The config's refetch: { ${type}: '${configured}' } does not fit the schema: ${problem}`);
        return undefined;
      }
      return byKey(configured, `config:${configured}`);
    }
    const node = this.schema.field(queryType, 'node');
    if (node && !refetchProblem(this.schema, type, 'node') && this.schema.possibleTypes(getNamedType(node.type).name).includes(typenames[0]!)) {
      return byKey('node', 'node');
    }
    // No lookup by key: later pages read the entity again by the path each parent's query
    // took to it, replayed with the values that request was sent with (see `derivedRoutes`
    // in operation-link.ts, which reports TACTIQL1165 for a path it cannot replay). The entity's key
    // fields are selected on both sides: the runtime checks later pages against page one.
    const candidate = Object.values(this.schema.schema.getQueryType()!.getFields()).find((field) =>
      this.schema.possibleTypes(getNamedType(field.type).name).includes(type));
    const name = candidate?.name ?? graphqlName(type[0]!.toLowerCase() + type.slice(1));
    const args = candidate?.args.length ? `{ ${candidate.args.map((arg) => `${arg.name}: ${text}.${arg.name}`).join(', ')} }` : `{ ... }`;
    const entity = createSelectionSet(type);
    const keys = this.host.identityOf(type);
    selectKeys(keys, entity);
    operation.derived = {
      entity,
      advice: `${type} does not implement Node with a node(id:) query field, and the config names no field for it. Add one to tactiql.config.ts, ` +
        `refetch: { ${type}: '${name}' } (a Query field that returns ${type} and takes its key fields as arguments), or give the call one, ` +
        `{ refetchFrom: (query) => query.${name}(${args}) }.`,
    };
    return { entity, path: [], keys, type, via: 'path' };
  }

  /** The path `refetchFrom` returns: the entity of its type in the pages operation, with its key fields. */
  private refetchFromPath(
    operation: OperationIR,
    fn: Ast.ArrowFunction | Ast.FunctionExpression,
    type: string,
    entityIn: (set: SelectionSet) => SelectionSet,
    selectKeys: (keys: readonly string[], entity: SelectionSet) => void,
  ): NestedPath | undefined {
    const returned = this.union(this.returnsOf(fn));
    const sets = returned.targets.filter((target) => target.root === operation).map((target) => target.set);
    const set = sets.find((candidate) => this.schema.possibleTypes(candidate.type).includes(type) || candidate.type === type);
    if (!set) {
      const got = sets.length ? sets.map((candidate) => candidate.type).join(' | ') : 'nothing read from the query it is given';
      this.report('error', codes.refetchFromType, fn,
        `refetchFrom must return the ${type} the list belongs to, read from the query it is given, and returns ${got}. ` +
        `Read it by a root field: refetchFrom: (query) => query.${graphqlName(type[0]!.toLowerCase() + type.slice(1))}({ ... }).`);
      return undefined;
    }
    const entity = entityIn(set);
    const path = responsePath(operation.set, set);
    if (!path) return undefined;
    const keys = this.host.identityOf(type);
    selectKeys(keys, entity);
    return { entity, path, keys, type, via: 'refetchFrom' };
  }

  /**
   * The value an expression of a nested feed's page function has where page one is read
   * (any root but its pages operation): the page parameter at its default. Undefined for
   * any other expression; null when the default is not a constant (reported at the default).
   */
  protected pageDefault(expression: Ast.Node, root: RootIR): { value: JsLiteral } | null | undefined {
    const k = this.kind;
    const names: string[] = [];
    let node = this.skipOuter(expression);
    while (node.kind === k.PropertyAccessExpression) {
      names.unshift((node as Ast.PropertyAccessExpression).name.text);
      node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    }
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration || (declaration.kind !== k.Parameter && declaration.kind !== k.BindingElement)) return undefined;
    let parameter: Ast.Node | undefined = declaration;
    const path: string[] = [];
    let plain = true;
    while (parameter && parameter.kind === k.BindingElement) {
      const element = parameter as Ast.BindingElement;
      if (element.parent.kind !== k.ObjectBindingPattern || element.initializer) plain = false;
      path.unshift(this.nameOfProperty((element.propertyName ?? element.name) as Ast.PropertyName) ?? '');
      parameter = element.parent.parent;
    }
    if (parameter?.kind !== k.Parameter) return undefined;
    const pages = this.pagesOf(parameter.parent);
    if (!pages || pages.role !== 0 || !pages.meta.nested || !same(pages.meta.param, parameter) || pages.operation === root) return undefined;
    if (!plain) return null;
    const initializer = (parameter as Ast.ParameterDeclaration).initializer;
    let value = initializer ? this.literalOf(initializer)?.value : undefined;
    for (const name of [...path, ...names]) {
      value = typeof value === 'object' && value !== null && !Array.isArray(value) && Object.hasOwn(value, name) ? (value as Record<string, JsLiteral>)[name] : undefined;
    }
    return value === undefined ? null : { value };
  }

  /** The page function of a nested feed an expression is in. */
  protected nestedPageAround(expression: Ast.Node): PagesMeta | undefined {
    for (let node = expression.parent; node; node = node.parent) {
      if (!this.isFunctionLiteral(node)) continue;
      const pages = this.pagesOf(node);
      if (pages?.role === 0 && pages.meta.nested) return pages.meta;
    }
    return undefined;
  }

  /** The nested feed whose `refetchFrom` a function literal is. */
  protected refetchFromOf(fn: Ast.Node): { operation: OperationIR; meta: PagesMeta } | undefined {
    const k = this.kind;
    if (!this.isFunctionLiteral(fn)) return undefined;
    let node: Ast.Node = fn;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const property = node.parent;
    if (property?.kind !== k.PropertyAssignment || this.nameOfProperty((property as Ast.PropertyAssignment).name) !== 'refetchFrom') return undefined;
    let options: Ast.Node = property.parent;
    while (options.parent && this.isWrapper(options.parent)) options = options.parent;
    const call = options.parent;
    if (call?.kind !== k.CallExpression || !(call as Ast.CallExpression).arguments.some((arg) => same(this.skipOuter(arg), this.skipOuter(options)))) return undefined;
    if (!this.collected && !this.preparing) this.prepare();
    const operation = this.operationFor(call as Ast.CallExpression);
    const meta = operation && this.operationMeta.get(operation)?.pages;
    return operation && meta?.nested && same(meta.nested.refetchFrom, fn) ? { operation, meta } : undefined;
  }
}
