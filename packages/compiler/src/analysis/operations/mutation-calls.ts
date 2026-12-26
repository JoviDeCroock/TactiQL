/**
 * Mutations: the call's shape, its `insert` and `remove` lists, and its optimistic value.
 */
import { getNullableType, isCompositeType, isInputObjectType, isListType, isObjectType, type GraphQLField, type GraphQLInputType } from 'graphql';
import type { ExecutorCall, ExecutorMeta, FnNode } from '../analysis-types.ts';
import { lazyValue, printDefault, responsePath, shortHash } from '../analyze-functions.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes, type ExtraArgs } from '../../diagnostics/diagnostics.ts';
import { constant, createSelectionSet, type Argument, type ArgValue, type FragmentIR, type OperationIR } from '../../ir.ts';
import { graphqlName } from '../../project/module-names.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { nearestNames } from '../../shared/nearest-names.ts';
import { listed, MUTATION_OPTIONS, readOptions, refetchOption } from '../mutation-options.ts';
import { alternatives, optimisticShape, typedPatch, type ListOptionsHost, type OptimisticHost } from '../optimistic.ts';
import { listOptions } from '../optimistic-lists.ts';
import { printArguments } from '../../shared/print.ts';
import { framed } from '../../checker/text-reads.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { createOperation } from './operation-starts.ts';
import { followPromise } from './promises.ts';
import { isFnNode, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { findReducer, isArgumentsLiteral, passthroughArguments } from './reducer-calls.ts';
import { fieldArguments } from '../contexts/argument-values.ts';
import { calleeName, functionOf, reassigned } from '../fragment-arguments.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { declarationOf, prefetchTypes, typeAt } from '../checker-access.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { firstCall, isConstName } from '../bindings/assignments.ts';
import { feedOriginOf } from '../callbacks/feed-callbacks.ts';
import { resolve } from '../resolution/traced-values.ts';
import { definitionUse } from './definition-operations.ts';
import { lineOf } from '../resolution/lost-reads.ts';
import { codeLine } from '../places/storage.ts';
import { shortText } from '../provenance.ts';
import { constantValue, foldedValue, usesOf } from '../argument-sites.ts';

/**
 * A mutation or subscription: one operation per call site, selecting the one root
 * field that is called. Its arguments stay where they are written and become
 * variables; fields read from the result are added below the root field.
 */
export function executorOperation(mod: ModuleAnalysis, call: Ast.CallExpression, executorCall: ExecutorCall): OperationIR {
  const { kind, field } = executorCall;
  const rootType = (kind === 'mutation' ? mod.schema.mutationType : mod.schema.subscriptionType)!;
  const suffix = `_${graphqlName(field.name)}${kind === 'mutation' ? 'Mutation' : 'Subscription'}`;
  const childType = mod.schema.compositeFieldType(field);
  const executor: ExecutorMeta = {
    ...executorCall,
    args: field.args.length ? call.arguments[0] : undefined,
    passthrough: undefined,
    target: childType ? createSelectionSet(childType) : undefined,
  };
  const operation = createOperation(mod, call, kind, suffix, rootType, executor);
  operation.outsideRender = `a ${kind} is sent where it is called, which may be outside rendering (an event handler)`;
  if (kind === 'mutation') followPromise(mod, call, call, undefined, 0, new Set());
  const spread = call.arguments.find((arg) => arg.kind === mod.kind.SpreadElement);
  if (spread) {
    // The compiled call puts the artifact first and the variables in their own
    // position; a spread hides which of its values goes where.
    executor.args = undefined;
    reportAt(mod, 'error', codes.executorSpread, spread,
      `Pass the arguments of ${field.name}() one by one instead of spreading "${textOf(mod, spread)}": ` +
      `${field.name}(${field.args.length ? 'args, ' : ''}${kind === 'subscription' ? 'reducer, ' : ''}options), ` +
      'leaving out what you do not need, so the compiler can see the arguments object and the options.',
      { recipe: 'spread' });
  }

  let args: readonly Argument[] = [];
  const value = executor.args && skipOuter(mod, executor.args);
  // Declared all the same, so the only error is the one above.
  if (spread) args = passthroughArguments(mod, field, operation, executor, spread);
  else if (value && !(value.kind === mod.kind.Identifier && (value as Ast.Identifier).text === 'undefined')) {
    if (isArgumentsLiteral(mod, value)) {
      const printed = fieldArguments(mod, field, call, operation);
      if (printed !== undefined) args = printed;
    } else {
      args = passthroughArguments(mod, field, operation, executor, value);
    }
  }
  // A value that turns out `undefined` is left out of the variables; the variable
  // then needs the argument's default, or the server rejects a required one.
  for (const arg of args) {
    const fallback = arg.value.kind === 'variable' && printDefault(field.args.find((candidate) => candidate.name === arg.name)!);
    const variable = fallback && operation.variables.find((candidate) => candidate.name === (arg.value as { name: string }).name);
    if (variable) variable.default = fallback;
  }
  // The only root field, so it needs no alias: the runtime returns `data[field]`.
  operation.set.fields.set(field.name, { key: field.name, name: field.name, args, set: executor.target, cond: null });
  if (kind === 'subscription' && !spread) {
    findReducer(mod, call, executor);
    // `insert` and `remove`: each event's object goes into a list, or out of the lists, asking nothing.
    const options = call.arguments[(field.args.length ? 1 : 0) + (executor.reducer ? 1 : 0)];
    const host = optimisticHost(mod);
    const read = options ? readOptions(host, options, `${field.name}()`) : {};
    if (read.insert || read.remove) {
      operation.changesLists = true;
      const refetch = refetchOption(host, options);
      if (refetch.kind !== 'none') operation.eventRefetch = refetch;
      const entities: NonNullable<OperationIR['entities']> = {};
      const { removed, fromFeed, feeds } = listOptions(listOptionsHost(mod, host, operation), field, { insert: read.insert, remove: read.remove }, entities, true);
      if (removed.length) operation.removeCall = removed;
      if (fromFeed.length) operation.removeFromFeed = fromFeed;
      if (feeds.length) operation.removeFeeds = feeds;
      if (Object.keys(entities).length) operation.entities = entities;
    }
  }
  if (kind === 'mutation' && !spread && mutationCallShape(mod, call, field)) {
    const host = optimisticHost(mod);
    const options = call.arguments[field.args.length ? 1 : 0];
    const read = readOptions(host, options, `${field.name}()`);
    // `optimistic: undefined`, `patch: undefined`: given as nothing, which is not given.
    for (const option of ['optimistic', 'patch'] as const) {
      const value = read[option];
      if (value && !alternatives(host, value).nodes.length) delete read[option];
    }
    // A mutation that returns no object has one typed patch: its optimistic value or `patch`, not both. Both
    // given is both written as objects for sure: one that may be nothing (`c ? { ... } : undefined`) is not.
    const given = (value: Ast.Node | undefined) => {
      if (!value) return false;
      const { nodes, empty } = alternatives(host, value);
      return !empty && nodes.every((node) => skipOuter(mod, node).kind !== mod.kind.Identifier);
    };
    if (given(read.optimistic) && given(read.patch) && !mod.schema.compositeFieldType(field)) {
      reportAt(mod, 'error', codes.optimisticPatch, read.patch!,
        `${field.name}() returns ${String(field.type)}, so its optimistic value and patch are the same thing: a typed patch of ` +
        'the objects it changes. Keep patch (it says what it is next to any mutation) and move the objects of optimistic into ' +
        "it: { patch: [{ __typename: 'Todo', id: todo.id, done: true }, ...] }.", { recipe: 'both' });
    } else if (read.optimistic) {
      // A mutation that returns a scalar selects nothing for its optimistic value: what it writes is said here.
      const writes: Record<string, string[]> = {};
      operation.optimistic = optimisticShape(listOptionsHost(mod, host, operation), field, read.optimistic, executor.target, writes);
      if (operation.optimistic && Object.keys(writes).length) operation.optimisticWrites = writes;
    }
    if (read.patch) {
      const writes: Record<string, string[]> = {};
      operation.patch = typedPatch(host, field, read.patch, 'patch', writes);
      if (operation.patch) operation.patchWrites = writes;
    }
    // An optimistic value or patch it refused (an error says why): what it writes is not known (`tactiql impact`).
    for (const option of ['optimistic', 'patch'] as const) {
      const node = read[option];
      if (node && !operation[option]) (operation.writesNotKnown ??= []).push({ option, start: node.getStart(mod.sourceFile), end: node.end });
    }
    const refetch = refetchOption(host, options);
    if (refetch.kind !== 'none') operation.refetch = refetch;
    if (!childType && refetch.kind === 'none' && !Object.keys(read).length) checkScalarMutation(mod, call, executorCall, options);
    if (read.insert) operation.insertCall = true;
    if (read.insert || read.remove) operation.changesLists = true;
    const entities: NonNullable<OperationIR['entities']> = {};
    const { removed, fromFeed, feeds } = listOptions(listOptionsHost(mod, host, operation), field, read, entities, undefined, executor.target);
    if (removed.length) operation.removeCall = removed;
    if (fromFeed.length) operation.removeFromFeed = fromFeed;
    if (feeds.length) operation.removeFeeds = feeds;
    if (Object.keys(entities).length) operation.entities = entities;
  }
  return operation;
}

/**
 * A mutation that returns no object, called without what it changes (`deleteTodo({ id })`): nothing on screen changes and
 * nothing is asked again when it succeeds (TACTIQL1374). Not where the function around the call asks again itself
 * (`refetch(query)`, `router.refresh()`), and not on a client used outside components.
 */
function checkScalarMutation(mod: ModuleAnalysis, call: Ast.CallExpression, { field, receiver }: ExecutorCall, options: Ast.Node | undefined): void {
  const k = mod.kind;
  const given = options && skipOuter(mod, options);
  if (given && given.kind !== k.ObjectLiteralExpression && textOf(mod, given) !== 'undefined') return;
  if ((given as Ast.ObjectLiteralExpression | undefined)?.properties?.some((property) => property.kind === k.SpreadAssignment)) return;
  if (ofConnectedApi(mod, receiver)) return;
  const asks = (node: Ast.Node): boolean => {
    if (node.kind === k.CallExpression && /^(re(fetch|fresh|load|validate)|invalidate)/i.test(calleeName(mod, node as Ast.CallExpression)?.getText(mod.sourceFile) ?? '')) return true;
    return !!node.forEachChild((child) => asks(child) || undefined);
  };
  let around: Ast.Node | undefined = call.parent;
  while (around && !isFnNode(mod, around)) around = around.parent;
  if (around && (around as FnNode).body && asks((around as FnNode).body!)) return;
  const named = Object.keys(mod.schema.schema.getTypeMap()).filter((name) => isObjectType(mod.schema.schema.getType(name)) && field.name.toLowerCase().includes(name.toLowerCase()))
    .sort((a, b) => b.length - a.length)[0];
  reportAt(mod, 'warning', codes.scalarMutation, call,
    `${field.name}() returns ${String(field.type)}, no object, and this call does not say what it changes: when it succeeds nothing on screen changes and nothing is asked again. ` +
      `Say it in the options: ${field.name}(${field.args.length ? 'args, ' : ''}{ remove: object }) for what it deletes, { refetch: ['${named ?? 'Type'}'] } for the types it changes, or { refetch: false } ` +
      'when it changes nothing the app shows.',
    { recipe: /delete|remove|destroy/i.test(field.name) ? 'removes' : 'refetch-types' });
}

/** Whether a mutation executor is the one of `connect(client)`: `api.mutation`, a name for it, `const { mutation } = api`. */
function ofConnectedApi(mod: ModuleAnalysis, executor: Ast.Node): boolean {
  const k = mod.kind;
  const node = skipOuter(mod, executor);
  if (node.kind === k.PropertyAccessExpression) return mod.facts.isApi(withoutNullish(mod, typeAt(mod, (node as Ast.PropertyAccessExpression).expression)));
  const declaration = node.kind === k.Identifier ? declarationOf(mod, node) : undefined;
  if (declaration?.kind === k.BindingElement) return mod.facts.isApi(withoutNullish(mod, typeAt(mod, declaration.parent!)));
  const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
  return !!initializer && skipOuter(mod, initializer).kind === k.PropertyAccessExpression && ofConnectedApi(mod, initializer);
}

/**
 * A mutation call has its arguments object (when the field takes arguments) and then its
 * options: `addTodo({ text }, { optimistic })`, `clearCompleted({ optimistic })`. Reports a
 * call with more than that, options written where the arguments go, or an option the runtime
 * does not have, each with where it goes instead; false when the options cannot be read.
 */
function mutationCallShape(mod: ModuleAnalysis, call: Ast.CallExpression, field: GraphQLField<unknown, unknown>): boolean {
  const k = mod.kind;
  const takes = field.args.length > 0;
  const name = `${field.name}()`;
  const argumentList = field.args.map((arg) => arg.name).join(', ');
  const literalKeys = (node: Ast.Node | undefined): string[] | undefined => {
    const value = node && skipOuter(mod, node);
    if (!value || value.kind !== k.ObjectLiteralExpression) return undefined;
    const keys: string[] = [];
    for (const property of (value as Ast.ObjectLiteralExpression).properties) {
      const key = property.kind === k.SpreadAssignment ? undefined : nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
      if (key === undefined) return undefined;
      keys.push(key);
    }
    return keys;
  };
  const extra = call.arguments[takes ? 2 : 1];
  if (extra) {
    const first = literalKeys(call.arguments[0]);
    reportAt(mod, 'error', codes.executorSpread, takes ? extra : call.arguments[0]!,
      takes
        ? `${name} takes its arguments object and its options, ${field.name}({ ${argumentList} }, { optimistic }), not ` +
            `${call.arguments.length} values: "${textOf(mod, extra)}" is not read. Put what it holds in the arguments or the options.`
        : `${name} takes no arguments: its options are its only argument, ${field.name}({ optimistic: ... }), not ` +
            `${field.name}(${textOf(mod, call.arguments[0]!)}, { ... })${first && !first.length ? ' (an empty arguments object first)' : ''}: ` +
            'the runtime would read the first value as the options, and the compiler reads the options where the runtime does.',
      { recipe: takes ? 'arity' : 'none' });
    return false;
  }
  const options = call.arguments[takes ? 1 : 0];
  if (takes && !options) {
    // `addTodo({ optimistic })`: options written where the arguments go.
    const keys = literalKeys(call.arguments[0]);
    const misplaced = keys?.filter((key) => (MUTATION_OPTIONS as readonly string[]).includes(key) && !field.args.some((arg) => arg.name === key));
    if (misplaced?.length) {
      reportAt(mod, 'error', codes.executorSpread, call.arguments[0]!,
        `${name} takes its arguments first and its options second, ${field.name}({ ${argumentList} }, { ${misplaced.join(', ')} }): ` +
          `${listed(misplaced.map((key) => `"${key}"`), 'and')} written in the arguments ${misplaced.length > 1 ? 'are not arguments' : 'is not an argument'} ` +
          `of ${field.name}, so ${misplaced.length > 1 ? 'they do' : 'it does'} nothing there.`,
        { recipe: 'order' });
      return false;
    }
  }
  const keys = literalKeys(options);
  const unknown = keys?.filter((key) => !(MUTATION_OPTIONS as readonly string[]).includes(key)) ?? [];
  if (unknown.length) {
    // A misspelled option (`optimistc`), or arguments given to a mutation that has none.
    const meant = unknown.flatMap((key) => {
      const options = nearestNames(key, MUTATION_OPTIONS);
      return options.length ? [`${key} for ${listed(options, 'or')}`] : [];
    });
    const asArguments = !takes && !meant.length;
    reportAt(mod, 'error', codes.executorSpread, options!,
      `${listed(unknown.map((key) => `"${key}"`), 'and')} ${unknown.length > 1 ? 'are not options' : 'is not an option'} of ${name}` +
        (meant.length ? ` (${listed(meant, 'and')}?)` : '') +
        `: its options are ${listed([...MUTATION_OPTIONS], 'and')}, and the runtime ignores anything else` +
        (asArguments ? `. ${field.name} takes no arguments, so "${textOf(mod, options!)}" is read as its options.` : '.'),
      { recipe: asArguments ? 'none' : 'option' });
    return false;
  }
  return true;
}

/** What `startPages()` returns (`Pages<...>`), also when it may be null or undefined. */
export function isFeedType(mod: ModuleAnalysis, type: Sync.Type, names: readonly string[] = ['Pages', 'PreviousPages', 'LiveFeed', 'LivePreviousFeed']): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  const present = members.filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined)));
  // What `startPages()` returned, or a live feed (`api.live(feedDefinition, arg)`).
  return present.length > 0 && present.every((member) => names.includes(member.getSymbol()?.name ?? ''));
}

