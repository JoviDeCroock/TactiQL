/**
 * Why data cannot be traced to a query, in words that name the cause and the fix (TACTIQL1001): a context, a callback,
 * a library's path, a union's member, a function kept or chosen.
 */
import type { Lost } from '../analysis-results.ts';
import { type FnNode, type ParamPath, type Value } from '../analysis-types.ts';
import { EMPTY, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { slotTarget } from '../owners/owner-guards.ts';
import { lossIn, reportUntraceable } from './lost-reads.ts';
import { recordUntraced, shortText } from '../provenance.ts';
import { sealedHelper } from './resolved-calls.ts';
import { resolve } from './traced-values.ts';
import { erasedAround } from '../positions/flow-positions.ts';
import { calleeMember, isFnNode, isFunctionLiteral, isWrapper, literalKey, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { declarationOf, rootOf, typeAt } from '../checker-access.ts';
import { signalSites } from '../queries-as-signals.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { isLoose } from '../packages/selected-types.ts';
import { isContainer } from '../bindings/container-puts.ts';
import { isConstName } from '../bindings/assignments.ts';
import { actionsOf, calleeFunction, isExternalCall } from '../spreads/actions.ts';
import { heldTypenames } from './loose-values.ts';
import { functionName, nameOfProperty } from '../module-syntax.ts';
import { unionPropWhy } from '../owners/record-slots.ts';
import { hookName } from '../returns/settled-bindings.ts';
import { usesOf } from '../argument-sites.ts';

/** Reading `props.todo`: either the fragment's data, or a deeper plain object. */
export function paramMember(mod: ModuleAnalysis, param: ParamPath, name: string, node: Ast.Node): Value {
  const next: ParamPath = { fn: param.fn, index: param.index, path: [...param.path, name] };
  if (carriedAt(mod, node).length) return { targets: slotTarget(mod, next) };
  return { targets: EMPTY.targets, param: next };
}

/** `read` and `field` record the read it loses for `tactiql why`. */
export function untraceable(mod: ModuleAnalysis, node: Ast.Node, why?: string, read?: Ast.Node, field?: string, lost?: Lost): void {
  const at = lost ?? lossIn(mod, node);
  if (read && field !== undefined) recordUntraced(mod, read, field, node, at);
  // Read through a class field that holds a live query: TACTIQL1148 at the field says why, once.
  if (why === REPORTED || throughLiveField(mod, node)) return;
  // Holds no data of a query (columns a helper no code hands data to makes, see `sealedHelper`): nothing is lost.
  if (!why && (sealedHelper(mod, node) || resolve(mod, node).sealed)) return;
  // Columns the key walk could not open, said at the value already (TACTIQL1055, see `libraryKeys`): one cause, one diagnostic.
  const start = node.getStart(mod.sourceFile);
  if (mod.diagnostics.some((diagnostic) => diagnostic.code === codes.callbackUnbound && diagnostic.start === start && diagnostic.end === node.end)) return;
  // `Object.entries(todo)` inside a cast that erases the data: said once, at the cast (see `erasure`).
  if (erasedAround(mod, node)) return;
  const count = mod.diagnostics.length;
  if (!castBack(mod, node)) reportUntraceable(mod, node, why, at);
  // One origin lost, one diagnostic: grouped once the module is done (see `groupUntraced`).
  if (mod.diagnostics.length > count) {
    // Both functions a `?:` chooses between: one cause, whose advice names both.
    const chosen = chosenFunctionOf(mod, node)?.conditional;
    mod.untracedOrigins.set(mod.diagnostics[count]!, chosen ? `chosen:${chosen.getStart(mod.sourceFile)}:${chosen.end}` : originOf(mod, node));
  }
}

/**
 * Whether a read starts at `this.field` (`this.todo.data.value`) where the class field holds
 * a live query or one of its signals (`todo = current`): TACTIQL1148 is reported at the field.
 */
function throughLiveField(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  let inner = skipOuter(mod, node);
  let field: Ast.Node | undefined;
  while (inner.kind === k.PropertyAccessExpression || inner.kind === k.ElementAccessExpression || inner.kind === k.CallExpression) {
    const expression = skipOuter(mod, (inner as Ast.PropertyAccessExpression).expression);
    if (expression.kind === k.ThisKeyword) {
      field = inner.kind === k.PropertyAccessExpression ? (inner as Ast.PropertyAccessExpression).name : undefined;
      break;
    }
    inner = expression;
  }
  const declaration = field && declarationOf(mod, field);
  if (declaration?.kind !== k.PropertyDeclaration) return false;
  let held: Ast.Node | undefined = (declaration as Ast.PropertyDeclaration).initializer;
  while (held) {
    const inside: Ast.Node = skipOuter(mod, held);
    if (inside.kind === k.Identifier) return !!signalSites(mod).get(keyOf(inside))?.live;
    // `queries.todo`, `current.data`: the reference is the name, or what the member is read of.
    if (inside.kind !== k.PropertyAccessExpression) return false;
    const access = inside as Ast.PropertyAccessExpression;
    if (signalSites(mod).get(keyOf(access.name))?.live) return true;
    held = access.expression;
  }
  return false;
}

/**
 * Schema data typed `unknown` (or `object`) cast back (`(todo as Todo).text`) or
 * narrowed back by a type predicate (TACTIQL1215): the cast tells the type checker what it
 * is, but no query selects what is read after it. Reported instead of the bare TACTIQL1001.
 */
function castBack(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  let root = rootOf(mod, skipOuter(mod, node));
  if (root.kind !== k.Identifier) return false;
  let declaration = declarationOf(mod, root);
  let cast: Ast.Node | undefined;
  // Cast into a const first (`const t = value as Todo; t.text`): the cast is that const's value.
  const held = declaration?.kind === k.VariableDeclaration && !(declaration as Ast.VariableDeclaration).type && (declaration as Ast.VariableDeclaration).initializer;
  let made = held || undefined;
  while (made?.kind === k.ParenthesizedExpression) made = (made as Ast.ParenthesizedExpression).expression;
  const castInto = made && [k.AsExpression, k.TypeAssertionExpression].includes(made.kind) ? made as Ast.AsExpression : undefined;
  const inner = castInto && skipOuter(mod, castInto.expression);
  if (inner?.kind === k.Identifier) {
    cast = castInto;
    root = inner;
    declaration = declarationOf(mod, inner);
  }
  if (!declaration || (declaration.kind !== k.Parameter && declaration.kind !== k.VariableDeclaration && declaration.kind !== k.BindingElement)) return false;
  // A prop of a parameter's pattern (`{ value }: { value: unknown }`) is typed where the pattern is.
  const member = declaration.kind === k.BindingElement && declaration.parent?.kind === k.ObjectBindingPattern && declaration.parent.parent?.kind === k.Parameter
    ? patternMemberType(mod, declaration as Ast.BindingElement) : undefined;
  const annotation = declaration.kind === k.BindingElement ? member : (declaration as Ast.ParameterDeclaration).type;
  if (!annotation || (annotation.kind !== k.UnknownKeyword && annotation.kind !== k.ObjectKeyword)) return false;
  // The type after the cast or the narrowing, which is what to declare.
  const type = withoutNullish(mod, typeAt(mod, cast ?? node));
  const shown = mod.checker.typeToString(type);
  const name = textOf(mod, root);
  for (let inner: Ast.Node = node; !cast && inner !== root; inner = (inner as Ast.ParenthesizedExpression).expression) {
    if (inner.kind === k.AsExpression || inner.kind === k.TypeAssertionExpression) cast = inner;
    if (!(inner as Ast.ParenthesizedExpression).expression) break;
  }
  const how = cast ? `cast to ${textOf(mod, (cast as Ast.AsExpression).type)} here` : 'narrowed back to its type here';
  reportAt(mod, 'error', codes.castBack, node,
    `"${name}" is typed ${textOf(mod, annotation)} where it is declared, and ${how}: that tells the type checker what it is, but fetches ` +
    `nothing, since no query knows what is read from it after that. Type "${name}" as ${shown} (or with the fields read here, ` +
    `Pick<${shown}, ...>) where it is declared, so the code passing it selects them.`);
  return true;
}

/** The type written for a property of a parameter's object pattern (`value` of `{ value }: { value: unknown }`). */
function patternMemberType(mod: ModuleAnalysis, binding: Ast.BindingElement): Ast.TypeNode | undefined {
  const k = mod.kind;
  const literal = (binding.parent!.parent as Ast.ParameterDeclaration).type;
  if (literal?.kind !== k.TypeLiteral) return undefined;
  const key = binding.propertyName ?? binding.name;
  if (key?.kind !== k.Identifier) return undefined;
  const property = (literal as Ast.TypeLiteralNode).members.find((each) => each.kind === k.PropertySignature &&
    (each as Ast.PropertySignatureDeclaration).name.kind === k.Identifier && ((each as Ast.PropertySignatureDeclaration).name as Ast.Identifier).text === (key as Ast.Identifier).text);
  return (property as Ast.PropertySignatureDeclaration | undefined)?.type;
}

/**
 * The types a parameter typed `unknown` (or `object`) of a function with a body is cast to inside it, other than
 * schema types (`(todo as { text: string }).text`): handed schema data, the function reads what they name of it, as a
 * parameter typed so would (see `followHanded`, `sinkInput`). A cast back to a schema type is TACTIQL1215 where it is read.
 * With a path, of what the parameter holds there, typed so (`(box.todo as { text: string }).text`, `(pair[0] as ...)`).
 */
export function castTypesOfParameter(mod: ModuleAnalysis, fn: FnNode, index: number, path: readonly string[] = []): Sync.Type[] {
  const k = mod.kind;
  const parameter = fn.parameters?.[index];
  const annotation = parameter?.type;
  if (!parameter || !fn.body || !annotation || (!path.length && annotation.kind !== k.UnknownKeyword && annotation.kind !== k.ObjectKeyword)) return [];
  // The parameter read down `path`, by name or by a literal index.
  const reaches = (node: Ast.Node, at: number): boolean => {
    const inner = skipOuter(mod, node);
    if (!at) return inner.kind === k.Identifier && same(declarationOf(mod, inner), parameter);
    let name: string | undefined;
    let object: Ast.Node | undefined;
    if (inner.kind === k.PropertyAccessExpression) [name, object] = [(inner as Ast.PropertyAccessExpression).name.text, (inner as Ast.PropertyAccessExpression).expression];
    else if (inner.kind === k.ElementAccessExpression) {
      // (A list's item, `[]` in the path, at any index: `(items[0] as ...)`, `(items[at] as ...)`.)
      name = path[at - 1] === '[]' ? '[]' : literalKey(mod, skipOuter(mod, (inner as Ast.ElementAccessExpression).argumentExpression));
      object = (inner as Ast.ElementAccessExpression).expression;
    }
    return name === path[at - 1] && !!object && reaches(object, at - 1);
  };
  const out: Sync.Type[] = [];
  const visit = (node: Ast.Node) => {
    if (node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression) {
      const type = withoutNullish(mod, typeAt(mod, node));
      if (reaches((node as Ast.AsExpression).expression, path.length) && !isLoose(mod, type) && !mod.facts.direct(type).length) out.push(type);
    }
    node.forEachChild(visit);
  };
  fn.body.forEachChild(visit);
  return out;
}

/**
 * Where the data an untraceable expression holds was made: walking in through member
 * reads, method calls on them, `const` bindings and the parameters of callbacks of
 * array methods (`todos.map((todo) => ...)` is `todos`), the innermost expression or
 * declaration reached. Reads of one value from `useContext(...)` share it.
 */
function originOf(mod: ModuleAnalysis, expression: Ast.Node): string {
  const node = originNodeOf(mod, expression);
  return `${node.getStart(mod.sourceFile)}:${node.end}`;
}

/** The expression or declaration `originOf` reaches. */
export function originNodeOf(mod: ModuleAnalysis, expression: Ast.Node): Ast.Node {
  const k = mod.kind;
  let node = skipOuter(mod, expression);
  const boxer = (call: Ast.Node): boolean => {
    // `Array.from(x)`, `Object.values(x)`, `Map.groupBy(x, ...)`: the data is the argument's.
    const callee = skipOuter(mod, (call as Ast.CallExpression).expression);
    const receiver = callee.kind === k.PropertyAccessExpression ? skipOuter(mod, (callee as Ast.PropertyAccessExpression).expression) : undefined;
    if (!receiver || receiver.kind !== k.Identifier || !['Array', 'Object', 'Map'].includes((receiver as Ast.Identifier).text)) return false;
    const declaration = declarationOf(mod, receiver);
    return !declaration || isExternalPath(declaration.getSourceFile().fileName);
  };
  for (let steps = 0; steps < 32; steps++) {
    if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
      node = skipOuter(mod, (node as Ast.PropertyAccessExpression).expression);
    } else if ((node.kind === k.NewExpression && isContainer(mod, node) || node.kind === k.CallExpression && boxer(node)) &&
        (node as Ast.CallExpression).arguments?.length) {
      // A list or collection made of what it is given (`new Set(rows)`): the data is the argument's.
      node = skipOuter(mod, (node as Ast.CallExpression).arguments[0]!);
    } else if (node.kind === k.CallExpression && skipOuter(mod, (node as Ast.CallExpression).expression).kind === k.PropertyAccessExpression) {
      node = skipOuter(mod, ((node as Ast.CallExpression).expression as Ast.PropertyAccessExpression).expression);
    } else if (node.kind === k.Identifier) {
      const declaration = declarationOf(mod, node);
      if (!declaration || declaration.getSourceFile().fileName !== mod.file) break;
      if (declaration.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer &&
          isConstName(mod, (declaration as Ast.VariableDeclaration).name)) {
        node = skipOuter(mod, (declaration as Ast.VariableDeclaration).initializer!);
        continue;
      }
      const fn = declaration.kind === k.Parameter ? declaration.parent : undefined;
      const call = fn && isFunctionLiteral(mod, fn) ? fn.parent : undefined;
      if (call?.kind === k.CallExpression && skipOuter(mod, (call as Ast.CallExpression).expression).kind === k.PropertyAccessExpression) {
        node = skipOuter(mod, ((call as Ast.CallExpression).expression as Ast.PropertyAccessExpression).expression);
        continue;
      }
      node = declaration;
      break;
    } else break;
  }
  return node;
}

/**
 * Why data read from a parameter of a function assigned to a prototype
 * (`Box.prototype.extra = function (todo) { ... }`) is lost: the compiler follows a method
 * call to the methods a class declares, not to functions put on its prototype later.
 */
export function prototypeMethodWhy(mod: ModuleAnalysis, node: Ast.Node): string | undefined {
  const k = mod.kind;
  const parameter = originNodeOf(mod, node);
  if (parameter.kind !== k.Parameter || (parameter as Ast.ParameterDeclaration).name.kind !== k.Identifier) return undefined;
  const fn = parameter.parent;
  if (!fn || !isFunctionLiteral(mod, fn)) return undefined;
  let assignment: Ast.Node = fn;
  while (assignment.parent && isWrapper(mod, assignment.parent)) assignment = assignment.parent;
  const binary = assignment.parent as Ast.BinaryExpression | undefined;
  if (binary?.kind !== k.BinaryExpression || binary.operatorToken.kind !== k.EqualsToken || !same(binary.right, assignment)) return undefined;
  const target = skipOuter(mod, binary.left);
  if (target.kind !== k.PropertyAccessExpression && target.kind !== k.ElementAccessExpression) return undefined;
  const name = target.kind === k.PropertyAccessExpression
    ? ((target as Ast.PropertyAccessExpression).name as Ast.Identifier).text
    : literalKey(mod, (target as Ast.ElementAccessExpression).argumentExpression);
  const prototype = skipOuter(mod, (target as Ast.PropertyAccessExpression).expression);
  if (name === undefined || prototype.kind !== k.PropertyAccessExpression || (prototype as Ast.PropertyAccessExpression).name.text !== 'prototype') return undefined;
  const owner = skipOuter(mod, (prototype as Ast.PropertyAccessExpression).expression);
  // A class of the project, where the method can be declared instead.
  const declared = declarationOf(mod, owner);
  if (declared?.kind !== k.ClassDeclaration || isExternalPath(declared.getSourceFile().fileName)) return undefined;
  const parameters = (fn as FnNode).parameters.map((each) => textOf(mod, each)).join(', ');
  const method = `${/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name)}(${parameters}) { ... }`;
  return `"${textOf(mod, (parameter as Ast.ParameterDeclaration).name)}" is a parameter of the function assigned to ${textOf(mod, target)}, and a call of ` +
    `${textOf(mod, owner)}'s "${name}" is followed to the methods the class declares, not to a function put on its prototype. ` +
    `Declare it in the class instead: class ${textOf(mod, owner)} { ${method} }`;
}

/**
 * The plain values to hand a function out of sight in place of the schema data given to it, made from the argument
 * that holds the data: `rows.map((row) => ({ id: row.id, <field>: row.<field> }))` for a list, `{ <field>: todo.<field> }`
 * for an object. The compiler cannot see what the function reads, so the fields are `<field>`.
 */
export function plainValuesExample(mod: ModuleAnalysis, call: Ast.CallExpression): string {
  const handed = call.arguments.find((arg) => carriedAt(mod, arg).length > 0);
  const text = handed && handed.kind === mod.kind.Identifier ? textOf(mod, handed) : 'data';
  const typename = handed ? carriedAt(mod, handed)[0] : undefined;
  const keyed = !!typename && !!mod.schema.field(typename, 'id');
  if (handed && mod.facts.isList(withoutNullish(mod, typeAt(mod, handed)))) {
    const one = typename ? typename.charAt(0).toLowerCase() + typename.slice(1) : 'item';
    const item = text.length > 1 && text.endsWith('s') ? text.slice(0, -1) : one === text ? 'item' : one;
    return `${text}.map((${item}) => ({ ${keyed ? `id: ${item}.id, ` : ''}<field>: ${item}.<field> }))`;
  }
  return `{ ${keyed ? `id: ${text}.id, ` : ''}<field>: ${text}.<field> }`;
}

/**
 * Why a binding that is already a parameter, or a loop's, is not followed, where saying "read it from startQuery() or
 * a parameter" would change nothing: a parameter of a function called where it is written (`((row: Todo) => ...)(todo)`),
 * of a function handed to `.call()` or `.apply()` (`Array.prototype.map.call(todos, (t: Todo) => ...)`), a `for await`
 * binding. Each with the rewrite the compiler follows. (`UNFOLLOWED_SOURCE` matches them.)
 */
/**
 * Why a value made by a function of the project that makes a context inside it (`const [RowProvider, useRow] =
 * createSafeContext<Todo>()`, `RowContext.use` of `const RowContext = createSafeContext<Todo>()`) is not followed: a
 * context's data is followed from a `createContext()` at the top level of a module, read with `useContext()` of it.
 * Undefined for any other value.
 */
export function contextFactoryWhy(mod: ModuleAnalysis, expression: Ast.Node): string | undefined {
  const k = mod.kind;
  let value = skipOuter(mod, expression);
  for (let depth = 0; depth < 3; depth++) {
    if (value.kind === k.PropertyAccessExpression) value = skipOuter(mod, (value as Ast.PropertyAccessExpression).expression);
    if (value.kind !== k.Identifier) return undefined;
    let declaration = declarationOf(mod, value);
    while (declaration?.kind === k.BindingElement) declaration = declaration.parent?.parent;
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile() !== mod.sourceFile ||
      !(declaration as Ast.VariableDeclaration).initializer) return undefined;
    const initializer = skipOuter(mod, (declaration as Ast.VariableDeclaration).initializer!);
    if (initializer.kind !== k.CallExpression) {
      value = initializer;
      continue;
    }
    const call = initializer as Ast.CallExpression;
    const fn = calleeFunction(mod, call);
    if (!fn?.body || fn.getSourceFile().fileName !== mod.file) return undefined;
    let makes: Ast.CallExpression | undefined;
    const look = (inner: Ast.Node): void => {
      if (makes) return;
      if (inner.kind === k.CallExpression && /(^|\.)createContext$/.test(textOf(mod, skipOuter(mod, (inner as Ast.CallExpression).expression)))) makes = inner as Ast.CallExpression;
      else inner.forEachChild(look);
    };
    look(fn.body);
    if (!makes) return undefined;
    const maker = textOf(mod, skipOuter(mod, call.expression));
    // The type the factory is given (`<Todo>`), else the one the context is made with inside (`createContext<Todo | null>`)
    // when it names no type parameter of the factory (`V`).
    const inside = (makes as Ast.CallExpression).typeArguments?.[0];
    const typed = call.typeArguments?.length === 1 ? `${textOf(mod, call.typeArguments[0]!)} | null` : inside && !(fn as Ast.SignatureDeclaration).typeParameters?.some((parameter) => new RegExp(`\\b${parameter.name.text}\\b`).test(textOf(mod, inside))) ? textOf(mod, inside) : '<type> | null';
    const named = textOf(mod, expression).replace(/^use/, '').replace(/[^\w].*$/, '').replace(/(Provider|Context|Ctx)$/, '') || 'Data';
    const context = `${named.charAt(0).toUpperCase()}${named.slice(1)}Context`;
    return `"${textOf(mod, expression)}" is made by "${maker}" (\`${shortText(mod, call)}\`), which makes a context inside a function, and the compiler ` +
      'follows the data a context is given only where createContext() is called at the top level of a module and read with useContext() of it. ' +
      `Make the context there, \`const ${context} = createContext<${typed}>(null)\`, provide it with <${context}.Provider value={...}>, ` +
      `and read it with useContext(${context})`;
  }
  return undefined;
}

