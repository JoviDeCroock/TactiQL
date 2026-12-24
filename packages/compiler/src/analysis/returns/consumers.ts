/**
 * Callers that read what a hook returns (`consumersOf`): each is a fragment on the hook's query.
 */
import type { Returned } from '../analysis-results.ts';
import { type CallLike, type FnNode } from '../analysis-types.ts';
import { consumerNameOn } from '../analyze-functions.ts';
import { CALLED, NOTHING_PASSED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { createSelectionSet, type FragmentIR } from '../../ir.ts';
import { graphqlName } from '../../project/module-names.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { ReturnedValues } from './returned-values.ts';

export abstract class Consumers extends ReturnedValues {
  /** Whether the symbols of all callees were fetched (see `callersOf`). */
  private calleesFetched = false;
  private callsByTarget?: ReadonlyMap<string, readonly (Ast.CallExpression | Ast.TaggedTemplateExpression)[]> | null;
  private bases: Map<string, string> | undefined;
  protected abstract checkLooseGetter(call: Ast.CallExpression, type: Sync.Type): void;

  /** What a call names directly, including through an import. */
  protected directCallee(call: Ast.CallExpression | Ast.TaggedTemplateExpression): Ast.Node | undefined {
    const k = this.kind;
    const symbol = this.calleeTarget(this.calleeOf(call), 'literal')?.symbol;
    const declaration = (symbol?.valueDeclaration ?? symbol?.declarations[0])?.resolve();
    if (!declaration) return undefined;
    let target: Ast.Node | undefined = declaration;
    if (declaration.kind === k.VariableDeclaration) {
      const initializer = (declaration as Ast.VariableDeclaration).initializer;
      target = initializer && this.skipOuter(initializer);
    }
    return target;
  }

  /** On the second lookup, index the possible targets once. A module with
   * many queries used to resolve every call again for every function. */
  private consumerCallsFor(fn: FnNode): readonly (Ast.CallExpression | Ast.TaggedTemplateExpression)[] {
    if (this.callsByTarget) return this.callsByTarget.get(keyOf(fn)) ?? [];
    const calls = this.consumerCalls();
    if (!this.calleesFetched) {
      this.calleesFetched = true;
      this.prefetchSymbols(calls.flatMap((call) => {
        const name = this.nameNodeOf(this.calleeOf(call));
        return name ? [name] : [];
      }));
      return calls;
    }
    // A recursive lookup must not see a partial index.
    if (this.callsByTarget === null) return calls;
    this.callsByTarget = null;
    const index = new Map<string, (Ast.CallExpression | Ast.TaggedTemplateExpression)[]>();
    for (const call of calls) {
      const add = (target: Ast.Node | undefined) => {
        if (!target || !this.isFnNode(target)) return;
        const key = keyOf(target);
        const list = index.get(key);
        if (!list) index.set(key, [call]);
        else if (list.at(-1) !== call) list.push(call);
      };
      // Include every way consumerBase can reach a function. It still
      // decides which branch names the call or whether the use is a read.
      if (call.kind === this.kind.CallExpression) add(this.definitionUse(call as Ast.CallExpression)?.fn);
      add(this.directCallee(call));
      for (const target of this.calledFunctions(this.calleeOf(call)) ?? []) add(target);
    }
    this.callsByTarget = index;
    return index.get(keyOf(fn)) ?? [];
  }

  /** The calls of this module that run `fn`, with their consumer base names, in source order. */
  callersOf(fn: FnNode): { base: string; start: number }[] {
    const out: { base: string; start: number }[] = [];
    for (const call of this.consumerCallsFor(fn)) {
      const base = this.consumerBase(call, fn);
      if (base) out.push({ base, start: call.pos });
    }
    return out;
  }

  /** The name of the consumer fragment of a direct call of `fn`:
   * `<Module>_<function>_<callee>`, with an ordinal when the function calls it more
   * than once. Both modules compute the same name in any order. */
  consumerBase(call: Ast.CallExpression | Ast.TaggedTemplateExpression, fn: FnNode): string | undefined {
    // A definition is run by passing it, not by calling it: named after the definition.
    const use = this.isFunctionLiteral(fn) && call.kind === this.kind.CallExpression && this.definitionUse(call as Ast.CallExpression);
    if (use) return use.kind !== 'preload' && use.kind !== 'live' && same(use.fn, fn) ? this.consumerBases().get(`${keyOf(call)}#definition`) : undefined;
    if (!this.callsFunction(call, fn)) return undefined;
    const callee = this.skipOuter(this.calleeOf(call));
    if (callee.kind !== this.kind.ConditionalExpression) return this.consumerBases().get(keyOf(call));
    // A conditional callee: named after the branch that runs it.
    for (const branch of this.branchesOf(callee)) {
      const name = this.branchName(branch);
      if (name !== undefined && this.calledFunctions(branch)?.some((other) => same(other, fn))) return this.consumerBases().get(`${keyOf(call)}#${name}`);
    }
    return undefined;
  }

  /** The branches of nested conditionals, outermost first. */
  private branchesOf(conditional: Ast.Node): Ast.Node[] {
    const node = this.skipOuter(conditional);
    if (node.kind !== this.kind.ConditionalExpression) return [node];
    return [...this.branchesOf((node as Ast.ConditionalExpression).whenTrue), ...this.branchesOf((node as Ast.ConditionalExpression).whenFalse)];
  }

  /** The name a callee is known by: `f` for `f`, `o.f`, `o['f']` or `o[key]` (`const key = 'f'`). */
  protected branchName(node: Ast.Node): string | undefined {
    const k = this.kind;
    const callee = this.skipOuter(node);
    if (callee.kind === k.Identifier) return (callee as Ast.Identifier).text;
    if (callee.kind === k.PropertyAccessExpression) return (callee as Ast.PropertyAccessExpression).name.text;
    if (callee.kind === k.ElementAccessExpression) return this.calleeTarget(callee, 'literal')?.text;
    return undefined;
  }

  /**
   * The calls that may read what a function returns through a consumer fragment, in source order: calls, and tagged
   * templates, whose tag runs its function as a call does (`firstTodo\`1\``, as `firstTodo(strings)`).
   */
  private consumerCalls(): (Ast.CallExpression | Ast.TaggedTemplateExpression)[] {
    const { calls, tags } = this.prepare();
    // (Both are collected in source order: a stable sort by start keeps each one's.)
    return [...calls.filter((call): call is Ast.CallExpression => call.kind === this.kind.CallExpression), ...tags].sort((a, b) => a.pos - b.pos);
  }

  /** The consumer base name of every call in the module that names its callee, computed in one pass. */
  private consumerBases(): ReadonlyMap<string, string> {
    if (this.bases) return this.bases;
    const k = this.kind;
    const bases = new Map<string, string>();
    const ordinals = new Map<string, number>();
    const owners = new Map<string, string | undefined>();
    // The named function a call is in, by the key of the function it is directly in.
    const ownerName = (node: Ast.Node): string | undefined => {
      let parent = node.parent;
      while (parent && !this.isFnNode(parent)) parent = parent.parent;
      if (!parent) return undefined;
      const key = keyOf(parent);
      if (owners.has(key)) return owners.get(key);
      const name = this.functionName(parent) ?? ownerName(parent);
      owners.set(key, name);
      return name;
    };
    const ownerKey = (node: Ast.Node): string => {
      for (let parent = node.parent; parent; parent = parent.parent) {
        if (this.isFnNode(parent) && this.functionName(parent)) return keyOf(parent);
      }
      return '';
    };
    // Calls are collected in source order, so ordinals count the calls before each one.
    for (const call of this.consumerCalls()) {
      const callee = this.skipOuter(this.calleeOf(call));
      const name = (name: string, key: string) => {
        const counter = `${ownerKey(call)}:${name}`;
        const ordinal = (ordinals.get(counter) ?? 0) + 1;
        ordinals.set(counter, ordinal);
        const base = `${this.qualifiedName(ownerName(call))}_${graphqlName(name)}`;
        bases.set(key, ordinal > 1 ? `${base}_${ordinal}` : base);
      };
      if (callee.kind === k.ConditionalExpression) {
        // Each branch runs a function of its own: `(a ? useA : useB)()` reads through both.
        const names = this.branchesOf(callee).map((branch) => this.branchName(branch));
        for (const branch of new Set(names)) if (branch !== undefined) name(branch, `${keyOf(call)}#${branch}`);
        continue;
      }
      const named = this.branchName(callee);
      if (named !== undefined) name(named, keyOf(call));
      // `startQuery(issue, n)`: what it reads is named after the definition, `<Module>_<function>_issue`.
      const use = call.kind === k.CallExpression ? this.definitionUse(call) : undefined;
      const definition = use && use.kind !== 'preload' && use.kind !== 'live' ? this.branchName(use.arg) : undefined;
      if (definition !== undefined) name(definition, `${keyOf(call)}#definition`);
    }
    return (this.bases = bases);
  }

  /** The fragment a direct call reads what `fn` returns at a member path through (`split`: one of several types, see `Returned`). */
  protected consumerFragment(call: Ast.CallExpression | Ast.TaggedTemplateExpression, fn: FnNode, path: readonly string[], on: string, split?: true): FragmentIR | undefined {
    const base = this.consumerBase(call, fn);
    if (!base) return undefined;
    const name = consumerNameOn(base, path, split && on);
    let fragment = this.fragments.get(name);
    if (fragment && !this.consumers.has(fragment)) {
      this.report('error', codes.duplicateName, call,
        `The fragment for what this call returns is named "${name}", like another fragment of this module. Rename one of the functions.`, { recipe: 'rename' });
      return undefined;
    }
    if (!fragment) {
      fragment = {
        kind: 'fragment',
        name,
        on,
        file: this.file,
        set: createSelectionSet(on),
        arguments: [],
        start: call.getStart(this.sourceFile),
        end: call.end,
        consumer: this.functionName(fn) ?? this.text(this.calleeOf(call)),
      };
      this.fragments.set(name, fragment);
      this.consumers.set(fragment, fragment.consumer!);
      this.callConsumers.add(fragment);
      this.readerStarts.set(fragment, { node: call, context: false });
      this.consumerOrigins.set(fragment, fn.getSourceFile().fileName);
      if (this.isDefinitionCallback(fn)) this.definitionConsumers.add(fragment);
      this.feeds.add(fn.getSourceFile().fileName);
    }
    return fragment;
  }

  /** Every call of a function returning its own query data needs its consumer fragments, read or not. */
  protected ensureConsumers(calls: readonly CallLike[]): void {
    const k = this.kind;
    const candidates = calls.filter((call): call is Ast.CallExpression => call.kind === k.CallExpression && !this.operationsByCall.get(keyOf(call)));
    this.prefetchTypes(candidates);
    for (const call of candidates) {
      const use = this.definitionUse(call);
      if (use) {
        if (use.kind !== 'preload' && use.kind !== 'live' && use.fn) this.visitQueryReturns(this.host.summaryFor(use.fn), [], (path, on, split) => this.consumerFragment(call, use.fn!, path, on, split));
        continue;
      }
      // The types only spare asking for a callee's summary. Of an object (a function made by a factory, say), asking
      // what a function of the project returns costs less than asking what the object's type may hold. A structural
      // return type (`(): { text: string } => todo`) hides the data, not the consumer fragments. (Nor does the runtime's
      // type of an action's `run`, which its callers' consumer fragments are named by.)
      const callees = this.calleesOf(call);
      const { TypeFlags } = this.host.backend.sync;
      const type = this.typeAt(call);
      if (!callees.length && !this.primitiveType(type)) this.checkLooseGetter(call, this.withoutNullish(type));
      const possible = type.flags & (TypeFlags.Object | TypeFlags.Unknown | TypeFlags.NonPrimitive | TypeFlags.Any);
      if (!(possible && callees.length && callees.every((fn) => fn.body && !isExternalPath(fn.getSourceFile().fileName))) &&
        !this.carriedAt(call).length && !this.typeHolds(type) && !this.isObjectish(type) &&
        !this.actionsOf(call.expression)?.length) continue;
      let own = false;
      let handed = false;
      for (const fn of callees) {
        const visit = (items: readonly Returned[], path: readonly string[]) => {
          for (const item of items) {
            if (item.kind === 'query') {
              this.consumerFragment(call, fn, path, item.on, item.split);
              own = true;
            } else if (item.kind === 'slot') handed = true;
            else if (item.kind === 'object') for (const [name, nested] of item.members) visit(nested, [...path, name]);
            else if (item.kind === 'function') visit(item.returns, [...path, CALLED]);
          }
        };
        visit(this.host.summaryFor(fn), []);
      }
      // The result's type can hide the data a function returns, including
      // data it got from the caller. Follow how the caller uses that value.
      if ((own || handed) && this.looselyTyped(type)) this.checkLooseUse(call, call, type, own);
    }
    // A tag named where it is used (`firstTodo\`1\``): the functions it runs, as `resolveTagged` follows them.
    for (const tagged of this.prepare().tags) {
      if (this.operationsByCall.get(keyOf(tagged)) || (!this.carriedAt(tagged).length && !this.typeHolds(this.typeAt(tagged)) && !this.isObjectish(this.typeAt(tagged)))) continue;
      const found = this.functionsCalled(tagged.tag);
      if (found.unknown || found.params.length) continue;
      for (const declared of found.fns) {
        const fn = this.implementationOf(declared) ?? declared;
        this.visitQueryReturns(this.host.summaryFor(fn), [], (path, on, split) => this.consumerFragment(tagged, fn, path, on, split));
      }
    }
  }

  /** Every member path of a summary that holds the function's own query data. */
  protected visitQueryReturns(items: readonly Returned[], path: readonly string[], found: (path: readonly string[], on: string, split?: true) => void): void {
    for (const item of items) {
      if (item.kind === 'query') found(path, item.on, item.split);
      else if (item.kind === 'object') for (const [name, nested] of item.members) this.visitQueryReturns(nested, [...path, name], found);
      else if (item.kind === 'function') this.visitQueryReturns(item.returns, [...path, CALLED], found);
    }
  }

  /**
   * Whether a callee may be a function another call returned: that call itself, a
   * binding it initializes (`const add = useAddTodo()`, `const { add } = useActions()`),
   * or a property of one.
   */
  protected isCallResult(callee: Ast.Node, depth = 0): boolean {
    const k = this.kind;
    const node = this.skipOuter(callee);
    if (node.kind === k.CallExpression || node.kind === k.AwaitExpression) return true;
    if (node.kind === k.PropertyAccessExpression) return depth < 4 && this.isCallResult((node as Ast.PropertyAccessExpression).expression, depth + 1);
    if (node.kind !== k.Identifier) return false;
    let declaration = this.declarationOf(node);
    if (!declaration || declaration.getSourceFile().fileName !== this.file) return false;
    while (declaration.kind === k.BindingElement) declaration = declaration.parent.parent;
    if (declaration.kind !== k.VariableDeclaration) return false;
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    return !!initializer && depth < 4 && this.isCallResult(initializer, depth + 1);
  }

  /** The project functions a call runs, as `resolveCall` follows them: each branch of a conditional callee, or its signature's. */
  private calleesOf(call: Ast.CallExpression): FnNode[] {
    const callee = this.skipOuter(call.expression);
    if (callee.kind === this.kind.ConditionalExpression) {
      const fns = this.calledFunctions(callee);
      if (fns?.length) return fns;
    }
    // The `run` of a `useAction(fn)`: it runs `fn` (or one of several).
    const actions = this.actionsOf(callee);
    if (actions?.length) return actions;
    // A value of several functions (`const use = flag ? useA : useB`): each, as `resolveCall` follows them.
    const values = this.valueCallees(call);
    if (values) return values.unknown ? [] : values.fns.map((fn) => this.implementationOf(fn) ?? fn);
    const signature = this.signatureOf(call);
    const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
    if (!declaration || isExternalPath(declaration.path)) return [];
    const resolved = declaration.resolve();
    const fn = resolved && this.isFnNode(resolved) ? this.implementationOf(resolved) : undefined;
    return fn ? [fn] : [];
  }

  /** Spreads the consumer fragments of every direct call on what a function returns from its own query. */
  protected spreadConsumers(fn: FnNode): void {
    const own = this.ownReturns.get(keyOf(fn));
    if (!own) return;
    const consumers = this.host.consumersOf(fn);
    for (const { path, targets, site } of own.values()) {
      const start = site.getStart(this.sourceFile);
      // Several types no GraphQL type covers: each spreads the fragment of its type (see `withQueryTypes`).
      const split = !this.ownTypeOf(targets);
      for (const target of targets) {
        // Writes in the function after its query starts, before it returns the data, come before what callers read.
        const writes = consumers.length ? this.writesBefore(site, target.root) : [];
        for (const consumer of consumers) {
          const name = consumerNameOn(consumer.base, path, split && target.set.type);
          const key = `${consumer.file}#${name}`;
          if (!target.set.spreads.has(key)) {
            target.set.spreads.set(key, {
              name, file: consumer.file, cond: null, passed: NOTHING_PASSED, start, end: site.end,
              ...(path.includes(CALLED) ? { optional: true as const } : {}), ...(writes.length ? { writes } : {}),
            });
          }
        }
      }
    }
  }
}
