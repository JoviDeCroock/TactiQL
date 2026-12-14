/**
 * Layer 8 of the chain listed at the top of analyze.ts, the section "The write rule" of a
 * module's analysis: an argument is computed where the query starts, so a write between that
 * and the read that lands on the value read is an error (`writtenAfter`, `argumentWrite`),
 * and a guard is widened by any write that may reach it (`guardWrite`). With it, what code
 * may run unseen in between: implicit runs (coercions, `await`, getters and setters,
 * iteration), calls into packages (`outOfSight`, `takesFunctionAt`) and opaque calls. What it
 * calls in the rest of the analysis is declared as abstract members in `AnalysisSurface`, or
 * here when no other section calls it.
 */
import type { OpaqueRun } from './analysis-results.ts';
import type { FieldSite, FnNode, OperationMeta, Place, StaleWrite, WindowCall, WriteRule } from './analysis-types.ts';
import { within } from './analyze-functions.ts';
import { INDEX_NAME, LATER_BUILTINS, LATER_HOOKS, NO_NAMES, OPAQUE_DEPTH } from './analyze-tables.ts';
import type { Ast, Sync } from './backend.ts';
import { builtinLeaves, COERCION_METHODS, isExternalPath, type CopyHooks, type LeafHooks } from './builtins.ts';
import type { PropertyNames } from './facts.ts';
import { ANY_NAMES } from './field-writes.ts';
import { keyOf, same } from './node-keys.ts';
import { Places } from './places.ts';

export abstract class WriteRuleAnalysis extends Places {
  private staleWrites = new Map<string, StaleWrite | null>();
  /** The calls a function makes while it runs, by function (see `callsIn`). */
  private windowCalls = new Map<string, readonly { call: WindowCall; site: Ast.Node }[]>();
  /** Whether a local object never escaped, by declaration (see `neverEscaped`). */
  private escapes = new Map<string, boolean>();
  /** The paths below a local object that are assigned new objects, by declaration (see `neverEscaped`). */
  private replacedPaths = new Map<string, readonly (readonly string[])[]>();
  /** Whether running a function may call code out of sight, and those being answered (see `runsOpaque`). */
  private opaqueRuns = new Map<string, { opaque: boolean; handed: ReadonlySet<number> }>();
  private opaqueComputing = new Set<string>();
  /** Getters and setters defined on objects of this module, by the object's declaration (see `definedAccessorsOf`). */
  private definedAccessors: Map<string, FnNode[] | 'unknown'> | undefined;
  private coercing: Set<number> | undefined;


  // What only this section calls in the rest of the analysis (the rest is in `AnalysisSurface`).
  /** The line a node starts on, counted from 1. */
  protected abstract lineOf(node: Ast.Node): number;
  /** The item types of a list, also one intersected with a function (a list field with optional arguments) or with more (`ColumnDef<TData>[] & [...TColumns]` of TanStack Table 9): those of each list in it. */
  protected abstract listItemTypes(type: Sync.Type): Sync.Type[];

  // ---------------------------------------------------------------------------
  // The write rule. An argument is computed where the query starts. A write between
  // that and the read that the compiler can see lands on the very value read is an
  // error (must-alias); what it cannot see, the development check catches at the read.
  // A guard is widened by any write that may reach it (may-alias), never rejected.
  // ---------------------------------------------------------------------------

  /**
   * A write that changes, between the start of the query and the read, what a hoisted
   * expression reads. For an argument (see `argumentWrite`): a write the compiler can
   * see lands on the value read, or on the way to it. For a guard (see `guardWrite`): a
   * write that may, which widens the guard. Writes count after the query starts in the
   * function that starts it, in a function made there that may run before the read,
   * and in what calls there run (see `inWindow`).
   */
  protected writtenAfter(expression: Ast.Node, meta: OperationMeta, rule: WriteRule): StaleWrite | undefined {
    const key = `${keyOf(expression)}@${meta.callStart}:${rule}${meta.render ? ':render' : ''}`;
    const known = this.staleWrites.get(key);
    if (known !== undefined) return known ?? undefined;
    let found: StaleWrite | undefined;
    for (const reference of this.referencesIn(expression)) {
      found = rule === 'argument' ? this.argumentWrite(reference, meta) : this.guardWrite(reference, meta);
      if (found) break;
    }
    this.staleWrites.set(key, found ?? null);
    return found;
  }

  /**
   * A write the compiler can see lands on what an argument reads (must-alias): at the
   * same place (see `placeOf`), on a property on the way to the value read, or inside
   * it. A write to another object, or to one the compiler cannot name, is not: the
   * development check compares the value at the read with the one sent.
   */
  private argumentWrite(reference: Ast.Node, meta: OperationMeta): StaleWrite | undefined {
    return this.writeOf(reference, reference, meta) ?? this.computedWrite(reference, reference, meta, new Set());
  }

  /**
   * A write in the window of `reference` that lands on what `target` reads: `reference`
   * itself, or a signal a computed read there is computed from (see `computedWrite`).
   */
  private writeOf(target: Ast.Node, reference: Ast.Node, meta: OperationMeta): StaleWrite | undefined {
    // A value with no property on the way or inside (a number) no field write changes.
    const names = this.namesRead(target);
    if (!names.names.size && !names.index && !names.any) return undefined;
    // Most functions write nothing after the query starts: then where the value is does not matter.
    const sites = this.windowSites(this.readRoots(target), meta.boundary).filter((site) => !site.binding && !site.assumed);
    if (!sites.length) return undefined;
    const deep = this.readPlace(target);
    // Where the read starts, before members of a literal are followed (`filter.limit` of
    // `const filter = { limit: size }` is the slot of the literal, which `filter.limit++`
    // writes, as well as what `size` holds): a write's place is found the same way.
    const shallow = this.slotPlace(target);
    const places = [deep, shallow].filter((place, index, all): place is Place =>
      !!place && all.findIndex((other) => other?.root === place.root && other.path.join('\0') === place.path.join('\0')) === index);
    if (!places.length) return undefined;
    const once = this.readOnce(reference, meta);
    let inside: PropertyNames | undefined;
    for (const site of sites) {
      const written = this.sitePlace(site);
      const read = written && places.find((place) => place.root === written.root);
      if (!written || !read) continue;
      const name = this.pathWritten(written.path, site.names, read.path, () => (inside ??= this.namesInside(target)));
      if (name === undefined || !this.inWindow(site, reference, meta, once, 'argument')) continue;
      // Some elements only (`rows[index]`, a write under a condition in a callback of
      // `map`): maybe not the one read, which the development check compares at the read.
      const shared = Math.min(written.path.length, read.path.length);
      if (written.path.slice(0, shared).some((step, index) => step === '*' || read.path[index] === '*') && this.partialWrite(site)) continue;
      return { reference, site, name, ...(same(target, reference) ? {} : { through: target }) };
    }
    return undefined;
  }

  /**
   * The place of a property read (`filter.limit`, `filter['opts'].limit`) at the object its
   * chain starts from, found as a write's receiver is (see `sitePlace`): the members of a
   * literal on the way are not followed to what they were made with.
   */
  private slotPlace(reference: Ast.Node): Place | undefined {
    const k = this.kind;
    const path: string[] = [];
    let node = this.skipOuter(reference);
    while (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
      path.unshift(node.kind === k.PropertyAccessExpression
        ? (node as Ast.PropertyAccessExpression).name.text
        : this.literalKey((node as Ast.ElementAccessExpression).argumentExpression) ?? '*');
      node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    }
    if (!path.length) return undefined;
    const base = this.placeOf(node);
    return base && { root: base.root, path: [...base.path, ...path] };
  }

  /** The place a reference reads; for `count.peek()`, the signal's `value`, which it returns. */
  protected readPlace(reference: Ast.Node): Place | undefined {
    const node = this.skipOuter(reference);
    if (node.kind === this.kind.PropertyAccessExpression && node.parent?.kind === this.kind.CallExpression && this.signalRead(node.parent)) {
      return this.placeOf((node as Ast.PropertyAccessExpression).expression, ['value']);
    }
    return this.placeOf(reference);
  }

  /**
   * A write that lands on a signal a computed signal read by `target` is computed from:
   * `const total = computed(() => a.value + b.value)`, then `a.value = 6` before the read
   * of `total.value` changes what it reads (must-alias, through the computed's body, and
   * through computeds it reads in turn). Only where the body is in sight: a computed made
   * out of sight is the development check's, which compares the value at the read.
   */
  private computedWrite(reference: Ast.Node, target: Ast.Node, meta: OperationMeta, seen: Set<string>): StaleWrite | undefined {
    const body = this.computedBody(target);
    if (!body || seen.has(keyOf(body)) || seen.size > 16) return undefined;
    seen.add(keyOf(body));
    for (const dependency of this.referencesIn(body)) {
      const found = this.writeOf(dependency, reference, meta) ?? this.computedWrite(reference, dependency, meta, seen);
      if (found) return found;
    }
    return undefined;
  }