/**
 * Why a read from a parameter of a function written where a call of it is not followed is lost, by where it is written:
 * in a pair of a list (`[['Text', (t: Todo) => t.text]]`, called as `cell(t)` of `([, cell])`), as the default of a
 * parameter (`children = (t) => ...`), or in a list written as a prop (`cols={[(t) => t.name]}`). Each with the form the
 * compiler follows: items as objects, a function called by its name, a list in a const.
 */
export function callbackPlaceWhy(mod: ModuleAnalysis, node: Ast.Node): string | undefined {
  const k = mod.kind;
  let root = skipOuter(mod, node);
  while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression) root = skipOuter(mod, (root as Ast.PropertyAccessExpression).expression);
  const parameter = (root.kind === k.Identifier ? declarationOf(mod, root) : undefined) as Ast.ParameterDeclaration | undefined;
  if (parameter?.kind !== k.Parameter || parameter.name.kind !== k.Identifier || parameter.getSourceFile() !== mod.sourceFile) return undefined;
  const fn = parameter.parent;
  if (!fn || !isFunctionLiteral(mod, fn)) return undefined;
  const name = textOf(mod, parameter.name);
  let place: Ast.Node = fn;
  while (place.parent && isWrapper(mod, place.parent)) place = place.parent;
  const parent = place.parent;
  if (!parent) return undefined;
  // The default of a parameter, or of a member destructured from one (`{ children = (t) => ... }`).
  const defaulted = parent.kind === k.BindingElement || parent.kind === k.Parameter ? parent as Ast.BindingElement : undefined;
  if (defaulted?.initializer && same(defaulted.initializer, place) && defaulted.name?.kind === k.Identifier) {
    const holder = textOf(mod, defaulted.name!);
    const typed = parameter.type ? textOf(mod, parameter) : `${name}: ${mod.checker.typeToString(withoutNullish(mod, typeAt(mod, parameter.name)))}`;
    // (Where the code calls it, `children(r)`: the call written with the default beside it.)
    let called: Ast.CallExpression | undefined;
    let owner: Ast.Node | undefined = defaulted.parent;
    while (owner && !isFnNode(mod, owner)) owner = owner.parent;
    const look = (inner: Ast.Node): void => {
      if (called) return;
      if (inner.kind === k.CallExpression && skipOuter(mod, (inner as Ast.CallExpression).expression).kind === k.Identifier &&
        same(declarationOf(mod, skipOuter(mod, (inner as Ast.CallExpression).expression)), defaulted)) called = inner as Ast.CallExpression;
      else inner.forEachChild(look);
    };
    if (owner && (owner as FnNode).body) look((owner as FnNode).body!);
    const args = called ? called.arguments.map((argument) => shortText(mod, argument)).join(', ') : name;
    return `"${name}" is a parameter of the default of "${holder}", and a call of "${holder}" is followed to the functions passed for it, ` +
      `not to its default. Declare the default as a function of this module and call it by its name where "${holder}" is not given: ` +
      `\`function ${holder}Default(${typed}) { ... }\`, \`${holder} ? ${holder}(${args}) : ${holder}Default(${args})\``;
  }
  if (parent.kind !== k.ArrayLiteralExpression) return undefined;
  let list: Ast.Node = parent;
  while (list.parent && isWrapper(mod, list.parent)) list = list.parent;
  // A pair (or a longer tuple) in a list: the function taken by its place.
  if (list.parent?.kind === k.ArrayLiteralExpression) {
    const elements = (parent as Ast.ArrayLiteralExpression).elements;
    let other = 0;
    const object = elements.map((element) => same(element, place) || same(skipOuter(mod, element), fn) ? `cell: ${shortText(mod, element)}`
      : `${other++ ? `value${other}` : 'name'}: ${shortText(mod, element)}`).join(', ');
    let outer: Ast.Node = list.parent;
    while (outer.parent && isWrapper(mod, outer.parent)) outer = outer.parent;
    const held = outer.parent?.kind === k.VariableDeclaration && (outer.parent as Ast.VariableDeclaration).name.kind === k.Identifier
      ? textOf(mod, (outer.parent as Ast.VariableDeclaration).name) : undefined;
    return `"${name}" is a parameter of a function in a pair of ${held ? `"${held}"` : 'a list'} (\`${shortText(mod, parent)}\`), and a call of a ` +
      'function a list holds is followed where each item is an object that names it, not where it is taken by its place in a pair. ' +
      `Write each item as an object, [{ ${object} }, ...], and call it by that name (\`item.cell(${name})\`)`;
  }
  // A list written as a prop (`<Table cols={[(t) => t.name]} />`).
  const expression = list.parent?.kind === k.JsxExpression ? list.parent : undefined;
  const attribute = expression?.parent?.kind === k.JsxAttribute ? expression.parent as Ast.JsxAttribute : undefined;
  if (!attribute) return undefined;
  const prop = textOf(mod, attribute.name);
  const element = attribute.parent?.parent as Ast.JsxOpeningLikeElement | undefined;
  const tag = element ? textOf(mod, element.tagName) : 'the component';
  const typed = typeAt(mod, parameter.name);
  const typeText = mod.checker.typeToString(withoutNullish(mod, typed));
  const items = (parent as Ast.ArrayLiteralExpression).elements.map((each) => {
    const item = skipOuter(mod, each);
    return isFunctionLiteral(mod, item) && (item as Ast.ArrowFunction).parameters.length === 1 && !(item as Ast.ArrowFunction).parameters[0]!.type
      ? `(${textOf(mod, (item as Ast.ArrowFunction).parameters[0]!.name)}: ${typeText}) => ${shortText(mod, (item as Ast.ArrowFunction).body)}` : shortText(mod, each);
  });
  return `"${name}" is a parameter of a function in the list written as <${tag} ${prop}>, and a call of an item of "${prop}" is followed to the ` +
    `functions of a list declared in a const of this module, not of one written where it is handed. Declare the list there and hand ` +
    `that: \`const ${prop} = [${items.join(', ')}]\`, <${tag} ${prop}={${prop}} />`;
}

