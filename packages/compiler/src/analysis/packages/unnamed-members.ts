/**
 * Schema data put into a member of an object whose type says nothing of what it holds: `state: artist` of
 * `{ pathname: string; state?: unknown }`. TypeScript has forgotten what is in it wherever the object goes (a context, a
 * state, a store, a const, what a function returns), and code reads it there through a cast (`(loc.state as { slug?:
 * string }).slug`), a guard or a function that takes `unknown`. The compiler follows data into a place typed loosely
 * itself (see `followLoose`), not into a member of an object handed on, so nothing said that `slug` is in no query.
 *
 * Said from both ends: a member of one declaration that some code puts data in, and that some code uses for more than to
 * compare it. Either alone loses nothing. Which names to ask the checker of is told by the syntax: a member declared
 * `unknown`, `object` and the like in the project, or one that is cast.
 */
import type { Ast, Sync } from '../../checker/backend.ts';
import { isIntrinsicTag } from '../positions/untyped-calls.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { codes, type Diagnostic } from '../../diagnostics/diagnostics.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { signatureOf, symbolAt, typeAt } from '../checker-access.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { diagnosticAt, isCallLike, skipOuter } from '../syntax-helpers.ts';
import { heldTypenames, looselyReported } from '../resolution/loose-values.ts';
import { looseData, looselyTyped } from './loose-places.ts';
import { resolve } from '../resolution/traced-values.ts';
import { shortText, stringKey } from '../provenance.ts';
import type { Effects } from '../generic-effects.ts';
import type { FnNode } from '../analysis-types.ts';
import { usesOf } from '../argument-sites.ts';
import { isExternalPath } from '../builtins.ts';
import { listItem } from '../spreads/handed-functions.ts';
import { listItemTypes } from './row-types.ts';
import { dataReach } from '../positions/data-reach.ts';
import { containerUses } from './loose-containers.ts';
import { NOTHING_HELD } from '../positions/handed-on.ts';
import { packageCode } from '../spreads/returned-items.ts';
import { skipOuterUp } from '../bindings/container-puts.ts';
import { isAssignment } from '../bindings/assignments.ts';

/** A member typed loosely, by where it is declared. */
export interface LooseMember {
  readonly name: string;
  readonly declared: readonly string[];
  /** Of a list, Map, Set or record that holds it among its values: how the code that puts it in writes it, see `loose-containers.ts`. */
  readonly container?: string | undefined;
}

/** One with the text of its type, for messages. */
interface TypedMember extends LooseMember {
  readonly typed: string;
}

/** Data put into one: the value, and its schema types. */
export interface LooseGift extends TypedMember {
  readonly node: Ast.Node;
  readonly typenames: readonly string[];
}

/** What `looseGifts` found: `typed`, the names under which an object holds data by its own type. */
export interface LooseGifts {
  readonly gifts: readonly LooseGift[];
  readonly typed: ReadonlySet<string>;
}

/** What a member typed loosely holds, used for more than to compare it. */
export interface LooseUse extends LooseMember {
  readonly file: string;
  readonly line: number;
  readonly at: string;
  /** Not used here but handed on to this member, of another type (`{ data: loc.state }`, a `Loc` given to a `{ state?: unknown }`). */
  readonly into?: LooseMember | undefined;
  readonly text: string;
}

const declaredAt = (handle: Sync.NodeHandle) => `${handle.path}#${handle.index}`;

const sameMember = (one: LooseMember, other: LooseMember) => one.name === other.name && one.declared.some((each) => other.declared.includes(each));

/**
 * The names of members that may hold data without a type for it: declared so in this module, or cast where they are read
 * (a member a package declares). A type of a name is told by the syntax where this module declares it; where it does not
 * the name is one only if `looseName`, which asks the checker, says so.
 */
