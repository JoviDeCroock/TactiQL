/**
 * The edits that make a module's compiled code: each start with its operation, each read with its response key, and
 * the declarations a development build verifies.
 */
import { isListType } from 'graphql';
import type { Ast } from '../../checker/backend.ts';
import type { KeyRefusal, KeyRefusalCause } from '../../link/link.ts';
import { artifactBinding, type FragmentIR, type OperationIR, type VariableDef, KEYS_PROP, LATER_PROP } from '../../ir.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { AnalysisHost, CheckedRead, FnNode } from '../analysis-types.ts';
import { checkedPaths, lookupText, outermost } from '../analyze-functions.ts';
import { AGAIN_BINDING, HELD_BINDING, IS_TEMPORARY_BINDING, KEYS_BINDING, OWN_BINDING, NO_KEYS, PAGE_PARAM, RECEIVER_BINDING, VERIFY_BINDING } from '../analyze-tables.ts';
import type { Edit, KeySites, KeyRewrites, LaterSite } from '../analysis-results.ts';
import { Captures } from './captures.ts';

export abstract class CompiledCalls extends Captures {
  /** Whether `rewrites(..., true)` checks a state (see `heldEdits`). */
  private checksHeld = false;
  /** The source with its Unicode escapes decoded, for `binding`; computed once, when first needed. */
  private decoded: string | undefined;
  /** Whether the last `rewrites(..., true)` holds a receiver in `RECEIVER_BINDING`. */
  private holdsReceiver = false;
  /**
   * The modules whose names (`AnalysisHost.moduleName`) the edits of the last `rewrites()` and `laterEdits()` write
   * into the code: the operations and fragments a checked read names (`verifyEdit`), the labels of `<Later>` parts.
   */
  readonly namesWritten = new Set<string>();

  /** The bindings reads look their keys up in, for the `rewrites()` under way (see `keyRewrites`). */
  private lookups: ReadonlyMap<string, string> = new Map();

  private keyParameters = new Map<FragmentIR, { read: string; edits: Edit[] } | { reason: string; cause: KeyRefusalCause }>();

  /** Subscription calls whose operation joined an earlier call's (`OperationIR.sharedWith`): compiled with its artifact and variables. */
  protected readonly sharedCalls: OperationIR[] = [];

  /**
   * Every rewrite of the module, composed inside-out: an edit that contains others
   * carries their rewritten text, so queries, executor calls and field reads nest in
   * any order. An operation's final variables (`variablesOf`) are known once it is
   * linked, since linking adds those that fragment arguments need.
   */
  rewrites(
    variablesOf: (operation: OperationIR) => readonly VariableDef[] = (operation) => operation.variables,
    verify = false,
    keys: KeyRewrites = NO_KEYS,
  ): Edit[] {
    const checked = verify ? this.checked() : [];
    this.namesWritten.clear();
    const replaced = new Set(checked.flatMap((read) => {
      const id = keyOf(read.access);
      return [this.aliasEdits.get(id), this.aliasEdits.get(`${id}:call`), this.aliasEdits.get(`${id}:close`)];
    }));
    // A read through the keys a site passes: the key it reads is looked up (see `keyRewrites`).
    const looked: Edit[] = [];
    for (const read of this.checkedReads.values()) {
      const binding = keys.lookups.get(keyOf(read.access));
      const alias = this.aliasEdits.get(keyOf(read.access));
      if (binding === undefined || !alias || replaced.has(alias)) continue;
      replaced.add(alias);
      looked.push(this.lookupEdit(read, alias, binding));
    }
    const edits: Edit[] = [...this.edits.filter((edit) => !replaced.has(edit)), ...looked, ...keys.edits];
    this.lookups = keys.lookups;
    for (const operation of this.operations) {
      if (operation.operation === 'query') edits.push(...this.queryEdit(operation, variablesOf(operation)));
    }
    // Executor calls and checked reads take the text of what they contain: inner ones
    // first, so that an outer one's text includes theirs, checks included.
    this.holdsReceiver = false;
    const composite = [
      ...this.operations
        .filter((operation) => operation.operation !== 'query')
        .map((operation) => ({ size: operation.end - operation.start, apply: () => this.executorEdits(operation, edits, variablesOf(operation)) })),
      ...this.sharedCalls.map((call) => ({ size: call.end - call.start, apply: () => this.executorEdits(call, edits, this.sharedVariables(call, variablesOf(call.sharedWith!))) })),
      ...checked.map((read) => ({ size: read.call.end - read.call.getStart(this.sourceFile), apply: () => [this.verifyEdit(read, edits)] })),
    ].sort((a, b) => a.size - b.size);
    for (const { apply } of composite) edits.push(...apply());
    const held = verify ? this.heldEdits() : [];
    this.checksHeld = held.length > 0;
    return outermost([...edits, ...held]);
  }

