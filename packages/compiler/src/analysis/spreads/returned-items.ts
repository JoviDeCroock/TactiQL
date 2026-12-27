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
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, isCallLike, isFnNode, isFunctionBoundary, isFunctionLiteral, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { declarationOf, primitiveOnly, signatureOf, typeAt } from '../checker-access.ts';
import { namesBound } from '../module/compiled-imports.ts';
import { isPrimitiveValue } from '../module/captures.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { isConstName } from '../bindings/assignments.ts';
import { calleeFunction, isActionRun, isExternalCall } from './actions.ts';
import { heldTypenames } from '../resolution/loose-values.ts';
import { shortText } from '../provenance.ts';
import { compatible, writtenValue } from '../resolution/lost-reads.ts';
import { listItemTypes, unionMembers } from '../packages/row-types.ts';
import { typeHolds } from '../returns/summaries.ts';
import { copiedFromData } from '../callbacks/library-routes.ts';
import { isExternalCallLike } from '../owners/callbacks-given.ts';
import { genericWithoutRest, spreadsIntoGenericRest } from '../packages/keyed-callbacks.ts';
import { calleeBodies } from '../fragment-arguments.ts';
import { hasOwnThis } from '../callbacks/function-values.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { foreignText } from '../places/storage.ts';
import { writtenElsewhere } from '../callbacks/passed-through.ts';
import { lazyThrough } from '../callbacks/loaded-components.ts';
import { conditionOf } from '../hoisting/root-guards.ts';
import { passedValues } from '../places/passed-arguments.ts';
import { laterAround, laterRefused, laterSite, parameterTag } from './later-parts.ts';
import { renderedAround } from '../argument-sites.ts';

/** Whether a callback of `map`/`flatMap` may return an item it is given, or a literal holding one. */
export function returnsItem(mod: ModuleAnalysis, callback: Ast.Node): boolean {
  const k = mod.kind;
  const fn = skipOuter(mod, callback);
  if (!isFunctionLiteral(mod, fn)) return mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, callback))).length > 0;
  const params = new Set(fn.parameters.flatMap((parameter) => namesBound(mod, parameter.name)).map((name) => keyOf(name)));
  const holds = (expression: Ast.Node, depth: number): boolean => {
    const node = skipOuter(mod, expression);
    if (depth > 6) return true;
    if (node.kind === k.Identifier) {
      const declaration = declarationOf(mod, node);
      const name = declaration && (declaration.kind === k.Parameter || declaration.kind === k.BindingElement) ? (declaration as Ast.ParameterDeclaration).name : undefined;
      return !!name && params.has(keyOf(name));
    }
    if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
      return holds((node as Ast.PropertyAccessExpression).expression, depth + 1) && !isPrimitiveValue(mod, node);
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
      const member = calleeMember(mod, (node as Ast.CallExpression).expression);
      return !!member?.name && ITEM_RESULTS.has(member.name) && holds(member.receiver, depth + 1);
    }
    return false;
  };
  const returned = returnedExpressions(mod, fn);
  return !returned || returned.some((value) => holds(value, 0));
}

