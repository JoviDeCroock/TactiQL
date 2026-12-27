/**
 * Memo comparators, and parameters typed by what they read (`Pick<Todo, 'text'>`) rather than by the schema type.
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { tactiqlPackageOf } from '../../shared/own-packages.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { projectedFrom } from '../contexts/context-shapes.ts';
import { calleeText, recordSlots } from './record-slots.ts';
import { declarationOf, signatureOf } from '../checker-access.ts';
import { isFnNode, isWrapper, skipOuter } from '../syntax-helpers.ts';
import { functionName } from '../module-syntax.ts';
import { shortText } from '../provenance.ts';
import { propsUseHeld } from './parameter-types.ts';

/**
 * Members of a props object typed with some of a schema type's fields (`{ todo: Pick<Todo, 'text' | 'author'> }`, `Omit<>`,
 * `Partial<Pick<>>`, an interface that extends one) that hold a whole schema object (`author: User`, a list of them): one
 * slot each at the member's path, so what the function reads of it is followed, as for a parameter typed so itself. Its
 * other fields stay what the type states, selected where the data is passed.
 */
export function projectedSlots(mod: ModuleAnalysis, type: Sync.Type): readonly { path: readonly string[]; carried: readonly string[] }[] {
  // Asked again at every place a value of the type is handed to: the props of an element are 280 to look through.
  return mod.facts.projected.get(type.id, () => projectedSlotsUncached(mod, type));
}

function projectedSlotsUncached(mod: ModuleAnalysis, type: Sync.Type): { path: readonly string[]; carried: readonly string[] }[] {
  const { SymbolFlags, TypeFlags } = mod.host.backend.sync;
  const base = type.flags === TypeFlags.Object ? type : mod.facts.nonNullable(type);
  if (!(base.flags & (TypeFlags.Object | TypeFlags.Intersection)) || mod.facts.isList(base)) return [];
  const all = mod.facts.mayHold(mod.checker.getPropertiesOfType(base));
  // A method is a function, none of whose properties is a schema type's field (a Map's, a Promise's: most of a library's).
  const properties = all.filter((property) => !(property.flags & SymbolFlags.Method));
  if (!properties.length) return [];
  const types = mod.facts.typesOfSymbols(properties);
  // What each member is without null and undefined, then the properties of those that are objects: a round trip each for
  // all the members, not one per member (most are a library's or a string: the props of an element, a Map's methods).
  const members = mod.facts.nonNullableEach(types);
  const objects = members.flatMap((member, index) => (member.flags & (TypeFlags.Object | TypeFlags.Intersection) ? [index] : []));
  if (!objects.length) return [];
  const fields = mod.facts.propertiesOfTypes(objects.map((index) => members[index]!));
  const slots: { path: readonly string[]; carried: readonly string[] }[] = [];
  objects.forEach((index, at) => {
    const member = members[index]!;
    // Asked only of a member that is some of a schema type's fields: whether it is the whole type (a slot of its own,
    // see `recordSlots`) or a list (whose members are its methods, none a field).
    if (!projectedFrom(mod, fields[at]!) || mod.facts.carried(member).length || mod.facts.isList(member) || fixtureShape(mod, member)) return;
    for (const inner of recordSlots(mod, member)) slots.push({ path: [properties[index]!.name, inner.name], carried: inner.carried });
  });
  return slots;
}

/**
 * A mapped type of TactiQL's own packages over a schema type (`Answered<Query>` of a mock client's fixture, `Fixture<T>`):
 * what a test writes for the mock to answer, never data a query fetched. (Every mapped type the runtime declares over the
 * app's types is one of these; the app's data is typed by the generated module, `Pick<>`, `Omit<>`, or its own types.)
 */
function fixtureShape(mod: ModuleAnalysis, member: Sync.Type): boolean {
  const { ObjectFlags, TypeFlags } = mod.host.backend.sync;
  // (With more beside it, `ExactFixture<>`'s check of the keys written: a fixture still.)
  if (member.flags & TypeFlags.Intersection) return (member as Sync.UnionOrIntersectionType).getTypes().some((part) => fixtureShape(mod, part));
  if (!(member.flags & TypeFlags.Object) || !((member as Sync.ObjectType).objectFlags & ObjectFlags.Mapped)) return false;
  const declarations = member.getSymbol()?.declarations ?? [];
  return declarations.length > 0 && declarations.every((declaration) => !!tactiqlPackageOf(declaration.path));
}