/** What `remove:` and `insert:` in the options of a mutation call are read with (see `listOptions`). */
function listOptionsHost(mod: ModuleAnalysis, host: OptimisticHost, operation: OperationIR): ListOptionsHost {
  return {
    ...host,
    typeAt: (node) => typeAt(mod, node),
    direct: (type) => mod.facts.direct(type),
    carried: (type) => mod.facts.carried(type),
    isFeed: (type) => isFeedType(mod, type),
    isPreviousFeed: (type) => isFeedType(mod, type, ['PreviousPages', 'LivePreviousFeed']),
    constantArgument: (node, type) => literalArgument(mod, node, type),
    responseKey: (name, args) => (args.length ? `${name}_${shortHash(printArguments(args))}` : name),
    start: (node) => node.getStart(mod.sourceFile),
    edit: (start, end, text) => void mod.edits.push({ start, end, text }),
    notRead: (access) => void mod.notReads.add(keyOf(access)),
    place: (node) => void mod.placeOptions.add(keyOf(skipOuter(mod, node))),
    readsKeys: (node) => void mod.keyReads.push(node),
    keyOfRead: (access, emit) => void mod.keyedReads.push({ access, emit }),
    firstCall: (node) => firstCall(mod, node),
    feedOrigin: (node) => lazyValue(() => feedOriginOf(mod, node)),
    listLocal: (node) => listLocal(mod, node),
    definitionLists: (node) => {
      // Data of a definition (or of a function returning its own query's data), whole: the
      // consumer fragments readers read it through, spread where it lands in the operation.
      if (!handedOut(mod, node, 0)) return undefined;
      const targets = resolve(mod, node).targets;
      const lists: { file: string; spread: string }[] = [];
      for (const target of targets) {
        const root = target.root;
        const origin = root.kind === 'fragment' ? mod.consumerOrigins.get(root as FragmentIR) : undefined;
        if (origin === undefined || target.set !== root.set) return undefined;
        lists.push({ file: origin, spread: `${root.file}#${root.name}` });
      }
      return lists.length ? lists : undefined;
    },
    insertCheck: (check) => void (operation.inserts ??= []).push(check),
    removeCheck: (check) => void (operation.removeLists ??= []).push(check),
    valueCheck: (check) => void (operation.values ??= []).push(check),
    dataSources: (node) => framed(() => resolve(mod, node).targets.flatMap((target) => {
      // A nested feed read again by the path: later pages select the entity's set, not the root's.
      const derived = target.root.kind === 'operation' ? target.root.derived : undefined;
      const path = responsePath(derived?.entity ?? target.root.set, target.set);
      return path ? [{ root: target.root, path }] : [];
    })),
  };
}