export function looseNames(mod: ModuleAnalysis): ReadonlyMap<string, readonly Ast.Node[]> {
  if (mod.namesOfLoose) return mod.namesOfLoose;
  const k = mod.kind;
  const out = new Map<string, Ast.Node[]>();
  const add = (name: string) => out.set(name, []);
  const members: { name: string; type: Ast.Node }[] = [];
  const parameters = new Set<string>();
  /** The types this module declares: an alias's own, undefined for one with members of its own. */
  const declared = new Map<string, Ast.Node | undefined>();
  const bound: [name: string, key: string][] = [];
  const cast = new Set<string>();
  const nameOf = (node: Ast.Node | undefined) => (node && (node.kind === k.Identifier || node.kind === k.PrivateIdentifier || node.kind === k.StringLiteral) ? (node as Ast.Identifier).text : undefined);
  const visit = (node: Ast.Node): void => {
    switch (node.kind) {
      case k.PropertySignature: case k.PropertyDeclaration: case k.Parameter: {
        const { name, type, modifiers } = node as Ast.ParameterDeclaration;
        const own = nameOf(name);
        if (own && type && (node.kind !== k.Parameter || modifiers?.length)) members.push({ name: own, type });
        break;
      }
      case k.TypeParameter: parameters.add((node as Ast.TypeParameterDeclaration).name.text); break;
      case k.TypeAliasDeclaration: declared.set((node as Ast.TypeAliasDeclaration).name.text, (node as Ast.TypeAliasDeclaration).type); break;
      case k.InterfaceDeclaration: case k.EnumDeclaration: declared.set((node as Ast.InterfaceDeclaration).name.text, undefined); break;
      case k.ClassDeclaration: if ((node as Ast.ClassDeclaration).name) declared.set((node as Ast.ClassDeclaration).name!.text, undefined); break;
      case k.AsExpression: case k.TypeAssertionExpression: {
        if (PLAIN_TYPES.some((kind) => (node as Ast.AsExpression).type.kind === k[kind])) break;
        const read = skipOuter(mod, (node as Ast.AsExpression).expression);
        const name = read.kind === k.Identifier ? (read as Ast.Identifier).text : memberRead(mod, read);
        if (name !== undefined) {
          if (read.kind === k.Identifier) cast.add(name);
          else add(name);
        }
        break;
      }
      case k.BindingElement: {
        const { propertyName, name, dotDotDotToken } = node as Ast.BindingElement;
        const own = nameOf(name);
        const key = nameOf(propertyName ?? name);
        if (own && key && !dotDotDotToken && node.parent.kind === k.ObjectBindingPattern) bound.push([own, key]);
        break;
      }
    }
    node.forEachChild(visit);
  };
  visit(mod.sourceFile);
  /** `unknown`, `object`, `{}`, `Record<string, unknown>`, a list of such, a type parameter; also beside `null` or `undefined`. */
  const says = (type: Ast.Node | undefined, depth: number, unsure: Ast.Node[]): boolean => {
    if (!type) return false;
    if (depth > 6 || type.kind === k.UnknownKeyword || type.kind === k.ObjectKeyword) return true;
    switch (type.kind) {
      case k.TypeLiteral: return (type as Ast.TypeLiteralNode).members.every((member) => member.kind === k.IndexSignature && says((member as Ast.IndexSignatureDeclaration).type, depth + 1, unsure));
      case k.UnionType: return (type as Ast.UnionTypeNode).types.some((each) => says(each, depth + 1, unsure));
      case k.ArrayType: return says((type as Ast.ArrayTypeNode).elementType, depth + 1, unsure);
      case k.TypeOperator: return says((type as Ast.TypeOperatorNode).type, depth + 1, unsure);
      case k.ParenthesizedType: return says((type as Ast.ParenthesizedTypeNode).type, depth + 1, unsure);
      case k.TypeReference: {
        const { typeName, typeArguments } = type as Ast.TypeReferenceNode;
        const name = typeName.kind === k.Identifier ? (typeName as Ast.Identifier).text : undefined;
        if (name !== undefined && parameters.has(name)) return true;
        if (name !== undefined && declared.has(name)) return says(declared.get(name), depth + 1, unsure) || !!typeArguments?.some((each) => says(each, depth + 1, unsure));
        if (name !== undefined && OF_ARGUMENTS.has(name)) return !!typeArguments?.some((each) => says(each, depth + 1, unsure));
        unsure.push(type);
        return false;
      }
      case k.IndexedAccessType: case k.ConditionalType: case k.MappedType: case k.IntersectionType: case k.TypeQuery: unsure.push(type); return false;
      default: return false;
    }
  };
  for (const { name, type } of members) {
    const known = out.get(name);
    if (known && !known.length) continue;
    const unsure: Ast.Node[] = [];
    if (says(type, 0, unsure)) add(name);
    else if (unsure.length) out.set(name, [...known ?? [], ...unsure]);
  }
  for (const [name, key] of bound) if (cast.has(name)) add(key);
  return mod.namesOfLoose = out;
}

/** Whether a name of `looseNames` is one: a type it is declared with that the syntax does not tell hides what it holds. */
export function looseName(mod: ModuleAnalysis, name: string): boolean {
  const unsure = looseNames(mod).get(name);
  if (!unsure?.length) return !!unsure;
  const loose = unsure.some((type) => hidesData(mod, typeAt(mod, type), 0));
  (mod.namesOfLoose as Map<string, readonly Ast.Node[]>)[loose ? 'set' : 'delete'](name, []);
  return loose;
}

/** Whether a member of a name may hold data without a type for it, in the project or the module looked at. */
export type IsLooseName = (name: string) => boolean;

/** Types of the language that hold what their arguments say. */
const OF_ARGUMENTS: ReadonlySet<string> = new Set(['Array', 'ReadonlyArray', 'Record', 'Partial', 'Required', 'Readonly', 'NonNullable']);

/** Types a cast to reads no field with. */
const PLAIN_TYPES = ['StringKeyword', 'NumberKeyword', 'BooleanKeyword', 'NeverKeyword', 'LiteralType'] as const satisfies readonly (keyof typeof Ast.SyntaxKind)[];

/** The name a member is read or written by (`loc.state`, `loc['state']`). */
function memberRead(mod: ModuleAnalysis, node: Ast.Node): string | undefined {
  const k = mod.kind;
  if (node.kind === k.PropertyAccessExpression) return (node as Ast.PropertyAccessExpression).name.text;
  return node.kind === k.ElementAccessExpression ? stringKey(mod, (node as Ast.ElementAccessExpression).argumentExpression) : undefined;
}

/**
 * Whether a member's type may hide data below no name of its own: `unknown` and the like (see `looselyTyped`), a list of
 * it, an object of any keys that has it among its values (`Record<string, string | Record<string, unknown> | null>`).
 */
function hidesData(mod: ModuleAnalysis, type: Sync.Type, depth: number): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  if (depth > 3) return false;
  const own = withoutNullish(mod, type);
  if (looselyTyped(mod, own)) return true;
  if (own.flags & TypeFlags.Union) {
    // (Beside the data's own type, `Todo | Record<string, unknown>`, data is taken as itself.)
    return !mod.facts.carried(own).length && (own as Sync.UnionOrIntersectionType).getTypes().some((member) => hidesData(mod, member, depth + 1));
  }
  if (!(own.flags & TypeFlags.Object) || mod.facts.callSignaturesOf(own).length) return false;
  if (mod.facts.isList(own)) return listItemTypes(mod, own).some((item) => hidesData(mod, item, depth + 1));
  return !mod.checker.getPropertiesOfType(own).length && mod.checker.getIndexInfosOfType(own).some((info) => hidesData(mod, info.valueType, depth + 1));
}

