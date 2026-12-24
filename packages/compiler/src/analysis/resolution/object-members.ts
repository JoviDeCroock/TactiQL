/**
 * What is read of a member of a value: the field of schema data, the value the code wrote under that name, or either.
 */
import { ANY_FIELD, type Target, type Value } from '../analysis-types.ts';
import { dedupeTargets, oneOfEach, writtenAs } from '../analyze-functions.ts';
import { CYCLE, EMPTY, REPORTED } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { keyOf } from '../../shared/node-keys.ts';
import { framed, type Lazy } from '../../checker/text-reads.ts';
import { NullReads } from './null-reads.ts';

export abstract class ObjectMembers extends NullReads {
  /** Bumped whenever a state still being worked out is read before all of it is known (see `heldState`). */
  protected heldPartials = 0;
  /** The states of `useState` whose values are being worked out (see `heldState`). */
  protected statesResolving = new Map<string, Value>();
  /** Whether bindings set from their own value are being resolved in rounds (see `resolveDeclaration`). */
  protected inRounds = false;

  /** How often a field written anew was read before all of it was known: what is made of it is not kept as complete. */
  protected anewPartials = 0;
  /** The fields written anew being worked out together, as a binding set from its own value is (see `resolveDeclaration`). */
  private writing: { known: ReadonlyMap<Ast.Node | Lazy<Value>, Value>; found: Map<Ast.Node | Lazy<Value>, Value>; again: Set<Ast.Node | Lazy<Value>> } | undefined;
  /** `ref.current` of a `const ref = useRef(...)` set and read in one component: one more name for what it is given (in `HeldState`). */
  protected abstract heldRef(variable: Ast.VariableDeclaration): Value | undefined;
  protected abstract refChangedInPlace(variable: Ast.VariableDeclaration): boolean;

  /** Says that data goes one level further down each time what is at `at` runs (in `HeldState`). */
  protected abstract reportEndless(name: string, at: Ast.Node): void;