  /**
   * The body of the computed signal a read is of (`total.value`, `total.peek()` with
   * `const total = computed(() => ...)` or `useComputed(() => ...)`, in sight), or undefined.
   */
  private computedBody(read: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    const node = this.skipOuter(read);
    if (node.kind !== k.PropertyAccessExpression || !this.isSignalMember((node as Ast.PropertyAccessExpression).name)) return undefined;
    const receiver = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    if (receiver.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(receiver);
    if (!declaration || declaration.kind !== k.VariableDeclaration) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier || !this.isConstName(variable.name) || !variable.initializer) return undefined;
    const call = this.skipOuter(variable.initializer);
    if (call.kind !== k.CallExpression) return undefined;
    const callee = this.nameNodeOf((call as Ast.CallExpression).expression);
    if (!callee || (this.text(callee) !== 'computed' && this.text(callee) !== 'useComputed')) return undefined;
    const fn = (call as Ast.CallExpression).arguments[0];
    const literal = fn && this.skipOuter(fn);
    return literal && this.isFunctionLiteral(literal) ? (literal as FnNode).body : undefined;
  }

  /**
   * A write that may change what a guard reads (may-alias): a property with a name the
   * read depends on, on an object the compiler cannot prove is another (see `differs`).
   * How the two came to share an object does not matter, only the name.
   */
  private guardWrite(reference: Ast.Node, meta: OperationMeta): StaleWrite | undefined {
    const read = this.namesRead(reference);
    if (!read.names.size && !read.index && !read.any) return undefined;
    const roots = this.readRoots(reference);
    const once = this.readOnce(reference, meta);
    for (const site of this.windowSites(roots, meta.boundary)) {
      if (site.binding) continue;
      const name = this.overlap(site.names, read);
      if (name === undefined || !this.inWindow(site, reference, meta, once, 'guard')) continue;
      if (site.receiver && this.differs(site.receiver, site.path ?? [], { roots, at: site.site, boundary: meta.boundary, start: meta.callStart })) continue;
      return { reference, site, name };
    }
    return this.opaqueCall(reference, meta, roots, once);
  }

  /**
   * A call in the window of a guard that the compiler cannot prove leaves what the guard
   * reads alone, which widens it: one of a function it cannot see (a bound function, a
   * function held in a prop or made by another call), unless every object the guard reads
   * is a local that never escaped; or one of a library that is handed one of them. Calls
   * of the project's functions are followed (their writes are sites); those of the
   * language's built-ins, of hooks, and of the generated module are known.
   */
  private opaqueCall(reference: Ast.Node, meta: OperationMeta, roots: ReadonlySet<string>, once: boolean): StaleWrite | undefined {
    const boundary = meta.boundary;
    if (!boundary) return undefined;
    const calls = this.windowCallsIn(boundary);
    if (!calls.length) return undefined;
    let local: boolean | undefined;
    for (const { call, site } of calls) {
      if (call.pos < meta.callStart || within(call, meta.call)) continue;
      const pseudo: FieldSite = { names: ANY_NAMES, at: call, site };
      if (!this.inWindow(pseudo, reference, meta, once, 'guard')) continue;
      const verdict = this.callLeaves(call, roots);
      if (verdict === 'leaves') continue;
      if (verdict === 'opaque') {
        // Every object on the way to the value read, not only the first (`local.settings.on`).
        local ??= (() => {
          const { root, steps } = this.chainOf(reference);
          const first = root.kind === this.kind.Identifier ? this.declarationOf(root) : undefined;
          return [...roots].every((key) => {
            const declaration = this.rootDeclarations.get(key);
            return this.neverEscaped(declaration, boundary, first && same(first, declaration!) ? steps : []);
          });
        })();
        if (local) continue;
      }
      return { reference, site: pseudo, name: '*' };
    }
    return undefined;
  }