/**
 * Whether an expression is a value as `startQuery()` or `api.live()` handed it out, so the
 * runtime finds it by identity where it shows: the call, a member of what it returned
 * (`data.inbox`, `conversation.data.value`), through `const`s; not a copy the code made
 * (`timeline.filter(...)`, `list ?? []`), whose identity no query has.
 */
function handedOut(mod: ModuleAnalysis, expression: Ast.Node, depth: number): boolean {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  if (depth > 8) return false;
  if (node.kind === k.PropertyAccessExpression) return handedOut(mod, (node as Ast.PropertyAccessExpression).expression, depth + 1);
  if (node.kind === k.CallExpression) return !!definitionUse(mod, node as Ast.CallExpression);
  if (node.kind !== k.Identifier) return false;
  const declaration = declarationOf(mod, node);
  if (declaration?.kind !== k.VariableDeclaration) return false;
  const variable = declaration as Ast.VariableDeclaration;
  if (!isConstName(mod, variable.name) || variable.name.kind !== k.Identifier || !variable.initializer) return false;
  // `api.live(definition, arg)` at module level: what it hands out is in its signals.
  return handedOut(mod, variable.initializer, depth + 1);
}

/**
 * A name at `insert.into` or `remove.from` that holds query data (see `ListOptionsHost.listLocal`):
 * the read a `const` of this module's code was assigned, without a `??` fallback, and the
 * member a destructuring took of it (`nodes` of `const { nodes } = issue.labels(...) ?? {}`);
 * or why a `let`, a `var` or a parameter is no list the compiler can follow, naming its
 * declaration. Followed as every read is (`resolve`).
 */