/**
 * Why what a call of code out of sight gives back is lost where a path into the data is written in the call
 * (`get(todo, 'author').name`): the library reads the data at the path, and the compiler does not follow what it gives
 * back from there. The whole path, with what the code reads after the call, goes in the call (`get(todo, 'author.name')`).
 */
export function libraryPathWhy(mod: ModuleAnalysis, node: Ast.Node): string | undefined {
  const k = mod.kind;
  const call = skipOuter(mod, node);
  if (call.kind !== k.CallExpression || !isExternalCall(mod, call as Ast.CallExpression)) return undefined;
  const args = (call as Ast.CallExpression).arguments;
  // (The data itself, whose path starts with a field, or an object or list that holds it, `{ row: todo }`.)
  const data = args.find((argument) => carriedAt(mod, argument).length > 0) ??
    args.find((argument) => heldTypenames(mod, withoutNullish(mod, typeAt(mod, argument))).length > 0);
  const path = args.find((argument) => argument.kind === k.StringLiteral || argument.kind === k.NoSubstitutionTemplateLiteral);
  if (!data || !path) return undefined;
  const typenames = carriedAt(mod, data);
  const first = (path as Ast.StringLiteral).text.split('.')[0]!;
  if (typenames.length && !typenames.some((typename) => !!mod.schema.field(typename, first))) return undefined;
  // What the code reads of the result, by name (`.name` of `get(todo, 'author').name`).
  const read: string[] = [];
  let at: Ast.Node = node;
  while (at.parent?.kind === k.PropertyAccessExpression && same((at.parent as Ast.PropertyAccessExpression).expression, at)) {
    read.push((at.parent as Ast.PropertyAccessExpression).name.text);
    at = at.parent;
  }
  const callee = shortText(mod, (call as Ast.CallExpression).expression);
  const whole = `${(path as Ast.StringLiteral).text}${read.length ? `.${read.join('.')}` : '.<field>'}`;
  const fix = `${callee}(${args.map((argument) => same(argument, path) ? `'${whole}'` : shortText(mod, argument)).join(', ')})`;
  return `it is what "${callee}" gives back of "${shortText(mod, data)}" at '${(path as Ast.StringLiteral).text}', and the compiler does not ` +
    `follow what a library gives back from a path, to where it is read. Name the whole path the code reads where "${callee}" is called: ${fix}` +
    (read.length ? '' : ', with each field it reads in place of <field>');
}