  /**
   * The variables a call that shares an operation sends (see `sharedCalls`): the shared operation's, each of its own
   * arguments as this call writes it (the same text, from the same declarations), so it is evaluated here.
   */
  private sharedVariables(call: OperationIR, linked: readonly VariableDef[]): VariableDef[] {
    const own = new Map(call.sharedWith!.variables.map((variable, index) => [variable, call.variables[index]!]));
    return linked.map((variable) => own.get(variable) ?? variable);
  }

  /**
   * In a development build, a check of each state the compiler follows (see `heldState`) that
   * holds data of a query its component starts: after the state and the query's data are both
   * declared, `$tactiqlHeld(selected, [todos], "selected", "Selected")` hands the runtime the state
   * and the names the component declares from the query, so it can say (once per component and
   * state) when the state holds an object of an earlier result than the one shown now.
   */
  private heldEdits(): Edit[] {
    const k = this.kind;
    const edits: Edit[] = [];
    for (const [key, element] of this.heldElements) {
      const value = this.heldStates.get(key);
      const name = element.name;
      const statement = element.parent.parent.parent?.parent;
      const body = statement?.parent;
      const fn = body?.parent;
      if (!value || name?.kind !== k.Identifier || statement?.kind !== k.VariableStatement || body?.kind !== k.Block || !fn || !this.isFnNode(fn) ||
          !same((fn as FnNode).body, body)) continue;
      const statements = (body as Ast.Block).statements;
      let last = statements.indexOf(statement as Ast.Statement);
      const current: string[] = [];
      for (const target of value.targets) {
        const operation = this.operations.find((each) => each === target.root);
        const call = operation && this.operationMeta.get(operation)?.call;
        if (!call) continue;
        // The statement of the component that declares what the query's data is called (`const todos = startQuery()...`).
        let around: Ast.Node = call;
        while (around.parent && !same(around.parent, body)) around = around.parent;
        if (around.kind !== k.VariableStatement || same(around, statement)) continue;
        for (const declaration of (around as Ast.VariableStatement).declarationList.declarations) {
          if (declaration.name.kind === k.Identifier && !current.includes((declaration.name as Ast.Identifier).text)) current.push((declaration.name as Ast.Identifier).text);
        }
        last = Math.max(last, statements.indexOf(around as Ast.Statement));
      }
      if (!current.length) continue;
      const component = this.functionName(fn as FnNode) ?? 'the component';
      const state = (name as Ast.Identifier).text;
      const at = statements[last]!.end;
      edits.push({ start: at, end: at, text: `${this.binding(HELD_BINDING)}(${state}, [${current.join(', ')}], ${JSON.stringify(state)}, ${JSON.stringify(component)});` });
    }
    return edits;
  }

  /** A read of a key the site may rename: `user[$tactiqlKeys?.avatar_8958ccf1 ?? "avatar_8958ccf1"]`. */
  private lookupEdit(read: CheckedRead, alias: Edit, binding: string): Edit {
    const k = this.kind;
    const { access, key } = read;
    const lookup = `[${lookupText(binding, key)}]`;
    if (access.kind === k.PropertyAccessExpression) {
      const receiver = (access as Ast.PropertyAccessExpression).expression;
      const optional = !!(access as Ast.PropertyAccessExpression).questionDotToken;
      return { start: receiver.end, end: alias.end, text: `${optional ? '?.' : ''}${lookup}` };
    }
    // `user["avatar"](...)`: the bracket is the alias edit's (a key with effects keeps them: `[(n++, ` ... `, "key")]`).
    if (alias.text.startsWith('[(')) return alias;
    return { start: alias.start, end: alias.end, text: lookup };
  }

