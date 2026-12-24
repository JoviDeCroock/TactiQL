/**
 * What functions hand back item by item, the objects a component's tag or spread is made of, and the members of a
 * spread.
 */
import type { Entry, Slot } from '../analysis-results.ts';
import type { CallLike, FnNode, Target } from '../analysis-types.ts';
import { passedKey } from '../analyze-functions.ts';
import { UNKNOWN_PASSED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath, ITEM_RESULTS } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { mergeCondition } from '../../ir.ts';
import { keyOf } from '../../shared/node-keys.ts';
import { isOwnPackagePath, tactiqlPackageOf } from '../../shared/own-packages.ts';
import { Actions } from './actions.ts';

export abstract class ReturnedItems extends Actions {
  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** Whether a value is a string, a number, a boolean, a bigint, a symbol, null or undefined: copying it copies all of it. */
  protected abstract isPrimitiveValue(node: Ast.Node): boolean;

  /** Whether a callback of `map`/`flatMap` may return an item it is given, or a literal holding one. */
  protected returnsItem(callback: Ast.Node): boolean {
    const k = this.kind;
    const fn = this.skipOuter(callback);
    if (!this.isFunctionLiteral(fn)) return this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(callback))).length > 0;
    const params = new Set(fn.parameters.flatMap((parameter) => this.namesBound(parameter.name)).map((name) => keyOf(name)));
    const holds = (expression: Ast.Node, depth: number): boolean => {
      const node = this.skipOuter(expression);
      if (depth > 6) return true;
      if (node.kind === k.Identifier) {
        const declaration = this.declarationOf(node);
        const name = declaration && (declaration.kind === k.Parameter || declaration.kind === k.BindingElement) ? (declaration as Ast.ParameterDeclaration).name : undefined;
        return !!name && params.has(keyOf(name));
      }
      if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
        return holds((node as Ast.PropertyAccessExpression).expression, depth + 1) && !this.isPrimitiveValue(node);
      }
      if (node.kind === k.ConditionalExpression) return holds((node as Ast.ConditionalExpression).whenTrue, depth + 1) || holds((node as Ast.ConditionalExpression).whenFalse, depth + 1);
      if (node.kind === k.BinaryExpression) return holds((node as Ast.BinaryExpression).left, depth + 1) || holds((node as Ast.BinaryExpression).right, depth + 1);
      if (node.kind === k.ArrayLiteralExpression) return (node as Ast.ArrayLiteralExpression).elements.some((element) => holds(element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element, depth + 1));
      if (node.kind === k.ObjectLiteralExpression) {
        return (node as Ast.ObjectLiteralExpression).properties.some((property) =>
          property.kind === k.PropertyAssignment ? holds((property as Ast.PropertyAssignment).initializer, depth + 1)
            : property.kind === k.ShorthandPropertyAssignment ? holds((property as Ast.ShorthandPropertyAssignment).name, depth + 1)
              : property.kind === k.SpreadAssignment ? holds((property as Ast.SpreadAssignment).expression, depth + 1) : true);
      }
      if (node.kind === k.CallExpression) {
        const member = this.calleeMember((node as Ast.CallExpression).expression);
        return !!member?.name && ITEM_RESULTS.has(member.name) && holds(member.receiver, depth + 1);
      }
      return false;
    };
    const returned = this.returnedExpressions(fn);
    return !returned || returned.some((value) => holds(value, 0));
  }

  /** The expressions a function with a body returns, when every way out of it is a `return` of one. */
  protected returnedExpressions(fn: FnNode | Ast.GetAccessorDeclaration | Ast.ConstructorDeclaration): Ast.Node[] | undefined {
    const k = this.kind;
    const body = fn.body;
    if (!body) return undefined;
    if (body.kind !== k.Block) return [body];
    const out: Ast.Node[] = [];
    let open = false;
    const visit = (node: Ast.Node): void => {
      if (this.isFunctionBoundary(node)) return;
      if (node.kind === k.ReturnStatement) {
        const value = (node as Ast.ReturnStatement).expression;
        if (value) out.push(value);
        else open = true;
        return;
      }
      node.forEachChild(visit);
    };
    body.forEachChild(visit);
    const statements = (body as Ast.Block).statements;
    // Falling off the end returns undefined, which is no function either.
    return open || !statements.length ? (out.length ? out : undefined) : out;
  }

  protected objectProperties(node: Ast.Node): Map<string, Ast.Node> | undefined {
    const k = this.kind;
    const literal = this.skipOuter(node);
    if (literal.kind !== k.ObjectLiteralExpression) return undefined;
    const out = new Map<string, Ast.Node>();
    for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
      const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
      if (name === undefined) continue;
      if (property.kind === k.PropertyAssignment) out.set(name, (property as Ast.PropertyAssignment).initializer);
      else if (property.kind === k.ShorthandPropertyAssignment) out.set(name, (property as Ast.ShorthandPropertyAssignment).name);
    }
    return out;
  }

  /**
   * What a spread hands on where the compiler can read it, by property, the later one winning: an object written in place
   * (`{...{ rows: todos }}`, spreads of such objects inside), or a `const` of this module holding one that no code writes
   * (`const props = { rows: todos }`). Undefined for anything else (a parameter, a call's result).
   */
  protected spreadObject(expression: Ast.Node, depth = 0): Map<string, Ast.Node> | undefined {
    const k = this.kind;
    if (depth > 4) return undefined;
    const node = this.skipOuter(expression);
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file ||
        !this.isConstName((declaration as Ast.VariableDeclaration).name) || !(declaration as Ast.VariableDeclaration).initializer ||
        this.host.listWriter(declaration as Ast.VariableDeclaration)) return undefined;
      return this.spreadObject((declaration as Ast.VariableDeclaration).initializer!, depth + 1);
    }
    if (node.kind !== k.ObjectLiteralExpression) return undefined;
    const out = new Map<string, Ast.Node>();
    for (const property of (node as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.SpreadAssignment) {
        const inner = this.spreadObject((property as Ast.SpreadAssignment).expression, depth + 1);
        if (!inner) return undefined;
        for (const [name, value] of inner) out.set(name, value);
        continue;
      }
      const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
      if (name === undefined) return undefined;
      if (property.kind === k.PropertyAssignment) out.set(name, (property as Ast.PropertyAssignment).initializer);
      else if (property.kind === k.ShorthandPropertyAssignment) out.set(name, (property as Ast.ShorthandPropertyAssignment).name);
      else out.set(name, property);
    }
    return out;
  }

  /**
   * The component a tag names, and whether it is a package's: a function without a body, or (with no function the checker
   * names) a class or bodiless function declared in a package, as AG Grid's `AgGridReact` is.
   */
  protected tagComponent(element: Ast.JsxOpeningLikeElement): { fn: FnNode | undefined; packaged: boolean } {
    const k = this.kind;
    const tag = element.tagName;
    const fn = this.calleeFunction(element);
    // A component TactiQL's own package publishes, compiled from source, is a package's as its declaration is (`isExternalPath`).
    if (fn) return { fn, packaged: (!fn.body || isOwnPackagePath(fn.getSourceFile().fileName)) && isExternalPath(fn.getSourceFile().fileName) };
    const declared = tag.kind === k.Identifier || tag.kind === k.PropertyAccessExpression ? this.declarationOf(tag) : undefined;
    // A const declared without a value and typed by its call signatures (`declare const DataGrid: DataGridComponent`, as MUI X
    // declares its grids) is the one component its type names, as a declared function is.
    const declaredConst = declared?.kind === k.VariableDeclaration && !(declared as Ast.VariableDeclaration).initializer &&
      this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(tag))).length > 0;
    return {
      fn,
      packaged: !!declared && (declared.kind === k.ClassDeclaration || (this.isFnNode(declared) && !(declared as FnNode).body) || declaredConst) &&
        isExternalPath(declared.getSourceFile().fileName),
    };
  }

  /**
   * Whether what a call or element runs is a package's code: a function declared in a package (not the language's, as
   * `Object.keys` or `list.push`, nor the generated module's or the runtime's, as a `useAction()` run), or a package's
   * component (`tagComponent`).
   */
  protected packageCode(node: CallLike): boolean {
    if (!this.isCallLike(node)) return this.tagComponent(node).packaged;
    const declaration = this.signatureOf(node).declaration;
    return !!declaration && isExternalPath(declaration.path) && declaration.path !== this.host.generatedPath &&
      !(/[\\/]lib\.[\w.]+\.d\.ts$/.test(declaration.path) || !!tactiqlPackageOf(declaration.path)) &&
      !this.isActionRun(declaration.resolve());
  }

  /**
   * A library's function given a list spread as its arguments that the compiler cannot read (`sortBy(...args)`, `args` a
   * parameter) and that holds schema data: which argument the data is, and so what the library reads of it, is not known.
   * (A function the language declares, `list.push(...todos)`, is followed where the list is.)
   */
  protected unreadArguments(call: Ast.CallExpression): void {
    if (!this.packageCode(call)) return;
    for (const argument of call.arguments ?? []) {
      if (argument.kind !== this.kind.SpreadElement) continue;
      const expression = (argument as Ast.SpreadElement).expression;
      if (this.spreadItems(expression)) continue;
      const carried = this.heldTypenames(this.typeAt(expression));
      if (!carried.length || this.reportedKeys.has(keyOf(expression))) continue;
      this.reportedKeys.add(keyOf(expression));
      const text = this.shortText(expression);
      this.report('error', codes.slotNotTraceable, expression,
        `Cannot see which arguments "${text}" hands to "${this.shortText(call.expression)}": it holds ${carried.join(' | ')} data, and the ` +
          'compiler reads a spread of arguments only where the list is written in this module, so what the library reads of the data ' +
          `would not be fetched. Pass the arguments one by one (${this.shortText(call.expression)}(${text}[0], ${text}[1])).`,
        { recipe: 'arguments-one-by-one' });
    }
  }

  /**
   * Whether a value the code made holds schema data inside it, a few members down (`todos.map((todo) => ({ row: todo }))`,
   * `[{ row: todo }, ...more]`, `Object.fromEntries(todos.map((t) => [t.id, { t }]))`, a const of one), handed to a call
   * that also names a path or a key (`uniqBy(rows, 'row.text')`): a package given it reaches the data by the names on
   * the way (see `libraryKeys`), and a path it is given is read there, or said.
   */
  protected madeHolds(expression: Ast.Node, call: CallLike): boolean {
    const k = this.kind;
    const written = this.skipOuter(this.writtenValue(expression));
    // (Any value but a function or a primitive: a const or a `let` of one, a member of one, what a hook returns.)
    if (this.isFunctionLiteral(written) || this.primitiveOnly(written)) return false;
    // (A list a call made whose items hold the data in their members, `todos.map((todo) => ({ row: todo }))`: whatever else is given.)
    if (written.kind === k.CallExpression) {
      const type = this.withoutNullish(this.typeAt(expression));
      if (this.facts.isList(type) && this.listItemTypes(type).some((item) => this.typeHolds(this.withoutNullish(item)))) return true;
    }
    if (!this.isCallLike(call)) return false;
    const others = (call as Ast.CallExpression).arguments.map((argument) => this.skipOuter(argument)).filter((value) => value !== this.skipOuter(expression));
    const literal = others.some((value) => value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral ||
      value.kind === k.TemplateExpression || value.kind === k.NumericLiteral || value.kind === k.ArrayLiteralExpression);
    // (Or a path known when the program runs, `prefix + '.text'`, a parameter typed string: which it names is said there.)
    const runTime = () => others.some((value) => (value.kind === k.Identifier || value.kind === k.BinaryExpression ||
      value.kind === k.PropertyAccessExpression || value.kind === k.ElementAccessExpression || value.kind === k.CallExpression) &&
      this.unionMembers([this.withoutNullish(this.typeAt(value))]).every((member) => !!(member.flags & this.host.backend.sync.TypeFlags.StringLike)));
    if (!others.length) return false;
    // (Not what a call given the data itself makes of it, `omitBy(todo, fn)`, `keyBy(todos, 'id')`: what is read of that is
    // followed from the data there. But a function of the project, whose result is followed through its body
    // (`holderOf(todos)`), a box of the data under keys a call made (`Object.groupBy(todos, fn)`), or what useMemo returns:
    // a path reaches the data past the members or keys on the way, see `libraryKeys`.)
    const type = this.withoutNullish(this.typeAt(expression));
    if (!this.heldTypenames(type).length) return false;
    if (this.copiedFromData(written, type) && this.isExternalCall(written as Ast.CallExpression)) return false;
    return literal || runTime();
  }

  /**
   * A function of the project given a spread of arguments the compiler cannot read (`show(...args)` of a `let`, a parameter,
   * an item of a list; `(...rest: [Todo]) => show(...rest)`): which parameter each item lands in, and where the arguments
   * after it land, is not known, so what the function reads of schema data in them would not be fetched (TACTIQL1007). A
   * spread that only fills a rest parameter is not this: what a function reads of its rest parameter's items is refused
   * there (TACTIQL1001). A generic function is said in `followGeneric`, a package's in `unreadArguments`.
   */
  protected unreadSpreads(call: Ast.CallExpression | Ast.NewExpression): void {
    const k = this.kind;
    const args = call.arguments ?? [];
    if (!args.some((arg) => arg.kind === k.SpreadElement) || this.packageCode(call) || this.isExternalCallLike(call)) return;
    if (call.kind === k.CallExpression && (this.genericWithoutRest(call as Ast.CallExpression) || this.spreadsIntoGenericRest(call as Ast.CallExpression))) return;
    // (A function the compiler does not name here, a parameter's, is called with what `argumentsAt` reads of the spread.)
    const fns = this.calleeBodies(call);
    if (!fns.length) return;
    // Where the first rest parameter of every function it may run is (none: Infinity), counted without a `this: T`.
    const rests = fns.map((fn) => {
      const at = fn.parameters.findIndex((parameter) => !!parameter.dotDotDotToken);
      return at < 0 ? Infinity : at - (this.hasOwnThis(fn) ? 1 : 0);
    });
    const rest = rests.length ? Math.min(...rests) : Infinity;
    let position = 0;
    for (const [at, arg] of args.entries()) {
      if (arg.kind !== k.SpreadElement) {
        position++;
        continue;
      }
      const expression = (arg as Ast.SpreadElement).expression;
      const items = this.spreadItems(expression);
      if (items) {
        position += items.length;
        continue;
      }
      if (position >= rest) return;
      // Schema data in it, or in an argument after it, whose place is not known either.
      const later = args.slice(at + 1).map((other) => other.kind === k.SpreadElement ? (other as Ast.SpreadElement).expression : other);
      const heldBy = (each: Ast.Node) => this.carriedAt(each).length ? this.carriedAt(each) : this.heldTypenames(this.typeAt(each));
      const inside = heldBy(expression);
      const held = [...inside, ...later.flatMap(heldBy)];
      if (!held.length || this.reportedKeys.has(keyOf(expression))) return;
      // (A function that takes no schema data from there on loses nothing: `format(...parts)` of `(a: unknown, b: unknown)`.)
      const takes = fns.some((fn) => {
        const shift = this.hasOwnThis(fn) ? 1 : 0;
        return !!this.host.entryFor(fn)?.slots.some((slot) => slot.index - shift >= position) ||
          fn.parameters.slice(position + shift).some((parameter) => !parameter.dotDotDotToken && this.heldTypenames(this.typeAt(parameter)).length > 0);
      });
      if (!takes) return;
      this.reportedKeys.add(keyOf(expression));
      const typenames = [...new Set(held)].join(' | ');
      const text = this.shortText(expression);
      const callee = (call.kind === k.NewExpression ? 'new ' : '') + this.shortText(call.expression);
      this.report('error', codes.slotNotTraceable, expression,
        `Cannot see which parameters of "${callee}" the arguments in "...${text}" fill: the compiler reads a spread of arguments only where the ` +
        `list is written out in this module (or is a \`const\` of one that no code changes), so what "${callee}" reads of the ${typenames} data ` +
        `${inside.length ? 'in it' : 'passed after it'} would not be fetched. ${this.oneByOne(call, arg as Ast.SpreadElement, fns)}.`,
        { recipe: this.restHandedOn(expression) ? 'name-the-parameters' : 'arguments-one-by-one' });
      return;
    }
  }

  /** The rest parameter of a function that `expression` names, when it is one (`(...rest: [Todo]) => show(...rest)`). */
  private restHandedOn(expression: Ast.Node): Ast.ParameterDeclaration | undefined {
    const node = this.skipOuter(expression);
    if (node.kind !== this.kind.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    return declaration?.kind === this.kind.Parameter && (declaration as Ast.ParameterDeclaration).dotDotDotToken &&
      declaration.getSourceFile() === this.sourceFile ? declaration as Ast.ParameterDeclaration : undefined;
  }

  /** The advice of `unreadSpreads`: the call with the items written out, where the list's type says how many there are. */
  private oneByOne(call: Ast.CallExpression | Ast.NewExpression, spread: Ast.SpreadElement, fns: readonly FnNode[]): string {
    const k = this.kind;
    const expression = spread.expression;
    const text = this.shortText(expression);
    const type = this.withoutNullish(this.typeAt(expression));
    const length = this.facts.propertyType(type, 'length');
    const count = length && length.flags & this.host.backend.sync.TypeFlags.NumberLiteral ? Number((length as Sync.LiteralType).value) : undefined;
    if (count === undefined || count > 6) return `Pass the arguments one by one in place of "...${text}"`;
    const args: readonly Ast.Node[] = call.arguments ?? [];
    const written = (items: readonly string[]) => {
      const parts = args.flatMap((arg) => arg === spread ? items : [this.text(arg)]);
      return `${call.kind === k.NewExpression ? 'new ' : ''}${this.text(call.expression)}(${parts.join(', ')})`;
    };
    const parameter = this.restHandedOn(expression);
    if (parameter) {
      // Its items named after the parameters they fill, typed as the list's type says.
      const first = args.indexOf(spread);
      const own = fns.length === 1 ? fns[0]!.parameters.filter((each) => this.text(each.name) !== 'this') : [];
      const names: string[] = [];
      for (let index = 0; index < count; index++) {
        const named = own[first + index];
        const name = named && named.name.kind === k.Identifier && !named.dotDotDotToken ? this.foreignText(named.name) : `${text}${index}`;
        names.push(names.includes(name) ? `${name}${index}` : name);
      }
      const types = this.facts.typeArguments(type).slice(0, count).map((each) => this.checker.typeToString(each));
      if (types.length === count) {
        return `Declare the parameters one by one in place of "...${text}", and hand them on: (${names.map((name, index) => `${name}: ${types[index]}`).join(', ')}) ` +
          `in place of (${this.text(parameter)}), and ${written(names)} in place of ${this.text(call)}`;
      }
    }
    const base = [k.Identifier, k.PropertyAccessExpression, k.ElementAccessExpression].includes(this.skipOuter(expression).kind) ? text : `(${text})`;
    return `Pass the arguments one by one: ${written([...Array(count).keys()].map((index) => `${base}[${index}]`))} in place of ${this.text(call)}`;
  }

  /**
   * The items a spread argument hands on, in order, where the compiler can read them: a list written in place
   * (`f(...[todos, 'text'])`, spreads of such lists inside), or a `const` of this module holding one that no code writes
   * (`const args = [todos, 'text'] as const`). Undefined for anything else.
   */
  protected spreadItems(expression: Ast.Node, depth = 0): Ast.Node[] | undefined {
    const k = this.kind;
    if (depth > 4) return undefined;
    const node = this.skipOuter(expression);
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file ||
        !this.isConstName((declaration as Ast.VariableDeclaration).name) || !(declaration as Ast.VariableDeclaration).initializer ||
        this.host.listWriter(declaration as Ast.VariableDeclaration)) return undefined;
      return this.spreadItems((declaration as Ast.VariableDeclaration).initializer!, depth + 1);
    }
    if (node.kind !== k.ArrayLiteralExpression) return undefined;
    const out: Ast.Node[] = [];
    for (const element of (node as Ast.ArrayLiteralExpression).elements) {
      if (element.kind === k.OmittedExpression) return undefined;
      if (element.kind !== k.SpreadElement) {
        out.push(element);
        continue;
      }
      const inner = this.spreadItems((element as Ast.SpreadElement).expression, depth + 1);
      if (!inner) return undefined;
      out.push(...inner);
    }
    return out;
  }

  /**
   * Spreads a fragment where data is passed in. `call` is the call or JSX element doing
   * so, whose other arguments bind the fragment's arguments; without it (a function
   * handed over by reference) nothing is known about them.
   */
  protected addSpread(targets: readonly Target[], slot: Slot, entry: Entry, site: Ast.Node, call: CallLike | undefined, merge = false, component?: string): void {
    if (this.writtenElsewhere(targets, site, entry, call)) return;
    const possible = this.schema.possibleTypes(slot.on);
    // (A component loaded lazily: the call it is loaded through, for `tactiql why`, and what that imports.)
    const lazy = call && !this.isCallLike(call) ? this.lazyThrough(call.tagName, entry) : undefined;
    for (const target of this.compatible(targets, possible)) {
      // A callback runs whenever it is called, not where it is passed: fetched regardless.
      const cond = target.late || merge ? null : this.conditionOf(site, target.root);
      const passed = call ? this.passedValues(call, entry, target.root) : UNKNOWN_PASSED;
      // Spreads passing different values stay apart; linking decides whether they differ
      // in a way the fragment cares about.
      const passedId = passedKey(passed);
      // Keyed by the module too: two modules can produce fragments of the same name,
      // which linking reports instead of one silently replacing the other.
      const id = `${entry.file}#${slot.fragment}`;
      // A JSX element can be handed a hidden prop after its attributes (see `KeyPlan` in link.ts).
      const element = call && !merge && !this.isCallLike(call) ? call.attributes.end : undefined;
      // Inside `<Later>`: a part of the response, a spread of its own for each site.
      // (Also a tag bound by a value, `<Read todo={todo} />`: a part for each component it may be, named after it.)
      const later = (element !== undefined || component !== undefined) && this.schema.canDefer ? this.laterAround(call!) : undefined;
      // (A parameter, `.map((Read) => <Read todo={todo} />)`, of the one component it is.)
      component ??= later && this.parameterTag(call as Ast.JsxOpeningElement | Ast.JsxSelfClosingElement) ? entry.name : undefined;
      const refused = later && this.laterRefused(target.root, call!);
      if (refused) this.laterWays.push({ start: site.getStart(this.sourceFile), end: site.end, later: later.getStart(this.sourceFile) });
      const defer = later && !refused ? this.laterSite(later, call as Ast.JsxOpeningElement | Ast.JsxSelfClosingElement, site, slot.fragment, entry.file, component) : undefined;
      const key = (passedId ? `${id}(${passedId})` : id) + (defer ? ` @defer ${defer}` : '');
      const existing = target.set.spreads.get(key);
      const { providers, writes } = this.renderedAround(site, target.root);
      if (existing) {
        if (element !== undefined && !existing.elements?.includes(element)) existing.elements = [...(existing.elements ?? []), element];
        // Another place (`{a && <Details todo={todo} />}{b && <Details todo={todo} />}`): kept for what is said of its guards.
        const at = site.getStart(this.sourceFile);
        if (at !== existing.start && !existing.sites?.some((other) => other.start === at)) existing.sites = [...(existing.sites ?? []), { start: at, end: site.end }];
        if (lazy && !existing.through) Object.assign(existing, lazy);
        existing.cond = mergeCondition(existing.cond, cond);
        const more = providers.filter((provider) => !existing.providers?.some((other) => other.start === provider.start));
        if (more.length) existing.providers = [...(existing.providers ?? []), ...more];
        const added = writes.filter((write) => !existing.writes?.some((other) => other.start === write.start && other.file === write.file));
        if (added.length) existing.writes = [...(existing.writes ?? []), ...added];
      } else {
        const start = site.getStart(this.sourceFile);
        target.set.spreads.set(key, {
          name: slot.fragment, file: entry.file, cond, passed, start, end: site.end,
          ...(element !== undefined ? { elements: [element] } : {}),
          ...(merge ? { merge: true as const } : {}), ...(providers.length ? { providers } : {}), ...(writes.length ? { writes } : {}),
          ...lazy, ...(defer ? { defer } : {}),
        });
      }
    }
  }
}