export function unfollowedSourceWhy(mod: ModuleAnalysis, node: Ast.Node): string | undefined {
  const k = mod.kind;
  const root = rootOf(mod, node);
  if (root.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, root);
  if (!declaration || declaration.getSourceFile().fileName !== mod.file) return undefined;
  const name = textOf(mod, root);
  if (declaration.kind === k.VariableDeclaration && declaration.parent?.parent?.kind === k.ForOfStatement &&
    (declaration.parent.parent as Ast.ForOfStatement).awaitModifier) {
    const over = skipOuter(mod, (declaration.parent.parent as Ast.ForOfStatement).expression);
    const data = over.kind === k.CallExpression ? (over as Ast.CallExpression).arguments.find((argument) => carriedAt(mod, argument).length) : undefined;
    return `"${name}" is what "for await" gets of "${shortText(mod, over)}", and the compiler does not follow what an async iterator yields ` +
      `to where it is read (it follows for…of over a list). Loop over the list of data itself${data ? ` (\`for (const ${name} of ${textOf(mod, data)})\`)` : ''}, ` +
      'or read the fields where the data is';
  }
  if (declaration.kind !== k.Parameter || !declaration.parent || !isFunctionLiteral(mod, declaration.parent)) return undefined;
  let fn: Ast.Node = declaration.parent;
  while (fn.parent && isWrapper(mod, fn.parent)) fn = fn.parent;
  const call = fn.parent;
  if (call?.kind !== k.CallExpression) return undefined;
  if (same((call as Ast.CallExpression).expression, fn)) {
    return `"${name}" is a parameter of a function called where it is written, and only a function the compiler can name gets a ` +
      `fragment. Declare it as a named function of this project and call that by its name (\`function format(...) { ... }\`, ` +
      `\`format(${(call as Ast.CallExpression).arguments.map((argument) => textOf(mod, argument)).join(', ')})\`)`;
  }
  const callee = skipOuter(mod, (call as Ast.CallExpression).expression);
  const member = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : undefined;
  if ((member === 'call' || member === 'apply') && (call as Ast.CallExpression).arguments.some((argument) => same(argument, fn))) {
    const method = skipOuter(mod, (callee as Ast.PropertyAccessExpression).expression);
    const methodName = method.kind === k.PropertyAccessExpression ? (method as Ast.PropertyAccessExpression).name.text : undefined;
    const self = (call as Ast.CallExpression).arguments[0];
    const instead = methodName && self && !same(self, fn) ? ` (\`${textOf(mod, self)}.${methodName}(...)\`)` : '';
    return `"${name}" is a parameter of a function handed to "${textOf(mod, callee)}", and the compiler does not follow what a method ` +
      `run through .${member}() hands it. Call the method on the data itself${instead}`;
  }
  return undefined;
}

/**
 * For a read below a parameter typed by a union of props objects (`props.todo.text`, `todo.text` of `{ todo }`), why the
 * prop it reads gets no fragment (see `unionPropWhy`).
 */
function unionMemberWhy(mod: ModuleAnalysis, read: Ast.Node, root: Ast.Node): string | undefined {
  const k = mod.kind;
  const declaration = declarationOf(mod, root);
  let parameter: Ast.Node | undefined;
  let prop: string | undefined;
  if (declaration?.kind === k.Parameter) {
    parameter = declaration;
    let first = read;
    while (first.kind === k.PropertyAccessExpression || first.kind === k.ElementAccessExpression || first.kind === k.NonNullExpression) {
      const inner = skipOuter(mod, (first as Ast.PropertyAccessExpression).expression);
      if (same(inner, root)) break;
      first = inner;
    }
    prop = first.kind === k.PropertyAccessExpression ? (first as Ast.PropertyAccessExpression).name.text : undefined;
  } else if (declaration?.kind === k.BindingElement && declaration.parent?.parent?.kind === k.Parameter && !(declaration as Ast.BindingElement).dotDotDotToken) {
    const element = declaration as Ast.BindingElement;
    parameter = declaration.parent.parent;
    prop = nameOfProperty(mod, element.propertyName ?? element.name);
  }
  return parameter && prop !== undefined ? unionPropWhy(mod, typeAt(mod, parameter), prop) : undefined;
}

/**
 * Why a read below a parameter of a function of the project is lost where the parameter holds the data inside a type of
 * the project's own (`todo.author` of `{ todo }: { todo: { text: string; author: User | null } }`, of `{ data: { todo:
 * Pick<Todo, 'author'> } }`): a fragment is made for a parameter typed by a schema type or some of its fields, or a prop
 * of a props object typed so (see `projectedSlots`), not for what a type of the project's holds deeper. Not "receive the
 * data as a parameter": it is one.
 */
export function parameterMemberWhy(mod: ModuleAnalysis, node: Ast.Node): string | undefined {
  const k = mod.kind;
  const read = skipOuter(mod, node);
  let root = read;
  while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression || root.kind === k.NonNullExpression) {
    root = skipOuter(mod, (root as Ast.PropertyAccessExpression).expression);
  }
  if (root.kind !== k.Identifier || same(root, read) || !mod.facts.carried(typeAt(mod, read)).length || mod.facts.carried(typeAt(mod, root)).length) return undefined;
  // (A parameter is this module's: a declaration of another file is no parameter of a function read here.)
  const parameterOf = (name: Ast.Node): FnNode | undefined => {
    let declaration = declarationOf(mod, name);
    if (!declaration || declaration.getSourceFile().fileName !== mod.file) return undefined;
    while (declaration?.kind === k.BindingElement) declaration = declaration.parent?.parent;
    return declaration?.kind === k.Parameter && declaration.parent && isFnNode(mod, declaration.parent) ? declaration.parent as FnNode : undefined;
  };
  let fn = parameterOf(root);
  if (!fn) return undefined;
  // An item of a list the parameter holds, read in a function handed to a method of the list (`todo.map((item) =>
  // item.author)` of `{ todo }: { todo: readonly { author: User | null }[] }`): the list's parameter is the one to type.
  if (!functionName(mod, fn) && isFunctionLiteral(mod, fn)) {
    let argument: Ast.Node = fn;
    while (argument.parent && isWrapper(mod, argument.parent)) argument = argument.parent;
    const call = argument.parent;
    const callee = call?.kind === k.CallExpression && (call as Ast.CallExpression).arguments.some((each) => same(each, argument))
      ? skipOuter(mod, (call as Ast.CallExpression).expression) : undefined;
    const list = callee?.kind === k.PropertyAccessExpression ? skipOuter(mod, (callee as Ast.PropertyAccessExpression).expression) : undefined;
    const outer = list?.kind === k.Identifier && mod.facts.isList(withoutNullish(mod, typeAt(mod, list))) &&
      !mod.facts.carried(typeAt(mod, list)).length ? parameterOf(list) : undefined;
    if (outer) [root, fn] = [list!, outer];
  }
  const name = functionName(mod, fn);
  if (!name || !fn.body) return undefined;
  const holder = textOf(mod, root);
  // An event (`(e: Event) => (e as CustomEvent<Todo>).detail`): what is put in its detail where it is dispatched is not
  // followed to here, however "e" is typed.
  const event = typeAt(mod, root).getSymbol?.();
  if (event && /Event$/.test(event.name) && /\bdetail\b/.test(textOf(mod, read)) &&
    (event.declarations ?? []).some((each) => /[\\/]lib\.[\w.]+\.d\.ts$/.test(each.path)) && (event.declarations ?? []).every((each) => isExternalPath(each.path))) {
    return `"${holder}" is an event, and the compiler does not follow what is put in its detail where it is dispatched to where it is ` +
      'read here. Put a plain object of the fields it reads in detail where the event is made (`new CustomEvent(type, { detail: { ... } })`), ' +
      'or call a function of this project with the data where it is dispatched';
  }
  // A member of a union of props objects (`{ todo: Todo; kind: 'a' } | { todo: object; kind: 'b' }`): which member, by the
  // parameter's declared type (where it is read, it may be narrowed to one member).
  const member = unionMemberWhy(mod, read, root);
  if (member) return `"${holder}" is a parameter of "${name}", and ${member}`;
  return `"${holder}" is a parameter of "${name}", but it holds the data inside a type of the project's own, and only a parameter ` +
    `typed by a schema type or by some of its fields (Pick<>, Omit<>), or a prop typed so, gets a fragment. Type "${holder}" by the ` +
    'schema type, or by the fields it reads';
}