/**
 * Whether all a type hides (see `hidesData`) it hides in members of names of their own, which `looseGifts` and `looseUses`
 * look at: no data by its type, and no function or part of it that may give some back unseen.
 */
export function hidesInMembers(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const seen = new Set<number>();
  const root = withoutNullish(mod, type).id;
  const hidden = hiddenIn(mod, type, seen);
  // (Of a type that does, so do all below it; of one that does not, only itself is known not to: the walk stopped there.)
  if (hidden) for (const id of seen) mod.facts.hiddenInMembers.set(id, true);
  else if (seen.has(root)) mod.facts.hiddenInMembers.set(root, false);
  return hidden;
}

/** How many members a type may have for each to be looked at: a location or an options object, not the props of a design system. */
const MEMBERS = 40;
/** How many types below one are looked at. */
const TYPES = 100;

/** `seen`: the types looked at, one of which met again below itself hides nothing more. */
function hiddenIn(mod: ModuleAnalysis, type: Sync.Type, seen: Set<number>): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const own = withoutNullish(mod, type);
  const reach = own.flags & (TypeFlags.Any | TypeFlags.Unknown) ? undefined : dataReach(mod, own);
  if (reach !== 'unknown') return reach === 'nothing';
  const known = mod.facts.hiddenInMembers.get(own.id);
  if (known !== undefined || seen.has(own.id)) return known ?? true;
  if (seen.size >= TYPES) return false;
  seen.add(own.id);
  if (own.flags & (TypeFlags.Union | TypeFlags.Intersection)) return (own as Sync.UnionOrIntersectionType).getTypes().every((member) => hiddenIn(mod, member, seen));
  if (!(own.flags & TypeFlags.Object) || mod.facts.isList(own) || mod.facts.callSignaturesOf(own).length || mod.checker.getIndexInfosOfType(own).length) return false;
  const properties = mod.checker.getPropertiesOfType(own);
  // (Data put into a member typed any is said there, TACTIQL1160.)
  return properties.length <= MEMBERS && properties.every(({ name }) => {
    const member = mod.facts.propertyType(own, name);
    return !!member && (!!(member.flags & TypeFlags.Any) || hidesData(mod, member, 0) || hiddenIn(mod, member, seen));
  });
}

/** The member `name` of a value's type, where its type says nothing of what it holds. */
function looseMember(mod: ModuleAnalysis, of: Sync.Type | undefined, name: string): TypedMember | undefined {
  const { TypeFlags } = mod.host.backend.sync;
  if (!of) return undefined;
  const bare = withoutNullish(mod, of);
  const members = bare.flags & TypeFlags.Union ? (bare as Sync.UnionOrIntersectionType).getTypes() : [bare];
  for (const member of members) {
    const type = mod.facts.propertyType(member, name);
    if (!type || !hidesData(mod, type, 0)) continue;
    const declared = (mod.facts.propertySymbol(member, name)?.declarations ?? []).map(declaredAt);
    if (declared.length) return { name, declared, typed: mod.checker.typeToString(type) };
  }
  return undefined;
}

/** Where this module puts schema data into a member of one of `names` typed loosely. */
export function looseGifts(mod: ModuleAnalysis, isLoose: IsLooseName): LooseGifts {
  const k = mod.kind;
  const out: LooseGift[] = [];
  const typed = new Set<string>();
  const writtenIn = (property: Ast.Node): Ast.Node | undefined => property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
    : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
    : property.kind === k.SpreadAssignment ? (property as Ast.SpreadAssignment).expression : undefined;
  const dataOf = (value: Ast.Node): readonly string[] => {
    const plain = skipOuter(mod, value);
    if (NOTHING_HELD.some((kind) => plain.kind === k[kind])) return [];
    // (An object or a list written out holds what is written in it: its own type is not asked for.)
    const within = plain.kind === k.ObjectLiteralExpression ? (plain as Ast.ObjectLiteralExpression).properties.map(writtenIn)
      : plain.kind === k.ArrayLiteralExpression ? [...(plain as Ast.ArrayLiteralExpression).elements].map((each) => (each.kind === k.SpreadElement ? (each as Ast.SpreadElement).expression : each)) : undefined;
    if (within) return [...new Set(within.flatMap((each) => (each ? dataOf(each) : [])))];
    // (Asked for this module's own check and again for the project's.)
    let known = mod.dataPut.get(value);
    if (!known) mod.dataPut.set(value, known = [...new Set([...carriedAt(mod, value), ...dataIn(mod, typeAt(mod, value)), ...looseData(mod, value)])]);
    return known;
  };
  const give = (value: Ast.Node, name: string, memberOf: () => TypedMember | undefined): void => {
    const typenames = mod.followedLoosely.has(value) ? [] : dataOf(value);
    if (!typenames.length) return;
    const member = memberOf();
    if (member) out.push({ ...member, node: value, typenames });
    else typed.add(name);
  };
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.PropertyAssignment || node.kind === k.ShorthandPropertyAssignment) {
      const property = node as Ast.PropertyAssignment;
      const { name } = property;
      if ((name.kind === k.Identifier || name.kind === k.StringLiteral) && isLoose((name as Ast.Identifier).text)) {
        give(node.kind === k.PropertyAssignment ? property.initializer : name, (name as Ast.Identifier).text,
          () => looseMember(mod, mod.checker.getContextualType(node.parent as Ast.Expression), (name as Ast.Identifier).text));
      }
    } else if (node.kind === k.PropertyDeclaration || (node.kind === k.Parameter && (node as Ast.ParameterDeclaration).modifiers?.length)) {
      // `held: unknown = artist` of a class, also as a constructor's parameter.
      const { name, initializer } = node as Ast.PropertyDeclaration;
      if (initializer && (name.kind === k.Identifier || name.kind === k.PrivateIdentifier) && isLoose((name as Ast.Identifier).text)) {
        give(initializer, (name as Ast.Identifier).text, () => namedMember(mod, name, typeAt(mod, name)));
      }
    } else if (isAssignment(mod, node)) {
      const { left, right } = node;
      const to = skipOuter(mod, left);
      const name = memberRead(mod, to);
      if (name !== undefined && isLoose(name)) give(right, name, () => memberAt(mod, to as Ast.PropertyAccessExpression, name));
    } else if (node.kind === k.NewExpression) constructed(node as Ast.NewExpression);
    node.forEachChild(visit);
  };
  /** `new Box(artist)` of a class of the project whose constructor takes it typed loosely, and keeps it as a member. */
  const constructed = (node: Ast.NewExpression): void => {
    for (const [index, value] of (node.arguments ?? []).entries()) {
      const typenames = dataOf(value);
      if (typenames.length) keptByConstructor(mod, node, index, 0, (member) => out.push({ ...member, node: value, typenames }));
    }
  };
  visit(mod.sourceFile);
  return { gifts: [...out, ...mod.keptLoosely], typed };
}