function listLocal(mod: ModuleAnalysis, expression: Ast.Node): ReturnType<ListOptionsHost['listLocal']> {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  if (node.kind !== k.Identifier) return undefined;
  const name = (node as Ast.Identifier).text;
  const declaration = declarationOf(mod, node);
  // Its own code's: a declaration in this module, in a function (query data is read in one).
  if (!declaration || declaration.getSourceFile().fileName !== mod.file || !functionOf(mod, declaration)) return undefined;
  const data = mod.facts.carried(typeAt(mod, node)).some((type) => mod.schema.type(type) && isCompositeType(mod.schema.type(type)));
  if (!data) return undefined;
  const write = (read: string) => `Write the read at the option itself (${read}), or declare "${name}" with const, assigned the list's read once.`;
  if (declaration.kind === k.Parameter) {
    return { refused: `"${name}" is a parameter (line ${lineOf(mod, declaration)}, "${codeLine(mod, declaration)}"): which list it is depends on each caller. Write the list's read at the option itself, in the function that reads it (like into: issue.labels({ first: 10 })?.nodes).` };
  }
  let variable: Ast.VariableDeclaration | undefined;
  let member: string | undefined;
  if (declaration.kind === k.VariableDeclaration) variable = declaration as Ast.VariableDeclaration;
  else if (declaration.kind === k.BindingElement && declaration.parent?.kind === k.ObjectBindingPattern && declaration.parent.parent?.kind === k.VariableDeclaration) {
    const element = declaration as Ast.BindingElement;
    if (element.dotDotDotToken) return undefined;
    variable = declaration.parent.parent as Ast.VariableDeclaration;
    member = nameOfProperty(mod, element.propertyName ?? element.name);
    if (member === undefined) return undefined;
  } else return undefined;
  if (!variable.initializer) return undefined;
  const initializer = skipOuter(mod, variable.initializer);
  const binary = initializer.kind === k.BinaryExpression ? initializer as Ast.BinaryExpression : undefined;
  const read = binary && binary.operatorToken.kind === k.QuestionQuestionToken ? skipOuter(mod, binary.left) : initializer;
  if (!isConstName(mod, declaration.kind === k.BindingElement ? (declaration as Ast.BindingElement).name as Ast.Node : variable.name)) {
    const again = reassigned(mod, variable);
    const assigned = Array.isArray(again) && again.length ? `, and assigned again at line ${lineOf(mod, again[0]!)}` : '';
    return { refused: `"${name}" is declared with let or var (line ${lineOf(mod, variable)}, "${codeLine(mod, variable.parent ?? variable)}")${assigned}: it can hold another list by the time the call runs. ${write(`into: ${shortText(mod, read)}`)}` };
  }
  // Query data, as every read is followed: not a copy the code made of it.
  const found = resolve(mod, node);
  if (!found.targets.length || found.why) return undefined;
  return { read, ...(member !== undefined ? { member } : {}), declaration: `line ${lineOf(mod, variable)}, "${codeLine(mod, variable.parent ?? variable)}"` };
}