/**
 * Why data read from a parameter of a function put in a list or a Map after it is made (`renders.push((todo) => ...)`,
 * `byKind.set('done', (todo) => ...)`) is lost: a call of what the list or Map holds is followed to what is written
 * where it is declared, and not when something changes it (TACTIQL1055 there names the change). Written there, it is.
 */
export function keptFunctionWhy(mod: ModuleAnalysis, node: Ast.Node): string | undefined {
  const k = mod.kind;
  // (The read's origin is the list it is put in, whose items it is taken for: the parameter is the name the read starts at.)
  let root = skipOuter(mod, node);
  while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression || root.kind === k.CallExpression) {
    root = skipOuter(mod, (root as Ast.PropertyAccessExpression).expression);
  }
  const parameter = (root.kind === k.Identifier ? declarationOf(mod, root) : undefined) as Ast.ParameterDeclaration | undefined;
  if (parameter?.kind !== k.Parameter || parameter.name.kind !== k.Identifier) return undefined;
  const fn = parameter.parent;
  if (!fn || !isFunctionLiteral(mod, fn)) return undefined;
  let argument: Ast.Node = fn;
  while (argument.parent && isWrapper(mod, argument.parent)) argument = argument.parent;
  const call = argument.parent as Ast.CallExpression | undefined;
  if (call?.kind !== k.CallExpression || !call.arguments.some((each) => same(each, argument))) return undefined;
  const member = calleeMember(mod, call.expression);
  const map = member?.name === 'set' && call.arguments.length === 2 && same(call.arguments[1], argument);
  if (!member?.receiver || !(map || ((member.name === 'push' || member.name === 'unshift') && !call.arguments.some((each) => each.kind === k.SpreadElement)))) return undefined;
  const holder = textOf(mod, member.receiver);
  const written = map ? `new Map([[${textOf(mod, call.arguments[0]!)}, ${textOf(mod, fn)}], ...])` : `[${textOf(mod, fn)}, ...]`;
  return `"${textOf(mod, parameter.name)}" is a parameter of a function put in "${holder}" at ${mod.host.position(call)} (\`${shortText(mod, call)}\`), ` +
    `and a call of what "${holder}" holds is followed to the functions written where it is declared, not to ones put in it after. ` +
    `Write it there with the others: ${holder} = ${written}`;
}