/**
 * Objects whose own type names the data under one of `names` (`const loc = { pathname: '/', state: artist }`), at a place
 * whose type says nothing of that member (`<Location.Provider value={loc}>`): the type of the place is where it is forgotten.
 */
export function widenedGifts(mod: ModuleAnalysis, names: ReadonlySet<string>): readonly LooseGift[] {
  const out: LooseGift[] = [];
  handedPlaces(mod, (value) => {
    if (mod.followedLoosely.has(value)) return;
    const own = typeAt(mod, value);
    if (mod.facts.direct(withoutNullish(mod, own)).length || !dataIn(mod, own).length) return;
    const to = mod.checker.getContextualType(value as Ast.Expression);
    if (to && to.id !== own.id) for (const member of forgotten(mod, own, to, names, 0)) out.push({ ...member, node: value });
  });
  return out;
}

/** Each value of this module put at a place with a type of its own: an argument, a prop, an annotated const, what a function returns. */
function handedPlaces(mod: ModuleAnalysis, visitValue: (value: Ast.Node) => void, copies = false): void {
  const k = mod.kind;
  const at = (value: Ast.Node | undefined): void => {
    if (!value) return;
    const plain = skipOuter(mod, value);
    if (plain.kind === k.ConditionalExpression) {
      at((plain as Ast.ConditionalExpression).whenTrue);
      at((plain as Ast.ConditionalExpression).whenFalse);
    } else if (NAMED.some((kind) => plain.kind === k[kind]) || (copies && plain.kind === k.ObjectLiteralExpression &&
      (plain as Ast.ObjectLiteralExpression).properties.some((each) => each.kind === k.SpreadAssignment))) visitValue(value);
  };
  const visit = (node: Ast.Node): void => {
    switch (node.kind) {
      case k.CallExpression: case k.NewExpression: (node as Ast.CallExpression).arguments?.forEach(at); break;
      case k.JsxSpreadAttribute: at((node as Ast.JsxSpreadAttribute).expression); break;
      case k.JsxExpression: if (node.parent.kind === k.JsxAttribute) at((node as Ast.JsxExpression).expression); break;
      case k.VariableDeclaration: case k.PropertyDeclaration: if ((node as Ast.VariableDeclaration).type) at((node as Ast.VariableDeclaration).initializer); break;
      case k.PropertyAssignment: at((node as Ast.PropertyAssignment).initializer); break;
      case k.ShorthandPropertyAssignment: at((node as Ast.ShorthandPropertyAssignment).name); break;
      case k.ReturnStatement: at((node as Ast.ReturnStatement).expression); break;
      case k.ArrowFunction: at((node as Ast.ArrowFunction).body); break;
      case k.BinaryExpression: if (isAssignment(mod, node)) at(node.right); break;
      case k.Parameter: case k.BindingElement: at((node as Ast.ParameterDeclaration).initializer); break;
      case k.YieldExpression: at((node as Ast.YieldExpression).expression); break;
      case k.ArrayLiteralExpression: (node as Ast.ArrayLiteralExpression).elements.forEach(at); break;
    }
    node.forEachChild(visit);
  };
  visit(mod.sourceFile);
}

const NAMED = ['Identifier', 'PropertyAccessExpression', 'ElementAccessExpression', 'CallExpression', 'NewExpression', 'AwaitExpression'] as const satisfies readonly (keyof typeof Ast.SyntaxKind)[];

/** The members of `names` that hold data by the type `own` and are typed loosely in `to`, also in lists and below other members. */
function forgotten(mod: ModuleAnalysis, own: Sync.Type, to: Sync.Type, names: ReadonlySet<string>, depth: number): (TypedMember & { typenames: readonly string[] })[] {
  if (depth > 3) return [];
  const [given, place] = [withoutNullish(mod, own), withoutNullish(mod, to)];
  if (mod.facts.isList(given)) {
    const [item, of] = [listItem(mod, given), listItem(mod, place)];
    return item && of ? forgotten(mod, item, of, names, depth + 1) : [];
  }
  if (given.flags & mod.host.backend.sync.TypeFlags.Union) return (given as Sync.UnionOrIntersectionType).getTypes().flatMap((member) => forgotten(mod, member, to, names, depth + 1));
  if (mod.facts.direct(given).length || !dataIn(mod, given).length) return [];
  return mod.checker.getPropertiesOfType(given).flatMap(({ name }) => {
    const type = mod.facts.propertyType(given, name);
    const typenames = type ? dataIn(mod, type) : [];
    if (!type || !typenames.length) return [];
    const loose = names.has(name) ? looseMember(mod, place, name) : undefined;
    if (loose) return [{ ...loose, typenames }];
    const below = mod.facts.propertyType(place, name);
    return below ? forgotten(mod, type, below, names, depth + 1) : [];
  });
}