/** An argument value that is a literal, or a constant the checker knows (`PAGE`, `PAGE + 1`): never a variable. */
function literalArgument(mod: ModuleAnalysis, expression: Ast.Node, type: GraphQLInputType): ArgValue | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  const nullable = getNullableType(type) as GraphQLInputType;
  switch (node.kind) {
    case k.NullKeyword:
      return constant('null');
    case k.TrueKeyword:
      return constant('true');
    case k.FalseKeyword:
      return constant('false');
    case k.ArrayLiteralExpression: {
      if (!isListType(nullable)) return undefined;
      const items = (node as Ast.ArrayLiteralExpression).elements.map((element) => literalArgument(mod, element, nullable.ofType));
      return items.every((item) => item) ? { kind: 'list', items: items as ArgValue[] } : undefined;
    }
    case k.ObjectLiteralExpression: {
      if (!isInputObjectType(nullable)) return undefined;
      const fields = nullable.getFields();
      const pairs: Argument[] = [];
      for (const property of (node as Ast.ObjectLiteralExpression).properties) {
        const name = nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
        const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : undefined;
        const printed = name !== undefined && fields[name] && value ? literalArgument(mod, value, fields[name].type) : undefined;
        if (!printed) return undefined;
        pairs.push({ name: name!, value: printed });
      }
      return { kind: 'object', fields: pairs };
    }
  }
  return constantValue(mod, node, type) ?? foldedValue(mod, node, type);
}