/**
 * Why data read from a parameter of a function kept in state (`useState(() => (t: Todo) => t.text)`, called `fmt(todo)`) is
 * lost: a call of what a state holds is not followed to the function. A const or a ref holding it is.
 */
export function stateFunctionWhy(mod: ModuleAnalysis, node: Ast.Node): string | undefined {
  const k = mod.kind;
  let root = skipOuter(mod, node);
  while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression || root.kind === k.CallExpression) {
    root = skipOuter(mod, (root as Ast.PropertyAccessExpression).expression);
  }
  const parameter = (root.kind === k.Identifier ? declarationOf(mod, root) : undefined) as Ast.ParameterDeclaration | undefined;
  if (parameter?.kind !== k.Parameter || parameter.name.kind !== k.Identifier) return undefined;
  const fn = parameter.parent;
  if (!fn || !isFunctionLiteral(mod, fn)) return undefined;
  // The function itself, or what a function given to useState returns (its initializer: `() => (t) => ...`).
  let given: Ast.Node = fn;
  while (given.parent && isWrapper(mod, given.parent)) given = given.parent;
  if (given.parent && isFunctionLiteral(mod, given.parent) && same((given.parent as Ast.ArrowFunction).body, given)) {
    given = given.parent;
    while (given.parent && isWrapper(mod, given.parent)) given = given.parent;
  }
  const call = given.parent as Ast.CallExpression | undefined;
  if (call?.kind !== k.CallExpression || !same(call.arguments[0], given) || hookName(mod, call.expression) !== 'useState') return undefined;
  let held: Ast.Node = call;
  while (held.parent && isWrapper(mod, held.parent)) held = held.parent;
  const pattern = held.parent?.kind === k.VariableDeclaration ? (held.parent as Ast.VariableDeclaration).name : undefined;
  const first = pattern?.kind === k.ArrayBindingPattern ? (pattern as Ast.ArrayBindingPattern).elements[0] : undefined;
  const bound = first?.kind === k.BindingElement ? (first as Ast.BindingElement).name : undefined;
  const name = bound?.kind === k.Identifier ? textOf(mod, bound) : 'fn';
  return `"${textOf(mod, parameter.name)}" is a parameter of a function kept in state at ${mod.host.position(call)} (\`${shortText(mod, call)}\`), ` +
    `and a call of what a state holds, ${name}(...), is not followed to the function. Keep it in a const, \`const ${name} = ${shortText(mod, fn)}\`, ` +
    `or a ref, \`const ${name} = useRef(${shortText(mod, fn)})\` called as ${name}.current(...), and the compiler follows each call of it`;
}

