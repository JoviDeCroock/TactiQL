/**
 * What is read of a member of a value: the field of schema data, the value the code wrote under that name, or either.
 */
import { ANY_FIELD, type Target, type Value } from '../analysis-types.ts';
import { dedupeTargets, oneOfEach, writtenAs } from '../analyze-functions.ts';
import { CYCLE, EMPTY, REPORTED } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { keyOf } from '../../shared/node-keys.ts';
import { framed, OwedSet, type Lazy } from '../../checker/text-reads.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { declarationOf, symbolAt, typeAt } from '../checker-access.ts';
import { mergeLost, resolve, saysNothingYet, union } from './traced-values.ts';
import { impossibleRead, takenForNull } from './null-reads.ts';
import { ownObject } from './written-objects.ts';
import { untraceable } from './untraced-reasons.ts';
import { fieldValue } from '../bindings/parameters.ts';
import { selectField } from '../selections.ts';
import { reportAddedMember } from '../queries-as-signals.ts';
import { memberOf } from './member-types.ts';
import { isFunctionBoundary, skipOuter, textOf } from '../syntax-helpers.ts';
import { heldRef, reportEndless } from '../bindings/held-state.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { typeHolds } from '../returns/summaries.ts';
import { acrossRenders } from '../returns/settled-bindings.ts';
import { refChangedInPlace } from '../bindings/state-changes.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { isAssignment } from '../bindings/assignments.ts';
import { keysOf } from './read-keys.ts';

export function resolveMember(mod: ModuleAnalysis, access: Ast.Node, receiver: Ast.Node, name: string): Value {
  const type = typeAt(mod, receiver);
  const typenames = mod.facts.direct(type);
  if (typenames.length) {
    if (name !== '__typename' && !typenames.some((typename) => mod.schema.field(typename, name))) {
      // A member the code gave a copy of the data (`owner` of `{ ...todo, owner: viewer }`, also of a list of them): what it is written as.
      const added = mayCarry(mod, access) ? addedMember(mod, resolve(mod, receiver), name) : undefined;
      if (added) return added;
      // `Todo & { name: string }`: the property is typed, but no schema type the value is has it.
      if (!mod.schema.isFieldName(name) || !mod.facts.propertySymbol(mod.checker.getNonNullableType(type), name)) return EMPTY;
      return impossibleRead(mod, resolve(mod, receiver), access, receiver, name, typenames);
    }
    const { cycles, heldPartials, unknownYet } = mod;
    const base = resolve(mod, receiver);
    // Read inside what sets the binding it is read of (`t = list.find((r) => r.id === t.id) ?? t`), before all of it is
    // known: judged where the read is resolved for itself, once it is. (A state read before it was known, and known by now,
    // is not partial: `draft.text` of a hook's state, worked out for this read.)
    const partial = (mod.inRounds && mod.cycles !== cycles) || (mod.heldPartials !== heldPartials && mod.statesResolving.size > 0);
    if (partial && !base.targets.length) return mod.unknownYet !== unknownYet && saysNothingYet(mod, base) ? CYCLE : base.why ? { targets: EMPTY.targets, why: base.why } : EMPTY;
    if (!base.targets.length) {
      // An object the code writes of plain values, annotated with a schema type: nothing to fetch (see `ownObject`).
      const own = base.why ? undefined : ownObject(mod, receiver);
      if (own === true) return EMPTY;
      untraceable(mod, receiver, own ?? base.why, access, name, base.lost);
      // What is read from data whose error is reported already only repeats it.
      return base.why === REPORTED ? { targets: EMPTY.targets, why: REPORTED } : EMPTY;
    }
    // A type the targets cannot be (`isUser(todo)` on a Todo): reading it selects nothing.
    if (name !== '__typename' && !base.targets.some((target) =>
      mod.schema.possibleTypes(target.set.type).some((typename) => typenames.includes(typename) && mod.schema.field(typename, name)))) {
      if (partial) return CYCLE;
      return impossibleRead(mod, base, access, receiver, name, typenames);
    }
    const field = fieldValue(mod, selectField(mod, base.targets, typenames, name, access), access);
    // (And an object written in a copy of the data, `{ ...todo, author: { ...todo.author, todos: others } }`, by its members.)
    const written = writtenAnew(mod, base.targets, name);
    return written?.members || written?.lazy || written?.computed ? mergeLost(mod, [written, field]) : field;
  }
  // A member the project adds to a library type (a getter of a patched prototype): its code is not seen.
  if (access.kind === mod.kind.PropertyAccessExpression && reportAddedMember(mod, access as Ast.PropertyAccessExpression)) {
    return { targets: EMPTY.targets, why: REPORTED };
  }
  const base = resolve(mod, receiver);
  // Schema data a container gave back typed loosely, read by a field's name through a type of the code's (`as { author:
  // ... }`): the field is the data's, and not fetched (see `heldLoosely`).
  if (!base.targets.length && base.why && mod.looseWhys.has(base.why) && mod.schema.isFieldName(name)) {
    untraceable(mod, receiver, base.why, access, name, base.lost);
    return { targets: EMPTY.targets, why: REPORTED };
  }
  const member = memberOf(mod, base, name, access, receiver);
  if (!member.targets.length && mod.schema.isFieldName(name) && takenForNull(mod, receiver, type)) {
    untraceable(mod, receiver, `the type checker takes "${textOf(mod, receiver)}" for null here, as it does not see what another function assigns to it. ` +
      `Assign it in a loop of this function (for...of), or name its type where it is read (${textOf(mod, receiver)} as ` +
      `${mod.checker.typeToString(typeAt(mod, (declarationOf(mod, skipOuter(mod, receiver)) as Ast.VariableDeclaration).name))})`, access, name);
    return { targets: EMPTY.targets, why: REPORTED };
  }
  // Narrowed to `never` (`isUser(todo)` with a Todo): the checker says so too, but a
  // field read there must not be fetched for nothing silently.
  if (type.flags & mod.host.backend.sync.TypeFlags.Never && !member.targets.length && mod.schema.isFieldName(name)) {
    return impossibleRead(mod, base, access, receiver, name, undefined);
  }
  const refOf = (): Ast.Node | undefined =>
    name === 'current' && skipOuter(mod, receiver).kind === mod.kind.Identifier ? declarationOf(mod, skipOuter(mod, receiver)) : undefined;
  if (!member.targets.length && !member.param && !member.members && !member.lazy && (name === 'current' || name === 'value')) {
    // A ref or a store: whatever it holds was put there in some earlier render. (Declared by a library, React's
    // `RefObject`: a property of that name of the project's own type, `{ value: Todo }`, is no ref.)
    const symbol = access.kind === mod.kind.PropertyAccessExpression ? symbolAt(mod, (access as Ast.PropertyAccessExpression).name) : undefined;
    const declared = !symbol || !symbol.declarations.length || symbol.declarations.some((handle) => isExternalPath(handle.path));
    // `ref.current` of a `const ref = useRef(...)` of a component set and read there: what is assigned to it (see `heldRef`).
    const ref = declared ? refOf() : undefined;
    const held = ref?.kind === mod.kind.VariableDeclaration ? heldRef(mod, ref as Ast.VariableDeclaration) : undefined;
    if (held) return held;
    if (declared && (carriedAt(mod, access).length || typeHolds(mod, typeAt(mod, access)))) {
      // Unless what it is read from cannot be traced for a reason of its own (`set.values().next().value`).
      return { targets: EMPTY.targets, why: member.why ?? base.why ?? acrossRenders(mod, `"${textOf(mod, access)}"`) };
    }
  } else if (name === 'current' && (member.targets.length || member.members || member.lazy)) {
    // What a ref of a component holds, read as what it was made with (`useRef({ list: [...todos] })`): unless it is
    // changed in place somewhere (`ref.current.list.push(todo)`), which that would not show (see `refChangedInPlace`).
    const ref = refOf();
    if (ref?.kind === mod.kind.VariableDeclaration && refChangedInPlace(mod, ref as Ast.VariableDeclaration)) {
      return { targets: EMPTY.targets, why: acrossRenders(mod, `"${textOf(mod, access)}"`) };
    }
  }
  return member;
}