function optimisticHost(mod: ModuleAnalysis): OptimisticHost {
  return {
    kind: mod.kind,
    schema: mod.schema,
    keyFieldsOf: (type) => mod.host.identityOf(type),
    keyless: (type) => mod.host.keyless(type),
    sync: mod.host.backend.sync,
    checker: mod.checker,
    batch: (requests) => mod.host.batch(requests),
    typesOf: (nodes) => {
      prefetchTypes(mod, nodes);
      return nodes.map((node) => typeAt(mod, node));
    },
    skipOuter: (node) => skipOuter(mod, node),
    nameOfProperty: (name) => nameOfProperty(mod, name),
    text: (node) => textOf(mod, node),
    carriedAt: (node) => mod.facts.carried(typeAt(mod, node)),
    knownObject: (node) => knownObject(mod, node),
    knownLiteral: (node) => knownLiteral(mod, node),
    report: (code, node, message, recipe) => reportAt(mod, 'error', code, node, message, ...([{ recipe }] as unknown as ExtraArgs<typeof code>)),
  };
}

/**
 * The literal a name holds (see `OptimisticHost.knownLiteral`): a `const` of this module
 * initialized with `false`, `undefined` or an array of string literals, whose every use is a
 * property's value, so nothing changes the array.
 */
function knownLiteral(mod: ModuleAnalysis, node: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  if (node.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, node);
  if (!declaration || declaration.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== node.getSourceFile().fileName) return undefined;
  const list = declaration.parent;
  if (!list || list.kind !== k.VariableDeclarationList || !((list as Ast.VariableDeclarationList).flags & mod.host.backend.ast.NodeFlags.Const)) return undefined;
  const name = (declaration as Ast.VariableDeclaration).name;
  const initializer = (declaration as Ast.VariableDeclaration).initializer;
  if (name.kind !== k.Identifier || !initializer) return undefined;
  const literal = skipOuter(mod, initializer);
  if (literal.kind === k.FalseKeyword || (literal.kind === k.Identifier && (literal as Ast.Identifier).text === 'undefined')) return literal;
  if (literal.kind !== k.ArrayLiteralExpression) return undefined;
  const strings = (literal as Ast.ArrayLiteralExpression).elements.every((element) => {
    const item = skipOuter(mod, element);
    return item.kind === k.StringLiteral || item.kind === k.NoSubstitutionTemplateLiteral;
  });
  // A property's value only (`refetch: TODOS`): nothing pushes to it or hands it on.
  const read = (use: Ast.Node) => {
    let at: Ast.Node = use;
    while (at.parent && same(skipOuter(mod, at.parent), at)) at = at.parent;
    return at.parent?.kind === k.PropertyAssignment && (at.parent as Ast.PropertyAssignment).initializer === at;
  };
  return strings && usesOf(mod, name as Ast.Identifier).every(read) ? literal : undefined;
}