/** The `?:` a `const` holds whose branch is the function `node`'s data is a parameter of (see `chosenFunctionWhy`). */
function chosenFunctionOf(mod: ModuleAnalysis, node: Ast.Node): { parameter: Ast.ParameterDeclaration; conditional: Ast.ConditionalExpression; declaration: Ast.VariableDeclaration } | undefined {
  const k = mod.kind;
  const parameter = originNodeOf(mod, node) as Ast.ParameterDeclaration;
  if (parameter.kind !== k.Parameter || parameter.name.kind !== k.Identifier) return undefined;
  const fn = parameter.parent;
  if (!fn || !isFunctionLiteral(mod, fn)) return undefined;
  let branch: Ast.Node = fn;
  while (branch.parent && isWrapper(mod, branch.parent)) branch = branch.parent;
  const conditional = branch.parent as Ast.ConditionalExpression | undefined;
  if (conditional?.kind !== k.ConditionalExpression || same(conditional.condition, branch)) return undefined;
  let held: Ast.Node = conditional;
  while (held.parent && isWrapper(mod, held.parent)) held = held.parent;
  const declaration = held.parent as Ast.VariableDeclaration | undefined;
  if (declaration?.kind !== k.VariableDeclaration || !same(declaration.initializer, held) || declaration.name.kind !== k.Identifier) return undefined;
  return { parameter, conditional, declaration };
}