  /**
   * How a function owning a fragment takes the hidden prop a site passes its response keys
   * in (see `KeyPlan` in link.ts): a destructured props parameter gets one more binding
   * (`{ user, size, $tactiql: $tactiqlKeys }`, also before a rest element, which then leaves it
   * out), a props parameter used only for its properties is read as `props.$tactiql`. Anything
   * else would lose the prop or hand it on to what does not expect it: why, then.
   */
  keyParameter(fragment: FragmentIR): { read: string; edits: Edit[] } | { reason: string; cause: KeyRefusalCause } {
    const known = this.keyParameters.get(fragment);
    if (known) return known;
    const result = this.keyParameterUncached(fragment);
    this.keyParameters.set(fragment, result);
    return result;
  }

  /**
   * Why the reads of a fragment's fields under `keys` (those whose arguments come from the
   * fragment's own) cannot look their keys up in what a site passes: a read outside the
   * function owning the fragment has no binding to look in, one that also reads another
   * root's data would look that up too, and `insert.into` and a feed's source take the key
   * the compiler writes, not the one a site passes.
   */
  keyReadsProblem(fragment: FragmentIR, keys: ReadonlySet<string>): KeyRefusal | undefined {
    const fn = this.fragmentFns.get(fragment);
    if (!fn || !keys.size) return undefined;
    const name = this.functionName(fn) ?? fragment.name;
    const into = new Set(this.keyedReads.map((read) => keyOf(read.access)));
    for (const read of this.checkedReads.values()) {
      if (!read.roots.has(fragment.name) || !keys.has(read.key)) continue;
      const text = `"${this.text(read.call)}"`;
      const start = read.access.getStart(this.sourceFile);
      if (start < fn.getStart(this.sourceFile) || read.access.end > fn.end) {
        return { cause: 'helper', why: `${text} is read outside ${name}, where the keys a site passes ${name} do not reach` };
      }
      for (let node = read.access.parent; node && node !== fn; node = node.parent) {
        if (node.kind !== this.kind.CallExpression) continue;
        const operation = this.operationsByCall.get(keyOf(node));
        if (operation && this.operationMeta.get(operation)?.pages) {
          return { cause: 'feed', why: `${text} in ${name} is the page of a feed of ${name}'s data, whose first page is read by the key the compiler writes` };
        }
      }
      if (into.has(keyOf(read.access))) return { cause: 'insert', why: `${name} names ${text} in insert.into, which finds its list by the key the compiler writes` };
      if (read.roots.size > 1) return { cause: 'shared', why: `${text} in ${name} reads data that is not only ${name}'s, which keys of its site would rename too` };
    }
    return undefined;
  }

  /** Whether an expression of this module is an array or a tuple, possibly null. */
  isListAt(node: Ast.Node): boolean {
    return this.isListType(this.typeAt(node));
  }

  /** The function owning a fragment of this module (one per parameter slot holding data). */
  fragmentFunction(fragment: FragmentIR): FnNode | undefined {
    return this.fragmentFns.get(fragment);
  }