/** What a function's own `return x` statements (or its expression body) give, also when other ways out give nothing; undefined for no body, an empty one or only bare returns. */
export function returnedExpressions(mod: ModuleAnalysis, fn: FnNode | Ast.GetAccessorDeclaration | Ast.ConstructorDeclaration): Ast.Node[] | undefined {
  const k = mod.kind;
  const body = fn.body;
  if (!body) return undefined;
  if (body.kind !== k.Block) return [body];
  const out: Ast.Node[] = [];
  let open = false;
  const visit = (node: Ast.Node): void => {
    if (isFunctionBoundary(mod, node)) return;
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

export function objectProperties(mod: ModuleAnalysis, node: Ast.Node): Map<string, Ast.Node> | undefined {
  const k = mod.kind;
  const literal = skipOuter(mod, node);
  if (literal.kind !== k.ObjectLiteralExpression) return undefined;
  const out = new Map<string, Ast.Node>();
  for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
    const name = nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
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
export function spreadObject(mod: ModuleAnalysis, expression: Ast.Node, depth = 0): Map<string, Ast.Node> | undefined {
  const k = mod.kind;
  if (depth > 4) return undefined;
  const node = skipOuter(mod, expression);
  if (node.kind === k.Identifier) {
    const declaration = declarationOf(mod, node);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== mod.file ||
      !isConstName(mod, (declaration as Ast.VariableDeclaration).name) || !(declaration as Ast.VariableDeclaration).initializer ||
      mod.host.listWriter(declaration as Ast.VariableDeclaration)) return undefined;
    return spreadObject(mod, (declaration as Ast.VariableDeclaration).initializer!, depth + 1);
  }
  if (node.kind !== k.ObjectLiteralExpression) return undefined;
  const out = new Map<string, Ast.Node>();
  for (const property of (node as Ast.ObjectLiteralExpression).properties) {
    if (property.kind === k.SpreadAssignment) {
      const inner = spreadObject(mod, (property as Ast.SpreadAssignment).expression, depth + 1);
      if (!inner) return undefined;
      for (const [name, value] of inner) out.set(name, value);
      continue;
    }
    const name = nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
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
export function tagComponent(mod: ModuleAnalysis, element: Ast.JsxOpeningLikeElement): { fn: FnNode | undefined; packaged: boolean } {
  const k = mod.kind;
  const tag = element.tagName;
  const fn = calleeFunction(mod, element);
  // A component TactiQL's own package publishes, compiled from source, is a package's as its declaration is (`isExternalPath`).
  if (fn) return { fn, packaged: (!fn.body || isOwnPackagePath(fn.getSourceFile().fileName)) && isExternalPath(fn.getSourceFile().fileName) };
  const declared = tag.kind === k.Identifier || tag.kind === k.PropertyAccessExpression ? declarationOf(mod, tag) : undefined;
  // A const declared without a value and typed by its call signatures (`declare const DataGrid: DataGridComponent`, as MUI X
  // declares its grids) is the one component its type names, as a declared function is.
  const declaredConst = declared?.kind === k.VariableDeclaration && !(declared as Ast.VariableDeclaration).initializer &&
    mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, tag))).length > 0;
  return {
    fn,
    packaged: !!declared && (declared.kind === k.ClassDeclaration || (isFnNode(mod, declared) && !(declared as FnNode).body) || declaredConst) &&
      isExternalPath(declared.getSourceFile().fileName),
  };
}

/**
 * Whether what a call or element runs is a package's code: a function declared in a package (not the language's, as
 * `Object.keys` or `list.push`, nor the generated module's or the runtime's, as a `useAction()` run), or a package's
 * component (`tagComponent`).
 */
export function packageCode(mod: ModuleAnalysis, node: CallLike): boolean {
  if (!isCallLike(mod, node)) return tagComponent(mod, node).packaged;
  const declaration = signatureOf(mod, node).declaration;
  return !!declaration && isExternalPath(declaration.path) && declaration.path !== mod.host.generatedPath &&
    !(/[\\/]lib\.[\w.]+\.d\.ts$/.test(declaration.path) || !!tactiqlPackageOf(declaration.path)) &&
    !isActionRun(mod, declaration.resolve());
}

/**
 * A library's function given a list spread as its arguments that the compiler cannot read (`sortBy(...args)`, `args` a
 * parameter) and that holds schema data: which argument the data is, and so what the library reads of it, is not known.
 * (A function the language declares, `list.push(...todos)`, is followed where the list is.)
 */
export function unreadArguments(mod: ModuleAnalysis, call: Ast.CallExpression): void {
  if (!packageCode(mod, call)) return;
  for (const argument of call.arguments) {
    if (argument.kind !== mod.kind.SpreadElement) continue;
    const expression = (argument as Ast.SpreadElement).expression;
    if (spreadItems(mod, expression)) continue;
    const carried = heldTypenames(mod, typeAt(mod, expression));
    if (!carried.length || mod.reportedKeys.has(keyOf(expression))) continue;
    mod.reportedKeys.add(keyOf(expression));
    const text = shortText(mod, expression);
    reportAt(mod, 'error', codes.slotNotTraceable, expression,
      `Cannot see which arguments "${text}" hands to "${shortText(mod, call.expression)}": it holds ${carried.join(' | ')} data, and the ` +
        'compiler reads a spread of arguments only where the list is written in this module, so what the library reads of the data ' +
        `would not be fetched. Pass the arguments one by one (${shortText(mod, call.expression)}(${text}[0], ${text}[1])).`,
      { recipe: 'arguments-one-by-one' });
  }
}

/**
 * Whether a value the code made holds schema data inside it, a few members down (`todos.map((todo) => ({ row: todo }))`,
 * `[{ row: todo }, ...more]`, `Object.fromEntries(todos.map((t) => [t.id, { t }]))`, a const of one), handed to a call
 * that also names a path or a key (`uniqBy(rows, 'row.text')`): a package given it reaches the data by the names on
 * the way (see `libraryKeys`), and a path it is given is read there, or said.
 */
export function madeHolds(mod: ModuleAnalysis, expression: Ast.Node, call: CallLike): boolean {
  const k = mod.kind;
  const written = skipOuter(mod, writtenValue(mod, expression));
  // (Any value but a function or a primitive: a const or a `let` of one, a member of one, what a hook returns.)
  if (isFunctionLiteral(mod, written) || primitiveOnly(mod, written)) return false;
  // (A list a call made whose items hold the data in their members, `todos.map((todo) => ({ row: todo }))`: whatever else is given.)
  if (written.kind === k.CallExpression) {
    const type = withoutNullish(mod, typeAt(mod, expression));
    if (mod.facts.isList(type) && listItemTypes(mod, type).some((item) => typeHolds(mod, withoutNullish(mod, item)))) return true;
  }
  if (!isCallLike(mod, call)) return false;
  const others = (call as Ast.CallExpression).arguments.map((argument) => skipOuter(mod, argument)).filter((value) => value !== skipOuter(mod, expression));
  const literal = others.some((value) => value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral ||
    value.kind === k.TemplateExpression || value.kind === k.NumericLiteral || value.kind === k.ArrayLiteralExpression);
  // (Or a path known when the program runs, `prefix + '.text'`, a parameter typed string: which it names is said there.)
  const runTime = () => others.some((value) => (value.kind === k.Identifier || value.kind === k.BinaryExpression ||
    value.kind === k.PropertyAccessExpression || value.kind === k.ElementAccessExpression || value.kind === k.CallExpression) &&
    unionMembers(mod, [withoutNullish(mod, typeAt(mod, value))]).every((member) => !!(member.flags & mod.host.backend.sync.TypeFlags.StringLike)));
  if (!others.length) return false;
  // (Not what a call given the data itself makes of it, `omitBy(todo, fn)`, `keyBy(todos, 'id')`: what is read of that is
  // followed from the data there. But a function of the project, whose result is followed through its body
  // (`holderOf(todos)`), a box of the data under keys a call made (`Object.groupBy(todos, fn)`), or what useMemo returns:
  // a path reaches the data past the members or keys on the way, see `libraryKeys`.)
  const type = withoutNullish(mod, typeAt(mod, expression));
  if (!heldTypenames(mod, type).length) return false;
  if (copiedFromData(mod, written, type) && isExternalCall(mod, written as Ast.CallExpression)) return false;
  return literal || runTime();
}

/**
 * A function of the project given a spread of arguments the compiler cannot read (`show(...args)` of a `let`, a parameter,
 * an item of a list; `(...rest: [Todo]) => show(...rest)`): which parameter each item lands in, and where the arguments
 * after it land, is not known, so what the function reads of schema data in them would not be fetched (TACTIQL1007). A
 * spread that only fills a rest parameter is not this: what a function reads of its rest parameter's items is refused
 * there (TACTIQL1001). A generic function is said in `followGeneric`, a package's in `unreadArguments`.
 */
export function unreadSpreads(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression): void {
  const k = mod.kind;
  const args = call.arguments ?? [];
  if (!args.some((arg) => arg.kind === k.SpreadElement) || packageCode(mod, call) || isExternalCallLike(mod, call)) return;
  if (call.kind === k.CallExpression && (genericWithoutRest(mod, call as Ast.CallExpression) || spreadsIntoGenericRest(mod, call as Ast.CallExpression))) return;
  // (A function the compiler does not name here, a parameter's, is called with what `argumentsAt` reads of the spread.)
  const fns = calleeBodies(mod, call);
  if (!fns.length) return;
  // Where the first rest parameter of every function it may run is (none: Infinity), counted without a `this: T`.
  const rest = Math.min(...fns.map((fn) => {
    const at = fn.parameters.findIndex((parameter) => !!parameter.dotDotDotToken);
    return at < 0 ? Infinity : at - (hasOwnThis(mod, fn) ? 1 : 0);
  }));
  let position = 0;
  for (const [at, arg] of args.entries()) {
    if (arg.kind !== k.SpreadElement) {
      position++;
      continue;
    }
    const expression = (arg as Ast.SpreadElement).expression;
    const items = spreadItems(mod, expression);
    if (items) {
      position += items.length;
      continue;
    }
    if (position >= rest) return;
    // Schema data in it, or in an argument after it, whose place is not known either.
    const later = args.slice(at + 1).map((other) => other.kind === k.SpreadElement ? (other as Ast.SpreadElement).expression : other);
    const heldBy = (each: Ast.Node) => carriedAt(mod, each).length ? carriedAt(mod, each) : heldTypenames(mod, typeAt(mod, each));
    const inside = heldBy(expression);
    const held = [...inside, ...later.flatMap(heldBy)];
    if (!held.length || mod.reportedKeys.has(keyOf(expression))) return;
    // (A function that takes no schema data from there on loses nothing: `format(...parts)` of `(a: unknown, b: unknown)`.)
    const takes = fns.some((fn) => {
      const shift = hasOwnThis(mod, fn) ? 1 : 0;
      return !!mod.host.entryFor(fn)?.slots.some((slot) => slot.index - shift >= position) ||
        fn.parameters.slice(position + shift).some((parameter) => !parameter.dotDotDotToken && heldTypenames(mod, typeAt(mod, parameter)).length > 0);
    });
    if (!takes) return;
    mod.reportedKeys.add(keyOf(expression));
    const typenames = [...new Set(held)].join(' | ');
    const text = shortText(mod, expression);
    const callee = (call.kind === k.NewExpression ? 'new ' : '') + shortText(mod, call.expression);
    reportAt(mod, 'error', codes.slotNotTraceable, expression,
      `Cannot see which parameters of "${callee}" the arguments in "...${text}" fill: the compiler reads a spread of arguments only where the ` +
      `list is written out in this module (or is a \`const\` of one that no code changes), so what "${callee}" reads of the ${typenames} data ` +
      `${inside.length ? 'in it' : 'passed after it'} would not be fetched. ${oneByOne(mod, call, arg as Ast.SpreadElement, fns)}.`,
      { recipe: restHandedOn(mod, expression) ? 'name-the-parameters' : 'arguments-one-by-one' });
    return;
  }
}

/** The rest parameter of a function that `expression` names, when it is one (`(...rest: [Todo]) => show(...rest)`). */
function restHandedOn(mod: ModuleAnalysis, expression: Ast.Node): Ast.ParameterDeclaration | undefined {
  const node = skipOuter(mod, expression);
  if (node.kind !== mod.kind.Identifier) return undefined;
  const declaration = declarationOf(mod, node);
  return declaration?.kind === mod.kind.Parameter && (declaration as Ast.ParameterDeclaration).dotDotDotToken &&
    declaration.getSourceFile() === mod.sourceFile ? declaration as Ast.ParameterDeclaration : undefined;
}

/** The advice of `unreadSpreads`: the call with the items written out, where the list's type says how many there are. */
function oneByOne(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.NewExpression, spread: Ast.SpreadElement, fns: readonly FnNode[]): string {
  const k = mod.kind;
  const expression = spread.expression;
  const text = shortText(mod, expression);
  const type = withoutNullish(mod, typeAt(mod, expression));
  const length = mod.facts.propertyType(type, 'length');
  const count = length && length.flags & mod.host.backend.sync.TypeFlags.NumberLiteral ? Number((length as Sync.LiteralType).value) : undefined;
  if (count === undefined || count > 6) return `Pass the arguments one by one in place of "...${text}"`;
  const args: readonly Ast.Node[] = call.arguments ?? [];
  const written = (items: readonly string[]) => {
    const parts = args.flatMap((arg) => arg === spread ? items : [textOf(mod, arg)]);
    return `${call.kind === k.NewExpression ? 'new ' : ''}${textOf(mod, call.expression)}(${parts.join(', ')})`;
  };
  const parameter = restHandedOn(mod, expression);
  if (parameter) {
    // Its items named after the parameters they fill, typed as the list's type says.
    const first = args.indexOf(spread);
    const own = fns.length === 1 ? fns[0]!.parameters.filter((each) => textOf(mod, each.name) !== 'this') : [];
    const names: string[] = [];
    for (let index = 0; index < count; index++) {
      const named = own[first + index];
      const name = named && named.name.kind === k.Identifier && !named.dotDotDotToken ? foreignText(mod, named.name) : `${text}${index}`;
      names.push(names.includes(name) ? `${name}${index}` : name);
    }
    const types = mod.facts.typeArguments(type).slice(0, count).map((each) => mod.checker.typeToString(each));
    if (types.length === count) {
      return `Declare the parameters one by one in place of "...${text}", and hand them on: (${names.map((name, index) => `${name}: ${types[index]}`).join(', ')}) ` +
        `in place of (${textOf(mod, parameter)}), and ${written(names)} in place of ${textOf(mod, call)}`;
    }
  }
  const base = [k.Identifier, k.PropertyAccessExpression, k.ElementAccessExpression].includes(skipOuter(mod, expression).kind) ? text : `(${text})`;
  return `Pass the arguments one by one: ${written([...Array(count).keys()].map((index) => `${base}[${index}]`))} in place of ${textOf(mod, call)}`;
}

/**
 * The items a spread argument hands on, in order, where the compiler can read them: a list written in place
 * (`f(...[todos, 'text'])`, spreads of such lists inside), or a `const` of this module holding one that no code writes
 * (`const args = [todos, 'text'] as const`). Undefined for anything else.
 */
export function spreadItems(mod: ModuleAnalysis, expression: Ast.Node, depth = 0): Ast.Node[] | undefined {
  const k = mod.kind;
  if (depth > 4) return undefined;
  const node = skipOuter(mod, expression);
  if (node.kind === k.Identifier) {
    const declaration = declarationOf(mod, node);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== mod.file ||
      !isConstName(mod, (declaration as Ast.VariableDeclaration).name) || !(declaration as Ast.VariableDeclaration).initializer ||
      mod.host.listWriter(declaration as Ast.VariableDeclaration)) return undefined;
    return spreadItems(mod, (declaration as Ast.VariableDeclaration).initializer!, depth + 1);
  }
  if (node.kind !== k.ArrayLiteralExpression) return undefined;
  const out: Ast.Node[] = [];
  for (const element of (node as Ast.ArrayLiteralExpression).elements) {
    if (element.kind === k.OmittedExpression) return undefined;
    if (element.kind !== k.SpreadElement) {
      out.push(element);
      continue;
    }
    const inner = spreadItems(mod, (element as Ast.SpreadElement).expression, depth + 1);
    if (!inner) return undefined;
    out.push(...inner);
  }
  return out;
}