  protected resolveMember(access: Ast.Node, receiver: Ast.Node, name: string): Value {
    const type = this.typeAt(receiver);
    const typenames = this.facts.direct(type);
    if (typenames.length) {
      if (name !== '__typename' && !typenames.some((typename) => this.schema.field(typename, name))) {
        // A member the code gave a copy of the data (`owner` of `{ ...todo, owner: viewer }`, also of a list of them): what it is written as.
        const added = this.mayCarry(access) ? this.addedMember(this.resolve(receiver), name) : undefined;
        if (added) return added;
        // `Todo & { name: string }`: the property is typed, but no schema type the value is has it.
        if (!this.schema.isFieldName(name) || !this.facts.propertySymbol(this.checker.getNonNullableType(type), name)) return EMPTY;
        return this.impossibleRead(this.resolve(receiver), access, receiver, name, typenames);
      }
      const { cycles, heldPartials, unknownYet } = this;
      const base = this.resolve(receiver);
      // Read inside what sets the binding it is read of (`t = list.find((r) => r.id === t.id) ?? t`), before all of it is
      // known: judged where the read is resolved for itself, once it is. (A state read before it was known, and known by now,
      // is not partial: `draft.text` of a hook's state, worked out for this read.)
      const partial = (this.inRounds && this.cycles !== cycles) || (this.heldPartials !== heldPartials && this.statesResolving.size > 0);
      if (partial && !base.targets.length) return this.unknownYet !== unknownYet && this.saysNothingYet(base) ? CYCLE : base.why ? { targets: EMPTY.targets, why: base.why } : EMPTY;
      if (!base.targets.length) {
        // An object the code writes of plain values, annotated with a schema type: nothing to fetch (see `ownObject`).
        const own = base.why ? undefined : this.ownObject(receiver);
        if (own === true) return EMPTY;
        this.untraceable(receiver, own ?? base.why, access, name, base.lost);
        // What is read from data whose error is reported already only repeats it.
        return base.why === REPORTED ? { targets: EMPTY.targets, why: REPORTED } : EMPTY;
      }
      // A type the targets cannot be (`isUser(todo)` on a Todo): reading it selects nothing.
      if (name !== '__typename' && !base.targets.some((target) =>
        this.schema.possibleTypes(target.set.type).some((typename) => typenames.includes(typename) && this.schema.field(typename, name)))) {
        if (partial) return CYCLE;
        return this.impossibleRead(base, access, receiver, name, typenames);
      }
      const field = this.fieldValue(this.selectField(base.targets, typenames, name, access), access);
      // (And an object written in a copy of the data, `{ ...todo, author: { ...todo.author, todos: others } }`, by its members.)
      const written = this.writtenAnew(base.targets, name);
      return written?.members || written?.lazy || written?.computed ? this.mergeLost([written, field]) : field;
    }
    // A member the project adds to a library type (a getter of a patched prototype): its code is not seen.
    if (access.kind === this.kind.PropertyAccessExpression && this.reportAddedMember(access as Ast.PropertyAccessExpression)) {
      return { targets: EMPTY.targets, why: REPORTED };
    }
    const base = this.resolve(receiver);
    // Schema data a container gave back typed loosely, read by a field's name through a type of the code's (`as { author:
    // ... }`): the field is the data's, and not fetched (see `heldLoosely`).
    if (!base.targets.length && base.why && this.looseWhys.has(base.why) && this.schema.isFieldName(name)) {
      this.untraceable(receiver, base.why, access, name, base.lost);
      return { targets: EMPTY.targets, why: REPORTED };
    }
    const member = this.memberOf(base, name, access, receiver);
    if (!member.targets.length && this.schema.isFieldName(name) && this.takenForNull(receiver, type)) {
      this.untraceable(receiver, `the type checker takes "${this.text(receiver)}" for null here, as it does not see what another function assigns to it. ` +
        `Assign it in a loop of this function (for...of), or name its type where it is read (${this.text(receiver)} as ` +
        `${this.checker.typeToString(this.typeAt((this.declarationOf(this.skipOuter(receiver)) as Ast.VariableDeclaration).name))})`, access, name);
      return { targets: EMPTY.targets, why: REPORTED };
    }
    // Narrowed to `never` (`isUser(todo)` with a Todo): the checker says so too, but a
    // field read there must not be fetched for nothing silently.
    if (type.flags & this.host.backend.sync.TypeFlags.Never && !member.targets.length && this.schema.isFieldName(name)) {
      return this.impossibleRead(base, access, receiver, name, undefined);
    }
    const refOf = (): Ast.Node | undefined =>
      name === 'current' && this.skipOuter(receiver).kind === this.kind.Identifier ? this.declarationOf(this.skipOuter(receiver)) : undefined;
    if (!member.targets.length && !member.param && !member.members && !member.lazy && (name === 'current' || name === 'value')) {
      // A ref or a store: whatever it holds was put there in some earlier render. (Declared by a library, React's
      // `RefObject`: a property of that name of the project's own type, `{ value: Todo }`, is no ref.)
      const symbol = access.kind === this.kind.PropertyAccessExpression ? this.symbolAt((access as Ast.PropertyAccessExpression).name) : undefined;
      const declared = !symbol || !symbol.declarations.length || symbol.declarations.some((handle) => isExternalPath(handle.path));
      // `ref.current` of a `const ref = useRef(...)` of a component set and read there: what is assigned to it (see `heldRef`).
      const ref = declared ? refOf() : undefined;
      const held = ref?.kind === this.kind.VariableDeclaration ? this.heldRef(ref as Ast.VariableDeclaration) : undefined;
      if (held) return held;
      if (declared && (this.carriedAt(access).length || this.typeHolds(this.typeAt(access)))) {
        // Unless what it is read from cannot be traced for a reason of its own (`set.values().next().value`).
        return { targets: EMPTY.targets, why: member.why ?? base.why ?? this.acrossRenders(`"${this.text(access)}"`) };
      }
    } else if (name === 'current' && (member.targets.length || member.members || member.lazy)) {
      // What a ref of a component holds, read as what it was made with (`useRef({ list: [...todos] })`): unless it is
      // changed in place somewhere (`ref.current.list.push(todo)`), which that would not show (see `refChangedInPlace`).
      const ref = refOf();
      if (ref?.kind === this.kind.VariableDeclaration && this.refChangedInPlace(ref as Ast.VariableDeclaration)) {
        return { targets: EMPTY.targets, why: this.acrossRenders(`"${this.text(access)}"`) };
      }
    }
    return member;
  }

  /** Whether an expression's type is schema data or holds some. */
  protected mayCarry(node: Ast.Node): boolean {
    return this.carriedAt(node).length > 0 || this.typeHolds(this.withoutNullish(this.typeAt(node)));
  }

  /** What a copy of schema data has under a name that is no field of it (`owner` of `{ ...todo, owner: viewer }`). */
  protected addedMember(base: Value, name: string): Value | undefined {
    const nodes = base.members?.get(name);
    return nodes ? this.union(nodes) : base.lazy?.get(name)?.() ?? this.writtenAnew(base.targets, name);
  }

  /** What copies of schema data write a field as (`author` of `{ ...todo, author: other.author }`, see `Target.written`). */
  protected writtenAnew(targets: readonly Target[], name: string): Value | undefined {
    const gets = oneOfEach(targets.flatMap(({ written }) => [...(written?.get(name) ?? []), ...(written?.get(ANY_FIELD) ?? [])]));
    if (!gets.length) return undefined;
    const values = gets.map((get) => this.anewValue(get)).filter((value) => value !== CYCLE);
    return values.length ? this.mergeLost(values) : undefined;
  }