  private keyParameterUncached(fragment: FragmentIR): { read: string; edits: Edit[] } | { reason: string; cause: KeyRefusalCause } {
    const k = this.kind;
    const fn = this.fragmentFns.get(fragment);
    const name = fn ? this.functionName(fn) ?? 'the component' : fragment.name;
    const slot = fn && this.entryOf(fn)?.slots.find((candidate) => candidate.fragment === fragment.name);
    // The data itself as the parameter (`function Row({ text }: Todo)`) has no props object to hold the keys.
    if (!fn || !slot || slot.index !== 0 || !slot.path.length || !fn.body) return { reason: `${name} does not take the data as a prop of its props object`, cause: 'whole' };
    const parameter = fn.parameters[0]!;
    if (parameter.dotDotDotToken) return { reason: `${name} takes its props as a rest parameter, which has no place for the keys`, cause: 'whole' };
    const pattern = parameter.name;
    if (pattern.kind === k.ObjectBindingPattern) {
      const binding = this.binding(KEYS_BINDING);
      const elements = (pattern as Ast.ObjectBindingPattern).elements;
      const rest = elements.find((element) => !!element.dotDotDotToken);
      const last = elements.at(-1);
      const text = `${KEYS_PROP}: ${binding}`;
      const edit = rest
        ? { start: rest.getStart(this.sourceFile), end: rest.getStart(this.sourceFile), text: `${text}, ` }
        : last
          ? { start: last.end, end: last.end, text: `, ${text}` }
          : { start: pattern.getStart(this.sourceFile) + 1, end: pattern.getStart(this.sourceFile) + 1, text: ` ${text} ` };
      return { read: binding, edits: [edit] };
    }
    if (pattern.kind !== k.Identifier) return { reason: `${name} takes its props apart as a list`, cause: 'whole' };
    const symbol = this.symbolAt(pattern);
    if (!symbol) return { reason: `the compiler cannot follow the props of ${name}`, cause: 'whole' };
    for (const handle of this.referencesTo(symbol)) {
      const reference = handle.resolve();
      if (!reference || same(reference, pattern)) continue;
      const parent = reference.parent;
      const read = parent && (parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) &&
        same((parent as Ast.PropertyAccessExpression).expression, reference) && !(this.isAssignment(parent.parent!) && same(parent.parent.left, parent));
      if (read) continue;
      // `const { todo, count } = props` reads the props it names; with a rest element the rest would hold the keys.
      const taken = parent?.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, reference) && (parent as Ast.VariableDeclaration).name.kind === k.ObjectBindingPattern
        ? ((parent as Ast.VariableDeclaration).name as Ast.ObjectBindingPattern).elements
        : undefined;
      if (taken && !taken.some((element) => !!element.dotDotDotToken)) continue;
      if (taken) {
        return { reason: `${name} takes the rest of its props in its body ("${this.text(parent!)}"), which would take the keys along: destructure the props in the parameter list instead`, cause: 'whole' };
      }
      return { reason: `${name} hands its props object on as a whole ("${this.text(parent ?? reference)}"), which would take the keys along: destructure the props it uses instead`, cause: 'whole' };
    }
    return { read: `${(pattern as Ast.Identifier).text}.${KEYS_PROP}`, edits: [] };
  }

  /**
   * What compiled code of this module does with the response keys sites pass (see `KeyPlan`
   * in link.ts): each JSX element with keys of its own passes them as a constant, and each
   * function that is passed keys takes them, reads the keys of the fields whose arguments
   * it is passed through them, and passes them on where it passes those arguments on.
   */
  keyRewrites(sites: KeySites): KeyRewrites {
    const edits: Edit[] = [];
    const lookups = new Map<string, string>();
    const reads = new Map<string, string>();
    const passed = new Map<number, string>();
    for (const [name, taker] of sites.takers) {
      const fragment = this.fragments.get(name);
      if (!fragment) continue;
      const parameter = this.keyParameter(fragment);
      if ('reason' in parameter) continue;
      for (const edit of parameter.edits) if (!edits.some((other) => other.start === edit.start && other.text === edit.text)) edits.push(edit);
      reads.set(name, parameter.read);
      for (const element of taker.forwards) passed.set(element, parameter.read);
      for (const read of this.checkedReads.values()) {
        if (!read.roots.has(name) || !taker.keys.has(read.key)) continue;
        lookups.set(keyOf(read.access), parameter.read);
      }
    }
    for (const element of new Set([...sites.constants.keys(), ...passed.keys()])) {
      const constant = sites.constants.get(element);
      const literal = constant && JSON.stringify(Object.fromEntries([...constant].sort(([a], [b]) => (a < b ? -1 : 1))));
      const through = passed.get(element);
      const value = through && literal ? `${through} ?? ${literal}` : through ?? literal!;
      edits.push({ start: element, end: element, text: ` ${KEYS_PROP}={${value}}` });
    }
    return { edits, lookups };
  }

  /**
   * The `$parts` prop of each `<Later>` element with fragment sites inside it (see `LaterSite`): for
   * each, its label, the value it is reached from, evaluated as compiled code evaluates it (`edits`:
   * what `rewrites()` returned), the path from there, and the response keys that tell it arrived.
   */
  laterEdits(edits: readonly Edit[], keysOf: (site: LaterSite) => readonly (readonly string[])[]): Edit[] {
    const byElement = new Map<number, LaterSite[]>();
    for (const site of this.laterSites) {
      if ('reason' in site.of) continue;
      byElement.set(site.later.attributes, [...(byElement.get(site.later.attributes) ?? []), site]);
    }
    const out: Edit[] = [];
    for (const [at, sites] of byElement) {
      const entries = sites.map((site) => {
        // The label is qualified by this module's name (`<Function>_<Component>`).
        this.namesWritten.add(this.file);
        const of = site.of as Exclude<LaterSite['of'], { reason: string }>;
        const path = of.path.length ? `, path: ${JSON.stringify(of.path)}` : '';
        return `{ label: ${JSON.stringify(site.label)}, of: ${this.textWithEdits(of.start, of.end, edits)}${path}, has: ${JSON.stringify(keysOf(site))} }`;
      });
      out.push({ start: at, end: at, text: ` ${LATER_PROP}={[${entries.join(', ')}]}` });
    }
    return out;
  }

  /** The reads `rewrites(..., true)` checks: those with hoisted arguments that compile to a response key. */
  private checked(): CheckedRead[] {
    return [...this.checkedReads.values()].filter((read) => this.aliasEdits.has(keyOf(read.access)));
  }

  /** The imports of the runtime's `again` and `isTemporaryKey` when a `startQuery(todo)` compiles to them. */
  againDeclarations(runtime: string): string {
    if (!this.usesAgain) return '';
    return `import { again as ${this.binding(AGAIN_BINDING)}, isTemporaryKey as ${this.binding(IS_TEMPORARY_BINDING)} } from ${JSON.stringify(runtime)};`;
  }

  /** What compiled code that `rewrites(..., true)` returned declares at the top of the module. */
  verifyDeclarations(runtime: string): string {
    const from = JSON.stringify(runtime);
    const names = [
      ...(this.checked().length ? [`verifyArguments as ${this.binding(VERIFY_BINDING)}`] : []),
      ...(this.checksHeld ? [`verifyHeld as ${this.binding(HELD_BINDING)}`] : []),
    ];
    let out = names.length ? `import { ${names.join(', ')} } from ${from};` : '';
    if (this.holdsReceiver) out += `let ${this.binding(RECEIVER_BINDING)};`;
    if (this.ownFields.size) {
      const tell = this.binding(OWN_BINDING);
      out += `import { ownFields as ${tell} } from ${from};${tell}(${[...this.ownFields].sort().map((name) => JSON.stringify(name)).join(', ')});`;
    }
    return out;
  }

  /**
   * A name compiled code introduces (`$tactiqlVerify`, an artifact, a page parameter),
   * unique in this module: the name itself, or with a `$1`, `$2` suffix when the source
   * uses it (as a parameter, a declaration, anywhere), so it is never shadowed and never
   * declared twice. Names are compared as they are decoded: `$tactiql\u0056erify` is
   * `$tactiqlVerify`. Escapes are decoded everywhere, strings and comments included, which
   * at worst picks a suffix that was not needed.
   */
  binding(base: string): string {
    let name = this.bindings.get(base);
    if (name) return name;
    const taken = new Set(this.bindings.values());
    const text = (this.decoded ??= this.sourceFile.text.replace(/\\u(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{4}))/g, (escape, braced?: string, short?: string) => {
      const code = Number.parseInt(braced ?? short!, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : escape;
    }));
    const used = (candidate: string) =>
      taken.has(candidate) || new RegExp(`(?<![\\w$])${candidate.replace(/\$/g, '\\$')}(?![\\w$])`).test(text);
    name = base;
    for (let index = 1; used(name); index++) name = `${base}$${index}`;
    this.bindings.set(base, name);
    return name;
  }

  /** The binding compiled code declares for an operation's artifact. */
  artifactBinding(operation: OperationIR): string {
    return this.binding(artifactBinding(operation));
  }

  /** Whether the operation is the pages operation of a `startPages()` call. */
  isPages(operation: OperationIR): boolean {
    return this.operationMeta.get(operation)?.pages?.kind === 'pages';
  }

  /** Whether the operation is a feed's page: `startPages(page, next)` or a `definePages()` definition. */
  isFeed(operation: OperationIR): boolean {
    const pages = this.operationMeta.get(operation)?.pages;
    return pages?.kind === 'pages' || (pages?.kind === 'definition' && pages.next !== undefined);
  }

  /** Whether `operation` is the pages operation of a feed read from its end (`{ previous }`). */
  isPreviousFeed(operation: OperationIR): boolean {
    return this.isFeed(operation) && this.operationMeta.get(operation)?.pages?.previous === true;
  }

  /** The `stableUnder` of a `startPages()` call's options, as written (see `PagesMeta`). */
  stableUnderOf(operation: OperationIR): readonly string[] | 'none' | 'unknown' | undefined {
    const pages = this.operationMeta.get(operation)?.pages;
    return pages?.kind === 'pages' ? pages.stableUnder : undefined;
  }

  /**
   * The development check of a read whose arguments hoist values: `q.todos({ limit: p.n })`
   * compiles to `q[$tactiqlVerify(q, "todos_ab12cd34", roots, paths, { limit: p.n })]`
   * instead of `q.todos_ab12cd34`. The argument object is evaluated where the source
   * evaluates it, after the receiver and only when an optional chain gets that far, and
   * the runtime compares its values with the variables the operation was started with,
   * on the receiver itself: the check belongs to this read and no other. A receiver that
   * is not a plain name is evaluated once, into `$tactiqlReceiver`:
   * `($tactiqlReceiver = q.todo({ id }))[$tactiqlVerify($tactiqlReceiver, ...)]`. Parentheses
   * and type assertions around the callee (`(q.todos as T)(...)`) only go away.
   */
  private verifyEdit(read: CheckedRead, inner: readonly Edit[]): Edit {
    const k = this.kind;
    const { access, call, key } = read;
    const text = (node: Ast.Node) => this.textWithEdits(node.getStart(this.sourceFile), node.end, inner);
    const receiver = (access as Ast.PropertyAccessExpression | Ast.ElementAccessExpression).expression;
    const plain = this.skipOuter(receiver);
    const named = plain.kind === k.Identifier || plain.kind === k.ThisKeyword;
    const held = named ? this.text(plain) : this.binding(RECEIVER_BINDING);
    const first = call.arguments[0];
    // An operation by its name; a fragment with the places of the receiver inside it.
    const sorted = [...read.roots].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const roots = sorted.map(([name, places]) => (places.size ? [name, ...[...places].sort()] : name));
    // Each is named after the module that declares it.
    for (const file of read.rootFiles) this.namesWritten.add(file);
    const binding = this.lookups.get(keyOf(access));
    const keyText = binding === undefined ? JSON.stringify(key) : lookupText(binding, key);
    const check = `${this.binding(VERIFY_BINDING)}(${held}, ${keyText}, ${JSON.stringify(roots)}, ${JSON.stringify(checkedPaths(read, sorted.map(([name]) => name)))}, ${first ? text(first) : 'undefined'})`;
    let index = check;
    if (access.kind === k.ElementAccessExpression) {
      const argument = (access as Ast.ElementAccessExpression).argumentExpression;
      // A key with effects still runs first, as in the source.
      if (!this.isPure(argument)) index = `(${text(argument)}, ${check})`;
    }
    const optional = !!(access as Ast.PropertyAccessExpression).questionDotToken;
    if (named && same(call.expression, access)) {
      return { start: receiver.end, end: call.end, text: `${optional ? '?.' : ''}[${index}]` };
    }
    const start = call.expression.getStart(this.sourceFile);
    if (named) return { start, end: call.end, text: `${text(receiver)}${optional ? '?.' : ''}[${index}]` };
    // In parentheses the receiver ends an optional chain it is part of (`a?.b.todos()`):
    // `?.` carries the short circuit on to the rest of the chain.
    this.holdsReceiver = true;
    const chained = optional || this.inOptionalChain(receiver);
    return { start, end: call.end, text: `(${held} = ${text(receiver)})${chained ? '?.' : ''}[${index}]` };
  }

  /** Whether an expression is part of an optional chain: `a?.b`, `a?.b.c!`, `a?.()`. */
  private inOptionalChain(expression: Ast.Node): boolean {
    const k = this.kind;
    for (let node = expression; ; ) {
      if (node.kind === k.NonNullExpression) node = (node as Ast.NonNullExpression).expression;
      else if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression || node.kind === k.CallExpression) {
        if ((node as Ast.PropertyAccessExpression).questionDotToken) return true;
        node = (node as Ast.PropertyAccessExpression).expression;
      } else return false;
    }
  }

  /**
   * `startQuery(options?)` becomes `startQuery(artifact, variables, options)`, and
   * `startPages(page, next)` becomes `startPages(artifact, variablesOf, page, next)`,
   * where `variablesOf` computes a page's variables from its page parameter (the
   * default when undefined) and hands back the parameter, defaulted. Arguments the
   * source passes stay where they are, with any rewrites inside them.
   */
  private queryEdit(operation: OperationIR, variables: readonly VariableDef[]): Edit[] {
    const meta = this.operationMeta.get(operation)!;
    const binding = this.artifactBinding(operation);
    // `startQuery(todo, options)`: `$again(startQuery, artifact, variables, path, keys, todo, options)`, the
    // object and the options left where they are written (see the runtime's again.ts).
    if (meta.keyed) {
      const path = this.keyedPath(operation);
      if (!path) return [];
      const object = `{ ${variables.map((variable) => `${variable.name}: ${variable.expr}`).join(', ')} }`;
      const callee = this.sourceFile.text.slice(meta.call.expression.getStart(this.sourceFile), meta.call.expression.end);
      const again = `${this.binding(AGAIN_BINDING)}(${callee}, ${binding}, ${object}, ${JSON.stringify(path.path)}, ${JSON.stringify(path.keys)}, `;
      // `startQuery(holder.todo, options)`: the object and the options are evaluated once, in their order, as written,
      // and handed to a function that reads the keys off the object's binding: `((o, ...rest) => $again(..., { id: o.id }, ..., o, ...rest))(holder.todo, options)`.
      const once = meta.keyed.once;
      const rest = once && this.binding('$tactiql_rest');
      return [{
        start: meta.call.getStart(this.sourceFile),
        end: meta.keyed.source.getStart(this.sourceFile),
        text: once ? `((${once}, ...${rest}) => ${again}${once}, ...${rest}))(` : again,
      }];
    }
    const paramName = this.binding(PAGE_PARAM);
    // A page is requested later (loadMore): ambient values (a context, a signal) are read as
    // the component renders, and each page gets what the first one was requested with.
    const captured = meta.pages?.kind === 'pages' ? variables.filter((variable) => variable.ambient) : [];
    const capturedName = (variable: VariableDef) => this.binding(`$tactiql_ambient_${variable.name}`);
    const object = variables.length
      ? `{ ${variables.map((variable) => `${variable.name}: ${captured.includes(variable) ? capturedName(variable) : variable.expr}`).join(', ')} }`
      : undefined;
    const next = meta.pages ? meta.call.arguments[0] : meta.options;
    if (!next) return [{ start: operation.argsStart, end: operation.end, text: `(${binding}${object ? `, ${object}` : ''})` }];
    let text = object ?? 'undefined';
    if (meta.pages) {
      // The page parameter is `$tactiql_param` here (or a fresh name, see `binding`), and the names it binds are renamed
      // (see `pageParamText`), so the values the component captures keep their names.
      const param = meta.pages.param;
      const entries = object ?? '{}';
      const bindings: string[] = [];
      const bind = (parameter: Ast.ParameterDeclaration) => {
        const pattern = parameter.name;
        const renamed = this.textWithEdits(pattern.getStart(this.sourceFile), pattern.end, this.pageParamEdits(pattern));
        bindings.push(`const ${renamed} = ${paramName};`);
      };
      if (param && param.name.kind !== this.kind.Identifier) bind(param);
      const nextParam = meta.pages.next?.parameters[1];
      if (nextParam && this.nextBound.has(meta.pages)) bind(nextParam);
      // A definition's read takes the argument as resolved here: its defaults, and those
      // inside its destructuring, are evaluated once per run, and what is read is what was sent.
      // (A feed definition's `param` is its page parameter, as for `startPages()`.)
      const feed = meta.pages.kind === 'definition' && !!meta.pages.next;
      const definition = meta.pages.kind === 'definition' && !feed && param && param.name.kind !== this.kind.Identifier;
      const resolved = definition
        ? `{ ${this.namesBound(param.name).map((name) => `${name.text}: ${this.pageParamText(name)}`).join(', ')} }`
        : paramName;
      if (!param) {
        // An ad-hoc query's read gets what its callback captures as of the call (see `adhocCaptures`).
        const captured = meta.pages.kind === 'adhoc' ? this.adhocCaptures(meta.pages.page) : [];
        const values = captured.map(({ name, value }) => (value === name ? name : `${name}: ${value}`));
        // Its variables are sent when the client gets to them: an input object or a list is copied as the call makes it,
        // so a change to one while the request is in flight changes neither what is sent nor what the read is checked against.
        const sent = meta.pages.kind === 'adhoc' && variables.length
          ? `{ ${variables.map((variable) => `${variable.name}: ${this.inputCopy(variable.expr, this.inputTypeOf(variable.type))}`).join(', ')} }`
          : entries;
        text = `() => [${sent}, ${captured.length ? `{ ${values.join(', ')} }` : 'undefined'}]`;
      } else {
        // A feed definition's argument keeps its name and default: its variables take it after the page parameter.
        const arg = feed ? meta.pages.arg : undefined;
        const head = `${paramName}${this.sourceFile.text.slice(param.name.end, param.end)}${arg ? `, ${this.text(arg)}` : ''}`;
        text = bindings.length
          ? `(${head}) => { ${bindings.join(' ')} return [${entries}, ${resolved}]; }`
          : `(${head}) => [${entries}, ${resolved}]`;
      }
    }
    if (meta.pages?.kind === 'definition' && meta.pages.next) {
      // A feed definition: what `startPages(definition, arg)` and the api read page by page
      // (see the runtime's `CompiledFeedDefinition`). The page function takes the page
      // parameter, then the argument, as written.
      const arity = meta.pages.arg ? 1 : 0;
      const page = meta.pages.page;
      const second = meta.pages.next;
      return [
        { start: meta.call.getStart(this.sourceFile), end: page.getStart(this.sourceFile), text: `{ artifact: ${binding}, arity: ${arity}, variables: ${text}, read: ` },
        { start: page.end, end: second.getStart(this.sourceFile), text: meta.pages.previous ? ', previous: ' : ', next: ' },
        { start: second.end, end: meta.call.end, text: ', pages: true }' },
      ];
    }
    if (meta.pages?.kind === 'definition') {
      // Plain data, so that a module of definitions imports no runtime: what every way of
      // running the definition reads (see the runtime's `CompiledDefinition`).
      const arity = meta.pages.page.parameters.length > 1 ? 1 : 0;
      const param = meta.pages.param;
      return [
        { start: meta.call.getStart(this.sourceFile), end: next.getStart(this.sourceFile), text: `{ artifact: ${binding}, arity: ${arity}, variables: ${text}, read: ` },
        ...(param && (this.hasDefaults(param) || param.name.kind !== this.kind.Identifier) ? [this.resolvedParamEdit(param)] : []),
        { start: next.end, end: meta.call.end, text: ' }' },
      ];
    }
    if (captured.length) text = `((${captured.map(capturedName).join(', ')}) => ${text})(${captured.map((variable) => variable.expr).join(', ')})`;
    const adhoc = meta.pages?.kind === 'adhoc' ? this.capturesEdit(meta.pages.page) : [];
    return [{ start: operation.argsStart, end: next.getStart(this.sourceFile), text: `(${binding}, ${text}, ` }, ...adhoc];
  }
}