/** Whether an expression's type is schema data or holds some. */
export function mayCarry(mod: ModuleAnalysis, node: Ast.Node): boolean {
  return carriedAt(mod, node).length > 0 || typeHolds(mod, withoutNullish(mod, typeAt(mod, node)));
}

/** What a copy of schema data has under a name that is no field of it (`owner` of `{ ...todo, owner: viewer }`). */
export function addedMember(mod: ModuleAnalysis, base: Value, name: string): Value | undefined {
  const nodes = base.members?.get(name);
  return nodes ? union(mod, nodes) : base.lazy?.get(name)?.() ?? writtenAnew(mod, base.targets, name);
}

/** What copies of schema data write a field as (`author` of `{ ...todo, author: other.author }`, see `Target.written`). */
export function writtenAnew(mod: ModuleAnalysis, targets: readonly Target[], name: string): Value | undefined {
  const gets = oneOfEach(targets.flatMap(({ written }) => [...(written?.get(name) ?? []), ...(written?.get(ANY_FIELD) ?? [])]));
  if (!gets.length) return undefined;
  const values = gets.map((get) => anewValue(mod, get)).filter((value) => value !== CYCLE);
  return values.length ? mergeLost(mod, values) : undefined;
}

/**
 * What one field is written as. One that reads itself (`todo = { ...todo, author: todo.author.todos[0].author }`) gives
 * what the round before found, and is resolved again until a round adds nothing, or as many times as there are such
 * fields. Written again in a loop or a handler it goes one level further down each time: an error (see `reportEndless`).
 */