  /**
   * What one field is written as. One that reads itself (`todo = { ...todo, author: todo.author.todos[0].author }`) gives
   * what the round before found, and is resolved again until a round adds nothing, or as many times as there are such
   * fields. Written again in a loop or a handler it goes one level further down each time: an error (see `reportEndless`).
   */
  private anewValue(get: Lazy<Value>): Value {
    if (this.writing) return this.writtenInRound(get, this.writing);
    const { resolving, heldPartials } = this;
    const size = (values: ReadonlyMap<unknown, Value>) => [...values.values()].reduce((sum, value) => sum + dedupeTargets(value.targets).length, 0);
    let known: ReadonlyMap<Ast.Node | Lazy<Value>, Value> = new Map();
    this.resolving = new Set(['']);
    try {
      for (let count = 1; ; count++) {
        const round = this.writing = { known, found: new Map<Ast.Node | Lazy<Value>, Value>(), again: new Set<Ast.Node | Lazy<Value>>() };
        const value = this.writtenInRound(get, round);
        if (!round.again.size) return value;
        const grown = size(round.found) > size(known);
        const at = grown && count >= round.again.size && !this.inRounds ?
          [...round.again].find((key): key is Ast.Node => typeof key !== 'function' && this.writtenAgain(key)) : undefined;
        if (grown && (count < round.again.size || (at && count <= round.again.size + 2))) {
          known = round.found;
          continue;
        }
        if (at) this.reportEndless(this.text(at), at);
        // Complete: what each is written as is kept, also where the expression is resolved for itself.
        if (!this.inRounds && this.heldPartials === heldPartials) {
          for (const [key, found] of round.found) {
            if (typeof key === 'function' || found === CYCLE) continue;
            this.values.set(keyOf(key), found);
            this.anewSettled.add(keyOf(key));
          }
        }
        return value;
      }
    } finally {
      this.writing = undefined;
      this.resolving = resolving;
    }
  }

  private writtenInRound(get: Lazy<Value>, round: NonNullable<typeof this.writing>): Value {
    const key = writtenAs.get(get) ?? get;
    const found = round.found.get(key);
    if (found) {
      this.cycles++;
      if (found !== CYCLE) {
        if (round.again.size) this.anewPartials++;
        return found;
      }
      round.again.add(key);
      this.anewPartials++;
      const before = round.known.get(key);
      if (!before) this.unknownYet++;
      return before ?? CYCLE;
    }
    round.found.set(key, CYCLE);
    const value = get();
    round.found.set(key, value);
    return value;
  }

  /** Whether an object that writes a field may be made more than once: in a loop, or in a function other than the one that keeps it (`todo = { ... }` of a `let` there). */
  private writtenAgain(at: Ast.Node): boolean {
    const k = this.kind;
    let kept: Ast.Node | undefined;
    for (let node = at.parent; node; node = node.parent) {
      if ([k.ForStatement, k.ForInStatement, k.ForOfStatement, k.WhileStatement, k.DoStatement].includes(node.kind)) return true;
      if (!kept && this.isAssignment(node) && node.left.kind === k.Identifier) kept = this.declarationOf(node.left);
      if (this.isFunctionBoundary(node)) return !kept || !(kept.pos >= node.pos && kept.end <= node.end);
    }
    return false;
  }

  protected writtenTargets(targets: readonly Target[], name: string, access: Ast.Node): readonly Target[] {
    const written = this.writtenAnew(targets, name);
    if (written?.why && !written.targets.length && !this.inRounds) this.untraceable(access, written.why, access, name, written.lost);
    return written?.targets ?? [];
  }

  /** Targets of a value that also has members: each with those that write an object field of its type anew (see `Target.written`). */
  protected withWritten(targets: readonly Target[], members: Value['members'], lazy?: Value['lazy'], computed?: Value['computed']): readonly Target[] {
    if (!targets.length || !(members?.size || lazy?.size || computed?.length)) return targets;
    const byType = new Map<string, NonNullable<Target['written']> | undefined>();
    // (A name the schema's type does not have is the code's own, kept where what it is written as may hold data.)
    const added = (name: string) => lazy?.has(name) || (members?.get(name) ?? []).some((node) => this.mayCarry(node));
    const writtenOn = (type: string) => {
      const objects = (name: string) => this.schema.possibleTypes(type).some((typename) => {
        const field = this.schema.field(typename, name);
        return field ? !!this.schema.compositeFieldType(field) : added(name);
      });
      const written = new Map<string, readonly Lazy<Value>[]>();
      for (const [name, nodes] of members ?? []) if (objects(name)) {
        const get = framed(() => this.union(nodes));
        if (nodes[0]) writtenAs.set(get, nodes[0]);
        written.set(name, [get]);
      }
      for (const [name, get] of lazy ?? []) if (objects(name)) written.set(name, [...(written.get(name) ?? []), get]);
      for (const { key, get } of computed ?? []) {
        const names = key && this.keysOf(key, key, false);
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
}