/**
 * Data handed to a function that takes it typed loosely and writes it into an object (`const at = (state: unknown): Loc =>
 * ({ pathname: '/', state })`), keeps it as a member of its own (`constructor(readonly held: unknown)`), or hands on
 * whole the object that holds it: given to that member where the function is handed it.
 */
export function keptLoosely(mod: ModuleAnalysis, node: Ast.Node, typenames: readonly string[], fn: FnNode, index: number, path: readonly string[], effects: Effects): void {
  const keep = (member: ReturnType<typeof looseMember>) => { if (member) mod.keptLoosely.push({ ...member, node, typenames }); };
  for (const property of effects.kept ?? []) {
    const { name, parent } = property as Ast.PropertyAssignment;
    if (name.kind === mod.kind.Identifier || name.kind === mod.kind.StringLiteral) keep(looseMember(mod, mod.checker.getContextualType(parent as Ast.Expression), (name as Ast.Identifier).text));
  }
  const parameter = fn.parameters[index]!;
  if (!effects.handsHolder || !path.length) return;
  let of: Sync.Type | undefined = typeAt(mod, parameter);
  for (const step of path.slice(0, -1)) of = of && mod.facts.propertyType(withoutNullish(mod, of), step);
  keep(looseMember(mod, of, path.at(-1)!));
}

/** The schema types of the data a type holds, also in an intersection (`Object.assign({ pathname }, { state: artist })`). */
function dataIn(mod: ModuleAnalysis, type: Sync.Type): readonly string[] {
  const held = heldTypenames(mod, type);
  const bare = withoutNullish(mod, type);
  if (held.length || !(bare.flags & mod.host.backend.sync.TypeFlags.Intersection)) return held;
  return [...new Set((bare as Sync.UnionOrIntersectionType).getTypes().flatMap((member) => heldTypenames(mod, member)))];
}

/** The members a constructor (or the one it calls as `super`) keeps the argument at `index` in, which it takes typed loosely. */
function keptByConstructor(mod: ModuleAnalysis, node: Ast.NewExpression | Ast.CallExpression, index: number, depth: number, keep: (member: TypedMember) => void): void {
  const k = mod.kind;
  const { SignatureKind, TypeFlags } = mod.host.backend.sync;
  // (Each class a picked one may be, `new (wide ? Wide : Narrow)(artist)`. `super(...)` has no type of its own to ask.)
  const type = node.expression.kind === k.SuperKeyword ? undefined : typeAt(mod, node.expression);
  const signatures = !type ? [signatureOf(mod, node)]
    : (type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]).flatMap((each) => mod.checker.getSignaturesOfType(each, SignatureKind.Construct));
  for (const signature of signatures) {
    const fn = mod.checker.isUnknownSignature(signature) ? undefined : signature.declaration?.resolve() as Ast.ConstructorDeclaration | undefined;
    if (fn?.body) keptByBody(mod, fn, index, depth, keep);
  }
}

function keptByBody(mod: ModuleAnalysis, fn: Ast.ConstructorDeclaration, index: number, depth: number, keep: (member: TypedMember) => void): void {
  const k = mod.kind;
  const parameter = fn.parameters[index];
  if (!parameter || depth > 4 || parameter.name.kind !== k.Identifier || !looselyTyped(mod, typeAt(mod, parameter))) return;
  const own = (inner: Ast.Node | undefined) => !!inner && skipOuter(mod, inner).kind === k.Identifier && (skipOuter(mod, inner) as Ast.Identifier).text === (parameter.name as Ast.Identifier).text;
  const to = (member: TypedMember | undefined) => { if (member) keep(member); };
  if (parameter.modifiers?.length) to(namedMember(mod, parameter.name as Ast.Identifier, typeAt(mod, parameter)));
  const visit = (inner: Ast.Node): void => {
    if (isAssignment(mod, inner) && own(inner.right)) {
      const written = skipOuter(mod, inner.left);
      const name = memberRead(mod, written);
      if (name !== undefined) to(memberAt(mod, written as Ast.PropertyAccessExpression, name));
    } else if (inner.kind === k.PropertyAssignment && own((inner as Ast.PropertyAssignment).initializer) || inner.kind === k.ShorthandPropertyAssignment && own((inner as Ast.ShorthandPropertyAssignment).name)) {
      const { name } = inner as Ast.PropertyAssignment;
      if (name.kind === k.Identifier || name.kind === k.StringLiteral) to(looseMember(mod, mod.checker.getContextualType(inner.parent as Ast.Expression), (name as Ast.Identifier).text));
    } else if (inner.kind === k.CallExpression && (inner as Ast.CallExpression).expression.kind === k.SuperKeyword) {
      (inner as Ast.CallExpression).arguments.forEach((argument, at) => { if (own(argument)) keptByConstructor(mod, inner as Ast.CallExpression, at, depth + 1, keep); });
    }
    inner.forEachChild(visit);
  };
  visit(fn.body!);
}

/** The member a declaration's or an access's name is, where `type` hides what it holds. */
function namedMember(mod: ModuleAnalysis, name: Ast.Node, type: Sync.Type): TypedMember | undefined {
  const declared = (symbolAt(mod, name)?.declarations ?? []).map(declaredAt);
  return declared.length && hidesData(mod, type, 0) ? { name: (name as Ast.Identifier).text, declared, typed: mod.checker.typeToString(type) } : undefined;
}

/** The member `name` an access reads or writes, where its type hides what it holds; a private one (`this.#held`) by its symbol. */
function memberAt(mod: ModuleAnalysis, access: Ast.PropertyAccessExpression, name: string): TypedMember | undefined {
  return name.startsWith('#') ? namedMember(mod, access.name, typeAt(mod, access)) : looseMember(mod, typeAt(mod, access.expression), name);
}