/** A package's memo, also called through another name (`const compareWith = memo`). */
export function memoComparator(mod: ModuleAnalysis, call: Ast.CallExpression): Ast.Node | undefined {
  const compare = call.arguments[1];
  return compare && isMemoSignature(mod, signatureOf(mod, call)) ? compare : undefined;
}

export function isMemoSignature(mod: ModuleAnalysis, signature: Sync.Signature): boolean {
  const declaration = signature.declaration;
  if (declaration?.kind !== mod.kind.FunctionDeclaration || !isExternalPath(declaration.path)) return false;
  const fn = declaration.resolve() as Ast.FunctionDeclaration | undefined;
  return fn?.name?.text === 'memo';
}

export function comparatorMessage(mod: ModuleAnalysis, row: Ast.Node, name?: string): string {
  const component = skipOuter(mod, row);
  const shown = (isFnNode(mod, component) && functionName(mod, component)) || shortText(mod, component);
  return `${name ? `"${name}"` : 'it'} is memo's comparator, which React calls with the props of "${shown}", and the compiler does not add what a ` +
    `comparator reads to the query. Compare the data by identity (before.todo === after.todo), or hand what it compares as a prop of its ` +
    `own where the data is passed (authorId={todo.author?.id}) and compare that`;
}

const secondArgumentsOf = new WeakMap<Ast.SourceFile, ReadonlyMap<string, readonly Ast.Identifier[]>>();

/** The names a file hands to a call as its second argument (`memo(Row, sameAuthor)`), in order: one walk for all its functions. */
function secondArguments(mod: ModuleAnalysis, file: Ast.SourceFile): ReadonlyMap<string, readonly Ast.Identifier[]> {
  const known = secondArgumentsOf.get(file);
  if (known) return known;
  const k = mod.kind;
  const found = new Map<string, Ast.Identifier[]>();
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.CallExpression) {
      const argument = (node as Ast.CallExpression).arguments[1];
      const name = argument && unwrapped(mod, argument);
      if (name?.kind === k.Identifier) {
        const text = (name as Ast.Identifier).text;
        const names = found.get(text);
        if (names) names.push(name as Ast.Identifier);
        else found.set(text, [name as Ast.Identifier]);
      }
    }
    node.forEachChild(visit);
  };
  file.forEachChild(visit);
  // (Of a call in a call's first argument, the inner one's comes first in the text.)
  for (const names of found.values()) names.sort((a, b) => a.pos - b.pos);
  secondArgumentsOf.set(file, found);
  return found;
}

/**
 * Why a function's parameters hold data the compiler cannot trace when it is memo's comparator (`memo(Row, (before, after)
 * => ...)`, or a function of this module handed there by name): React calls it with the component's props, and what it
 * reads of them is not added to the query. Reading schema data there is TACTIQL1001; comparing the data by identity or
 * comparing other props reads none. (Following its reads into the component's fragment, as the component's own, is
 * not done.)
 */
export function comparatorWhy(mod: ModuleAnalysis, fn: FnNode): string | undefined {
  const key = keyOf(fn);
  if (mod.comparators.has(key)) return mod.comparators.get(key);
  const k = mod.kind;
  const memoCall = (call: Ast.Node | undefined, argument: Ast.Node): Ast.CallExpression | undefined => {
    if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).arguments[1], argument)) return undefined;
    return memoComparator(mod, call as Ast.CallExpression) ? call as Ast.CallExpression : undefined;
  };
  let argument: Ast.Node = fn;
  while (argument.parent && isWrapper(mod, argument.parent)) argument = argument.parent;
  let call = memoCall(argument.parent, argument);
  let name = call ? undefined : fn.kind === k.FunctionDeclaration ? (fn as Ast.FunctionDeclaration).name?.text : undefined;
  const holder = skipOuter(mod, fn).parent;
  if (!call && !name && holder?.kind === k.VariableDeclaration && (holder as Ast.VariableDeclaration).name.kind === k.Identifier) name = ((holder as Ast.VariableDeclaration).name as Ast.Identifier).text;
  if (!call && name) {
    const declared = fn.kind === k.FunctionDeclaration ? fn : holder;
    // A call's second argument first, by syntax, then what the name is: a module that uses its functions otherwise
    // (`todos.map(label)`) asks the checker nothing here.
    for (const node of secondArguments(mod, fn.getSourceFile()).get(name) ?? []) {
      if (!same(declarationOf(mod, node), declared)) continue;
      const outer = outermost(mod, node);
      call = memoCall(outer.parent, outer);
      if (call) break;
    }
  }
  const why = call && comparatorMessage(mod, call.arguments[0]!, name);
  mod.comparators.set(key, why);
  return why;
}