  /**
   * The calls `fn` makes while it runs (see `WindowCall`), with where each runs: in it, or
   * in a callback a call there runs right away (see `opaqueCall`).
   */
  private windowCallsIn(fn: Ast.Node): readonly { call: WindowCall; site: Ast.Node }[] {
    const key = keyOf(fn);
    const known = this.windowCalls.get(key);
    if (known) return known;
    const k = this.kind;
    const out: { call: WindowCall; site: Ast.Node }[] = [];
    const accesses: { call: WindowCall; site: Ast.Node }[] = [];
    const visit = (node: Ast.Node, site: Ast.Node | undefined) => {
      if (!same(node, fn)) {
        if (this.isFunctionBoundary(node)) {
          const now = this.runsNow(node) ?? this.runByHidden(node);
          if (!now || now === 'never') return;
          node.forEachChild((child) => visit(child, site ?? now));
          return;
        }
        if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) {
          // Defining a class runs its decorators, its `extends` expression, computed member
          // names, static initializers and static blocks; its methods run on its instances.
          for (const part of this.classDefinitionParts(node as Ast.ClassLikeDeclaration)) visit(part, site);
          return;
        }
      }
      if (node.kind === k.CallExpression || node.kind === k.NewExpression || node.kind === k.TaggedTemplateExpression || node.kind === k.ForOfStatement ||
          node.kind === k.SpreadElement || this.implicitRun(node)) {
        out.push({ call: node as WindowCall, site: site ?? node });
      } else if (node.kind === k.PropertyAccessExpression) {
        accesses.push({ call: node as Ast.PropertyAccessExpression, site: site ?? node });
      }
      node.forEachChild((child) => visit(child, site));
    };
    visit(fn, undefined);
    // A getter or setter of the project runs where its property is read or written.
    this.prefetchSymbols(accesses.map(({ call }) => (call as Ast.PropertyAccessExpression).name));
    const { SymbolFlags } = this.host.backend.sync;
    for (const access of accesses) {
      const symbol = this.symbolAt((access.call as Ast.PropertyAccessExpression).name);
      if (symbol && symbol.flags & SymbolFlags.Accessor && symbol.declarations.some((handle) => !isExternalPath(handle.path))) out.push(access);
      // A getter or setter `Object.defineProperty` put on the object (`definedAccessors`).
      else if (this.definedAccessorsOf((access.call as Ast.PropertyAccessExpression).expression)) out.push(access);
    }
    out.sort((a, b) => a.call.pos - b.call.pos);
    this.windowCalls.set(key, out);
    return out;
  }

  /**
   * What a call does to the objects of `roots`: `leaves` them alone (a function the
   * compiler follows and that calls nothing out of sight, see `followedOpaque`, a
   * built-in of the language, a hook, the generated module, a library function not
   * handed one), `touches` them (a library function handed one), or is `opaque` (a
   * function it cannot see, which may hold any of them). `any` for roots the caller does
   * not know (see `runsOpaque`): a library function handed any object touches.
   */
  private callLeaves(
    call: WindowCall,
    roots: ReadonlySet<string> | 'any',
    owner?: FnNode,
    depth = 0,
    pending?: Set<string>,
    handed?: Set<number>,
  ): 'leaves' | 'touches' | 'opaque' {
    const k = this.kind;
    if (this.implicitRun(call)) return this.implicitLeaves(call, owner, depth, pending);
    if (call.kind === k.ForOfStatement) return this.iterationLeaves((call as Ast.ForOfStatement).expression);
    if (call.kind === k.SpreadElement) return this.iterationLeaves((call as Ast.SpreadElement).expression);
    if (call.kind === k.PropertyAccessExpression) return this.accessorLeaves(call as Ast.PropertyAccessExpression, owner, depth, pending, roots, handed);
    if (call.kind === k.CallExpression && this.generatedEntry(call as Ast.CallExpression)) return 'leaves';
    // `count.peek()` reads the signal, as `count.value` does: it writes nothing.
    if (call.kind === k.CallExpression && this.signalRead(call as Ast.CallExpression)) return 'leaves';
    // A tagged template calls its tag with the strings and the values.
    const tagged = call.kind === k.TaggedTemplateExpression ? call as Ast.TaggedTemplateExpression : undefined;
    const callee = tagged ? tagged.tag : (call as Ast.CallExpression).expression;
    const args: readonly Ast.Node[] = tagged
      ? tagged.template.kind === k.TemplateExpression ? (tagged.template as Ast.TemplateExpression).templateSpans.map((span) => span.expression) : []
      : (call as Ast.CallExpression).arguments ?? [];
    const target = this.calleeTarget(callee);
    const handles = target?.symbol?.declarations ?? [];
    if (handles.some((handle) => handle.path === this.host.generatedPath)) return 'leaves';
    // `super(...)` and `new C(...)` of project classes: their constructors and field initializers run.
    const made = call.kind === k.NewExpression ? this.classesOf(this.skipOuter(callee))
      : this.skipOuter(callee).kind === k.SuperKeyword ? this.baseClassesOf(call) : undefined;
    if (made?.length) return this.constructedOpaque(made, args, owner, depth, pending, roots, handed) ? 'opaque' : 'leaves';
    const invoked = tagged ? undefined : this.invokedBy(call as Ast.CallExpression);
    const bodies = tagged ? this.functionsOf(callee) : invoked ? this.functionsOf(invoked.fn) : this.calleeBodies(call as Ast.CallExpression);
    // The tag gets the strings first: what it calls of its arguments is not known.
    if (bodies.length) return this.followedOpaque(bodies, tagged ? undefined : invoked ? invoked.args : args, owner, depth, pending, roots, handed) ? 'opaque' : 'leaves';
    // `f.call(self, ...)` of a function out of sight: as a call of it.
    const handled = invoked ? this.calleeTarget(invoked.fn)?.symbol?.declarations ?? [] : handles;
    if (!this.outOfSight(handled)) return 'opaque';
    // Code out of sight runs what it is handed: a function whose code is out of sight too, or one of the project's that runs such code.
    const later = LATER_BUILTINS.has(target?.text ?? '') || LATER_HOOKS.has(target?.text ?? '');
    if (!invoked && !later && this.handsHidden(call as Ast.CallExpression | Ast.NewExpression, args, owner, depth, pending)) return 'opaque';
    // `run.call(list, f)` with `const run = [].forEach`: what it is handed, whatever it calls.
    if (invoked && (invoked.args ?? args).some((arg) => {
      const value = this.skipOuter(arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg);
      return !this.isFunctionLiteral(value) && this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(value))).length > 0 &&
        (!this.functionsOf(value).length || this.followedOpaque(this.functionsOf(value), undefined, owner, depth, pending));
    })) return 'opaque';
    if (this.libraryDeclarations(handled)) return builtinLeaves(callee, args, this.builtins);
    if (invoked) return 'opaque';
    if (/^use[A-Z]/.test(target!.symbol!.name)) return 'leaves';
    // A library function sees what it is given: an object of `roots`, or something holding one.
    const given = [...args, ...(target?.receiver ? [target.receiver] : [])];
    return given.some((value) => this.handsOn(value, roots, owner, handed)) ? 'touches' : 'leaves';
  }

  /**
   * Code the language runs at a node without a call written there, which may be the
   * program's: a coercion of an operand to a primitive (`+v`, `v + ''`, `v < 1`, `v == 1`,
   * `${v}`, `o[v]`, `v++`, which run `valueOf`, `toString` or `Symbol.toPrimitive`), `await`
   * (a thenable's `then`), `instanceof` (`Symbol.hasInstance`), array destructuring and
   * `yield*` (an iterator), a decorator, and a `using` declaration (`Symbol.dispose`).
   * Judged by `implicitLeaves`.
   */
  private implicitRun(node: Ast.Node): boolean {
    const k = this.kind;
    switch (node.kind) {
      case k.PrefixUnaryExpression: {
        const operator = (node as Ast.PrefixUnaryExpression).operator;
        return operator === k.PlusToken || operator === k.MinusToken || operator === k.TildeToken || operator === k.PlusPlusToken || operator === k.MinusMinusToken;
      }
      case k.PostfixUnaryExpression:
      case k.AwaitExpression:
      case k.Decorator:
        return true;
      case k.BinaryExpression:
        return this.coercingOperators().has((node as Ast.BinaryExpression).operatorToken.kind) || (node as Ast.BinaryExpression).operatorToken.kind === k.InstanceOfKeyword ||
          (node as Ast.BinaryExpression).operatorToken.kind === k.InKeyword ||
          // `[a] = it`: a destructuring assignment iterates.
          ((node as Ast.BinaryExpression).operatorToken.kind === k.EqualsToken && this.skipOuter((node as Ast.BinaryExpression).left).kind === k.ArrayLiteralExpression);
      case k.TemplateExpression:
        return node.parent?.kind !== k.TaggedTemplateExpression;
      case k.ElementAccessExpression:
        return this.literalKey((node as Ast.ElementAccessExpression).argumentExpression) === undefined;
      case k.YieldExpression:
        return !!(node as Ast.YieldExpression).asteriskToken;
      case k.VariableDeclaration: {
        const variable = node as Ast.VariableDeclaration;
        const using = !!node.parent && !!(node.parent.flags & this.host.backend.ast.NodeFlags.Using);
        return using || (variable.name.kind === k.ArrayBindingPattern && !!variable.initializer);
      }
      default:
        return false;
    }
  }

  /** Operators that convert their operands to primitives, which may run `valueOf` or `toString` of an object. */
  private coercingOperators(): ReadonlySet<number> {
    if (this.coercing) return this.coercing;
    const k = this.kind;
    return (this.coercing = new Set<number>([
      k.PlusToken, k.MinusToken, k.AsteriskToken, k.SlashToken, k.PercentToken, k.AsteriskAsteriskToken,
      k.AmpersandToken, k.BarToken, k.CaretToken, k.LessThanLessThanToken, k.GreaterThanGreaterThanToken, k.GreaterThanGreaterThanGreaterThanToken,
      k.LessThanToken, k.GreaterThanToken, k.LessThanEqualsToken, k.GreaterThanEqualsToken, k.EqualsEqualsToken, k.ExclamationEqualsToken,
      k.PlusEqualsToken, k.MinusEqualsToken, k.AsteriskEqualsToken, k.SlashEqualsToken, k.PercentEqualsToken, k.AsteriskAsteriskEqualsToken,
      k.AmpersandEqualsToken, k.BarEqualsToken, k.CaretEqualsToken, k.LessThanLessThanEqualsToken, k.GreaterThanGreaterThanEqualsToken,
      k.GreaterThanGreaterThanGreaterThanEqualsToken,
    ]));
  }

  /** What code `implicitRun` names runs: the language's own (`leaves`), or code that may be the program's (`opaque`). */
  private implicitLeaves(node: Ast.Node, owner: FnNode | undefined, depth: number, pending: Set<string> | undefined): 'leaves' | 'opaque' {
    const k = this.kind;
    const verdict = (runs: boolean) => (runs ? 'opaque' : 'leaves');
    switch (node.kind) {
      case k.PrefixUnaryExpression:
        return verdict(this.coercionRuns((node as Ast.PrefixUnaryExpression).operand));
      case k.PostfixUnaryExpression:
        return verdict(this.coercionRuns((node as Ast.PostfixUnaryExpression).operand));
      case k.TemplateExpression:
        return verdict((node as Ast.TemplateExpression).templateSpans.some((span) => this.coercionRuns(span.expression)));
      case k.ElementAccessExpression:
        return verdict(this.coercionRuns((node as Ast.ElementAccessExpression).argumentExpression));
      case k.YieldExpression:
        return (node as Ast.YieldExpression).expression ? this.iterationLeaves((node as Ast.YieldExpression).expression!) : 'leaves';
      case k.AwaitExpression:
        return verdict(this.awaitRuns((node as Ast.AwaitExpression).expression));
      case k.Decorator: {
        // `@dec` calls `dec` with the class; `@dec(x)` is a call of its own, and calls what it returns.
        const expression = this.skipOuter((node as Ast.Decorator).expression);
        const bodies = expression.kind === k.CallExpression ? [] : this.functionsOf(expression);
        return bodies.length && !this.followedOpaque(bodies, undefined, owner, depth, pending) ? 'leaves' : 'opaque';
      }
      case k.VariableDeclaration: {
        const variable = node as Ast.VariableDeclaration;
        // Disposal runs `Symbol.dispose` of what it holds when the block is left.
        if (node.parent && node.parent.flags & this.host.backend.ast.NodeFlags.Using) return 'opaque';
        return this.iterationLeaves(variable.initializer!);
      }
      case k.BinaryExpression: {
        const binary = node as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        if (operator === k.EqualsToken) return this.iterationLeaves(binary.right);
        if (operator === k.InstanceOfKeyword) return verdict(this.hasInstanceRuns(binary.right));
        if (operator === k.InKeyword) return verdict(this.coercionRuns(binary.left));
        if (operator === k.EqualsEqualsToken || operator === k.ExclamationEqualsToken) {
          // Against `null` or `undefined`, nothing is converted.
          const nullish = (side: Ast.Node) => {
            const value = this.skipOuter(side);
            return value.kind === k.NullKeyword || (value.kind === k.Identifier && (value as Ast.Identifier).text === 'undefined');
          };
          if (nullish(binary.left) || nullish(binary.right)) return 'leaves';
        }
        return verdict(this.coercionRuns(binary.left) || this.coercionRuns(binary.right));
      }
      default:
        return 'opaque';
    }
  }

  /**
   * Whether converting a value to a primitive may run the program's code (`valueOf`,
   * `toString`, `Symbol.toPrimitive`, `toJSON` for `JSON.stringify`): not for a primitive
   * by type, nor for a literal written there without such a method, nor for an object of
   * a type the language declares (a `Date`, a list of primitives), whose methods are the
   * language's own. Any other object may be the program's.
   */
  private coercionRuns(expression: Ast.Node, depth = 0): boolean {
    const k = this.kind;
    if (depth > 4) return true;
    const node = this.skipOuter(expression);
    switch (node.kind) {
      case k.NumericLiteral: case k.BigIntLiteral: case k.StringLiteral: case k.NoSubstitutionTemplateLiteral:
      case k.TrueKeyword: case k.FalseKeyword: case k.NullKeyword: case k.RegularExpressionLiteral:
      case k.ArrowFunction: case k.FunctionExpression:
        return false;
      case k.TemplateExpression:
        // Its own spans are judged where they are.
        return false;
      case k.ArrayLiteralExpression:
        return (node as Ast.ArrayLiteralExpression).elements.some((element) => element.kind === k.SpreadElement || this.coercionRuns(element, depth + 1));
      case k.ObjectLiteralExpression:
        return (node as Ast.ObjectLiteralExpression).properties.some((property) => {
          if (property.kind === k.SpreadAssignment) return true;
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          if (name === undefined || COERCION_METHODS.has(name)) return true;
          if (property.kind === k.PropertyAssignment) return this.coercionRuns((property as Ast.PropertyAssignment).initializer, depth + 1);
          if (property.kind === k.ShorthandPropertyAssignment) return this.coercionRuns((property as Ast.ShorthandPropertyAssignment).name, depth + 1);
          return property.kind !== k.MethodDeclaration;
        });
    }
    return this.typeCoercionRuns(this.typeAt(node), 0);
  }

  /** `coercionRuns` by type: a primitive, or an object of a type the language declares (and lists of them), runs nothing of the program's. */
  private typeCoercionRuns(type: Sync.Type, depth: number): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (depth > 4) return true;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.typeCoercionRuns(member, depth + 1));
    if (!this.mayBeObject(type)) return false;
    if (!(type.flags & TypeFlags.Object)) return true;
    if (this.facts.isList(type)) {
      return this.facts.typeArguments(type).some((element) => this.typeCoercionRuns(element, depth + 1));
    }
    // A function converts with `Function.prototype.toString`, unless it has a method of its own.
    const symbol = type.getSymbol();
    return !symbol || !this.libraryType(symbol);
  }

  /** Whether `await` of a value may run the program's code: a thenable that is no promise of the language. */
  private awaitRuns(expression: Ast.Node): boolean {
    return this.awaitTypeRuns(this.typeAt(this.skipOuter(expression)));
  }

  /** `awaitRuns` by type. */
  private awaitTypeRuns(awaited: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.checker.getNonNullableType(awaited);
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.some((member) => {
      if (!this.mayBeObject(member)) return false;
      const symbol = member.getSymbol();
      return !(symbol?.name === 'Promise' && this.libraryType(symbol));
    });
  }

  /**
   * Whether a type's symbol is the library's: declared in a default lib file, and elsewhere only by interfaces that add
   * to it (`declare global { interface Promise<T> { ... } }`), which change its type, not what runs (QA13 #17).
   */
  protected libraryType(symbol: Sync.Symbol): boolean {
    return this.libraryDeclarations(symbol.declarations);
  }

  /**
   * `libraryType` by declarations: some in a default lib file, the others only types an interface adds (an interface, or a
   * member of one: a member merges only with the members of interfaces of the same name). A patched prototype
   * (`Array.prototype.x = ...`) is outside the model (SOUNDNESS.md).
   */
  protected libraryDeclarations(handles: Sync.Symbol['declarations']): boolean {
    return this.declaredBy(handles, (path) => /[\\/]lib\.[\w.]+\.d\.ts$/.test(path));
  }

  /** Whether a symbol's code is out of sight: declared in a package or a declaration file, and in the project only by types an interface adds (as `libraryDeclarations`). */
  protected outOfSight(handles: Sync.Symbol['declarations']): boolean {
    return this.declaredBy(handles, isExternalPath);
  }

  /** Some declaration in a file `where` accepts, the others only interfaces or their members, which add types and no code. */
  private declaredBy(handles: Sync.Symbol['declarations'], where: (path: string) => boolean): boolean {
    const k = this.kind;
    const typesOnly = (kind: number) => kind === k.InterfaceDeclaration || kind === k.PropertySignature || kind === k.MethodSignature ||
      kind === k.CallSignature || kind === k.ConstructSignature || kind === k.IndexSignature;
    return handles.some((handle) => where(handle.path)) && handles.every((handle) => where(handle.path) || typesOnly(handle.kind));
  }

  /**
   * Whether `x instanceof C` may run the program's code: `C` is a class of the project
   * with a static `[Symbol.hasInstance]` (or extends one), or a value out of sight. A
   * class the language declares (`Error`) runs its own.
   */
  private hasInstanceRuns(constructor: Ast.Node): boolean {
    const k = this.kind;
    const classes = this.classesOf(this.skipOuter(constructor));
    if (classes.length) {
      const own = classes.some((made) => made.members.some((member) => {
        const name = (member as Ast.MethodDeclaration).name;
        return !!name && name.kind === k.ComputedPropertyName && /hasInstance/.test(this.foreignText(name));
      }));
      const base = (classes.at(-1)!.heritageClauses?.find((clause) => clause.token === k.ExtendsKeyword)?.types[0] as Ast.ExpressionWithTypeArguments | undefined)?.expression;
      return own || (!!base && this.hasInstanceRuns(base));
    }
    return !this.libraryDeclarations(this.calleeTarget(constructor)?.symbol?.declarations ?? []);
  }

  /**
   * Whether a call of code out of sight (a built-in, a hook, a library) is handed a
   * function it may run before it returns that may run code out of sight: one whose code
   * is out of sight (a parameter, a prop, what a library returned), or a function of the
   * project that runs such code. Only arguments where the callee's declared parameter is a
   * function count (`forEach(callbackfn)`, `useMemo(factory)`, `new Promise(executor)`,
   * `useState(init)`), not a value it stores (`list.push(f)`). A function written in place
   * is judged where it is written (see `windowCallsIn`), and one of the parameters of
   * `owner` its callers check, when `owner` calls it right away (`FieldWrites.callsNow`).
   */
  private handsHidden(
    call: Ast.CallExpression | Ast.NewExpression, args: readonly Ast.Node[], owner: FnNode | undefined, depth: number, pending: Set<string> | undefined,
  ): boolean {
    const k = this.kind;
    if (call.kind !== k.CallExpression && call.kind !== k.NewExpression) return false;
    const callsNow = owner && owner.body ? this.fieldWrites(owner).callsNow : [];
    for (const [index, arg] of args.entries()) {
      const value = this.skipOuter(arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg);
      if (this.isFunctionLiteral(value)) continue;
      const type = this.withoutNullish(this.typeAt(value));
      if (!this.facts.callSignaturesOf(type).length) {
        // An object, list or instance holding functions (`lib.run({ onItem: f })`, `[f, g]`, `new Runner(f)`) the library may call.
        if (this.takesHolderAt(call, arg.kind === k.SpreadElement ? undefined : index) && this.holdsHidden(value, owner, depth, pending, 0)) return true;
        continue;
      }
      if (!this.takesFunctionAt(call, arg.kind === k.SpreadElement ? undefined : index)) continue;
      const own = owner ? this.ownParamPath(value, owner) : undefined;
      if (own && callsNow.some((entry) => entry.index === own.index && entry.path.join('\0') === own.path.join('\0'))) continue;
      const fns = this.functionsOf(value);
      if (!fns.length || this.followedOpaque(fns, undefined, owner, depth, pending)) return true;
    }
    return false;
  }

  /**
   * The getters and setters `Object.defineProperty`, `Object.defineProperties` or
   * `Reflect.defineProperty` put anywhere in this module on the object a name of this
   * module holds (`Object.defineProperty(o, 'b', { get() { ... } })`), which reading any
   * property of it may run; `unknown` when a descriptor is not written there or holds a
   * function the compiler does not find. Undefined when nothing defines one on it.
   */
  private definedAccessorsOf(receiver: Ast.Node): FnNode[] | 'unknown' | undefined {
    const k = this.kind;
    const node = this.skipOuter(receiver);
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration || declaration.getSourceFile().fileName !== this.file) return undefined;
    if (!this.definedAccessors) {
      const all = new Map<string, FnNode[] | 'unknown'>();
      const add = (target: Ast.Node, found: FnNode[] | 'unknown') => {
        const name = this.skipOuter(target);
        const owner = name.kind === k.Identifier ? this.declarationOf(name) : undefined;
        if (!owner) return;
        const key = keyOf(owner);
        const known = all.get(key);
        all.set(key, known === 'unknown' || found === 'unknown' ? 'unknown' : [...(known ?? []), ...found]);
      };
      // The functions of a descriptor's `get` and `set`; `value` too, which a call of the property runs.
      const accessorsIn = (descriptor: Ast.Node | undefined): FnNode[] | 'unknown' => {
        const literal = descriptor && this.skipOuter(descriptor);
        if (!literal || literal.kind !== k.ObjectLiteralExpression) return 'unknown';
        const out: FnNode[] = [];
        for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
          if (property.kind === k.SpreadAssignment) return 'unknown';
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          if (name !== 'get' && name !== 'set' && name !== 'value') continue;
          if (property.kind === k.MethodDeclaration || property.kind === k.GetAccessor || property.kind === k.SetAccessor) {
            if (name !== 'value') out.push(property as FnNode);
            continue;
          }
          const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
            : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
          if (!value || !this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(value))).length) continue;
          if (name === 'value') continue;
          const fns = this.functionsOf(value);
          if (!fns.length) return 'unknown';
          out.push(...fns);
        }
        return out;
      };
      const visit = (child: Ast.Node): void => {
        if (child.kind === k.CallExpression) {
          const call = child as Ast.CallExpression;
          const member = this.calleeMember(call.expression);
          const owner = member && this.skipOuter(member.receiver);
          const builtin = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
          const [target, second, third] = call.arguments;
          if (target && member?.name === 'defineProperty' && (builtin === 'Object' || builtin === 'Reflect')) add(target, accessorsIn(third));
          else if (target && member?.name === 'defineProperties' && builtin === 'Object') {
            const descriptors = second && this.skipOuter(second);
            if (descriptors?.kind !== k.ObjectLiteralExpression) add(target, 'unknown');
            else {
              for (const property of (descriptors as Ast.ObjectLiteralExpression).properties) {
                add(target, property.kind === k.PropertyAssignment ? accessorsIn((property as Ast.PropertyAssignment).initializer) : 'unknown');
              }
            }
          }
        }
        child.forEachChild(visit);
      };
      this.sourceFile.forEachChild(visit);
      this.definedAccessors = all;
    }
    return this.definedAccessors.get(keyOf(declaration));
  }

  /**
   * Whether a value handed to code out of sight holds a function that may run code out
   * of sight: one written there whose code does (`followedOpaque`), one the compiler
   * cannot find (a parameter, a property of state), a method of a project class it is an
   * instance of that does. Objects and lists written there are looked into; a value of a
   * type with function members from anywhere else may hold any.
   */
  private holdsHidden(value: Ast.Node, owner: FnNode | undefined, depth: number, pending: Set<string> | undefined, level: number): boolean {
    const k = this.kind;
    const node = this.skipOuter(value);
    if (level > 4) return this.typeHoldsFunction(this.withoutNullish(this.typeAt(node)), 0);
    if (this.isFunctionLiteral(node) || (this.isFnNode(node) && node.body)) return this.followedOpaque([node], undefined, owner, depth, pending);
    if (this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(node))).length) {
      const fns = this.functionsOf(node);
      return !fns.length || this.followedOpaque(fns, undefined, owner, depth, pending);
    }
    if (node.kind === k.ObjectLiteralExpression) {
      return (node as Ast.ObjectLiteralExpression).properties.some((property) => {
        if (property.kind === k.MethodDeclaration || property.kind === k.GetAccessor || property.kind === k.SetAccessor) {
          return this.followedOpaque([property as FnNode], undefined, owner, depth, pending);
        }
        const inner = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
          : property.kind === k.SpreadAssignment ? (property as Ast.SpreadAssignment).expression : undefined;
        return !!inner && this.holdsHidden(inner, owner, depth, pending, level + 1);
      });
    }
    if (node.kind === k.ArrayLiteralExpression) {
      return (node as Ast.ArrayLiteralExpression).elements.some((element) =>
        this.holdsHidden(element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element, owner, depth, pending, level + 1));
    }
    if (node.kind === k.NewExpression) {
      const chain = this.classesOf(this.skipOuter((node as Ast.NewExpression).expression));
      // An instance of a library class: what made it was looked at where it was made.
      if (!chain.length) return false;
      const methods = chain.flatMap((cls) => (cls.members as readonly Ast.Node[]).filter((member) =>
        (member.kind === k.MethodDeclaration || member.kind === k.GetAccessor || member.kind === k.SetAccessor) && !!(member as FnNode).body) as FnNode[]);
      return this.followedOpaque(methods, undefined, owner, depth, pending);
    }
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      const initializer = declaration?.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
        ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (initializer && declaration!.getSourceFile().fileName === this.file) return this.holdsHidden(initializer, owner, depth, pending, level + 1);
    }
    return this.typeHoldsFunction(this.withoutNullish(this.typeAt(node)), 0);
  }

  /** Whether values of a type may hold a function: one with function-typed properties, or a list of such values. */
  private typeHoldsFunction(type: Sync.Type, level: number): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (level > 2) return false;
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown)) return false;
    if (this.facts.callSignaturesOf(type).length) return true;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.typeHoldsFunction(member, level + 1));
    if (this.facts.isList(type)) return this.listItemTypes(type).some((argument) => this.typeHoldsFunction(argument, level + 1));
    if (!(type.flags & (TypeFlags.Object | TypeFlags.Intersection))) return false;
    // A type of the language (a `Date`, a `Map`) holds methods of its own, which run code of the language.
    const symbol = type.getSymbol();
    if (symbol && this.libraryType(symbol)) return false;
    const properties = this.checker.getPropertiesOfType(type);
    if (!properties.length || properties.length > 64) return false;
    const types = this.facts.typesOfSymbols(properties);
    return types.some((member) => !!member && this.facts.callSignaturesOf(this.withoutNullish(member)).length > 0);
  }

  /**
   * Whether the callee of a call declares, for its parameter `index` (any, for undefined),
   * a type that may hold functions it can call: an object type with function members, a
   * list of them, `any`, `unknown` or `object`. A type parameter (`push(...items: T[])`)
   * keeps what it is given.
   */
  private takesHolderAt(call: Ast.CallExpression | Ast.NewExpression, index: number | undefined): boolean {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const declared = this.declaredSignatures(call);
    return declared.some((fn) => fn.parameters.some((parameter, position) => {
      const last = position === fn.parameters.length - 1;
      if (index !== undefined && position !== index && !(last && parameter.dotDotDotToken && index > position)) return false;
      let typeNode = parameter.type;
      if (!typeNode) return true;
      if (parameter.dotDotDotToken && typeNode.kind === k.ArrayType) typeNode = (typeNode as Ast.ArrayTypeNode).elementType;
      const type = this.withoutNullish(this.typeAt(typeNode));
      if (type.flags & TypeFlags.TypeParameter) return false;
      if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.NonPrimitive)) return true;
      return this.typeHoldsFunction(type, 0);
    }));
  }

  /** The declarations of what a call runs that list its parameters: functions and methods, and a class's constructors for `new`. */
  private declaredSignatures(call: Ast.CallExpression | Ast.NewExpression): FnNode[] {
    const k = this.kind;
    return (this.calleeTarget(call.expression)?.symbol?.declarations ?? []).flatMap((handle) => {
      const node = handle.resolve();
      if (!node) return [];
      if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) {
        return ((node as Ast.ClassLikeDeclaration).members as readonly Ast.Node[]).filter((member) => member.kind === k.Constructor) as FnNode[];
      }
      return Array.isArray((node as FnNode).parameters) ? [node as FnNode] : [];
    });
  }

  /**
   * Whether the callee of a call declares a function for its parameter `index` (any
   * parameter, for undefined): a callback it may call. As declared, before the call's
   * type arguments: `push(...items: T[])` takes values, whatever they are.
   */
  protected takesFunctionAt(call: Ast.CallExpression | Ast.NewExpression, index: number | undefined): boolean {
    const k = this.kind;
    const declared = this.declaredSignatures(call);
    if (declared.length) {
      return declared.some((fn) => fn.parameters.some((parameter, position) => {
        const last = position === fn.parameters.length - 1;
        if (index !== undefined && position !== index && !(last && parameter.dotDotDotToken && index > position)) return false;
        let type = parameter.type;
        if (!type) return true;
        if (parameter.dotDotDotToken && type.kind === k.ArrayType) type = (type as Ast.ArrayTypeNode).elementType;
        return this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(type))).length > 0;
      }));
    }
    const { SignatureKind } = this.host.backend.sync;
    const type = this.typeAt(call.expression);
    const members = type.flags & this.host.backend.sync.TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const signatures = members.flatMap((member) => this.checker.getSignaturesOfType(member, call.kind === this.kind.NewExpression ? SignatureKind.Construct : SignatureKind.Call));
    if (!signatures.length) return true;
    return signatures.some((signature) => {
      const count = signature.parameters.length;
      const at = index === undefined ? [...Array(count).keys()] : [Math.min(index, count - 1)];
      return at.some((position) => {
        if (position < 0) return false;
        let declared = this.facts.parameterType(signature, position);
        // `...items: T[]`: an element.
        if (index !== undefined && index >= count - 1 && this.facts.isList(declared)) declared = this.listItemTypes(declared)[0] ?? declared;
        return this.facts.callSignaturesOf(this.withoutNullish(declared)).length > 0;
      });
    });
  }

  /** What the built-in classifiers (builtins.ts) ask of this analysis, made once. */
  private builtinHooks: (CopyHooks & LeafHooks) | undefined;
  protected get builtins(): CopyHooks & LeafHooks {
    return this.builtinHooks ??= {
      kind: this.kind,
      host: this.host,
      checker: this.checker,
      facts: this.facts,
      calleeTarget: (callee) => this.calleeTarget(callee),
      mayBeList: (node) => this.mayBeList(node),
      literalKey: (node) => this.literalKey(node),
      skipOuter: (node) => this.skipOuter(node),
      isFunctionLiteral: (node): node is Ast.ArrowFunction | Ast.FunctionExpression => this.isFunctionLiteral(node),
      typeAt: (node) => this.typeAt(node),
      listItemTypes: (type) => this.listItemTypes(type),
      awaitRuns: (expression) => this.awaitRuns(expression),
      awaitTypeRuns: (awaited) => this.awaitTypeRuns(awaited),
      iterationLeaves: (expression) => this.iterationLeaves(expression),
      coercionRuns: (expression) => this.coercionRuns(expression),
    };
  }

  /** What defining a class runs (see `windowCallsIn`): decorators, the `extends` expression, computed names, static initializers and blocks. */
  private classDefinitionParts(node: Ast.ClassLikeDeclaration): Ast.Node[] {
    const k = this.kind;
    const out: Ast.Node[] = [];
    const decorators = (member: Ast.Node) => ((member as { modifiers?: readonly Ast.Node[] }).modifiers ?? []).filter((modifier) => modifier.kind === k.Decorator);
    out.push(...decorators(node));
    for (const clause of node.heritageClauses ?? []) {
      if (clause.token === k.ExtendsKeyword) out.push(...clause.types.map((type) => (type as Ast.ExpressionWithTypeArguments).expression));
    }
    for (const member of node.members) {
      out.push(...decorators(member));
      const name = (member as Ast.PropertyDeclaration).name;
      if (name?.kind === k.ComputedPropertyName) out.push((name as Ast.ComputedPropertyName).expression);
      const isStatic = !!(member as Ast.PropertyDeclaration).modifiers?.some((modifier) => modifier.kind === k.StaticKeyword);
      if (member.kind === k.PropertyDeclaration && isStatic && (member as Ast.PropertyDeclaration).initializer) out.push((member as Ast.PropertyDeclaration).initializer!);
      if (member.kind === k.ClassStaticBlockDeclaration) out.push((member as Ast.ClassStaticBlockDeclaration).body);
    }
    return out;
  }

  /**
   * Whether handing `value` to code that may change it may change what a guard reads:
   * it is, or holds, an object of `roots` (a declaration's key). For `any` (a function
   * followed for its callers, see `runsOpaque`), any object, except one under a parameter
   * of `owner`, which is recorded in `handed` for each caller to check against what it
   * passes there: the same rule at the call site and inside what it calls.
   */
  private handsOn(value: Ast.Node, roots: ReadonlySet<string> | 'any', owner: FnNode | undefined, handed: Set<number> | undefined): boolean {
    const k = this.kind;
    for (const chain of this.referencesIn(value)) {
      if (!this.mayBeObject(this.typeAt(chain))) continue;
      const root = this.rootOf(chain);
      if (roots === 'any') {
        const param = owner && handed ? this.ownParamPath(root, owner) : undefined;
        if (!param) return true;
        handed!.add(param.index);
        continue;
      }
      const declaration = root.kind === k.Identifier ? this.declarationOf(root) : undefined;
      if (declaration && roots.has(keyOf(declaration))) return true;
    }
    return false;
  }

  /**
   * What a `for...of` or a spread runs as it iterates: nothing out of sight over a list,
   * a string, a `Map` or a `Set`, or what a call there returns (the call is judged itself,
   * and a generator it makes runs its body there); else an iterator made elsewhere, which
   * may run anything (a generator's body).
   */
  private iterationLeaves(expression: Ast.Node): 'leaves' | 'opaque' {
    const { TypeFlags } = this.host.backend.sync;
    const iterated = this.skipOuter(expression);
    if (iterated.kind === this.kind.CallExpression || iterated.kind === this.kind.ArrayLiteralExpression) return 'leaves';
    const type = this.checker.getNonNullableType(this.typeAt(iterated));
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const plain = (member: Sync.Type) => !!(member.flags & TypeFlags.StringLike) || this.facts.isList(member) ||
      ['Map', 'Set', 'ReadonlyMap', 'ReadonlySet'].includes(member.getSymbol()?.name ?? '');
    return members.every(plain) ? 'leaves' : 'opaque';
  }

  /**
   * What reading or writing a property a project getter or setter handles runs: the
   * getter, or the setter with the value assigned (see `followedOpaque`).
   */
  private accessorLeaves(
    access: Ast.PropertyAccessExpression, owner: FnNode | undefined, depth: number, pending: Set<string> | undefined,
    roots: ReadonlySet<string> | 'any' = 'any', handed?: Set<number>,
  ): 'leaves' | 'opaque' {
    const k = this.kind;
    const parent = access.parent;
    const assigned = parent && this.isAssignment(parent) && same(parent.left, access) ? parent : undefined;
    const kinds = assigned ? (assigned.operatorToken.kind === k.EqualsToken ? [k.SetAccessor] : [k.GetAccessor, k.SetAccessor]) : [k.GetAccessor];
    const bodies = (this.symbolAt(access.name)?.declarations ?? [])
      .filter((handle) => kinds.includes(handle.kind) && !isExternalPath(handle.path))
      .flatMap((handle) => {
        const accessor = handle.resolve() as FnNode | undefined;
        return accessor?.body ? [accessor] : [];
      });
    const defined = this.definedAccessorsOf(access.expression);
    if (defined === 'unknown') return 'opaque';
    if (defined) bodies.push(...defined);
    return this.followedOpaque(bodies, assigned ? [assigned.right] : [], owner, depth, pending, roots, handed) ? 'opaque' : 'leaves';
  }

  /**
   * Whether a call of project functions (`bodies`, with `args`; undefined: not known)
   * may run code the compiler cannot see: in what they run (see `runsOpaque`), or a
   * callback they call right away (`FieldWrites.callsNow`) that the call hands them and
   * that is out of sight. A callback held in a parameter of `owner` is for the callers
   * of `owner` to check: `owner` calls it right away too.
   */
  private followedOpaque(
    bodies: readonly FnNode[], args: readonly Ast.Node[] | undefined, owner: FnNode | undefined, depth: number, pending: Set<string> | undefined,
    roots: ReadonlySet<string> | 'any' = 'any', handed?: Set<number>,
  ): boolean {
    const k = this.kind;
    const runs = (fn: FnNode) => {
      const answer = this.host.opaqueFor(fn, depth + 1);
      for (const key of answer.pending ?? []) pending?.add(key);
      return answer.opaque;
    };
    for (const body of bodies) {
      if (runs(body)) return true;
      // What it hands a library of its parameters: what this call passes there (see `handsOn`).
      for (const index of this.host.opaqueFor(body, depth + 1).handed ?? []) {
        if (!args || args.slice(0, index + 1).some((arg) => arg.kind === k.SpreadElement)) return true;
        const arg = args[index];
        if (arg && this.handsOn(arg, roots, owner, handed)) return true;
      }
      for (const { index, path } of this.host.fieldWritesFor(body).callsNow) {
        if (!args || args.slice(0, index + 1).some((arg) => arg.kind === k.SpreadElement)) return true;
        let value: Ast.Node | undefined = args[index];
        for (const step of path) {
          const literal: Ast.Node | undefined = value && this.skipOuter(value);
          if (literal?.kind !== k.ObjectLiteralExpression) return true;
          const properties = (literal as Ast.ObjectLiteralExpression).properties;
          if (properties.some((property) => property.kind === k.SpreadAssignment || this.nameOfProperty((property as Ast.PropertyAssignment).name) === undefined)) return true;
          const property = properties.findLast((candidate) => this.nameOfProperty((candidate as Ast.PropertyAssignment).name) === step);
          value = !property ? undefined
            : property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
            : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
            : property.kind === k.MethodDeclaration ? property : undefined;
          if (!value) break;
        }
        if (!value) continue;
        const node = this.skipOuter(value);
        // Written there, it runs where it is passed: its calls are the caller's own (see `windowCallsIn`).
        if (this.isFunctionLiteral(node) || node.kind === k.MethodDeclaration) continue;
        if (owner && !path.length) {
          const param = this.paramPathOf(node);
          if (param && same(param.fn, owner)) continue;
        }
        const fns = this.functionsOf(node);
        // A function out of sight, or one that calls what it is given, with what this call cannot tell.
        if (!fns.length || fns.some((fn) => runs(fn) || this.host.fieldWritesFor(fn).callsNow.length > 0)) return true;
      }
    }
    return false;
  }

  /** The project classes `super(...)` in a constructor runs: the base class and those it extends. */
  private baseClassesOf(call: WindowCall): Ast.ClassLikeDeclaration[] {
    const k = this.kind;
    let node: Ast.Node | undefined = call.parent;
    while (node && node.kind !== k.ClassDeclaration && node.kind !== k.ClassExpression) node = node.parent;
    const heritage = (node as Ast.ClassLikeDeclaration | undefined)?.heritageClauses?.find((clause) => clause.token === k.ExtendsKeyword);
    const base = (heritage?.types[0] as Ast.ExpressionWithTypeArguments | undefined)?.expression;
    return base ? this.classesOf(base) : [];
  }

  /**
   * Whether making an instance of project classes (a class and those it extends) may run
   * code the compiler cannot see: in a field initializer of any, or in the first
   * constructor written, which gets the arguments.
   */
  private constructedOpaque(
    classes: readonly Ast.ClassLikeDeclaration[], args: readonly Ast.Node[], owner: FnNode | undefined, depth: number, pending: Set<string> | undefined,
    roots: ReadonlySet<string> | 'any' = 'any', handed?: Set<number>,
  ): boolean {
    const k = this.kind;
    // A class declared only (`declare class`), or one that extends a library class: its constructor is out of sight.
    const ambient = (made: Ast.ClassLikeDeclaration) => made.getSourceFile().isDeclarationFile || !!made.modifiers?.some((modifier) => modifier.kind === k.DeclareKeyword);
    if (classes.some(ambient)) return true;
    const base = (classes.at(-1)!.heritageClauses?.find((clause) => clause.token === k.ExtendsKeyword)?.types[0] as Ast.ExpressionWithTypeArguments | undefined)?.expression;
    if (base) {
      if (!this.libraryDeclarations(this.calleeTarget(base)?.symbol?.declarations ?? [])) return true;
    }
    for (const made of classes) {
      const answer = this.host.opaqueFor(made as unknown as FnNode, depth + 1);
      for (const key of answer.pending ?? []) pending?.add(key);
      if (answer.opaque) return true;
    }
    const constructor = classes.flatMap((made) => made.members.filter((member) => member.kind === k.Constructor && (member as Ast.ConstructorDeclaration).body))[0];
    return !!constructor && this.followedOpaque([constructor as unknown as FnNode], args, owner, depth, pending, roots, handed);
  }

  /**
   * Whether running a function of this module may call code the compiler cannot see
   * into (see `callLeaves`), in its body, in callbacks it runs right away, or in what
   * they call, followed as deep as `OPAQUE_DEPTH`. A callback it is handed and calls
   * right away is for each of its callers to check (see `followedOpaque`). For a class,
   * its field initializers.
   */
  runsOpaque(fn: FnNode, depth: number): OpaqueRun {
    const k = this.kind;
    const key = keyOf(fn);
    const known = this.opaqueRuns.get(key);
    if (known !== undefined) return known;
    if (depth > OPAQUE_DEPTH) return { opaque: true, pending: new Set(['depth']) };
    // Recursion: what it calls is being answered further up; until then, it may hand any parameter on.
    const parameters = (fn as Ast.Node).kind === k.ClassDeclaration || (fn as Ast.Node).kind === k.ClassExpression ? [] : fn.parameters ?? [];
    if (this.opaqueComputing.has(key)) return { opaque: false, pending: new Set([key]), handed: new Set(parameters.map((_, index) => index)) };
    this.opaqueComputing.add(key);
    const pending = new Set<string>();
    const handed = new Set<number>();
    try {
      let opaque = false;
      const node = fn as Ast.Node;
      if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) {
        for (const member of (node as Ast.ClassLikeDeclaration).members) {
          if (member.kind !== k.PropertyDeclaration || !(member as Ast.PropertyDeclaration).initializer) continue;
          if ((member as Ast.PropertyDeclaration).modifiers?.some((modifier) => modifier.kind === k.StaticKeyword)) continue;
          opaque = this.windowCallsIn(member).some(({ call }) => this.callLeaves(call, 'any', undefined, depth, pending) !== 'leaves');
          if (opaque) break;
        }
      } else {
        const callsNow = this.fieldWrites(fn).callsNow;
        opaque = this.windowCallsIn(fn).some(({ call }) => {
          if (call.kind === k.CallExpression) {
            // A callback of its own it calls right away: its callers check what they hand it.
            const callee = this.skipOuter((call as Ast.CallExpression).expression);
            const own = this.ownParamPath(callee, fn);
            if (own && callsNow.some((entry) => entry.index === own.index && entry.path.join('\0') === own.path.join('\0'))) return false;
          }
          return this.callLeaves(call, 'any', fn, depth, pending, handed) !== 'leaves';
        });
      }
      pending.delete(key);
      const answer = { opaque, handed };
      if (!pending.size) this.opaqueRuns.set(key, answer);
      return { ...answer, ...(pending.size ? { pending } : {}) };
    } finally {
      this.opaqueComputing.delete(key);
    }
  }

  /**
   * Whether a local object (`const o = { ... }` in `boundary`) never escaped: every use is
   * a property of it read or written there, never the object (or one inside it) handed on,
   * stored, returned, or used in a function made there. With `path` (the names read below
   * it, `settings.on`), the objects on the way must be made in its literal too, never
   * replaced, and each name read a property it holds, not a getter: an object held
   * elsewhere, or what a getter reads, may change as anything else may.
   */
  private neverEscaped(declaration: Ast.Node | undefined, boundary: Ast.Node, path: readonly string[] = []): boolean {
    const k = this.kind;
    if (!declaration || declaration.kind !== k.VariableDeclaration) return false;
    const key = keyOf(declaration);
    const known = this.escapes.get(key);
    if (known !== undefined) return !known && this.ownedPath(declaration as Ast.VariableDeclaration, path);
    const variable = declaration as Ast.VariableDeclaration;
    const initializer = variable.initializer && this.skipOuter(variable.initializer);
    let escaped = !initializer || (initializer.kind !== k.ObjectLiteralExpression && initializer.kind !== k.ArrayLiteralExpression) ||
      variable.name.kind !== k.Identifier || !same(this.functionOf(declaration), boundary);
    const symbol = escaped ? undefined : this.symbolAt(variable.name);
    if (!escaped && !symbol) escaped = true;
    const replaced: string[][] = [];
    if (!escaped) {
      for (const handle of this.referencesTo(symbol!)) {
        const use = handle.resolve();
        if (!use || same(use, variable.name)) continue;
        if (!same(this.functionOf(use), boundary)) { escaped = true; break; }
        let top: Ast.Node = use;
        while (top.parent && (top.parent.kind === k.PropertyAccessExpression || top.parent.kind === k.ElementAccessExpression) &&
          same((top.parent as Ast.PropertyAccessExpression).expression, top)) top = top.parent;
        if (same(top, use)) { escaped = true; break; }
        const parent = top.parent;
        const written = parent && this.isAssignment(parent) && same(parent.left, top);
        const called = parent?.kind === k.CallExpression && same((parent as Ast.CallExpression).expression, top);
        if (called || (!written && this.mayBeObject(this.typeAt(top)))) { escaped = true; break; }
        if (written) replaced.push(this.chainOf(top).steps);
      }
    }
    this.escapes.set(key, escaped);
    this.replacedPaths.set(key, replaced);
    return !escaped && this.ownedPath(variable, path);
  }

  /**
   * Whether each name of `path` read below a local object is a property its literal
   * holds (not a getter), with an object made in the literal at each step on the way
   * (`{ settings: { on } }`, not `{ settings }`), and no write puts another there.
   */
  private ownedPath(variable: Ast.VariableDeclaration, path: readonly string[]): boolean {
    const k = this.kind;
    let value = this.skipOuter(variable.initializer!);
    for (const [index, step] of path.entries()) {
      let next: Ast.Node | undefined;
      if (value.kind === k.ObjectLiteralExpression) {
        const properties = (value as Ast.ObjectLiteralExpression).properties;
        // A spread or a name not written may be the one: what it holds is not known.
        if (properties.some((property) => property.kind === k.SpreadAssignment || this.nameOfProperty((property as Ast.PropertyAssignment).name) === undefined)) return false;
        const property = properties.findLast((candidate) => this.nameOfProperty((candidate as Ast.PropertyAssignment).name) === step);
        if (property && property.kind !== k.PropertyAssignment && property.kind !== k.ShorthandPropertyAssignment) return false;
        next = property?.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : property;
        if (!property && index < path.length - 1) return false;
      } else if (value.kind === k.ArrayLiteralExpression && INDEX_NAME.test(step)) {
        const elements = (value as Ast.ArrayLiteralExpression).elements;
        if (elements.slice(0, Number(step) + 1).some((element) => element.kind === k.SpreadElement)) return false;
        next = elements[Number(step)];
      } else if (index < path.length - 1) {
        return false;
      }
      if (index === path.length - 1) break;
      if (!next || next.kind === k.ShorthandPropertyAssignment) return false;
      value = this.skipOuter(next);
      if (value.kind !== k.ObjectLiteralExpression && value.kind !== k.ArrayLiteralExpression) return false;
    }
    // `o.settings = other`: from then on, an object held elsewhere.
    const objects = path.slice(0, -1);
    const replaced = this.replacedPaths.get(keyOf(variable)) ?? [];
    return !replaced.some((steps) => steps.length <= objects.length && steps.every((step, index) => step === '*' || step === objects[index]));
  }

  /** Whether a reference is read in the function that starts the query, once (not in a loop or a function made there). */
  private readOnce(reference: Ast.Node, meta: OperationMeta): boolean {
    const boundary = meta.boundary;
    return !!boundary && same(this.functionOf(reference), boundary) && !this.inLoop(reference, boundary);
  }

  /**
   * Whether a write may run between the start of the query and `reference`: not before
   * the start, nor, for a reference read once, after it or on a way out of the function
   * before it; a function made there runs before the read only if it is used before it.
   */
  private inWindow(site: FieldSite, reference: Ast.Node, meta: OperationMeta, once: boolean, rule: WriteRule): boolean {
    const boundary = meta.boundary;
    if (site.resumes && this.resumesAfter(site.resumes, reference)) return false;
    const owner = this.functionOf(site.site);
    const inside = owner ? same(owner, boundary) : !boundary;
    // For a fragment's own function (see `ambientWritten`), what runs after rendering is not in the window.
    // Writes elsewhere in the module run there only through a call, which is a site of its own.
    if (meta.render && boundary && (!within(site.site, boundary) || this.runsAfterRender(site.at, boundary))) return false;
    if (inside && !site.later) {
      if (site.site.pos < meta.callStart) return false;
      if (once && (site.site.pos >= reference.end || this.exclusive(site.site, reference, boundary!))) return false;
      // Leaving what the read is in, and every loop around it, holds on any round of a loop.
      if (boundary && same(this.functionOf(reference), boundary) && this.leavesBefore(site.site, reference, boundary)) return false;
    }
    // A write in an event handler or an effect runs after rendering, so after a read made
    // while rendering: a guard read there is decided by then, as for a call there (see
    // `windowCallsIn`). A signal written there renders the component again, which starts
    // the query again with the new value; an argument of anything else stays an error.
    if (!inside && boundary && (rule === 'guard' || this.isSignalWrite(site)) && this.inRender(reference, boundary) && this.runsAfterRender(site.site, boundary)) return false;
    return inside || !once || !this.unusedBefore(site.site, boundary!, reference, rule);
  }

  /**
   * Whether a write reaches only some of the elements or properties its place names with
   * `*`: through a key the compiler cannot name that is not the key of a `for...in` or
   * `for...of` loop (`rows[index]`), or under a condition in the callback or loop that
   * runs it for each element (`map((row, j) => { if (j > 0) row.n++; })`).
   */
  private partialWrite(site: FieldSite): boolean {
    const k = this.kind;
    const at = site.at;
    const written = this.isAssignment(at) ? at.left
      : at.kind === k.PrefixUnaryExpression || at.kind === k.PostfixUnaryExpression ? (at as Ast.PrefixUnaryExpression).operand
      : at.kind === k.DeleteExpression ? (at as Ast.DeleteExpression).expression
      : undefined;
    if (!written) return false;
    for (let node = this.skipOuter(written); ; ) {
      if (node.kind === k.ElementAccessExpression) {
        const key = this.skipOuter((node as Ast.ElementAccessExpression).argumentExpression);
        if (this.literalKey(key) === undefined) {
          const declaration = key.kind === k.Identifier ? this.declarationOf(key) : undefined;
          const loop = declaration?.parent?.parent;
          const each = declaration?.kind === k.VariableDeclaration && (loop?.kind === k.ForInStatement || loop?.kind === k.ForOfStatement);
          if (!each) return true;
        }
        node = this.skipOuter((node as Ast.ElementAccessExpression).expression);
      } else if (node.kind === k.PropertyAccessExpression || node.kind === k.NonNullExpression) {
        node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
      } else break;
    }
    // A condition between the write and the function or loop that runs it per element.
    let child: Ast.Node = at;
    for (let node = at.parent; node && !same(node, site.site); child = node, node = node.parent) {
      if (this.isFunctionBoundary(node) || node.kind === k.ForOfStatement || node.kind === k.ForInStatement) return false;
      if (node.kind === k.IfStatement && !same((node as Ast.IfStatement).expression, child)) return true;
      if (node.kind === k.ConditionalExpression && !same((node as Ast.ConditionalExpression).condition, child)) return true;
      if (node.kind === k.CaseClause || node.kind === k.DefaultClause || node.kind === k.CatchClause) return true;
      if (node.kind === k.BinaryExpression && same((node as Ast.BinaryExpression).right, child)) {
        const operator = (node as Ast.BinaryExpression).operatorToken.kind;
        if (operator === k.AmpersandAmpersandToken || operator === k.BarBarToken || operator === k.QuestionQuestionToken) return true;
      }
    }
    return false;
  }

  /**
   * Whether `site` and `reference` are on two branches of one choice, so that one run of
   * the function never runs both: the two sides of an `if` or of a conditional (`c ? a : b`).
   */
  private exclusive(site: Ast.Node, reference: Ast.Node, boundary: Ast.Node): boolean {
    const k = this.kind;
    for (let node = site.parent; node && !same(node, boundary); node = node.parent) {
      if (!within(reference, node)) continue;
      if (node.kind === k.IfStatement) {
        const { thenStatement, elseStatement } = node as Ast.IfStatement;
        if (!elseStatement) return false;
        return (within(site, thenStatement) && within(reference, elseStatement)) || (within(site, elseStatement) && within(reference, thenStatement));
      }
      if (node.kind === k.ConditionalExpression) {
        const { whenTrue, whenFalse } = node as Ast.ConditionalExpression;
        return (within(site, whenTrue) && within(reference, whenFalse)) || (within(site, whenFalse) && within(reference, whenTrue));
      }
      return false;
    }
    return false;
  }

  /**
   * Whether every way on from `site` leaves the function before `reference`: `site` is
   * in a block that `reference` is not in, and a `return` or `throw` follows it at the
   * block's own level, or a `break` out of a statement that holds `reference` and no
   * loop around it (one out of a statement that does not hold it goes on after that
   * statement, as if `site` were its last). Not past a `continue`, which goes round
   * again, nor inside a `try`, whose `finally` or `catch` may still read.
   */
  private leavesBefore(site: Ast.Node, reference: Ast.Node, boundary: Ast.Node): boolean {
    const k = this.kind;
    for (let node = site.parent; node && !same(node, boundary); node = node.parent) {
      if (node.kind !== k.TryStatement) continue;
      // A write in `finally` runs as the `try` is left: when every way out of its block
      // and its `catch` leaves the function, it is followed by nothing but that; else it
      // goes on after the `try` statement.
      const statement = node as Ast.TryStatement;
      if (!statement.finallyBlock || !within(site, statement.finallyBlock) || within(reference, node)) return false;
      const leaves = (block: Ast.Block | undefined) =>
        !!block && block.statements.some((child) => child.kind === k.ReturnStatement || child.kind === k.ThrowStatement);
      if (leaves(statement.tryBlock) && (!statement.catchClause || leaves(statement.catchClause.block))) return true;
      return this.leavesBefore(node, reference, boundary);
    }
    let child = site;
    for (let parent = site.parent; parent && !same(parent, boundary); child = parent, parent = parent.parent) {
      if (within(reference, parent)) return false;
      if (parent.kind !== k.Block && parent.kind !== k.CaseClause && parent.kind !== k.DefaultClause) continue;
      const statements = (parent as Ast.Block).statements;
      const at = statements.findIndex((statement) => same(statement, child));
      if (at < 0) continue;
      const jump = statements.slice(at).find((statement) => statement.kind === k.ReturnStatement || statement.kind === k.ThrowStatement ||
        statement.kind === k.BreakStatement || statement.kind === k.ContinueStatement);
      if (!jump) continue;
      if (jump.kind === k.ReturnStatement || jump.kind === k.ThrowStatement) return true;
      const target = jump.kind === k.BreakStatement ? this.breakTarget(jump as Ast.BreakStatement) : undefined;
      if (!target) return false;
      if (within(reference, target)) return !this.inLoop(target, boundary);
      // On after the statement it leaves, as if `site` were its last.
      parent = target;
    }
    return false;
  }

  /** The statement a `break` leaves: the one with its label, or the innermost loop or `switch` around it. */
  private breakTarget(jump: Ast.BreakStatement): Ast.Node | undefined {
    const k = this.kind;
    const label = jump.label?.text;
    for (let node = jump.parent; node && !this.isFunctionBoundary(node); node = node.parent) {
      if (label !== undefined) {
        if (node.kind === k.LabeledStatement && (node as Ast.LabeledStatement).label.text === label) return node;
      } else if (node.kind === k.ForStatement || node.kind === k.ForInStatement || node.kind === k.ForOfStatement ||
        node.kind === k.WhileStatement || node.kind === k.DoStatement || node.kind === k.SwitchStatement) {
        return node;
      }
    }
    return undefined;
  }

  /** Where a write lands (see `placeOf`), or undefined: on an object the compiler cannot name. */
  protected sitePlace(site: FieldSite): Place | undefined {
    if (site.place) return site.place;
    return site.receiver ? this.placeOf(site.receiver, site.path ?? []) : undefined;
  }

  /**
   * The name a write of `names` at `written` changes of the value read at `read`, both
   * below the same root (`*`: one the compiler cannot name), or undefined. On the way
   * to the read it changes the next step (`p.o = x` for `p.o.n`); at or below the value
   * read, a name inside it (`inside`: those of its type).
   */
  private pathWritten(written: readonly string[], names: PropertyNames, read: readonly string[], inside: () => PropertyNames): string | undefined {
    const shared = Math.min(written.length, read.length);
    for (let index = 0; index < shared; index++) {
      const step = written[index]!;
      const other = read[index]!;
      if (step !== other && step !== '*' && other !== '*') return undefined;
    }
    if (written.length < read.length) {
      const step = read[written.length]!;
      return this.overlap(names, step === '*' ? ANY_NAMES : this.named(step));
    }
    return this.overlap(names, inside());
  }

  /** The names inside a value read, when it is an object: the variable sends all of it. */
  private namesInside(reference: Ast.Node): PropertyNames {
    const type = this.typeAt(this.skipOuter(reference));
    return this.mayBeObject(type) ? this.facts.deepNames(type) : NO_NAMES;
  }

  /**
   * Whether `fn` changes what `reference` (`x`, `props.x`) holds, by the rule for an
   * argument (see `argumentWrite`), anywhere in it: the value is what the caller passed
   * when the function starts.
   */
  protected reassignedIn(fn: FnNode, reference: Ast.Node): boolean {
    if (!fn.body) return false;
    const node = this.skipOuter(reference);
    const sites = this.fieldSitesIn(fn).sites;
    if (!sites.length) return false;
    const roots = this.readRoots(node);
    let read: Place | null | undefined;
    let inside: PropertyNames | undefined;
    for (const site of sites) {
      if (site.binding) {
        const declaration = this.declarationOf(site.binding);
        if (declaration && roots.has(keyOf(declaration))) return true;
        continue;
      }
      if (site.assumed) continue;
      read ??= this.placeOf(node) ?? null;
      const written = read && this.sitePlace(site);
      if (!read || !written || written.root !== read.root) continue;
      if (this.pathWritten(written.path, site.names, read.path, () => (inside ??= this.namesInside(node))) !== undefined) return true;
    }
    return false;
  }

  /** What `writtenAfter` says about a write that makes an argument stale, for messages. */
  protected describeStale(stale: StaleWrite): string {
    const { reference, site, name, through } = stale;
    const runs = site.inner ? ` (it runs ${site.inner})` : '';
    const what = name === '*' ? 'a property it does not name' : `"${name}"`;
    // `count.peek` is read by calling it.
    const called = (node: Ast.Node) =>
      node.parent?.kind === this.kind.CallExpression && same((node.parent as Ast.CallExpression).expression, node) ? node.parent : node;
    const changes = through ? `"${this.text(through)}", which "${this.text(called(reference))}" is computed from,` : `"${this.text(called(reference))}"`;
    return `\`${this.codeLine(site.at)}\` at line ${this.lineOf(site.at)}${runs} changes ${changes} after that ` +
      `(it writes ${what}), so the value sent would be stale where it is read. ` +
      'Compute the final value first, pass it in as it should be sent, or change a copy ({ ...x }) instead.';
  }
}