/** Where this module uses what `members` hold, or hands it on to other members. */
export function looseUses(mod: ModuleAnalysis, given: readonly LooseMember[]): readonly LooseUse[] {
  const k = mod.kind;
  const members = given.filter((member) => !member.container);
  const containers = given.filter((member) => member.container);
  const names = new Set(members.map((member) => member.name));
  const out: LooseUse[] = [];
  const add = (member: LooseMember | undefined, node: Ast.Node, into?: LooseMember): void => {
    if (!member || !members.some((each) => sameMember(each, member)) || (into && sameMember(into, member))) return;
    note(member, node, into);
  };
  const note = (member: LooseMember, node: Ast.Node, into?: LooseMember): void => {
    const at = mod.sourceFile.getLineAndCharacterOfPosition(node.getStart(mod.sourceFile));
    out.push({ name: member.name, declared: member.declared, container: member.container, file: mod.file, line: at.line + 1, at: mod.host.position(node), text: shortText(mod, node), into });
  };
  const usesAt = (uses: readonly Ast.Node[], memberOf: () => LooseMember | undefined): void => {
    const member = uses.length ? memberOf() : undefined;
    if (member) for (const use of uses) add(member, use, memberGiven(mod, use));
  };
  const visit = (node: Ast.Node): void => {
    const name = memberRead(mod, node);
    if (name !== undefined && names.has(name)) usesAt(usedAt(mod, node, 0), () => memberAt(mod, node as Ast.PropertyAccessExpression, name));
    else if (node.kind === k.BindingElement && node.parent.kind === k.ObjectBindingPattern) {
      const element = node as Ast.BindingElement;
      const key = element.propertyName ?? element.name;
      if (!element.dotDotDotToken && element.name?.kind === k.Identifier && key && (key.kind === k.Identifier || key.kind === k.StringLiteral) && names.has((key as Ast.Identifier).text)) {
        usesAt(usedAs(mod, element.name as Ast.Identifier, 0), () => looseMember(mod, typeAt(mod, node.parent), (key as Ast.Identifier).text));
      }
    } else if (node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression) {
      // `(loc as { state?: { slug?: string } }).state`
      retyped(node, typeAt(mod, (node as Ast.AsExpression).expression), typeAt(mod, node), 0);
    }
    node.forEachChild(visit);
  };
  /** An object that holds a member of `members`, at a place of another type. */
  const retyped = (node: Ast.Node, own: Sync.Type, to: Sync.Type, depth: number): void => {
    const [given, place] = [withoutNullish(mod, own), withoutNullish(mod, to)];
    if (place.flags & mod.host.backend.sync.TypeFlags.Any) {
      for (const member of membersIn(mod, given, members, depth)) add(member, node);
      return;
    }
    if (depth > 2 || given.id === place.id) return;
    if (mod.facts.isList(given)) {
      const [item, of] = [listItem(mod, given), listItem(mod, place)];
      if (item && of) retyped(node, item, of, depth + 1);
      return;
    }
    for (const member of membersIn(mod, given, members, 2)) {
      const into = looseMember(mod, place, member.name);
      const type = into ? undefined : mod.facts.propertyType(place, member.name);
      if (into || (type && mayRead(mod, type) && !mod.facts.carried(type).length)) add(member, node, into);
    }
  };
  if (containers.length) for (const { member, use } of containerUses(mod, containers, (value) => usedAt(mod, value, 0))) note(member, use, memberGiven(mod, use));
  if (!members.length) return out;
  visit(mod.sourceFile);
  handedPlaces(mod, (value) => {
    const own = typeAt(mod, value);
    const held = membersIn(mod, own, members, 0);
    if (!held.length) return;
    const to = mod.checker.getContextualType(value as Ast.Expression);
    if (to) retyped(value, own, to, 0);
    // (No type at all: a prop of a component whose props are typed any, `React.FC<any>`.)
    if (toPackage(mod, value) || (!to && componentGiven(mod, value))) for (const member of held) add(member, value);
  }, true);
  return out;
}

/** Which of `members` an object holds by its type, itself or below members and lists of its own the project's types name. */
function membersIn(mod: ModuleAnalysis, own: Sync.Type, members: readonly LooseMember[], depth: number): readonly LooseMember[] {
  const { TypeFlags } = mod.host.backend.sync;
  if (depth > 2 || !(own.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union))) return [];
  let known = heldMembers.get(members);
  if (!known) heldMembers.set(members, known = new Map());
  const id = `${own.id}:${depth}`;
  const before = known.get(id);
  if (before) return before;
  known.set(id, []);
  const found = membersInUncached(mod, withoutNullish(mod, own), members, depth);
  known.set(id, found);
  return found;
}

/** What `membersIn` found of a type, for one list of members: they are looked for in every module, whose types are the same. */
const heldMembers = new WeakMap<readonly LooseMember[], Map<string, readonly LooseMember[]>>();

function membersInUncached(mod: ModuleAnalysis, given: Sync.Type, members: readonly LooseMember[], depth: number): readonly LooseMember[] {
  const { TypeFlags } = mod.host.backend.sync;
  if (!(given.flags & (TypeFlags.Object | TypeFlags.Intersection)) || mod.facts.direct(given).length || mod.facts.callSignaturesOf(given).length) return [];
  if (mod.facts.isList(given)) return listItemTypes(mod, given).flatMap((item) => membersIn(mod, item, members, depth + 1));
  // (A type of React, the page or a package holds the project's objects only where the project names it.)
  const foreign = given.getSymbol()?.declarations.some((each) => isExternalPath(each.path));
  const out: LooseMember[] = [];
  const names = new Set(members.map((member) => member.name));
  for (const { name } of mod.checker.getPropertiesOfType(given)) {
    if (names.has(name)) {
      const member = looseMember(mod, given, name);
      if (member && members.some((each) => sameMember(each, member))) out.push(member);
    } else if (depth < 2 && !foreign) {
      const below = mod.facts.propertyType(given, name);
      if (below) out.push(...membersIn(mod, below, members, depth + 1));
    }
  }
  return out;
}