/**
 * Why data read from a parameter of a function a `const` holds as one branch of `?:`
 * (`const run = flag ? a.remove : (t) => rename(t)`) is lost: a call of the `const` is
 * not followed into the functions it chooses between. Named, each is called where it is
 * chosen.
 */
export function chosenFunctionWhy(mod: ModuleAnalysis, node: Ast.Node): string | undefined {
  const k = mod.kind;
  const found = chosenFunctionOf(mod, node);
  if (!found) return undefined;
  const { parameter, conditional, declaration } = found;
  const holder = (declaration.name as Ast.Identifier).text;
  const calls = usesOf(mod, declaration.name as Ast.Identifier).filter((use) =>
    use.parent?.kind === k.CallExpression && same((use.parent as Ast.CallExpression).expression, use));
  if (calls.length !== 1) return undefined;
  const args = (calls[0]!.parent as Ast.CallExpression).arguments.map((argument) => textOf(mod, argument)).join(', ');
  const named: string[] = [];
  const callOf = (option: Ast.Node, suffix: string): string => {
    const inner = skipOuter(mod, option);
    if (!isFunctionLiteral(mod, inner)) return `${textOf(mod, option)}(${args})`;
    const name = `${holder}${suffix}`;
    named.push(`const ${name} = ${textOf(mod, inner)};`);
    return `${name}(${args})`;
  };
  const chosen = `${textOf(mod, conditional.condition)} ? ${callOf(conditional.whenTrue, 'A')} : ${callOf(conditional.whenFalse, 'B')}`;
  return `"${textOf(mod, (parameter as Ast.ParameterDeclaration).name)}" is a parameter of one of the two functions "${holder}" chooses between with ` +
    `"${textOf(mod, conditional.condition)} ? ... : ...", and a call of "${holder}" is not followed into a function chosen that way. Give each function a name and call the one chosen where it is chosen: ` +
    `${named.join(' ')} then ${chosen} in place of ${holder}(${args})`;
}

/**
 * Why data read from a rest parameter (`(...list: Todo[]) => list.map((t) => t.text)`) is
 * lost: the items are not followed back to the arguments a call passes. Taken as one
 * parameter, the list a call passes is.
 */
export function restParameterWhy(mod: ModuleAnalysis, node: Ast.Node): string | undefined {
  const k = mod.kind;
  const parameter = originNodeOf(mod, node) as Ast.ParameterDeclaration;
  if (parameter.kind !== k.Parameter || !parameter.dotDotDotToken || parameter.name.kind !== k.Identifier) return undefined;
  const fn = parameter.parent;
  if (!fn || !isFnNode(mod, fn) || isExternalPath(fn.getSourceFile().fileName)) return undefined;
  const name = textOf(mod, parameter.name);
  // A list the query gives is readonly: the parameter takes one (`readonly Todo[]`), as a list of any kind passes there.
  const one = textOf(mod, parameter).replace(/^\.\.\.\s*/, '').replace(/:\s*(?!readonly\b)([^=]*\[\])$/, ': readonly $1');
  const index = (fn as FnNode).parameters.indexOf(parameter);
  // Where it is called, written with the list: `remove(...todos)` → `remove(todos)`, `f(a, b)` → `f([a, b])`.
  let call: Ast.CallExpression | undefined;
  const visit = (child: Ast.Node): void => {
    if (call) return;
    if (child.kind === k.CallExpression) {
      const candidate = child as Ast.CallExpression;
      const callee = skipOuter(mod, candidate.expression);
      const declared = callee.kind === k.Identifier ? declarationOf(mod, callee) : undefined;
      const held = declared?.kind === k.VariableDeclaration && (declared as Ast.VariableDeclaration).initializer &&
        same(skipOuter(mod, (declared as Ast.VariableDeclaration).initializer!), fn);
      if ((same(declared, fn) || held || actionsOf(mod, callee)?.some((run) => same(run, fn))) && candidate.arguments.length > index) call = candidate;
    }
    child.forEachChild(visit);
  };
  mod.sourceFile.forEachChild(visit);
  let where = `f(list) in place of f(...list), f([a, b]) in place of f(a, b)`;
  if (call) {
    const items = call.arguments.slice(index);
    const spread = items.length === 1 && items[0]!.kind === k.SpreadElement;
    const list = spread ? textOf(mod, (items[0] as Ast.SpreadElement).expression)
      : `[${items.map((item) => textOf(mod, item)).join(', ')}]`;
    const head = call.arguments.slice(0, index).map((argument) => textOf(mod, argument));
    where = `${textOf(mod, call.expression)}(${[...head, list].join(', ')}) in place of ${textOf(mod, call)}`;
  }
  return `"${name}" is a rest parameter, whose items the compiler does not follow back to the arguments a call passes. ` +
    `Take the list as one parameter, (${one}) in place of (${textOf(mod, parameter)}), and pass a list where it is called: ${where}`;
}