/**
 * The object literal a name holds: a `const` of this module, not exported, initialized with
 * one, that the module only spreads (`{ ...options }`), so nothing changes it or hands it on.
 */
function knownObject(mod: ModuleAnalysis, node: Ast.Node): Ast.ObjectLiteralExpression | undefined {
  const k = mod.kind;
  if (node.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, node);
  if (!declaration || declaration.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== node.getSourceFile().fileName) return undefined;
  const list = declaration.parent;
  if (!list || list.kind !== k.VariableDeclarationList || !((list as Ast.VariableDeclarationList).flags & mod.host.backend.ast.NodeFlags.Const)) return undefined;
  const statement = list.parent;
  if (statement?.kind === k.VariableStatement && (statement as Ast.VariableStatement).modifiers?.some((modifier) => modifier.kind === k.ExportKeyword)) return undefined;
  const name = (declaration as Ast.VariableDeclaration).name;
  const initializer = (declaration as Ast.VariableDeclaration).initializer;
  if (name.kind !== k.Identifier || !initializer) return undefined;
  const literal = skipOuter(mod, initializer);
  if (literal.kind !== k.ObjectLiteralExpression) return undefined;
  const spreadOnly = usesOf(mod, name as Ast.Identifier).every((use) => {
    let at: Ast.Node = use;
    while (at.parent && at.parent.kind !== k.SpreadAssignment && same(skipOuter(mod, at.parent), at)) at = at.parent;
    return at.parent?.kind === k.SpreadAssignment;
  });
  return spreadOnly ? literal as Ast.ObjectLiteralExpression : undefined;
}

