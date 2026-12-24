/**
 * What a call gives back by the summary: the data itself, a field of it, a list of it, or something made beside it.
 */
import type { Lost, Returned, ReturnStep } from '../analysis-results.ts';
import { ANY_FIELD, type ComputedMember, type FnNode, type Target, type Value } from '../analysis-types.ts';
import { dependsOnVariable, lazyValue, within } from '../analyze-functions.ts';
import { CALLED, COMPUTED, EMPTY, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import type { Called, Effects, Unresolved } from '../generic-effects.ts';
import { type FragmentIR, type SelectionSet } from '../../ir.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { Lazy } from '../../checker/text-reads.ts';
import { Summaries } from './summaries.ts';

export abstract class ReturnedValues extends Summaries {
  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** Whether a node is a call, with no arguments, of a parameter of `fn` that it never assigns (`make()`) (in `Sinks`). */
  protected abstract calledParameter(node: Ast.Node, fn: FnNode): boolean;
  /** What a function of this module does with data at parameter `index` of a type parameter (`items` true: a list of it), as `checkBody` finds it, symbolic in the keys its other parameters are given. Kept per function: each call binds it (in `GenericSummaries`). */
  abstract genericEffects(fn: FnNode, index: number, items: boolean, depth: number, called?: Called): Effects | undefined;
  /** Where a function of the project takes data at a position of one of its own type parameters: as the value (`row: T`) or as the items of a list (`items: readonly T[]`). Undefined anywhere else, where its parameter's type says what it reads (in `GenericCalls`). */
  protected abstract genericFlow(fn: FnNode, index: number, rest?: boolean): { index: number; items: boolean } | undefined;
  /** What a call of a generic function of the project returns where its summary loses the data (`groupBy(todos, key)` returning a `Record` it fills, `keyBy`): when its body confirms that each value it returns is an item it was given, a list or a container of them that it made and put nothing else into (see `checkBody`), the result holds the items of what the call passes there, and nothing else. Undefined when any use of the data in the body is not accounted for, or a value it returns is not one of those (in `Sinks`). */
  protected abstract heldResult(call: Ast.CallExpression, fn: FnNode): Value | undefined;
  /** What a call names directly, including through an import (in `Consumers`). */
  protected abstract directCallee(call: Ast.CallExpression | Ast.TaggedTemplateExpression): Ast.Node | undefined;
  /** The fragment a direct call reads what `fn` returns at a member path through (`split` (in `Consumers`). */
  protected abstract consumerFragment(call: Ast.CallExpression | Ast.TaggedTemplateExpression, fn: FnNode, path: readonly string[], on: string, split?: true): FragmentIR | undefined;

  protected returned(
    fn: FnNode,
    name: string,
    value: Value,
    carried: boolean,
    node: Ast.Node,
    path: readonly string[],
    depth: number,
    out: Returned[],
  ): void {
    const opaque = (why: string, lost?: Lost) => void out.push(lost ? { kind: 'opaque', why, lost } : { kind: 'opaque', why });
    if (value.why === REPORTED) return opaque(REPORTED);
    let own = false;
    for (const target of value.targets) {
      const root = target.root;
      // Data of an operation this module starts, or that a function it calls returns (a
      // consumer fragment): callers read it through consumer fragments of their own.
      if (root.kind === 'operation' || (root.kind === 'fragment' && this.consumers.has(root))) {
        let byPath = this.ownReturns.get(keyOf(fn));
        if (!byPath) this.ownReturns.set(keyOf(fn), (byPath = new Map()));
        const pathKey = path.join('.');
        let entry = byPath.get(pathKey);
        if (!entry) byPath.set(pathKey, (entry = { path, targets: [], site: node }));
        if (!entry.targets.includes(target)) entry.targets.push(target);
        own = true;
        continue;
      }
      const owned = root.kind === 'fragment' && this.fragmentFns.get(root) === fn;
      const slot = owned ? this.entryOf(fn)?.slots.find((candidate) => candidate.fragment === root.name) : undefined;
      const steps = slot && this.stepsTo(root.set, target.set);
      if (!slot || !steps) {
        // State a hook keeps, set by a function it hands out with what that function is given.
        const other = root.kind === 'fragment' ? this.fragmentFns.get(root) : undefined;
        const taken = other && !same(other, fn) && within(other, fn) ? this.entryOf(other)?.slots.find((candidate) => candidate.fragment === root.name) : undefined;
        const parameter = taken && other!.parameters[taken.index];
        // A closure over the data of the function around it (`const who = () => todo.author`): what to write instead.
        const around = !parameter && other && !same(other, fn) && within(fn, other) ? this.entryOf(other)?.slots.find((candidate) => candidate.fragment === root.name) : undefined;
        const aroundName = around && other!.parameters[around.index]!.name;
        const held = around && [aroundName!.kind === this.kind.Identifier ? this.text(aroundName!) : undefined, ...around.path].filter((part) => part !== undefined).join('.');
        opaque(parameter
          ? `"${name}" may return what a function written in it is given ("${this.shortText(parameter.name)}", at ${this.host.position(other!)}), and the compiler does not follow that to where the function is called. ` +
            `Keep the id of the object in "${name}" and look it up in the query's data where it is read, or keep plain values, one for each field that is edited`
          : held
            ? `"${name}" returns data of "${held}", which it takes from the function around it, not through its parameters, and the compiler ` +
              `follows what a function returns only from what it is given. Read the fields of "${held}" where "${name}" is called, or give ` +
              `"${name}" the data as a parameter and pass it there: const ${name} = (data: ${around!.on}) => ...; ${name}(${held})`
            : `"${name}" returns data it does not get through its parameters`);
        continue;
      }
      const variable = steps.find((step) => step.args.some(dependsOnVariable));
      if (variable) {
        // (Passing constants does not help: the arguments are its parameters wherever it is called.)
        opaque(`"${name}" returns a field read with arguments that depend on its parameters ("${variable.name}"). Read "${variable.name}" ` +
          `where "${name}" is called, in place of the call, or give it arguments in "${name}" that do not depend on its parameters`);
        continue;
      }
      out.push({ kind: 'slot', index: slot.index, path: slot.path, steps });
    }
    if (own) out.push({ kind: 'query', on: '' });
    if (value.param) {
      if (same(value.param.fn, fn)) out.push({ kind: 'slot', index: value.param.index, path: value.param.path, steps: [] });
      else {
        // A function written in it, handed out (`const { paginate } = usePages()`): what a call of it returns is followed
        // where it is called by name, in the function that writes it.
        const handed = within(value.param.fn, fn) ? this.functionName(value.param.fn) : undefined;
        opaque(handed
          ? `"${name}" returns "${handed}", a function written in it, and the compiler follows what such a function returns of the ` +
            `data it is given only where it is called by name in the function that writes it. Write "${handed}" at module level, ` +
            `with what it takes from "${name}" as a parameter, and call it by name: ${handed}(data, ...)`
          : `"${name}" returns an object it does not get through its parameters`);
      }
    }
    // Fields a copy of the data writes anew where the value has no members of its own (`Object.assign({}, todo, { author })`, a
    // list of such copies, see `Target.written`): what they are written as is what the caller reads there.
    const anew = new Set(value.targets.flatMap(({ written }) => [...written?.keys() ?? []]).filter((field) => !value.members?.has(field) && !value.lazy?.has(field) &&
      !(field === ANY_FIELD && value.computed?.length)));
    if ((value.members || value.lazy || anew.size) && depth < 4) {
      const members = new Map<string, readonly Returned[]>();
      for (const field of anew) {
        const written = this.writtenAnew(value.targets, field);
        const summary: Returned[] = [];
        if (written) this.returned(fn, name, written, false, node, [...path, field === ANY_FIELD ? COMPUTED : field], depth + 1, summary);
        if (summary.length) members.set(field === ANY_FIELD ? COMPUTED : field, summary);
      }
      // The summary of each named member needs its own type, including
      // literal members that the flow checks can leave out.
      if (value.members && value.members.size > 1) this.prefetchTypes([...value.members.values()].flat());
      for (const [member, nodes] of value.members ?? []) {
        const summary = this.summarize(fn, name, nodes, [...path, member], depth + 1);
        if (summary.length) members.set(member, summary);
      }
      for (const [member, get] of value.lazy ?? []) {
        const summary: Returned[] = [];
        this.returned(fn, name, get(), false, node, [...path, member], depth + 1, summary);
        if (summary.length) members.set(member, summary);
      }
      // Properties under keys it cannot name: callers may read any of them under any key.
      const computed: Returned[] = [];
      for (const { get } of value.computed ?? []) this.returned(fn, name, get(), false, node, [...path, COMPUTED], depth + 1, computed);
      if (computed.length) members.set(COMPUTED, [...(members.get(COMPUTED) ?? []), ...computed]);
      if (members.size || value.members || value.lazy) out.push(value.page || (anew.size && this.facts.isList(this.withoutNullish(this.typeAt(node)))) ? { kind: 'object', members, list: true } : { kind: 'object', members });
      if (value.open) opaque(`"${name}" returns an object with properties the compiler cannot follow`);
    }
    // A feed (`Pages<Todo>`) carries its pages' types; they are summarized as `pages`.
    // A list of objects the code made (`todos.map((todo) => ({ todo }))`) is summarized by its members.
    if (carried && !value.targets.length && !value.param && !value.feed && !value.page && !value.lazy?.has('pages')) {
      opaque(value.why ?? `"${name}" returns "${this.text(node)}", which cannot be traced`, value.lost ?? this.lossIn(node));
    }
  }

  /** The fields from a slot's selection down to one of its nested selections. */
  private stepsTo(from: SelectionSet, to: SelectionSet): ReturnStep[] | undefined {
    if (from === to) return [];
    for (const field of from.fields.values()) {
      if (!field.set) continue;
      const rest = this.stepsTo(field.set, to);
      if (rest) return [{ name: field.name, key: field.key, args: field.args, on: this.schema.possibleTypes(from.type) }, ...rest];
    }
    for (const inline of from.inline.values()) {
      const rest = this.stepsTo(inline, to);
      if (rest) return rest;
    }
    return undefined;
  }

  /**
   * The result of calling a project function: its summary replayed on what this call
   * passes, so reads of the result select on the caller's own data.
   */
  /**
   * What a method call returns when the method that runs may be one of several of the project
   * (`functionsRun`): each one's result together. Undefined when it is the one declared, or
   * not a method of the project.
   */
  protected dispatchedMethods(call: Ast.CallExpression): Value | undefined {
    const callee = this.skipOuter(call.expression);
    if (this.calleeMember(callee)?.name === undefined || !this.memberImplementations(callee)) return undefined;
    const found = this.functionsRun(callee);
    const declared = this.calleeFunction(call);
    if (!found.unknown && !found.params.length && found.fns.length === 1 && declared && same(declared, found.fns[0]!)) return undefined;
    // No code of the project at all (an interface's method on a parameter): what the declaration says, below.
    if (!found.fns.length) return undefined;
    if (found.unknown || found.params.length) {
      const what = found.unknown ? this.foreignText(found.unknown) : this.text(callee);
      return {
        targets: EMPTY.targets,
        why: `"${this.text(call.expression)}" may run a method the compiler cannot see (${what}${found.unknown ? `, ${this.host.position(found.unknown)}` : ''}), ` +
          'so it cannot tell where what it returns comes from. Have every class or object that may be the receiver declare the method with its code, ' +
          'or pass the data itself instead of an object whose method returns it',
      };
    }
    return this.mergeLost(found.fns.map((fn) => this.callResult(call, fn) ?? EMPTY));
  }

  protected callResult(call: Ast.CallExpression | Ast.TaggedTemplateExpression, fn: FnNode, args?: readonly Ast.Node[]): Value | undefined {
    const summary = this.host.summaryFor(fn);
    // A summary that finds no data in what the function returns, or loses it, where the body confirms the result holds
    // only the items given (see `heldResult`).
    const held = !args && call.kind === this.kind.CallExpression && (!summary.length || summary.some((returned) => returned.kind === 'opaque'))
      ? this.heldResult(call as Ast.CallExpression, fn) : undefined;
    if (held) return held;
    const beside = !args && call.kind === this.kind.CallExpression ? this.besideResult(call as Ast.CallExpression, fn) : undefined;
    if (beside) return beside;
    if (!summary.length) return undefined;
    return this.mergeLost(summary.map((returned) => this.fromReturned(returned, call, fn, [], args)));
  }

  /**
   * What a call of a generic function of the project returns when its body puts a value nothing follows beside the data it
   * is given (`(cache.get('last') ?? fallback) as T`) and the result can hold schema data: data the compiler cannot tell the
   * source of, so a read of it is TACTIQL1001 rather than a field selected on the argument alone. Undefined otherwise, also
   * where the body lets the data escape, which is said at the call (see `reportEscape`).
   */
  private besideResult(call: Ast.CallExpression, fn: FnNode): Value | undefined {
    if (!fn.body || !fn.typeParameters?.length || call.arguments.some((arg) => arg.kind === this.kind.SpreadElement)) return undefined;
    let beside: Unresolved | undefined;
    for (const [index, arg] of call.arguments.entries()) {
      const flow = this.genericFlow(fn, index);
      if (!flow || !this.carriedAt(arg).length) continue;
      const effects = fn.getSourceFile().fileName === this.file ? this.genericEffects(fn, index, flow.items, 0) : this.host.genericEffectsFor(fn, index, flow.items, 0);
      if (!effects || effects.unresolved.some((each) => each.kind === 'escape')) return undefined;
      // (A call of a function the caller passes, `make()`: the summary follows what it returns, see `summarize`.)
      beside ??= effects.unresolved.find((each) => each.kind === 'beside' && !this.calledParameter(each.at, fn));
    }
    if (!beside || (!this.carriedAt(call).length && !this.typeHolds(this.typeAt(call)))) return undefined;
    const where = beside.at.getSourceFile().fileName === this.file ? `line ${this.lineOf(beside.at)}` : this.host.position(beside.at);
    return {
      targets: EMPTY.targets,
      why: `it is what "${this.shortText(call.expression)}" returns, which may also be "${this.shortText(beside.at)}" (${where}), a value the compiler ` +
        `cannot follow. Pass that value to "${this.shortText(call.expression)}" as a parameter, or read the fields before the call`,
    };
  }

  /**
   * Whether a call returns schema data, or a list, promise or other container of it (`loadTodo()`, `getRows()`), and not
   * a value that holds something else (`makeColumns()`'s columns). From what `carriedAt` asked of the call's type: its
   * union's members, and each reference's type arguments.
   */
  protected returnsSchemaData(call: Ast.CallExpression): boolean {
    const type = this.typeAt(call);
    const members = type.flags & this.host.backend.sync.TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.some((member) => this.facts.direct(member).length > 0 ||
      (member.isTypeReference() && this.facts.typeArguments(member).some((argument) => this.facts.direct(argument).length > 0)));
  }

  /**
   * What a tagged template evaluates to: what its tag returns, as a call's result (QA13 #7, #8: `tag\`${generic\`${todo}\`}\``
   * selected only `__typename`): each function the tag may be, given the strings and then each substitution. A tag the
   * compiler cannot follow to its functions returns what it cannot trace.
   */
  protected resolveTagged(node: Ast.TaggedTemplateExpression): Value {
    const found = this.functionsCalled(node.tag);
    if (!found.unknown && !found.params.length && found.fns.length) {
      const results = found.fns.map((fn) => this.callResult(node, this.implementationOf(fn) ?? fn));
      if (results.every((result) => !!result)) return this.mergeLost(results as Value[]);
    }
    if (!this.carriedAt(node).length && !this.typeHolds(this.typeAt(node))) return EMPTY;
    return {
      targets: EMPTY.targets,
      why: `it is what the tag "${this.shortText(node.tag)}" returns, and the compiler follows what a tag returns only where it names its functions ` +
        '(a function, a const, a property of a const object). Call it by its name, or read the fields before the tag',
    };
  }

  /** A call's arguments; a tagged template's are its strings, then each substitution. */
  protected argumentsOf(call: Ast.CallExpression | Ast.TaggedTemplateExpression): readonly Ast.Node[] {
    if (call.kind !== this.kind.TaggedTemplateExpression) return (call as Ast.CallExpression).arguments;
    const template = (call as Ast.TaggedTemplateExpression).template;
    const spans = template.kind === this.kind.TemplateExpression ? (template as Ast.TemplateExpression).templateSpans.map((span) => span.expression) : [];
    return [template, ...spans];
  }

  /** What a call runs, as written: its callee, or a tagged template's tag. */
  protected calleeOf(call: Ast.CallExpression | Ast.TaggedTemplateExpression): Ast.Node {
    return call.kind === this.kind.TaggedTemplateExpression ? (call as Ast.TaggedTemplateExpression).tag : (call as Ast.CallExpression).expression;
  }

  /** (`args`: what `fn`'s parameters get, where the call does not pass them as written: a call of what .bind() made.) */
  protected fromReturned(
    returned: Returned,
    call: Ast.CallExpression | Ast.TaggedTemplateExpression,
    fn: FnNode,
    path: readonly string[],
    args?: readonly Ast.Node[],
  ): Value {
    switch (returned.kind) {
      case 'opaque':
        return returned.lost ? { targets: EMPTY.targets, why: returned.why, lost: returned.lost } : { targets: EMPTY.targets, why: returned.why };
      case 'query': {
        // (A tag named where it is used gets its consumer fragment as a call by name does.)
        const consumer = this.consumerFragment(call, fn, path, returned.on, returned.split);
        if (consumer && returned.whole) this.wholeResults.add(consumer);
        if (consumer) return { targets: [{ set: consumer.set, root: consumer }] };
        const name = this.functionName(fn) ?? 'the function';
        const elsewhere = this.calleeMember(this.calleeOf(call)) && fn.getSourceFile() !== this.sourceFile;
        return {
          targets: EMPTY.targets,
          why: `"${this.text(this.calleeOf(call))}" may run "${name}" (or any function of its type), which returns data of its own query, and only calls the compiler can follow ` +
            `to it get their reads added to that query: ${elsewhere ? `export "${name}" by itself and call it by its name (${name}(...)), not as a property of an object of another module`
              : `call it by name (${name}(...)), through a const, a property of a const object, or a conditional`}`,
        };
      }
      case 'function': {
        const result = lazyValue(() => this.mergeLost(returned.returns.map((item) => this.fromReturned(item, call, fn, [...path, CALLED], args))));
        return { targets: EMPTY.targets, result };
      }
      case 'object': {
        const lazy = new Map<string, Lazy<Value>>();
        let computed: ComputedMember[] | undefined;
        for (const [name, members] of returned.members) {
          const get = lazyValue(() => this.mergeLost(members.map((member) => this.fromReturned(member, call, fn, [...path, name], args))));
          if (name === COMPUTED) computed = [{ get }];
          else lazy.set(name, get);
        }
        return returned.list ? { targets: EMPTY.targets, lazy, computed, page: true } : { targets: EMPTY.targets, lazy, computed };
      }
      case 'slot': {
        const arg = (args ?? this.argumentsOf(call))[returned.index];
        // Not passed, where the parameter is then undefined or a default that holds no object (`defaultValue = undefined`).
        const parameter = fn.parameters[returned.index];
        if (!arg && parameter && !parameter.dotDotDotToken && (!parameter.initializer || this.primitiveOnly(parameter.initializer) ||
            this.skipOuter(parameter.initializer).kind === this.kind.Identifier && (this.skipOuter(parameter.initializer) as Ast.Identifier).text === 'undefined') &&
            returned.path[0] !== CALLED) return EMPTY;
        if (!arg || arg.kind === this.kind.SpreadElement) {
          return {
            targets: EMPTY.targets,
            why: `"${this.text(this.calleeOf(call))}" returns what is passed as its argument ${returned.index + 1}, and this call does not pass it`,
          };
        }
        let value: Value;
        let segments = returned.path;
        if (segments[0] === CALLED) {
          // What the function passed there returns, written in place or declared in this module (a function out of sight
          // that returns data is said by `returnSources`, naming it).
          const sources = this.returnSources([arg]);
          if (typeof sources === 'string') return { targets: EMPTY.targets, why: sources };
          value = this.union(sources);
          segments = segments.slice(1);
        } else {
          value = this.resolve(arg);
        }
        for (const segment of segments) {
          if (value.why && !value.targets.length) break;
          value = this.memberOf(value, segment, arg, undefined);
        }
        if (!returned.steps.length) return value;
        let targets = value.targets;
        if (!targets.length) return { targets, why: value.why ?? `"${this.text(arg)}" cannot be traced` };
        for (const step of returned.steps) targets = this.selectField(targets, step.on, step.name, call, step);
        return { targets };
      }
    }
  }

  /**
   * Whether a call runs `fn` in a way its module finds the call (see
   * `Compiler.consumersOf`): by its name, through imports, or through bindings that do
   * not change (see `calledFunctions`).
   */
  protected callsFunction(call: Ast.CallExpression | Ast.TaggedTemplateExpression, fn: FnNode): boolean {
    if (same(this.directCallee(call), fn)) return true;
    return !!this.calledFunctions(this.calleeOf(call))?.some((other) => same(other, fn));
  }

  /**
   * The functions a callee runs, followed through bindings that cannot change: a `const`
   * initialized with one (`const useData = useViewer`), a property of a `const` object
   * literal the module does not write (`const hooks = { useViewer }`, `hooks.useViewer`),
   * and both branches of a conditional. Undefined when any of them cannot be followed.
   * Only syntax the hook's module follows back from the function is accepted, so both
   * agree on which calls read its data.
   */
  calledFunctions(expression: Ast.Node, depth = 0): FnNode[] | undefined {
    if (depth > 6) return undefined;
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (this.isFunctionLiteral(node)) return [node];
    if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      const whenTrue = this.calledFunctions(conditional.whenTrue, depth + 1);
      const whenFalse = whenTrue && this.calledFunctions(conditional.whenFalse, depth + 1);
      return whenTrue && whenFalse && [...whenTrue, ...whenFalse.filter((fn) => !whenTrue.some((other) => same(other, fn)))];
    }
    const fromDeclaration = (declaration: Ast.Node | undefined): FnNode[] | undefined => {
      if (!declaration) return undefined;
      if (this.isFnNode(declaration)) return declaration.body ? [declaration] : undefined;
      // `const [run] = useAction(fn)`: `run` runs `fn`.
      if (declaration.kind === k.BindingElement) {
        const action = this.functionFromDeclaration(declaration);
        const pattern = declaration.parent?.parent;
        return action && pattern?.kind === k.VariableDeclaration && this.isConstName((pattern as Ast.VariableDeclaration).name) ? [action] : undefined;
      }
      if (declaration.kind !== k.VariableDeclaration) return undefined;
      const variable = declaration as Ast.VariableDeclaration;
      if (variable.name.kind !== k.Identifier || !variable.initializer || !this.isConstName(variable.name)) return undefined;
      return this.calledFunctions(variable.initializer, depth + 1);
    };
    // The `run` of a `useAction(fn)`, kept whole, destructured later or handed back by a hook (one of several, too).
    if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
      const actions = this.actionsOf(node);
      if (actions?.length) return actions;
    }
    if (node.kind === k.Identifier) return fromDeclaration(this.declarationOf(node));
    if (node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) return undefined;
    const access = node as Ast.PropertyAccessExpression;
    const target = this.calleeTarget(node, 'literal');
    if (!target) return undefined;
    const handle = target.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
    const named = handle?.resolve();
    if (named && this.isFnNode(named)) return named.body ? [named] : undefined; // a namespace import, a method
    // A property of a constant object literal.
    const object = this.skipOuter(access.expression);
    const declaration = object.kind === k.Identifier ? this.declarationOf(object) : undefined;
    if (!declaration || declaration.kind !== k.VariableDeclaration) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    const literal = variable.initializer && this.skipOuter(variable.initializer);
    if (variable.name.kind !== k.Identifier || !this.isConstName(variable.name) || literal?.kind !== k.ObjectLiteralExpression) return undefined;
    let value: Ast.Node | undefined;
    for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
      // A spread after the property may replace it.
      if (property.kind === k.SpreadAssignment) value = undefined;
      else if (this.nameOfProperty((property as Ast.PropertyAssignment).name) === target.text) {
        value = property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
          : property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : undefined;
      }
    }
    if (!value) return undefined;
    // The property is written somewhere it is visible, on an object that may be this one
    // (see `writtenAfter`): it may hold another function by the call.
    if (declaration.getSourceFile().fileName !== this.file) return undefined;
    const roots = new Set([keyOf(declaration)]);
    // Another `const` made with its own literal holds another object.
    const otherLiteral = (receiver: Ast.Node) => {
      const node = this.skipOuter(receiver);
      const other = node.kind === k.Identifier ? this.declarationOf(node) : undefined;
      if (!other || other.kind !== k.VariableDeclaration || same(other, declaration)) return false;
      const { name, initializer } = other as Ast.VariableDeclaration;
      return this.isConstName(name) && !!initializer && this.skipOuter(initializer).kind === k.ObjectLiteralExpression;
    };
    const written = this.fieldSitesIn(this.scopeNode(declaration)).sites.some((site) =>
      !site.binding && this.overlap(site.names, this.named(target.text)) !== undefined &&
      !(site.receiver && (site.path?.length ? false : otherLiteral(site.receiver))) &&
      !(site.receiver && this.differs(site.receiver, site.path ?? [], { roots, at: site.site })));
    if (written) return undefined;
    return value.kind === k.Identifier ? fromDeclaration(this.declarationOf(value)) : this.calledFunctions(value, depth + 1);
  }
}