/**
 * Whether all a function does with a prop typed with some of a schema type's fields is what the compiler follows, so that
 * its slots one member down (see `projectedSlots`) hold all it reads there: the prop is read by member (`todo.author`,
 * `const { author } = todo`), tested, or handed whole to a component or to a function of the project, and the function
 * itself is not handed to a library as a later argument (memo's comparator, which the library calls with the props).
 * Anything else (`get(todo, 'author.name')`, a table's `data: [row]`, a copy) takes the prop where the compiler does not
 * follow it: the prop gets no slots, and its whole schema object is said where the data is passed (TACTIQL1007), as
 * before such a prop had them. Only syntax: an alias of the prop (`const t = todo`) is taken out of sight too.
 */
export function projectionHeld(mod: ModuleAnalysis, fn: FnNode, parameter: Ast.ParameterDeclaration, member: string): boolean {
  return !projectionBlock(mod, fn, parameter, member);
}

/** The first use that keeps a prop typed with some of a schema type's fields from its slots (see `projectionHeld`). */
export function projectionBlock(mod: ModuleAnalysis, fn: FnNode, parameter: Ast.ParameterDeclaration, member: string): Ast.Node | undefined {
  const k = mod.kind;
  if (!fn.body) return undefined;
  // The function handed to a call after its first argument (`memo(Row, sameAuthor)`): the library calls it.
  const names = new Set<string>();
  if (fn.kind === k.FunctionDeclaration && (fn as Ast.FunctionDeclaration).name) names.add((fn as Ast.FunctionDeclaration).name!.text);
  const holder = skipOuter(mod, fn).parent;
  if (holder?.kind === k.VariableDeclaration && (holder as Ast.VariableDeclaration).name.kind === k.Identifier) {
    names.add(((holder as Ast.VariableDeclaration).name as Ast.Identifier).text);
  }
  let later: Ast.Node | undefined;
  const findLater = (node: Ast.Node): void => {
    if (later) return;
    if (node.kind === k.Identifier && names.has((node as Ast.Identifier).text)) {
      const outer = outermost(mod, node);
      const call = outer.parent;
      if (call?.kind === k.CallExpression && (call as Ast.CallExpression).arguments.some((argument, at) => at > 0 && same(argument, outer))) later = node;
    }
    node.forEachChild(findLater);
  };
  if (names.size) fn.getSourceFile().forEachChild(findLater);
  if (later) return later;
  // The names the prop goes by in the body: the binding of the member, or the props object it is read from.
  const props = new Set<string>();
  const bound = new Set<string>();
  const name = parameter.name;
  if (name.kind === k.Identifier) props.add((name as Ast.Identifier).text);
  else if (name.kind === k.ObjectBindingPattern) {
    for (const element of (name as Ast.ObjectBindingPattern).elements) {
      const local = element.name;
      if (!local) continue;
      if (element.dotDotDotToken) {
        if (local.kind === k.Identifier) props.add((local as Ast.Identifier).text);
        continue;
      }
      const key = element.propertyName ?? local;
      if (key.kind !== k.Identifier || (key as Ast.Identifier).text !== member) continue;
      // `{ todo: { author } }`: taken apart where it is received.
      if (local.kind !== k.Identifier) continue;
      bound.add((local as Ast.Identifier).text);
    }
  } else return parameter;
  let blocked: Ast.Node | undefined;
  const visit = (node: Ast.Node): void => {
    if (blocked) return;
    if (node.kind === k.Identifier && !isDeclarationName(mod, node)) {
      const text = (node as Ast.Identifier).text;
      if (bound.has(text) ? !projectionUseHeld(mod, node) : props.has(text) && !propsUseHeld(mod, node, member, bound)) blocked = node;
    }
    node.forEachChild(visit);
  };
  // A name the walk binds (`const { todo } = props`) may be used above where it is bound, in a function written there
  // (`const name = () => get(todo, 'author.name')`, a hoisted declaration): the walk is made again until it binds no
  // new name, so that every use of each is looked at. It ends: `bound` only grows, and only by names written in `fn`.
  for (let size = -1; !blocked && size !== bound.size;) {
    size = bound.size;
    fn.body.forEachChild(visit);
  }
  return blocked;
}

/** The expression a node is the value of, through parentheses, `!` and `as` (see `skipOuter`). */
export function outermost(mod: ModuleAnalysis, node: Ast.Node): Ast.Node {
  let outer = node;
  while (outer.parent && isWrapping(mod, outer.parent)) outer = outer.parent;
  return outer;
}