/**
 * A call's arguments by their places, the lists spread among them read out (`f(...pair, todo)`, see `spreadItems`). One that
 * cannot be read stays as it is, last: the compiler does not know the places after it.
 */
export function placedArguments(mod: ModuleAnalysis, args: readonly Ast.Node[]): readonly Ast.Node[] {
  const out: Ast.Node[] = [];
  for (const arg of args) {
    const items = arg.kind === mod.kind.SpreadElement ? spreadItems(mod, (arg as Ast.SpreadElement).expression) : [arg];
    out.push(...items ?? [arg]);
    if (!items) break;
  }
  return out;
}

/**
 * Spreads a fragment where data is passed in. `call` is the call or JSX element doing
 * so, whose other arguments bind the fragment's arguments; without it (a function
 * handed over by reference) nothing is known about them.
 */
export function addSpread(mod: ModuleAnalysis, targets: readonly Target[], slot: Slot, entry: Entry, site: Ast.Node, call: CallLike | undefined, merge = false, component?: string): void {
  if (writtenElsewhere(mod, targets, site, entry, call)) return;
  const possible = mod.schema.possibleTypes(slot.on);
  // (A component loaded lazily: the call it is loaded through, for `tactiql why`, and what that imports.)
  const lazy = call && !isCallLike(mod, call) ? lazyThrough(mod, call.tagName, entry) : undefined;
  for (const target of compatible(mod, targets, possible)) {
    // A callback runs whenever it is called, not where it is passed: fetched regardless.
    const cond = target.late || merge ? null : conditionOf(mod, site, target.root);
    const passed = call ? passedValues(mod, call, entry, target.root) : UNKNOWN_PASSED;
    // Spreads passing different values stay apart; linking decides whether they differ
    // in a way the fragment cares about.
    const passedId = passedKey(passed);
    // Keyed by the module too: two modules can produce fragments of the same name,
    // which linking reports instead of one silently replacing the other.
    const id = `${entry.file}#${slot.fragment}`;
    // A JSX element can be handed a hidden prop after its attributes (see `KeyPlan` in link.ts).
    const element = call && !merge && !isCallLike(mod, call) ? call.attributes.end : undefined;
    // Inside `<Later>`: a part of the response, a spread of its own for each site.
    // (Also a tag bound by a value, `<Read todo={todo} />`: a part for each component it may be, named after it.)
    const later = (element !== undefined || component !== undefined) && mod.schema.canDefer ? laterAround(mod, call!) : undefined;
    // (A parameter, `.map((Read) => <Read todo={todo} />)`, of the one component it is.)
    component ??= later && parameterTag(mod, call as Ast.JsxOpeningElement | Ast.JsxSelfClosingElement) ? entry.name : undefined;
    const refused = later && laterRefused(mod, target.root, call!);
    if (refused) mod.laterWays.push({ start: site.getStart(mod.sourceFile), end: site.end, later: later.getStart(mod.sourceFile) });
    const defer = later && !refused ? laterSite(mod, later, call as Ast.JsxOpeningElement | Ast.JsxSelfClosingElement, site, slot.fragment, entry.file, component) : undefined;
    const key = (passedId ? `${id}(${passedId})` : id) + (defer ? ` @defer ${defer}` : '');
    const existing = target.set.spreads.get(key);
    const { providers, writes } = renderedAround(mod, site, target.root);
    if (existing) {
      if (element !== undefined && !existing.elements?.includes(element)) existing.elements = [...(existing.elements ?? []), element];
      // Another place (`{a && <Details todo={todo} />}{b && <Details todo={todo} />}`): kept for what is said of its guards.
      const at = site.getStart(mod.sourceFile);
      if (at !== existing.start && !existing.sites?.some((other) => other.start === at)) existing.sites = [...(existing.sites ?? []), { start: at, end: site.end }];
      if (lazy && !existing.through) Object.assign(existing, lazy);
      existing.cond = mergeCondition(existing.cond, cond);
      if (target.late) existing.late = true;
      const more = providers.filter((provider) => !existing.providers?.some((other) => other.start === provider.start));
      if (more.length) existing.providers = [...(existing.providers ?? []), ...more];
      const added = writes.filter((write) => !existing.writes?.some((other) => other.start === write.start && other.file === write.file));
      if (added.length) existing.writes = [...(existing.writes ?? []), ...added];
    } else {
      const start = site.getStart(mod.sourceFile);
      target.set.spreads.set(key, {
        name: slot.fragment, file: entry.file, cond, passed, start, end: site.end,
        ...(element !== undefined ? { elements: [element] } : {}),
        ...(merge ? { merge: true as const } : {}), ...(target.late ? { late: true as const } : {}), ...(providers.length ? { providers } : {}), ...(writes.length ? { writes } : {}),
        ...lazy, ...(defer ? { defer } : {}),
      });
    }
  }
}