function anewValue(mod: ModuleAnalysis, get: Lazy<Value>): Value {
  if (mod.writing) return writtenInRound(mod, get, mod.writing);
  const { resolving, heldPartials } = mod;
  const size = (values: ReadonlyMap<unknown, Value>) => [...values.values()].reduce((sum, value) => sum + dedupeTargets(value.targets).length, 0);
  let known: ReadonlyMap<Ast.Node | Lazy<Value>, Value> = new Map();
  mod.resolving = new OwedSet(['']);
  try {
    for (let count = 1; ; count++) {
      const round = mod.writing = { known, found: new Map<Ast.Node | Lazy<Value>, Value>(), again: new Set<Ast.Node | Lazy<Value>>() };
      const value = writtenInRound(mod, get, round);
      if (!round.again.size) return value;
      const grown = size(round.found) > size(known);
      const at = grown && count >= round.again.size && !mod.inRounds ?
        [...round.again].find((key): key is Ast.Node => typeof key !== 'function' && writtenAgain(mod, key)) : undefined;
      if (grown && (count < round.again.size || (at && count <= round.again.size + 2))) {
        known = round.found;
        continue;
      }
      if (at) reportEndless(mod, textOf(mod, at), at);
      // Complete: what each is written as is kept, also where the expression is resolved for itself.
      if (!mod.inRounds && mod.heldPartials === heldPartials) {
        for (const [key, found] of round.found) {
          if (typeof key === 'function' || found === CYCLE) continue;
          mod.values.set(keyOf(key), found);
          mod.anewSettled.add(keyOf(key));
        }
      }
      return value;
    }
  } finally {
    mod.writing = undefined;
    mod.resolving = resolving;
  }
}

function writtenInRound(mod: ModuleAnalysis, get: Lazy<Value>, round: NonNullable<typeof mod.writing>): Value {
  const key = writtenAs.get(get) ?? get;
  const found = round.found.get(key);
  if (found) {
    mod.cycles++;
    if (found !== CYCLE) {
      if (round.again.size) mod.anewPartials++;
      return found;
    }
    round.again.add(key);
    mod.anewPartials++;
    const before = round.known.get(key);
    if (!before) mod.unknownYet++;
    return before ?? CYCLE;
  }
  round.found.set(key, CYCLE);
  const value = get();
  round.found.set(key, value);
  return value;
}

/** Whether an object that writes a field may be made more than once: in a loop, or in a function other than the one that keeps it (`todo = { ... }` of a `let` there). */
function writtenAgain(mod: ModuleAnalysis, at: Ast.Node): boolean {
  const k = mod.kind;
  let kept: Ast.Node | undefined;
  for (let node = at.parent; node; node = node.parent) {
    if ([k.ForStatement, k.ForInStatement, k.ForOfStatement, k.WhileStatement, k.DoStatement].includes(node.kind)) return true;
    if (!kept && isAssignment(mod, node) && node.left.kind === k.Identifier) kept = declarationOf(mod, node.left);
    if (isFunctionBoundary(mod, node)) return !kept || !(kept.pos >= node.pos && kept.end <= node.end);
  }
  return false;
}

export function writtenTargets(mod: ModuleAnalysis, targets: readonly Target[], name: string, access: Ast.Node): readonly Target[] {
  const written = writtenAnew(mod, targets, name);
  if (written?.why && !written.targets.length && !mod.inRounds) untraceable(mod, access, written.why, access, name, written.lost);
  return written?.targets ?? [];
}

/** Targets of a value that also has members: each with those that write an object field of its type anew (see `Target.written`). */
export function withWritten(mod: ModuleAnalysis, targets: readonly Target[], members: Value['members'], lazy?: Value['lazy'], computed?: Value['computed']): readonly Target[] {
  if (!targets.length || !(members?.size || lazy?.size || computed?.length)) return targets;
  const byType = new Map<string, NonNullable<Target['written']> | undefined>();
  // (A name the schema's type does not have is the code's own, kept where what it is written as may hold data.)
  const added = (name: string) => lazy?.has(name) || (members?.get(name) ?? []).some((node) => mayCarry(mod, node));
  const writtenOn = (type: string) => {
    const objects = (name: string) => mod.schema.possibleTypes(type).some((typename) => {
      const field = mod.schema.field(typename, name);
      return field ? !!mod.schema.compositeFieldType(field) : added(name);
    });
    const written = new Map<string, readonly Lazy<Value>[]>();
    for (const [name, nodes] of members ?? []) if (objects(name)) {
      const get = framed(() => union(mod, nodes));
      if (nodes[0]) writtenAs.set(get, nodes[0]);
      written.set(name, [get]);
    }
    for (const [name, get] of lazy ?? []) if (objects(name)) written.set(name, [...(written.get(name) ?? []), get]);
    for (const { key, get } of computed ?? []) {
      const names = key && keysOf(mod, key, key, false);
      for (const name of names ?? [ANY_FIELD]) if (name === ANY_FIELD || objects(name)) written.set(name, [...(written.get(name) ?? []), get]);
    }
    return written.size ? written : undefined;
  };
  return targets.map((target) => {
    const { type } = target.set;
    if (!byType.has(type)) byType.set(type, writtenOn(type));
    const written = byType.get(type);
    return written ? dedupeTargets([target, { ...target, written }])[0]! : target;
  });
}