const isWrapping = (mod: ModuleAnalysis, { kind }: Ast.Node): boolean => {
  const k = mod.kind;
  return kind === k.ParenthesizedExpression || kind === k.NonNullExpression || kind === k.AsExpression || kind === k.SatisfiesExpression || kind === k.TypeAssertionExpression;
};

/** The expression `outermost` starts at. */
function unwrapped(mod: ModuleAnalysis, node: Ast.Node): Ast.Node {
  let inner = node;
  while (isWrapping(mod, inner)) inner = (inner as Ast.ParenthesizedExpression).expression;
  return inner;
}

/** Whether a name is the one a declaration or a binding gives, or a property's name, not a use of a value. */
export function isDeclarationName(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  const parent = node.parent;
  if (!parent) return false;
  if ((parent.kind === k.PropertyAccessExpression) && same((parent as Ast.PropertyAccessExpression).name, node)) return true;
  if ((parent.kind === k.PropertyAssignment || parent.kind === k.BindingElement || parent.kind === k.VariableDeclaration || parent.kind === k.Parameter ||
    parent.kind === k.FunctionDeclaration || parent.kind === k.JsxAttribute) && same((parent as { name?: Ast.Node }).name, node)) return true;
  return parent.kind === k.BindingElement && same((parent as Ast.BindingElement).propertyName, node);
}

/** A use of the prop typed with some fields (see `projectionHeld`): read by member, tested, taken apart, or handed whole to a component or a function of the project. */
export function projectionUseHeld(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  const outer = outermost(mod, node);
  const parent = outer.parent;
  if (!parent) return false;
  switch (parent.kind) {
    case k.PropertyAccessExpression:
      return same((parent as Ast.PropertyAccessExpression).expression, outer);
    case k.ElementAccessExpression:
      return same((parent as Ast.ElementAccessExpression).expression, outer) &&
        [k.StringLiteral, k.NoSubstitutionTemplateLiteral].includes((parent as Ast.ElementAccessExpression).argumentExpression.kind);
    case k.VariableDeclaration:
      return (parent as Ast.VariableDeclaration).name.kind === k.ObjectBindingPattern;
    case k.PrefixUnaryExpression:
    case k.TypeOfExpression:
    case k.IfStatement:
      return true;
    case k.ConditionalExpression:
      return same((parent as Ast.ConditionalExpression).condition, outer);
    case k.BinaryExpression: {
      const operator = (parent as Ast.BinaryExpression).operatorToken.kind;
      return [k.EqualsEqualsEqualsToken, k.ExclamationEqualsEqualsToken, k.EqualsEqualsToken, k.ExclamationEqualsToken].includes(operator) ||
        ([k.AmpersandAmpersandToken, k.BarBarToken, k.QuestionQuestionToken].includes(operator) && same((parent as Ast.BinaryExpression).left, outer));
    }
    case k.JsxExpression:
      return parent.parent?.kind === k.JsxAttribute;
    case k.JsxSpreadAttribute:
      return true;
    case k.ShorthandPropertyAssignment:
    case k.PropertyAssignment: {
      // `Next({ todo, flag })`: an object written as the argument of a function of the project.
      const object = parent.parent;
      return !!object && object.kind === k.ObjectLiteralExpression && projectCallArgument(mod, outermost(mod, object));
    }
    case k.ArrayLiteralExpression: {
      // The dependencies of a hook (`useMemo(() => ..., [todo])`): only the identity is read.
      const call = outermost(mod, parent).parent;
      return call?.kind === k.CallExpression && !same((call as Ast.CallExpression).arguments[0], outermost(mod, parent)) &&
        /^use[A-Z]\w*$/.test(calleeText(mod, call as Ast.CallExpression).split('.').at(-1) ?? '');
    }
    default:
      return projectCallArgument(mod, outer);
  }
}

/** Whether an expression is an argument of a call of a function of the project, written with a body. */
export function projectCallArgument(mod: ModuleAnalysis, outer: Ast.Node): boolean {
  const call = outer.parent;
  if (call?.kind !== mod.kind.CallExpression || !(call as Ast.CallExpression).arguments.some((argument) => same(argument, outer))) return false;
  let declaration = declarationOf(mod, (call as Ast.CallExpression).expression);
  if (declaration?.kind === mod.kind.VariableDeclaration) declaration = (declaration as Ast.VariableDeclaration).initializer;
  declaration = declaration && skipOuter(mod, declaration);
  return !!declaration && isFnNode(mod, declaration) && !!declaration.body && !isExternalPath(declaration.getSourceFile().fileName);
}