/** Whether a value is handed to a package's function or component, not one of React's (a hook, a setter, a context) or the language's. */
function toPackage(mod: ModuleAnalysis, value: Ast.Node): boolean {
  const jsx = componentGiven(mod, value);
  if (jsx) return packageCode(mod, jsx) && !isProvider(mod, jsx.tagName);
  const call = skipOuterUp(mod, value.parent);
  return isCallLike(mod, call) && !QUIET.test(call.expression.getText(mod.sourceFile)) && packageCode(mod, call) && !REACT.test(signatureOf(mod, call).declaration!.path);
}

/** The component a value is a prop of, or is spread into the props of: `<Row data={loc} />`, `<Row {...loc} />`. */
function componentGiven(mod: ModuleAnalysis, value: Ast.Node): Ast.JsxOpeningLikeElement | undefined {
  const k = mod.kind;
  const up = skipOuterUp(mod, value.parent);
  const attribute = up.kind === k.JsxSpreadAttribute ? up : up.kind === k.JsxExpression && up.parent.kind === k.JsxAttribute ? up.parent : undefined;
  const element = attribute?.parent.parent as Ast.JsxOpeningLikeElement | undefined;
  return element && !isIntrinsicTag(mod, element.tagName) ? element : undefined;
}

/** `<Location.Provider value={loc}>`, `<Location value={loc}>`: a context hands its value to the project's own code. */
export function isProvider(mod: ModuleAnalysis, tag: Ast.Node): boolean {
  const symbol = typeAt(mod, tag).getSymbol();
  return !!symbol && /^(?:Provider|Context)/.test(symbol.name) && symbol.declarations.some((each) => REACT.test(each.path));
}

const REACT = /[\\/](?:@types[\\/])?p?react[\\/]/;

/** The member typed loosely that a use hands the value on to: `{ data: loc.state }`, `<Row data={loc.state} />`. */
function memberGiven(mod: ModuleAnalysis, use: Ast.Node): LooseMember | undefined {
  const k = mod.kind;
  if (use.kind !== k.PropertyAssignment && use.kind !== k.ShorthandPropertyAssignment && use.kind !== k.JsxAttribute) return undefined;
  const { name } = use as Ast.PropertyAssignment;
  if (name.kind !== k.Identifier && name.kind !== k.StringLiteral) return undefined;
  return looseMember(mod, mod.checker.getContextualType(use.parent as Ast.Expression), (name as Ast.Identifier).text);
}

/** The uses of a name that say or need more of what it holds. */
function usedAs(mod: ModuleAnalysis, name: Ast.Identifier, depth: number): Ast.Node[] {
  return usesOf(mod, name).flatMap((use) => (use === name ? [] : usedAt(mod, use, depth)));
}

/**
 * The use of a value typed loosely that may read a field of it, or hand it to code that does: a cast, `in`, an argument, a
 * prop of a component, what a function returns, anything not listed here. None for one that reads nothing of it (`typeof`,
 * a comparison, a test of whether it is there) and for a cast to the data's own type that the compiler follows.
 */
function usedAt(mod: ModuleAnalysis, value: Ast.Node, depth: number): Ast.Node[] {
  const k = mod.kind;
  if (depth > 4) return [value];
  let node = value;
  for (let up = node.parent; up; node = up, up = node.parent) {
    switch (up.kind) {
      case k.ParenthesizedExpression: case k.NonNullExpression: case k.SatisfiesExpression: case k.SpreadAssignment:
        continue;
      case k.AsExpression: case k.TypeAssertionExpression: {
        const type = typeAt(mod, up);
        if (looselyTyped(mod, type) && type.flags & mod.host.backend.sync.TypeFlags.Unknown) continue;
        // (Cast to the data's own type, what is read of it is followed, or said there. So is a value known to be the data.)
        return !mayRead(mod, type) || mod.facts.carried(type).length || resolve(mod, value).targets.length ? [] : [up];
      }
      case k.BinaryExpression: {
        const { left, operatorToken, right } = up as Ast.BinaryExpression;
        const operator = operatorToken.kind;
        if (operator === k.InKeyword) return right === node ? [up] : [];
        if (isAssignment(mod, up)) return left === node ? [] : [up];
        if ((operator === k.AmpersandAmpersandToken || operator === k.CommaToken) && left === node) return [];
        if (operator === k.AmpersandAmpersandToken || operator === k.BarBarToken || operator === k.QuestionQuestionToken || operator === k.CommaToken) continue;
        return [];
      }
      case k.ConditionalExpression:
        if ((up as Ast.ConditionalExpression).condition === node) return [];
        continue;
      case k.VariableDeclaration: {
        const { name } = up as Ast.VariableDeclaration;
        return name.kind === k.Identifier ? usedAs(mod, name as Ast.Identifier, depth + 1) : [up];
      }
      case k.CallExpression: case k.NewExpression: {
        const callee = (up as Ast.CallExpression).expression;
        if (callee === node) return [up];
        return QUIET.test(callee.getText(mod.sourceFile)) ? [] : [up];
      }
      // `[loc.state]` that a hook compares.
      case k.ArrayLiteralExpression:
        return up.parent.kind === k.CallExpression && (up.parent as Ast.CallExpression).arguments.indexOf(up as Ast.Expression) > 0 &&
          /(?:^|\.)use[A-Z]\w*$/.test((up.parent as Ast.CallExpression).expression.getText(mod.sourceFile)) ? [] : [up];
      case k.JsxExpression: {
        if (up.parent.kind !== k.JsxAttribute) return childOfComponent(mod, up) && !resolve(mod, value).targets.length ? [up.parent] : [];
        const tag = (up.parent.parent.parent as Ast.JsxOpeningLikeElement).tagName;
        return tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text) ? [] : [up.parent];
      }
      case k.PropertyAccessExpression:
        return COUNTS.has((up as Ast.PropertyAccessExpression).name.text) ? [] : [up];
      // A text made of it, but for a template a function is given (`tag\`${loc.state}\``).
      case k.TemplateSpan:
        return up.parent.parent.kind === k.TaggedTemplateExpression ? [up.parent.parent] : [];
      default:
        return READS_NOTHING.some((kind) => up.kind === k[kind]) ? [] : [up];
    }
  }
  return [];
}

/** What a value may be written in without a field of it read: a test of whether it is there, a statement of its own, a type. */
const READS_NOTHING = ['TypeOfExpression', 'VoidExpression', 'DeleteExpression', 'PrefixUnaryExpression', 'PostfixUnaryExpression', 'ExpressionStatement', 'IfStatement',
  'WhileStatement', 'DoStatement', 'ForStatement', 'SwitchStatement', 'CaseClause', 'TypeQuery', 'QualifiedName'] as const satisfies readonly (keyof typeof Ast.SyntaxKind)[];

/** Whether a value between tags is a component's (`<Row>{loc.state}</Row>`), not one of an element of the page or a fragment. */
function childOfComponent(mod: ModuleAnalysis, child: Ast.Node): boolean {
  return child.parent.kind === mod.kind.JsxElement && !isIntrinsicTag(mod, (child.parent as Ast.JsxElement).openingElement.tagName);
}

/** Members of a list that tell nothing of its items. */
const COUNTS: ReadonlySet<string> = new Set(['length', 'size']);

/** Calls that read no field of what they are given, or show it to a developer. */
const QUIET = /^(?:console\.\w+|Boolean|String|Number|Array\.isArray|Object\.is)$/;

/** Whether a value cast to a type may have a field read: not a string, a number, a function. */
function mayRead(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const bare = withoutNullish(mod, type);
  if (bare.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter | TypeFlags.Union | TypeFlags.Intersection)) return true;
  return !!(bare.flags & (TypeFlags.Object | TypeFlags.NonPrimitive)) && !mod.facts.callSignaturesOf(bare).length;
}

/** Where what a member holds is used, there or in the members it is handed on to. */
function useOf(gift: LooseMember, uses: readonly LooseUse[]): LooseUse | undefined {
  const members: LooseMember[] = [gift];
  for (const member of members) {
    for (const use of uses) {
      if (!sameMember(member, use)) continue;
      if (!use.into) return use;
      const { into } = use;
      if (!members.some((each) => sameMember(each, into))) members.push(into);
    }
  }
  return undefined;
}

/** The uses of what `gifts` put, also in the members it is handed on to; `usesIn` finds those of some members in the modules looked at. */
export function usesOfGifts(gifts: readonly LooseMember[], usesIn: (members: readonly LooseMember[]) => readonly LooseUse[]): readonly LooseUse[] {
  const out: LooseUse[] = [];
  const known = [...gifts];
  for (let next: readonly LooseMember[] = gifts; next.length;) {
    const found = usesIn(next);
    out.push(...found);
    next = found.flatMap(({ into }) => {
      if (!into || known.some((each) => sameMember(each, into))) return [];
      known.push(into);
      return [into];
    });
  }
  return out;
}

/** TACTIQL1007 at each of `gifts` whose member some of `uses` use. */
export function looseMemberErrors(mod: ModuleAnalysis, gifts: readonly LooseGift[], uses: readonly LooseUse[]): Diagnostic[] {
  const said = new Set<Ast.Node>();
  // (Taken out of a container where another error is said already, `(cache.get(id) as { slug: string }).slug`: one mistake, one error.)
  const lines = new Set(mod.diagnostics.flatMap((each) => (each.severity === 'error' ? [each.line] : [])));
  const unsaid = uses.filter((use) => !use.container || use.file !== mod.file || !lines.has(use.line));
  return gifts.flatMap((gift) => {
    // (Data another error is about already is not fetched by what is written there either.)
    const { pos, end } = gift.node;
    if (said.has(gift.node) || mod.diagnostics.some((each) => each.severity === 'error' && each.start >= pos && each.start < end)) return [];
    if (gift.container && looselyReported(mod, gift.container)) return [];
    const use = useOf(gift, unsaid);
    if (!use) return [];
    said.add(gift.node);
    const { node, name, typed, typenames } = gift;
    const types = typenames.join(' | ');
    const data = shortText(mod, node);
    const where = use.file === mod.file ? `line ${use.line}` : use.at;
    return [diagnosticAt(mod, 'error', codes.slotNotTraceable, node.getStart(mod.sourceFile), node.end,
      `"${data}" is ${types} data put into "${name}", typed ${typed}, which says nothing of its fields, and "${use.text}" (${where}) takes it from there: ` +
        `the compiler does not follow the data through ${gift.container ? 'it' : 'that member'}, so what is read of it is not fetched. Type "${name}" with the data's type (${types}), ` +
        'or put in a plain object of the fields that are read.',
      { recipe: 'type-the-member' })];
  });
}

/** What this module puts into such a member and takes out of it itself. */
export function ownLooseMembers(mod: ModuleAnalysis): Diagnostic[] {
  if (!looseNames(mod).size && !mod.keptLoosely.length) return [];
  const { gifts: put, typed } = looseGifts(mod, (name) => looseName(mod, name));
  const gifts = typed.size ? [...put, ...widenedGifts(mod, typed)] : put;
  return gifts.length ? looseMemberErrors(mod, gifts, usesOfGifts(gifts, (members) => looseUses(mod, members))) : [];
}
