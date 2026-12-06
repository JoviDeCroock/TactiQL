import { createHash } from 'node:crypto';
import { basename, dirname } from 'node:path';
import {
  getNamedType,
  getNullableType,
  isEnumType,
  isInputObjectType,
  isListType,
  isNonNullType,
  print,
  valueToLiteral,
  type GraphQLArgument,
  type GraphQLField,
  type GraphQLInputType,
} from 'graphql';
import type { Ast, Backend, Sync } from './backend.ts';
import { START_QUERY } from './codegen.ts';
import { codes, enrich, type Diagnostic, type Severity } from './diagnostics.ts';
import type { ExecutorKind, TypeFacts } from './facts.ts';
import {
  artifactBinding,
  createSelectionSet,
  mergeCondition,
  passedValueKey,
  defaultsKey,
  slotKey,
  walkSelectionSets,
  type Argument,
  type ArgSlot,
  type ArgUse,
  type ArgValue,
  type Condition,
  type FragmentIR,
  type JsLiteral,
  type OperationIR,
  type PassedValue,
  type PassedValues,
  type RootIR,
  type SelectionSet,
  type SlotDefault,
  type SlotDefaults,
  type VariableDef,
} from './ir.ts';
import { literalToValue, truthy } from './literal.ts';
import { printArguments } from './print.ts';
import type { SchemaModel } from './schema.ts';

export type FnNode =
  | Ast.FunctionDeclaration
  | Ast.FunctionExpression
  | Ast.ArrowFunction
  | Ast.MethodDeclaration;

type CallLike = Ast.CallExpression | Ast.NewExpression | Ast.JsxSelfClosingElement | Ast.JsxOpeningElement;

/** A place in a function's parameters that receives schema data, i.e. a fragment. */
export interface Slot {
  /** Parameter index. */
  index: number;
  /** Property path inside the parameter; empty when the parameter itself is the data. */
  path: readonly string[];
  fragment: string;
  on: string;
}

/** A function that owns fragments: callers spread them where they pass data in. */
export interface Entry {
  file: string;
  name: string;
  slots: readonly Slot[];
}

export interface Edit {
  start: number;
  end: number;
  text: string;
}

export interface AnalysisHost {
  readonly backend: Backend;
  readonly checker: Sync.Checker;
  readonly schema: SchemaModel;
  readonly facts: TypeFacts;
  /** Canonical path key of the generated schema module. */
  readonly generatedPath: string;
  /** Fragment entry of a function declared anywhere in the project. */
  entryFor(fn: FnNode): Entry | undefined;
}

/** Where selections made on a value end up. */
interface Target {
  set: SelectionSet;
  root: RootIR;
}

interface ParamPath {
  fn: FnNode;
  index: number;
  path: readonly string[];
}

/**
 * What the analyzer knows about an expression: the selection sets its schema data
 * reads from, or that it is (part of) a plain props object of a fragment function.
 */
interface Value {
  targets: readonly Target[];
  param?: ParamPath | undefined;
}

interface OperationMeta {
  call: Ast.CallExpression;
  callStart: number;
  /** Innermost function around the call; hoisted expressions must be evaluable in it. */
  boundary: Ast.Node | undefined;
  /** Set for mutations and subscriptions: `executor.field(args, ...)`. */
  executor?: ExecutorMeta | undefined;
}

/** A call of a field on a generated `$Mutation` / `$Subscription` executor. */
interface ExecutorCall {
  kind: ExecutorKind;
  field: GraphQLField<unknown, unknown>;
  receiver: Ast.Node;
}

interface ExecutorMeta extends ExecutorCall {
  /** The argument holding the field's arguments, when the field has any and one is passed. */
  args: Ast.Node | undefined;
  /** Variables declared for an args object the compiler cannot see into, by argument name. */
  passthrough: Map<VariableDef, string> | undefined;
  /** Selections on the root field's result; undefined for scalar results. */
  target: SelectionSet | undefined;
  /** A subscription's reducer argument, as written. */
  reducer?: Ast.Node | undefined;
  /** The function the reducer is, when the compiler can find it. */
  reducerFn?: FnNode | undefined;
}

/** A guard on one of a fragment function's own parameter slots, before it gets a name. */
interface Guard {
  slot: ArgSlot;
  use: ArgUse;
  label: string;
  /** The slot's defaults; `undefined` once two reads disagree on them. */
  defaults: SlotDefaults | undefined;
}

/** Where the fields of one read ended up, or which hop could not be followed: for `nogql why`. */
export interface ReadProvenance {
  /** Range of the read: a property access or a destructured binding. */
  start: number;
  end: number;
  field: string;
  /** Each selection set the field was added to, under which response key. */
  lands: { root: RootIR; set: SelectionSet; key: string }[];
  /** The expression whose source the compiler lost, when the read is untraceable. */
  untraced?: { start: number; end: number; text: string } | undefined;
}

/** One element of an object passed as props, as far as fragment arguments go. */
type PropertyEntry =
  | { kind: 'property'; name: string; value: Ast.Node | undefined }
  /** A computed key that is one of several names: each may be overridden. */
  | { kind: 'computed'; names: readonly string[] }
  /** A spread, or a computed key that can be any name. */
  | { kind: 'spread' };

const NO_DEFAULT: SlotDefault = Object.freeze({ kind: 'none' });

const EMPTY: Value = Object.freeze({ targets: Object.freeze([]) as readonly Target[] });

const NOTHING_PASSED: PassedValues = Object.freeze({
  values: new Map(),
  literal: new Set<number>(),
  open: new Set<number>(),
  restFrom: undefined,
});

/** Nothing is known about what is passed: a function handed over by reference. */
const UNKNOWN_PASSED: PassedValues = Object.freeze({ ...NOTHING_PASSED, restFrom: 0 });

const keyOf = (node: Ast.Node): string => `${node.pos}:${node.end}:${node.kind}`;

const same = (a: Ast.Node | undefined, b: Ast.Node | undefined): boolean =>
  !!a && !!b && a.pos === b.pos && a.end === b.end && a.kind === b.kind;

const within = (node: Ast.Node, container: Ast.Node): boolean =>
  node.pos >= container.pos && node.end <= container.end;

const constant = (text: string): ArgValue => ({ kind: 'constant', text });

const shortHash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 8);

/** Whether a field argument may be left out: nullable, or with a default. */
const isOptionalArgument = (arg: GraphQLArgument): boolean => !isNonNullType(arg.type) || arg.default !== undefined;

/** A field argument's schema default, printed as GraphQL. */
function printDefault(arg: GraphQLArgument): string | undefined {
  if (arg.default?.literal) return print(arg.default.literal);
  const literal = arg.default && arg.default.value !== undefined ? valueToLiteral(arg.default.value, arg.type) : undefined;
  return literal && print(literal);
}

const graphqlName = (text: string): string => {
  const name = text.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[0-9]/.test(name) ? `_${name}` : name;
};

/** Canonical text of what a spread passes; empty when it passes nothing of note. */
function passedKey(passed: PassedValues): string {
  if (!passed.values.size && !passed.open.size && passed.restFrom === undefined) return '';
  const values = [...passed.values]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => [key, value.kind === 'unknown' ? '?' : value]);
  return JSON.stringify([values, [...passed.open].sort(), passed.restFrom ?? null]);
}

function dedupeTargets(targets: readonly Target[]): readonly Target[] {
  if (targets.length < 2) return targets;
  const seen = new Set<SelectionSet>();
  return targets.filter((target) => (seen.has(target.set) ? false : (seen.add(target.set), true)));
}

/** The edits not inside another one; those inside are already part of its text. */
function outermost(edits: readonly Edit[]): Edit[] {
  const inside = (edit: Edit, outer: Edit) =>
    outer !== edit && outer.start <= edit.start && edit.end <= outer.end && outer.end - outer.start > edit.end - edit.start;
  return edits.filter((edit) => !edits.some((outer) => inside(edit, outer)));
}

/** Module name used to prefix operation and fragment names, Relay style. */
export function moduleNameOf(file: string): string {
  let name = basename(file).replace(/\.[cm]?[jt]sx?$/, '');
  if (name === 'index') name = basename(dirname(file));
  return graphqlName(name.replace(/\..*$/, ''));
}

export class ModuleAnalysis {
  readonly file: string;
  readonly moduleName: string;
  readonly operations: OperationIR[] = [];
  readonly fragments = new Map<string, FragmentIR>();
  /** Rewrites of field-with-arguments calls into reads of their response key; see `rewrites()` for all of them. */
  readonly edits: Edit[] = [];
  readonly diagnostics: Diagnostic[] = [];

  private readonly host: AnalysisHost;
  private readonly sourceFile: Ast.SourceFile;
  private readonly kind: typeof Ast.SyntaxKind;
  private readonly checker: Sync.Checker;
  private readonly schema: SchemaModel;
  private readonly facts: TypeFacts;

  private ran = false;
  private types = new Map<string, Sync.Type>();
  private symbols = new Map<string, Sync.Symbol | null>();
  private values = new Map<string, Value>();
  private resolving = new Set<string>();
  private entries = new Map<string, Entry | null>();
  private operationsByCall = new Map<string, OperationIR | null>();
  private operationMeta = new Map<OperationIR, OperationMeta>();
  /** Variables of mutation/subscription arguments, evaluated where they are written. */
  private inPlace = new Map<VariableDef, Ast.Node>();
  private hoistable = new Map<string, boolean>();
  private aliasEdits = new Map<string, Edit>();
  private reported = new Set<string>();
  private functions: FnNode[] = [];
  /** The function each fragment belongs to; its non-schema slots are fragment arguments. */
  private fragmentFns = new Map<FragmentIR, FnNode>();
  private guards = new Map<FragmentIR, Map<string, Guard>>();
  private passedCache = new Map<string, PassedValues>();
  private assignments = new Map<string, Set<string>>();
  private provenance = new Map<string, ReadProvenance>();

  constructor(host: AnalysisHost, sourceFile: Ast.SourceFile) {
    this.host = host;
    this.sourceFile = sourceFile;
    this.file = sourceFile.fileName;
    this.moduleName = moduleNameOf(this.file);
    this.kind = host.backend.ast.SyntaxKind;
    this.checker = host.checker;
    this.schema = host.schema;
    this.facts = host.facts;
  }

  // ---------------------------------------------------------------------------
  // Checker access
  // ---------------------------------------------------------------------------

  private typeAt(node: Ast.Node): Sync.Type {
    const key = keyOf(node);
    let type = this.types.get(key);
    if (!type) {
      type = this.checker.getTypeAtLocation(node);
      this.types.set(key, type);
    }
    return type;
  }

  private prefetchTypes(nodes: readonly Ast.Node[]): void {
    const missing = nodes.filter((node) => !this.types.has(keyOf(node)));
    if (!missing.length) return;
    const types = this.checker.getTypeAtLocation(missing);
    missing.forEach((node, index) => this.types.set(keyOf(node), types[index]!));
  }

  private carriedAt(node: Ast.Node): readonly string[] {
    return this.facts.carried(this.typeAt(node));
  }

  private symbolAt(node: Ast.Node): Sync.Symbol | undefined {
    const key = keyOf(node);
    let symbol = this.symbols.get(key);
    if (symbol === undefined) {
      symbol =
        (node.parent && node.parent.kind === this.kind.ShorthandPropertyAssignment
          ? this.checker.getShorthandAssignmentValueSymbol(node.parent)
          : this.checker.getSymbolAtLocation(node)) ?? null;
      this.symbols.set(key, symbol);
    }
    return symbol ?? undefined;
  }

  private declarationOf(node: Ast.Node): Ast.Node | undefined {
    let symbol = this.symbolAt(node);
    if (!symbol) return undefined;
    if (symbol.flags & this.host.backend.sync.SymbolFlags.Alias) {
      symbol = this.checker.getAliasedSymbol(symbol);
    }
    const handle = symbol.valueDeclaration ?? symbol.declarations[0];
    return handle?.resolve();
  }

  // ---------------------------------------------------------------------------
  // Syntax helpers
  // ---------------------------------------------------------------------------

  private skipOuter(node: Ast.Node): Ast.Node {
    const k = this.kind;
    for (;;) {
      switch (node.kind) {
        case k.ParenthesizedExpression:
        case k.NonNullExpression:
        case k.AsExpression:
        case k.SatisfiesExpression:
        case k.TypeAssertionExpression:
          node = (node as Ast.ParenthesizedExpression).expression;
          continue;
      }
      return node;
    }
  }

  private isFunctionLiteral(node: Ast.Node): node is Ast.ArrowFunction | Ast.FunctionExpression {
    return node.kind === this.kind.ArrowFunction || node.kind === this.kind.FunctionExpression;
  }

  private isFnNode(node: Ast.Node): node is FnNode {
    const k = this.kind;
    return (
      node.kind === k.FunctionDeclaration ||
      node.kind === k.FunctionExpression ||
      node.kind === k.ArrowFunction ||
      node.kind === k.MethodDeclaration
    );
  }

  private isFunctionBoundary(node: Ast.Node): boolean {
    const k = this.kind;
    return (
      this.isFnNode(node) ||
      node.kind === k.Constructor ||
      node.kind === k.GetAccessor ||
      node.kind === k.SetAccessor
    );
  }

  private isCallLike(node: Ast.Node): node is Ast.CallExpression | Ast.NewExpression {
    return node.kind === this.kind.CallExpression || node.kind === this.kind.NewExpression;
  }

  private text(node: Ast.Node): string {
    return this.sourceFile.text.slice(node.getStart(this.sourceFile), node.end);
  }

  /** The call a member access is the callee of, e.g. `x.todos` in `x.todos({ ... })`. */
  private callOf(access: Ast.Node): Ast.CallExpression | undefined {
    let node = access;
    let parent = node.parent;
    while (parent && (parent.kind === this.kind.ParenthesizedExpression || parent.kind === this.kind.NonNullExpression)) {
      node = parent;
      parent = node.parent;
    }
    if (parent && parent.kind === this.kind.CallExpression && same((parent as Ast.CallExpression).expression, node)) {
      return parent as Ast.CallExpression;
    }
    return undefined;
  }

  private nameOfProperty(name: Ast.Node | undefined): string | undefined {
    if (!name) return undefined;
    const k = this.kind;
    if (name.kind === k.Identifier || name.kind === k.StringLiteral || name.kind === k.NoSubstitutionTemplateLiteral) {
      return (name as Ast.Identifier).text;
    }
    return undefined;
  }

  /** Name a function goes by: its own, or that of the variable/property it is assigned to. */
  private functionName(fn: FnNode): string | undefined {
    const k = this.kind;
    if (fn.kind === k.MethodDeclaration) {
      const own = this.nameOfProperty(fn.name);
      const owner = fn.parent as Ast.ClassDeclaration;
      const className = owner && (owner.kind === k.ClassDeclaration || owner.kind === k.ClassExpression) ? owner.name?.text : undefined;
      return own && className ? `${className}_${own}` : own;
    }
    if (fn.kind !== k.ArrowFunction && fn.name) return fn.name.text;
    if (fn.kind === k.FunctionDeclaration) return this.moduleName;
    let node: Ast.Node = fn;
    for (let parent = node.parent; parent; node = parent, parent = node.parent) {
      switch (parent.kind) {
        case k.ParenthesizedExpression:
        case k.AsExpression:
        case k.SatisfiesExpression:
        case k.CallExpression:
          continue;
        case k.VariableDeclaration:
          return this.nameOfProperty((parent as Ast.VariableDeclaration).name);
        case k.PropertyAssignment:
        case k.PropertyDeclaration:
          return this.nameOfProperty((parent as Ast.PropertyAssignment).name);
        case k.ExportAssignment:
          return this.moduleName;
      }
      return undefined;
    }
    return undefined;
  }

  private qualifiedName(name: string | undefined): string {
    const safe = name && graphqlName(name);
    return !safe || safe === this.moduleName ? this.moduleName : `${this.moduleName}_${safe}`;
  }

  /** Builds a diagnostic for a range of this module's source. */
  diagnostic(severity: Severity, code: string, start: number, end: number, message: string): Diagnostic {
    const position = this.sourceFile.getLineAndCharacterOfPosition(start);
    return enrich({ severity, code, message, file: this.file, start, end, line: position.line + 1, column: position.character + 1 });
  }

  private report(
    severity: Severity,
    code: string,
    node: Ast.Node,
    message: string,
    extra?: Pick<Diagnostic, 'fix' | 'related' | 'help'>,
  ): void {
    const start = node.getStart(this.sourceFile);
    const id = `${code}:${start}:${node.end}`;
    if (this.reported.has(id)) return;
    this.reported.add(id);
    this.diagnostics.push(Object.assign(this.diagnostic(severity, code, start, node.end, message), extra));
  }

  get sourceText(): string {
    return this.sourceFile.text;
  }

  /**
   * Where module-level declarations can be inserted without changing line numbers or
   * meaning: after the directive prologue ("use client"), and otherwise right before
   * the first statement, so a leading shebang or pragma comment such as
   * `@jsxImportSource` stays the first thing in the file.
   */
  get insertion(): { at: number; before: string; after: string } {
    const statements = this.sourceFile.statements;
    let prologue: Ast.Node | undefined;
    for (const statement of statements) {
      const expression = (statement as Ast.ExpressionStatement).expression;
      if (statement.kind !== this.kind.ExpressionStatement || expression.kind !== this.kind.StringLiteral) break;
      prologue = statement;
    }
    if (prologue) {
      // A directive may rely on semicolon insertion; code on the same line needs a real one.
      const terminated = this.sourceFile.text[prologue.end - 1] === ';';
      return { at: prologue.end, before: terminated ? ' ' : '; ', after: '' };
    }
    const first = statements[0];
    return { at: first ? first.getStart(this.sourceFile) : this.sourceFile.text.length, before: '', after: ' ' };
  }

  // ---------------------------------------------------------------------------
  // Phase 1: which functions own fragments
  // ---------------------------------------------------------------------------

  /**
   * For a function literal passed straight into a call, the expressions its parameters
   * get their schema data from: the receiver (`todos` in `todos.map(cb)`), and for
   * parameters without annotations (which the call must be inferring) the other
   * arguments. Undefined when the call passes no schema data along.
   */
  private callbackSources(fn: FnNode): Ast.Node[] | undefined {
    if (!this.isFunctionLiteral(fn)) return undefined;
    const parent = fn.parent;
    if (!parent || !this.isCallLike(parent)) return undefined;
    const args = parent.arguments;
    if (!args || !args.some((arg) => same(arg, fn))) return undefined;
    const sources: Ast.Node[] = [];
    const callee = this.skipOuter(parent.expression);
    if (callee.kind === this.kind.PropertyAccessExpression || callee.kind === this.kind.ElementAccessExpression) {
      const receiver = (callee as Ast.PropertyAccessExpression).expression;
      if (this.carriedAt(receiver).length) sources.push(receiver);
    }
    if (fn.parameters.some((parameter) => !parameter.type)) {
      for (const arg of args) {
        if (same(arg, fn) || this.isFunctionLiteral(arg)) continue;
        if (this.carriedAt(arg).length) sources.push(arg);
      }
    }
    return sources.length ? sources : undefined;
  }

  /** Properties of a plain props object type that hold schema data. */
  private recordSlots(type: Sync.Type): { name: string; carried: readonly string[] }[] {
    const { TypeFlags } = this.host.backend.sync;
    const base = this.checker.getNonNullableType(type);
    if (!(base.flags & (TypeFlags.Object | TypeFlags.Intersection))) return [];
    if (this.checker.isArrayType(base) || this.checker.isTupleType(base)) return [];
    // Props types come from the project; skip the long tail of library types.
    const symbol = base.getSymbol();
    if (symbol && symbol.declarations.some((declaration) => declaration.path.includes('/node_modules/'))) return [];
    const properties = this.checker.getPropertiesOfType(base);
    if (!properties.length || properties.length > 64) return [];
    const types = this.checker.getTypeOfSymbol(properties);
    const slots: { name: string; carried: readonly string[] }[] = [];
    properties.forEach((property, index) => {
      const carried = this.facts.carried(types[index]!);
      if (carried.length) slots.push({ name: property.name, carried });
    });
    return slots;
  }

  /** The fragments a function owns, one per parameter slot that receives schema data. */
  entryOf(fn: FnNode): Entry | undefined {
    const key = keyOf(fn);
    let entry = this.entries.get(key);
    if (entry !== undefined) return entry ?? undefined;
    entry = null;
    this.entries.set(key, entry);

    if (!fn.body || this.callbackSources(fn) || this.reducerOf(fn)) return undefined;
    const { TypeFlags } = this.host.backend.sync;
    const slots: Slot[] = [];
    let name: string | undefined;
    const add = (index: number, path: readonly string[], label: string, carried: readonly string[], node: Ast.Node) => {
      name ??= this.functionName(fn);
      if (!name) return;
      const on = this.schema.typeConditionFor(carried);
      if (!on) {
        this.report('error', codes.typeCondition, node, `No GraphQL type covers ${carried.join(' | ')}, so "${label}" cannot become a fragment.`);
        return;
      }
      slots.push({ index, path, on, fragment: `${this.qualifiedName(name)}_${graphqlName(label)}` });
    };

    fn.parameters.forEach((parameter, index) => {
      if (parameter.dotDotDotToken) return;
      const paramName = parameter.name.kind === this.kind.Identifier ? (parameter.name as Ast.Identifier).text : undefined;
      if (paramName === 'this') return;
      const type = this.typeAt(parameter);
      const relevant = TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection | TypeFlags.TypeParameter;
      if (!(type.flags & relevant)) return;
      const carried = this.facts.carried(type);
      if (carried.length) {
        add(index, [], paramName ?? `arg${index}`, carried, parameter);
        return;
      }
      for (const slot of this.recordSlots(type)) add(index, [slot.name], slot.name, slot.carried, parameter);
    });

    if (!slots.length) return undefined;
    entry = { file: this.file, name: name!, slots };
    this.entries.set(key, entry);
    return entry;
  }

  private fragmentFor(fn: FnNode, slot: Slot): FragmentIR {
    let fragment = this.fragments.get(slot.fragment);
    if (!fragment) {
      fragment = {
        kind: 'fragment',
        name: slot.fragment,
        on: slot.on,
        file: this.file,
        set: createSelectionSet(slot.on),
        arguments: [],
        start: fn.getStart(this.sourceFile),
        end: fn.end,
      };
      this.fragments.set(slot.fragment, fragment);
      this.fragmentFns.set(fragment, fn);
    }
    return fragment;
  }

  private slotTarget(param: ParamPath): readonly Target[] {
    const entry = this.entryOf(param.fn);
    const slot = entry?.slots.find(
      (candidate) =>
        candidate.index === param.index &&
        candidate.path.length === param.path.length &&
        candidate.path.every((segment, index) => segment === param.path[index]),
    );
    if (!slot) return EMPTY.targets;
    const fragment = this.fragmentFor(param.fn, slot);
    return [{ set: fragment.set, root: fragment }];
  }

  // ---------------------------------------------------------------------------
  // Operations
  // ---------------------------------------------------------------------------

  private isStartQuery(call: Ast.CallExpression): boolean {
    const callee = this.skipOuter(call.expression);
    const k = this.kind;
    let nameNode: Ast.Node;
    if (callee.kind === k.Identifier) nameNode = callee;
    else if (callee.kind === k.PropertyAccessExpression) nameNode = (callee as Ast.PropertyAccessExpression).name;
    else return false;
    let symbol = this.symbolAt(nameNode);
    if (!symbol) return false;
    if (symbol.flags & this.host.backend.sync.SymbolFlags.Alias) symbol = this.checker.getAliasedSymbol(symbol);
    return (
      symbol.name === START_QUERY &&
      symbol.declarations.some((declaration) => declaration.path === this.host.generatedPath)
    );
  }

  /**
   * `executor.field(...)` where the receiver is the generated `$Mutation` /
   * `$Subscription` interface. Detected by type, so an executor passed around (as a
   * prop, say) still compiles.
   */
  private executorCall(call: Ast.CallExpression): ExecutorCall | undefined {
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== k.PropertyAccessExpression && callee.kind !== k.ElementAccessExpression) return undefined;
    const receiver = (callee as Ast.PropertyAccessExpression).expression;
    const kind = this.facts.executorKind(this.typeAt(receiver));
    if (!kind) return undefined;
    const name =
      callee.kind === k.PropertyAccessExpression
        ? this.nameOfProperty((callee as Ast.PropertyAccessExpression).name)
        : this.executorKey((callee as Ast.ElementAccessExpression).argumentExpression);
    const root = kind === 'mutation' ? this.schema.mutationType : this.schema.subscriptionType;
    const field = name === undefined || !root ? undefined : this.schema.field(root, name);
    return field && { kind, field, receiver };
  }

  /**
   * The field an element access on an executor picks: `executor['field']`, or a key
   * the checker types as one string literal. The key is dropped from the compiled
   * call, so it must not have effects; anything else cannot become an operation.
   */
  private executorKey(key: Ast.Node): string | undefined {
    const k = this.kind;
    const node = this.skipOuter(key);
    if (node.kind === k.StringLiteral || node.kind === k.NoSubstitutionTemplateLiteral) return (node as Ast.StringLiteral).text;
    const type = this.typeAt(node);
    if (this.isEffectFree(node) && type.flags & this.host.backend.sync.TypeFlags.StringLiteral) {
      return (type as Sync.StringLiteralType).value;
    }
    this.report('error', codes.executorKey, key,
      `"${this.text(key)}" does not name one mutation or subscription field. Call the field by name, like ` +
      'executor.field({ ... }), or index with a constant (const field = \'name\'): every call site is compiled into one operation.');
    return undefined;
  }

  /** An expression that can be evaluated any number of times, or not at all: a name or a property chain. */
  private isEffectFree(expression: Ast.Node): boolean {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind === k.Identifier || node.kind === k.ThisKeyword) return true;
    return node.kind === k.PropertyAccessExpression && this.isEffectFree((node as Ast.PropertyAccessExpression).expression);
  }

  private operationFor(call: Ast.CallExpression): OperationIR | undefined {
    const key = keyOf(call);
    let operation = this.operationsByCall.get(key);
    if (operation !== undefined) return operation ?? undefined;
    this.operationsByCall.set(key, null);
    if (!call.arguments.length && this.schema.queryType && this.isStartQuery(call)) {
      operation = this.createOperation(call, 'query', 'Query', this.schema.queryType);
      return operation;
    }
    const executor = this.executorCall(call);
    return executor && this.executorOperation(call, executor);
  }

  private createOperation(
    call: Ast.CallExpression,
    type: OperationIR['operation'],
    suffix: string,
    rootType: string,
    executor?: ExecutorMeta,
  ): OperationIR {
    let boundary: Ast.Node | undefined;
    let name: string | undefined;
    for (let node = call.parent; node; node = node.parent) {
      if (!this.isFunctionBoundary(node)) continue;
      boundary ??= node;
      if (this.isFnNode(node)) name = this.functionName(node);
      if (name) break;
    }

    const base = this.qualifiedName(name) + suffix;
    let operationName = base;
    for (let index = 2; this.operations.some((other) => other.name === operationName); index++) {
      operationName = `${base}${index}`;
    }

    const operation: OperationIR = {
      kind: 'operation',
      operation: type,
      name: operationName,
      file: this.file,
      set: createSelectionSet(rootType),
      variables: [],
      start: call.getStart(this.sourceFile),
      end: call.end,
      argsStart: call.expression.end,
    };
    this.operations.push(operation);
    this.operationsByCall.set(keyOf(call), operation);
    this.operationMeta.set(operation, { call, callStart: operation.start, boundary, executor });
    return operation;
  }

  /**
   * A mutation or subscription: one operation per call site, selecting the one root
   * field that is called. Its arguments stay where they are written and become
   * variables; fields read from the result are added below the root field.
   */
  private executorOperation(call: Ast.CallExpression, executorCall: ExecutorCall): OperationIR {
    const { kind, field } = executorCall;
    const rootType = (kind === 'mutation' ? this.schema.mutationType : this.schema.subscriptionType)!;
    const suffix = `_${graphqlName(field.name)}${kind === 'mutation' ? 'Mutation' : 'Subscription'}`;
    const childType = this.schema.compositeFieldType(field);
    const executor: ExecutorMeta = {
      ...executorCall,
      args: field.args.length ? call.arguments[0] : undefined,
      passthrough: undefined,
      target: childType ? createSelectionSet(childType) : undefined,
    };
    const operation = this.createOperation(call, kind, suffix, rootType, executor);
    const spread = call.arguments.find((arg) => arg.kind === this.kind.SpreadElement);
    if (spread) {
      // The compiled call puts the artifact first and the variables in their own
      // position; a spread hides which of its values goes where.
      executor.args = undefined;
      this.report('error', codes.executorSpread, spread,
        `Pass the arguments of ${field.name}() one by one instead of spreading "${this.text(spread)}": ` +
        `${field.name}(${field.args.length ? 'args, ' : ''}${kind === 'subscription' ? 'reducer, ' : ''}options), ` +
        'leaving out what you do not need, so the compiler can see the arguments object and the options.');
    }

    let args: readonly Argument[] = [];
    const value = executor.args && this.skipOuter(executor.args);
    // Declared all the same, so the only error is the one above.
    if (spread) args = this.passthroughArguments(field, operation, executor, spread);
    else if (value && !(value.kind === this.kind.Identifier && (value as Ast.Identifier).text === 'undefined')) {
      if (this.isArgumentsLiteral(value)) {
        const printed = this.fieldArguments(field, call, operation);
        if (printed !== undefined) args = printed;
      } else {
        args = this.passthroughArguments(field, operation, executor, value);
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
    if (kind === 'subscription' && !spread) this.findReducer(call, executor);
    return operation;
  }

  /**
   * A subscription's reducer: the argument after the field's arguments, unless it is
   * the options object. Its events and what it returns are read like any other data,
   * so the compiler has to see the function.
   */
  private findReducer(call: Ast.CallExpression, executor: ExecutorMeta): void {
    const k = this.kind;
    const arg = call.arguments[executor.field.args.length ? 1 : 0];
    if (!arg || arg.kind === k.SpreadElement) return;
    const node = this.skipOuter(arg);
    if (node.kind === k.ObjectLiteralExpression) return;
    if (!this.isFunctionLiteral(node)) {
      const { SignatureKind } = this.host.backend.sync;
      const type = this.checker.getNonNullableType(this.typeAt(node));
      if (!this.checker.getSignaturesOfType(type, SignatureKind.Call).length) return; // options
    }
    executor.reducer = arg;
    executor.reducerFn = this.functionFromExpression(node);
    if (executor.reducerFn || (!executor.target && !this.carriedAt(call).length)) return;
    this.report('error', codes.reducerNotTraceable, arg,
      `Cannot see which function "${this.text(arg)}" is, so the fields its events and its result are read with are unknown. ` +
      'Pass the reducer as a function literal, or as the name of a function declared in your code.');
  }

  /** An object literal the compiler can see each argument of. */
  private isArgumentsLiteral(node: Ast.Node): boolean {
    const k = this.kind;
    return (
      node.kind === k.ObjectLiteralExpression &&
      (node as Ast.ObjectLiteralExpression).properties.every(
        (property) => property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment,
      )
    );
  }

  /**
   * Arguments passed as one object the compiler cannot see into (`mutation.addTodo(input)`,
   * as forms produce): every argument of the field becomes a variable of the same
   * name, read off the object once when the call runs (see `executorEdits`).
   */
  private passthroughArguments(
    field: GraphQLField<unknown, unknown>,
    operation: OperationIR,
    executor: ExecutorMeta,
    value: Ast.Node,
  ): Argument[] {
    executor.passthrough = new Map();
    const args: Argument[] = [];
    for (const arg of field.args) {
      const name = this.addVariable(operation, arg.name, String(arg.type), `(${this.text(value)}).${arg.name}`);
      executor.passthrough.set(operation.variables.find((variable) => variable.name === name)!, arg.name);
      args.push({ name: arg.name, value: { kind: 'variable', name } });
    }
    return args.sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  /**
   * What an executor call evaluates to: the root field's result, or for a subscription
   * with a reducer, whatever the reducer returns (the event, the previous value, or
   * other data entirely). Only where the call's type carries schema data.
   */
  private executorResult(call: Ast.CallExpression, operation: OperationIR): Value {
    const { target, reducerFn } = this.operationMeta.get(operation)!.executor!;
    const typenames = this.carriedAt(call);
    if (!typenames.length) return EMPTY;
    let targets: readonly Target[];
    if (reducerFn && reducerFn.getSourceFile().fileName === this.file) {
      targets = this.union(this.returnsOf(reducerFn)).targets;
    } else {
      // No reducer, or one declared in another module, which can only return the
      // events (and previous values) it is given.
      targets = target ? [{ set: target, root: operation }] : [];
    }
    targets = this.compatible(targets, typenames);
    return targets.length ? { targets } : EMPTY;
  }

  /** The subscription a reducer literal is passed to: `subscription.field(args, (previous, event) => ...)`. */
  private reducerOf(fn: FnNode): OperationIR | undefined {
    if (!this.isFunctionLiteral(fn)) return undefined;
    const k = this.kind;
    let node: Ast.Node = fn;
    while (
      node.parent &&
      (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.AsExpression ||
        node.parent.kind === k.SatisfiesExpression || node.parent.kind === k.NonNullExpression ||
        node.parent.kind === k.TypeAssertionExpression)
    ) {
      node = node.parent;
    }
    const parent = node.parent;
    if (!parent || parent.kind !== k.CallExpression) return undefined;
    const operation = this.operationFor(parent as Ast.CallExpression);
    if (operation?.operation !== 'subscription') return undefined;
    return same(this.operationMeta.get(operation)!.executor!.reducer, node) ? operation : undefined;
  }

  /**
   * A reducer passed by reference (`subscription.todoAdded(args, appendTodo)`) is called
   * with events, so its fragments are spread on the subscription's result.
   */
  private spreadReducer(operation: OperationIR): void {
    const { call, executor } = this.operationMeta.get(operation)!;
    const fn = executor?.reducerFn;
    if (!fn || this.reducerOf(fn)) return;
    const entry = this.host.entryFor(fn);
    if (!entry) return;
    const events = executor.target ? [{ set: executor.target, root: operation }] : [];
    for (const slot of entry.slots) {
      if (slot.index > 1 || slot.path.length) continue;
      // The previous value is what the reducer returned before: what the call evaluates
      // to, which can include the reducer's own fragments (not spread into themselves).
      const targets = slot.index === 1 ? events : this.resolve(call).targets.filter((target) => target.root.name !== slot.fragment);
      this.addSpread(targets, slot, entry, executor.reducer!, undefined);
    }
  }

  /** Applies the rewrites that fall inside a range to the source text of that range. */
  private textWithEdits(start: number, end: number, edits: readonly Edit[]): string {
    let text = this.sourceFile.text.slice(start, end);
    const inside = outermost(edits.filter((edit) => edit.start >= start && edit.end <= end)).sort((a, b) => b.start - a.start);
    for (const edit of inside) text = text.slice(0, edit.start - start) + edit.text + text.slice(edit.end - start);
    return text;
  }

  /**
   * Rewrites `executor.field(args, ...rest)` into `executor(artifact, "field", variables, ...rest)`.
   * Argument values keep their place, so they run once, in source order, when the call does.
   */
  private executorEdits(operation: OperationIR, inner: readonly Edit[], linked: readonly VariableDef[]): Edit[] {
    const { call, executor } = this.operationMeta.get(operation)!;
    const { args, passthrough, receiver, field } = executor!;
    const source = (node: Ast.Node) => this.textWithEdits(node.getStart(this.sourceFile), node.end, inner);

    const entries: string[] = [];
    // The linked variables: the call's own, minus any linking found unused, plus those
    // the fragments spread on the result need. The latter are evaluated here too.
    for (const variable of linked) {
      if (passthrough?.has(variable)) continue;
      const node = this.inPlace.get(variable);
      entries.push(`${variable.name}: ${node ? source(node) : variable.expr}`);
    }
    let variables: string | undefined = entries.length ? `{ ${entries.join(', ')} }` : undefined;
    if (passthrough && args) {
      // Exactly the field's arguments, each read once: no extra keys reach the server,
      // and getters do not run again when urql hashes and serializes the variables.
      const chain = field.args.every(isOptionalArgument) ? '?.' : '.';
      const picks = [...passthrough].map(([variable, arg]) => `${variable.name}: $nogql${chain}${arg}`);
      const picked = `(($nogql) => ({ ${picks.join(', ')} }))(${source(args)})`;
      variables = entries.length ? `{ ...${picked}, ${entries.join(', ')} }` : picked;
    }

    const start = call.getStart(this.sourceFile);
    // `executor?.field(...)` keeps its chain: when the executor is absent, nothing runs.
    const callee = call.expression.kind === this.kind.NonNullExpression ? (call.expression as Ast.NonNullExpression).expression : call.expression;
    const optional = !!(callee as Ast.PropertyAccessExpression | Ast.ElementAccessExpression).questionDotToken;
    const head = `${source(receiver)}${optional ? '?.' : ''}(${artifactBinding(operation)}, ${JSON.stringify(field.name)}`;
    const first = call.arguments[0];
    if (!first) return [{ start, end: call.end, text: `${head}${variables ? `, ${variables}` : ''})` }];
    const firstStart = first.getStart(this.sourceFile);
    if (!args) return [{ start, end: firstStart, text: `${head}, ${variables ?? 'undefined'}, ` }];
    return [
      { start, end: firstStart, text: `${head}, ` },
      { start: firstStart, end: first.end, text: variables ?? 'undefined' },
    ];
  }

  // ---------------------------------------------------------------------------
  // Hoisting: expressions that become operation variables
  // ---------------------------------------------------------------------------

  /**
   * Whether an expression can be evaluated where the query starts: it must be free of
   * side effects (no calls or assignments) and only use bindings that exist by then.
   */
  private canHoist(expression: Ast.Node, operation: OperationIR): boolean {
    if (this.isInPlace(expression, operation)) return true;
    const cacheKey = `${keyOf(expression)}@${operation.name}`;
    let result = this.hoistable.get(cacheKey);
    if (result === undefined) {
      result = this.checkHoist(expression, this.operationMeta.get(operation)!);
      this.hoistable.set(cacheKey, result);
    }
    return result;
  }

  /**
   * Arguments of a mutation or subscription call are evaluated where they are written,
   * once, when the call runs; nothing about them needs to be known earlier.
   */
  private isInPlace(expression: Ast.Node, operation: OperationIR): boolean {
    const args = this.operationMeta.get(operation)?.executor?.args;
    return !!args && within(expression, args);
  }

  private checkHoist(node: Ast.Node, meta: OperationMeta): boolean {
    const k = this.kind;
    const all = (nodes: readonly (Ast.Node | undefined)[]) => nodes.every((child) => !child || this.checkHoist(child, meta));
    switch (node.kind) {
      case k.NumericLiteral:
      case k.BigIntLiteral:
      case k.StringLiteral:
      case k.NoSubstitutionTemplateLiteral:
      case k.TrueKeyword:
      case k.FalseKeyword:
      case k.NullKeyword:
        return true;
      case k.Identifier: {
        const declaration = this.declarationOf(node);
        if (!declaration) return true; // a global
        if (declaration.getSourceFile().fileName !== this.file) return true;
        if (meta.boundary && !within(declaration, meta.boundary)) return true;
        if (!meta.boundary && (declaration.kind === k.FunctionDeclaration || declaration.kind === k.ClassDeclaration)) return true;
        return declaration.end <= meta.callStart;
      }
      case k.PropertyAccessExpression:
        return this.checkHoist((node as Ast.PropertyAccessExpression).expression, meta);
      case k.ElementAccessExpression: {
        const access = node as Ast.ElementAccessExpression;
        return all([access.expression, access.argumentExpression]);
      }
      case k.ParenthesizedExpression:
      case k.NonNullExpression:
      case k.AsExpression:
      case k.SatisfiesExpression:
      case k.TypeAssertionExpression:
      case k.TypeOfExpression:
      case k.SpreadElement:
      case k.SpreadAssignment:
        return this.checkHoist((node as Ast.ParenthesizedExpression).expression, meta);
      case k.PrefixUnaryExpression: {
        const unary = node as Ast.PrefixUnaryExpression;
        if (unary.operator === k.PlusPlusToken || unary.operator === k.MinusMinusToken) return false;
        return this.checkHoist(unary.operand, meta);
      }
      case k.BinaryExpression: {
        const binary = node as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        if (operator >= k.FirstAssignment && operator <= k.LastAssignment) return false;
        return all([binary.left, binary.right]);
      }
      case k.ConditionalExpression: {
        const conditional = node as Ast.ConditionalExpression;
        return all([conditional.condition, conditional.whenTrue, conditional.whenFalse]);
      }
      case k.TemplateExpression:
        return all((node as Ast.TemplateExpression).templateSpans.map((span) => span.expression));
      case k.ArrayLiteralExpression:
        return all((node as Ast.ArrayLiteralExpression).elements);
      case k.ObjectLiteralExpression:
        return all((node as Ast.ObjectLiteralExpression).properties);
      case k.PropertyAssignment: {
        const property = node as Ast.PropertyAssignment;
        if (property.name.kind === k.ComputedPropertyName) return false;
        return this.checkHoist(property.initializer, meta);
      }
      case k.ShorthandPropertyAssignment:
        return this.checkHoist((node as Ast.ShorthandPropertyAssignment).name, meta);
    }
    return false;
  }

  /** A function literal passed to an array method (`todos.map(...)`), which runs it right away. */
  private isArrayCallback(fn: Ast.Node): boolean {
    const parent = fn.parent;
    if (!this.isFunctionLiteral(fn) || !parent || parent.kind !== this.kind.CallExpression) return false;
    const call = parent as Ast.CallExpression;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== this.kind.PropertyAccessExpression || !call.arguments.some((arg) => same(arg, fn))) return false;
    const receiver = this.checker.getNonNullableType(this.typeAt((callee as Ast.PropertyAccessExpression).expression));
    return this.checker.isArrayType(receiver) || this.checker.isTupleType(receiver);
  }

  private addVariable(operation: OperationIR, hint: string, type: string, expr: string, node?: Ast.Node): string {
    // A value written in a mutation's arguments runs exactly once where it is written,
    // so two equal texts (`uuid()`) are still two values.
    const inPlace = !!node && this.isInPlace(node, operation);
    const existing = !inPlace && operation.variables.find((variable) => variable.expr === expr && variable.type === type);
    if (existing) return existing.name;
    const base = graphqlName(hint);
    let name = base;
    for (let suffix = 2; operation.variables.some((variable) => variable.name === name); suffix++) {
      name = `${base}_${suffix}`;
    }
    const variable: VariableDef = { name, type, expr };
    operation.variables.push(variable);
    if (inPlace) this.inPlace.set(variable, node!);
    return name;
  }

  /**
   * The condition under which an access runs, as far as it can be decided where the
   * query starts. Guards that depend on later values are dropped, which only ever
   * widens the condition, so the data is there whenever the access happens.
   */
  private conditionOf(access: Ast.Node, root: RootIR): Condition {
    if (root.kind !== 'operation') return this.fragmentCondition(access, root);
    // Mutations and subscriptions start when they are called; there is no earlier
    // moment at which a guard could be decided.
    if (root.operation !== 'query') return null;
    const meta = this.operationMeta.get(root)!;
    const k = this.kind;
    const parts: string[] = [];
    const guard = (expression: Ast.Node, positive: boolean) => {
      if (this.canHoist(expression, root)) parts.push(`${positive ? '!!' : '!'}(${this.text(expression)})`);
    };

    let child = access;
    let node = access.parent;
    for (; node && !same(node, meta.boundary); child = node, node = node.parent) {
      // A guard is only as good as the moment it runs. Code in a nested function may
      // run long after the query started (an event handler, an effect), when the
      // guard can have a different outcome, so only array callbacks are seen through.
      if (this.isFunctionBoundary(node) && !this.isArrayCallback(node)) return null;
      if (node.kind === k.IfStatement) {
        const statement = node as Ast.IfStatement;
        if (same(child, statement.thenStatement)) guard(statement.expression, true);
        else if (same(child, statement.elseStatement)) guard(statement.expression, false);
      } else if (node.kind === k.ConditionalExpression) {
        const conditional = node as Ast.ConditionalExpression;
        if (same(child, conditional.whenTrue)) guard(conditional.condition, true);
        else if (same(child, conditional.whenFalse)) guard(conditional.condition, false);
      } else if (node.kind === k.BinaryExpression) {
        const binary = node as Ast.BinaryExpression;
        if (same(child, binary.right)) {
          if (binary.operatorToken.kind === k.AmpersandAmpersandToken) guard(binary.left, true);
          else if (binary.operatorToken.kind === k.BarBarToken) guard(binary.left, false);
        }
      }
    }
    // Reads outside the function that starts the query cannot be tied to its guards.
    if (meta.boundary && !node) return null;
    if (!parts.length) return null;
    return new Set([parts.reverse().join(' && ')]);
  }

  // ---------------------------------------------------------------------------
  // Fragment arguments: parameters of a fragment function that are not schema data
  // ---------------------------------------------------------------------------

  /**
   * The parameter slot of `fn` an expression purely refers to: the parameter itself, a
   * binding destructured from it, or a property path off it (`props.comments`).
   */
  private slotOf(expression: Ast.Node, fn: FnNode): ParamPath | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind !== k.Identifier && node.kind !== k.PropertyAccessExpression) return undefined;
    const param = this.resolve(node).param;
    if (!param || !same(param.fn, fn)) return undefined;
    // A slot the function assigns to no longer holds what the caller passed.
    return this.reassignedIn(fn, node) ? undefined : param;
  }

  /** `props.x` as written, without whitespace, comments or optional chaining. */
  private referenceText(node: Ast.Node): string {
    return this.text(node).replace(/\/\*[\s\S]*?\*\/|\/\/.*$|\s+/gm, '').replace(/\?\./g, '.');
  }

  /**
   * Whether `fn` assigns to `reference` (`x`, `props.x`) or to any object it is read
   * from (`props`). Compared by name, so shadowing can only make this answer yes.
   */
  private reassignedIn(fn: FnNode, reference: Ast.Node): boolean {
    const written = fn.body ? this.writesIn(fn.body) : new Set<string>();
    if (!written.size) return false;
    for (let node = this.skipOuter(reference); ; node = this.skipOuter((node as Ast.PropertyAccessExpression).expression)) {
      if (written.has(this.referenceText(node))) return true;
      if (node.kind !== this.kind.PropertyAccessExpression) return false;
    }
  }

  /**
   * References (`x`, `props.x`) that code in `container` may change what they hold or
   * point to: targets of assignments, updates and `delete`, every object they are read
   * from, and objects other names alias (`const a = props`), which can be changed
   * through the alias. Compared by name, so shadowing can only add to it.
   */
  private writesIn(container: Ast.Node): Set<string> {
    const key = keyOf(container);
    const known = this.assignments.get(key);
    if (known) return known;
    const k = this.kind;
    const found = new Set<string>();
    const aliases: Ast.Node[] = [];
    const isReference = (node: Ast.Node) => node.kind === k.Identifier || node.kind === k.PropertyAccessExpression;
    const target = (node: Ast.Node) => {
      node = this.skipOuter(node);
      if (isReference(node) || node.kind === k.ElementAccessExpression) {
        let chain: Ast.Node = node;
        for (;;) {
          if (isReference(chain)) found.add(this.referenceText(chain));
          if (chain.kind !== k.PropertyAccessExpression && chain.kind !== k.ElementAccessExpression) break;
          chain = this.skipOuter((chain as Ast.PropertyAccessExpression).expression);
        }
      } else {
        // Destructuring assignment: every name in the pattern may be written.
        const names = (inner: Ast.Node) => {
          if (inner.kind === k.Identifier) found.add((inner as Ast.Identifier).text);
          inner.forEachChild(names);
        };
        names(node);
      }
    };
    const alias = (value: Ast.Node | undefined) => {
      const node = value && this.skipOuter(value);
      if (node && isReference(node)) aliases.push(node);
    };
    const visit = (node: Ast.Node) => {
      if (node.kind === k.BinaryExpression) {
        const binary = node as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        if (operator >= k.FirstAssignment && operator <= k.LastAssignment) {
          target(binary.left);
          if (operator === k.EqualsToken) alias(binary.right);
        }
      } else if (node.kind === k.PrefixUnaryExpression || node.kind === k.PostfixUnaryExpression) {
        const unary = node as Ast.PrefixUnaryExpression;
        if (unary.operator === k.PlusPlusToken || unary.operator === k.MinusMinusToken) target(unary.operand);
      } else if (node.kind === k.DeleteExpression) {
        target((node as Ast.DeleteExpression).expression);
      } else if (node.kind === k.VariableDeclaration) {
        const declaration = node as Ast.VariableDeclaration;
        if (declaration.name.kind === k.Identifier) alias(declaration.initializer);
      }
      node.forEachChild(visit);
    };
    visit(container);
    // An alias of a primitive is a copy; only objects can be changed through one.
    this.prefetchTypes(aliases);
    for (const node of aliases) if (this.mayBeObject(this.typeAt(node))) target(node);
    this.assignments.set(key, found);
    return found;
  }

  private mayBeObject(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.mayBeObject(member));
    const objectLike = TypeFlags.Object | TypeFlags.Intersection | TypeFlags.TypeParameter | TypeFlags.Any |
      TypeFlags.Unknown | TypeFlags.NonPrimitive | TypeFlags.IndexedAccess | TypeFlags.Conditional | TypeFlags.Substitution;
    return !!(type.flags & objectLike);
  }

  /**
   * Whether a value hoisted to where the query starts may not be what is passed where
   * it is read: some binding it reads (or an object it reads from) is assigned to,
   * anywhere in the scope that declares it, including callbacks that run later.
   */
  private isReassigned(expression: Ast.Node): boolean {
    const k = this.kind;
    let stale = false;
    const visit = (node: Ast.Node) => {
      if (stale) return;
      if (node.kind === k.Identifier) {
        const parent = node.parent;
        // The name in `a.name` is not a reference of its own.
        if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) return;
        const declaration = this.declarationOf(node);
        if (!declaration || declaration.getSourceFile().fileName !== this.file) return;
        let scope: Ast.Node = declaration;
        while (scope.parent && !this.isFunctionBoundary(scope.parent)) scope = scope.parent;
        const owner = scope.parent ?? scope;
        const written = this.writesIn(owner);
        let chain: Ast.Node = node;
        while (chain.parent?.kind === k.PropertyAccessExpression && same((chain.parent as Ast.PropertyAccessExpression).expression, chain)) {
          chain = chain.parent;
        }
        const text = this.referenceText(chain);
        for (const write of written) {
          if (write === text || text.startsWith(`${write}.`) || write.startsWith(`${text}.`)) stale = true;
        }
        return;
      }
      node.forEachChild(visit);
    };
    visit(expression);
    return stale;
  }

  /** The name callers know a slot by, which also names its fragment argument. */
  private slotLabel(param: ParamPath): string {
    if (param.path.length) return graphqlName(param.path.join('_'));
    const name = param.fn.parameters[param.index]?.name;
    return name && name.kind === this.kind.Identifier ? graphqlName((name as Ast.Identifier).text) : `arg${param.index}`;
  }

  /**
   * The defaults a slot reference gets on its way from the parameter, one per level of
   * its path: `function f({ a: { b = 1 } = {} })` gives `b` none, `{}` and 1. Followed
   * through `const` aliases (`const c = b`). Undefined when the way cannot be followed.
   */
  private slotDefaults(expression: Ast.Node, depth = 0): SlotDefault[] | undefined {
    if (depth > 16) return undefined;
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind === k.PropertyAccessExpression) {
      const base = this.slotDefaults((node as Ast.PropertyAccessExpression).expression, depth + 1);
      return base && [...base, NO_DEFAULT];
    }
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration) return undefined;
    if (declaration.kind === k.Parameter) return [this.defaultOf((declaration as Ast.ParameterDeclaration).initializer)];
    if (declaration.kind === k.BindingElement) return this.elementDefaults(declaration as Ast.BindingElement, depth + 1);
    if (declaration.kind === k.VariableDeclaration) {
      const initializer = (declaration as Ast.VariableDeclaration).initializer;
      return initializer && this.slotDefaults(initializer, depth + 1);
    }
    return undefined;
  }

  private elementDefaults(element: Ast.BindingElement, depth: number): SlotDefault[] | undefined {
    const k = this.kind;
    const pattern = element.parent;
    const owner = pattern.parent;
    if (pattern.kind !== k.ObjectBindingPattern || element.dotDotDotToken || depth > 16) return undefined;
    let base: SlotDefault[] | undefined;
    if (owner.kind === k.Parameter) base = [this.defaultOf((owner as Ast.ParameterDeclaration).initializer)];
    else if (owner.kind === k.BindingElement) base = this.elementDefaults(owner as Ast.BindingElement, depth + 1);
    else if (owner.kind === k.VariableDeclaration) {
      const initializer = (owner as Ast.VariableDeclaration).initializer;
      base = initializer && this.slotDefaults(initializer, depth + 1);
    }
    return base && [...base, this.defaultOf(element.initializer)];
  }

  private defaultOf(initializer: Ast.Node | undefined): SlotDefault {
    if (!initializer) return NO_DEFAULT;
    const literal = this.literalOf(initializer);
    if (!literal) return { kind: 'dynamic', text: this.text(initializer) };
    return literal.value === undefined ? NO_DEFAULT : { kind: 'literal', value: literal.value };
  }

  /** `slotDefaults`, or a default nobody can know where the way cannot be followed. */
  private defaultsOf(expression: Ast.Node, param: ParamPath): SlotDefaults {
    const defaults = this.slotDefaults(expression);
    if (defaults && defaults.length === param.path.length + 1) return defaults;
    const unknown: SlotDefault = { kind: 'dynamic', text: this.text(expression) };
    return Array.from({ length: param.path.length + 1 }, () => unknown);
  }

  /**
   * The JavaScript value of an expression that is known at compile time: literals,
   * arrays and objects of literals, and anything the checker types as a single literal
   * (`const SHOW = true`). `{ value: undefined }` is a known `undefined`.
   */
  private literalOf(expression: Ast.Node): { value: JsLiteral | undefined } | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    switch (node.kind) {
      case k.NullKeyword:
        return { value: null };
      case k.TrueKeyword:
        return { value: true };
      case k.FalseKeyword:
        return { value: false };
      case k.NumericLiteral:
        return { value: Number((node as Ast.NumericLiteral).text) };
      case k.StringLiteral:
      case k.NoSubstitutionTemplateLiteral:
        return { value: (node as Ast.StringLiteral).text };
      case k.PrefixUnaryExpression: {
        const unary = node as Ast.PrefixUnaryExpression;
        if (unary.operator === k.MinusToken && unary.operand.kind === k.NumericLiteral) {
          return { value: -Number((unary.operand as Ast.NumericLiteral).text) };
        }
        break;
      }
      case k.Identifier:
        if ((node as Ast.Identifier).text === 'undefined') return { value: undefined };
        break;
      case k.ArrayLiteralExpression: {
        const items: JsLiteral[] = [];
        for (const element of (node as Ast.ArrayLiteralExpression).elements) {
          if (element.kind === k.SpreadElement || element.kind === k.OmittedExpression) return undefined;
          const item = this.literalOf(element);
          if (!item) return undefined;
          items.push(item.value ?? null);
        }
        return { value: items };
      }
      case k.ObjectLiteralExpression: {
        const fields: Record<string, JsLiteral> = {};
        for (const property of (node as Ast.ObjectLiteralExpression).properties) {
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          let value: Ast.Node | undefined;
          if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
          else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
          if (name === undefined || !value) return undefined;
          const field = this.literalOf(value);
          if (!field) return undefined;
          if (field.value !== undefined) fields[name] = field.value;
        }
        return { value: fields };
      }
    }
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(node);
    if (type.flags & TypeFlags.NumberLiteral) return { value: (type as Sync.NumberLiteralType).value };
    if (type.flags & TypeFlags.StringLiteral) return { value: (type as Sync.StringLiteralType).value };
    if (type.flags & TypeFlags.BooleanLiteral) return { value: (type as Sync.BooleanLiteralType).value };
    if (type.flags & TypeFlags.Null) return { value: null };
    if (type.flags & TypeFlags.Undefined) return { value: undefined };
    return undefined;
  }

  private argumentName(fragment: FragmentIR, base: string): string {
    let name = base;
    for (let suffix = 2; fragment.arguments.some((arg) => arg.name === name); suffix++) name = `${base}_${suffix}`;
    return name;
  }

  /** A slot used inside field arguments: `todo.comments({ first: comments })`. */
  private valueArgument(fragment: FragmentIR, param: ParamPath, expression: Ast.Node, type: GraphQLInputType): ArgValue | undefined {
    const label = this.slotLabel(param);
    const defaults = this.defaultsOf(expression, param);
    const fallback = defaults.at(-1)!;
    if (fallback.kind === 'dynamic') {
      this.report('error', codes.dynamicInFragment, expression,
        `"${label}" cannot be a fragment argument because its default value (${fallback.text}) is not a literal. ` +
        'Use a literal default, or compute the value in the parent and pass it in.');
      return undefined;
    }
    let defaultValue: ArgValue | undefined;
    if (fallback.kind === 'literal') {
      defaultValue = literalToValue(fallback.value, type);
      if (!defaultValue) {
        this.report('error', codes.dynamicInFragment, expression,
          `The default value of "${label}" is not a valid ${String(type)}, so it cannot be a fragment argument.`);
        return undefined;
      }
    }
    const slot: ArgSlot = { index: param.index, path: param.path };
    const key = slotKey(slot);
    const printedType = String(type);
    // One argument per slot and GraphQL type, so every use type-checks in GraphQL too.
    const existing = fragment.arguments.find(
      (arg) => arg.use === 'value' && arg.type === printedType && slotKey(arg.slot) === key,
    );
    if (existing) {
      if (defaultsKey(existing.defaults) !== defaultsKey(defaults)) {
        this.report('error', codes.dynamicInFragment, expression,
          `"${label}" is read with different default values in ${fragment.name}. Give it one default.`);
        return undefined;
      }
      return { kind: 'variable', name: existing.name };
    }
    const name = this.argumentName(fragment, label);
    fragment.arguments.push({ name, slot, use: 'value', type: printedType, default: defaultValue, defaults });
    return { kind: 'variable', name };
  }

  /**
   * Like `conditionOf` for a fragment: the innermost guard on the path from the access
   * up to the fragment function that is one of the function's own parameter slots.
   * Guards on anything else (query data, local state) are dropped, which widens.
   */
  private fragmentCondition(access: Ast.Node, fragment: FragmentIR): Condition {
    const fn = this.fragmentFns.get(fragment);
    if (!fn) return null;
    const k = this.kind;
    let child = access;
    for (let node = access.parent; node && !same(node, fn); child = node, node = node.parent) {
      if (this.isFunctionBoundary(node) && !this.isArrayCallback(node)) return null;
      let guard: string | undefined;
      if (node.kind === k.IfStatement) {
        const statement = node as Ast.IfStatement;
        if (same(child, statement.thenStatement)) guard = this.guardOf(fragment, fn, statement.expression, true);
        else if (same(child, statement.elseStatement)) guard = this.guardOf(fragment, fn, statement.expression, false);
      } else if (node.kind === k.ConditionalExpression) {
        const conditional = node as Ast.ConditionalExpression;
        if (same(child, conditional.whenTrue)) guard = this.guardOf(fragment, fn, conditional.condition, true);
        else if (same(child, conditional.whenFalse)) guard = this.guardOf(fragment, fn, conditional.condition, false);
      } else if (node.kind === k.BinaryExpression) {
        const binary = node as Ast.BinaryExpression;
        if (same(child, binary.right)) {
          if (binary.operatorToken.kind === k.AmpersandAmpersandToken) guard = this.guardOf(fragment, fn, binary.left, true);
          else if (binary.operatorToken.kind === k.BarBarToken) guard = this.guardOf(fragment, fn, binary.left, false);
        }
      }
      if (guard) return new Set([guard]);
    }
    return null;
  }

  /** Registers the guard argument an expression stands for, if it is one. */
  private guardOf(fragment: FragmentIR, fn: FnNode, expression: Ast.Node, positive: boolean): string | undefined {
    const k = this.kind;
    let node = this.skipOuter(expression);
    while (node.kind === k.PrefixUnaryExpression && (node as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) {
      positive = !positive;
      node = this.skipOuter((node as Ast.PrefixUnaryExpression).operand);
    }
    if (node.kind === k.BinaryExpression) {
      // `a && b` being true means both are; `a || b` being false means both are.
      const binary = node as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if ((positive && operator === k.AmpersandAmpersandToken) || (!positive && operator === k.BarBarToken)) {
        return this.guardOf(fragment, fn, binary.right, positive) ?? this.guardOf(fragment, fn, binary.left, positive);
      }
      return undefined;
    }
    const param = this.slotOf(node, fn);
    if (!param) return undefined;
    const defaults = this.defaultsOf(node, param);
    if (defaults.at(-1)!.kind === 'dynamic') return undefined;
    const use: ArgUse = positive ? 'guard' : 'not';
    const slot: ArgSlot = { index: param.index, path: param.path };
    const key = `${use}:${slotKey(slot)}`;
    let guards = this.guards.get(fragment);
    if (!guards) this.guards.set(fragment, (guards = new Map()));
    const existing = guards.get(key);
    if (!existing) guards.set(key, { slot, use, label: this.slotLabel(param), defaults });
    else if (existing.defaults && defaultsKey(existing.defaults) !== defaultsKey(defaults)) existing.defaults = undefined;
    return key;
  }

  private guardArgument(fragment: FragmentIR, guard: Guard, defaults: SlotDefaults): string {
    const key = slotKey(guard.slot);
    const existing = fragment.arguments.find((arg) => arg.use === guard.use && slotKey(arg.slot) === key);
    if (existing) return existing.name;
    const hasValue = fragment.arguments.some((arg) => arg.use === 'value' && slotKey(arg.slot) === key);
    const base = guard.use === 'not' ? `not_${guard.label}` : hasValue ? `has_${guard.label}` : guard.label;
    const name = this.argumentName(fragment, base);
    const leaf = defaults.at(-1)!;
    const value = leaf.kind === 'literal' && truthy(leaf.value);
    const fallback = constant(String(guard.use === 'guard' ? value : !value));
    fragment.arguments.push({ name, slot: guard.slot, use: guard.use, type: 'Boolean!', default: fallback, defaults });
    return name;
  }

  /** Turns guards into `@include` arguments once all reads of a fragment are known. */
  private finalizeFragment(fragment: FragmentIR): void {
    const guards = this.guards.get(fragment);
    const argument = (cond: Condition): string | undefined => {
      // A field carries one guard argument; reads behind different guards widen.
      if (!cond || cond.size !== 1 || !guards) return undefined;
      const guard = guards.get([...cond][0]!);
      if (!guard || !guard.defaults) return undefined;
      return this.guardArgument(fragment, guard, guard.defaults);
    };
    walkSelectionSets(fragment.set, (set) => {
      for (const field of set.fields.values()) field.include = argument(field.cond);
      for (const spread of set.spreads.values()) spread.include = argument(spread.cond);
    });
  }

  /**
   * Whether code at `site` runs while the root's function runs: not in a nested
   * function (other than an array callback) that may run later, when a guard evaluated
   * as the query starts can have a different outcome.
   */
  private isTimely(site: Ast.Node, root: RootIR): boolean {
    const boundary = root.kind === 'operation' ? this.operationMeta.get(root)?.boundary : this.fragmentFns.get(root);
    if (boundary && !within(site, boundary)) return false;
    for (let node = site.parent; node && !same(node, boundary); node = node.parent) {
      if (this.isFunctionBoundary(node) && !this.isArrayCallback(node)) return false;
    }
    return true;
  }

  private unknownPassed(reason: 'late' | 'local' | 'spread' | 'computed' | 'written' | 'throws', node: Ast.Node): PassedValue {
    return { kind: 'unknown', reason, text: this.text(node), start: node.getStart(this.sourceFile), end: node.end };
  }

  /**
   * The guards on the way from a call up to the function that starts the query, for
   * values the call passes that are hoisted to where the query starts: the ones that
   * can be hoisted as well, as one condition, and whether any other might be about
   * the value (a guard on query data cannot be: the value is read before the data).
   */
  private hoistContext(site: Ast.Node, operation: OperationIR): { when: string | undefined; unsure: boolean } {
    const meta = this.operationMeta.get(operation)!;
    const k = this.kind;
    const parts: string[] = [];
    let unsure = false;
    const atom = (expression: Ast.Node, positive: boolean): void => {
      let node = this.skipOuter(expression);
      while (node.kind === k.PrefixUnaryExpression && (node as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) {
        positive = !positive;
        node = this.skipOuter((node as Ast.PrefixUnaryExpression).operand);
      }
      if (node.kind === k.BinaryExpression) {
        // `a && b` being true means both are; `a || b` being false means both are.
        const binary = node as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        if ((positive && operator === k.AmpersandAmpersandToken) || (!positive && operator === k.BarBarToken)) {
          atom(binary.left, positive);
          atom(binary.right, positive);
          return;
        }
      }
      if (this.canHoist(node, operation)) parts.push(`${positive ? '!!' : '!'}(${this.text(node)})`);
      else if (!this.isQueryData(node)) unsure = true;
    };
    let child = site;
    let node = site.parent;
    for (; node && !same(node, meta.boundary); child = node, node = node.parent) {
      if (this.isFunctionBoundary(node) && !this.isArrayCallback(node)) return { when: undefined, unsure: true };
      if (node.kind === k.IfStatement) {
        const statement = node as Ast.IfStatement;
        if (same(child, statement.thenStatement)) atom(statement.expression, true);
        else if (same(child, statement.elseStatement)) atom(statement.expression, false);
      } else if (node.kind === k.ConditionalExpression) {
        const conditional = node as Ast.ConditionalExpression;
        if (same(child, conditional.whenTrue)) atom(conditional.condition, true);
        else if (same(child, conditional.whenFalse)) atom(conditional.condition, false);
      } else if (node.kind === k.BinaryExpression) {
        const binary = node as Ast.BinaryExpression;
        if (same(child, binary.right)) {
          if (binary.operatorToken.kind === k.AmpersandAmpersandToken) atom(binary.left, true);
          else if (binary.operatorToken.kind === k.BarBarToken) atom(binary.left, false);
        }
      }
    }
    if (meta.boundary && !node) unsure = true;
    return { when: parts.length ? parts.reverse().join(' && ') : undefined, unsure };
  }

  /** Whether every name a guard reads holds schema data, which no hoisted value reads. */
  private isQueryData(expression: Ast.Node): boolean {
    const k = this.kind;
    let names = 0;
    let other = false;
    const visit = (node: Ast.Node) => {
      if (other) return;
      if (node.kind === k.Identifier) {
        const parent = node.parent;
        if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) return;
        names++;
        if (!this.resolve(node).targets.length) other = true;
        return;
      }
      if (this.isCallLike(node) || this.isFunctionBoundary(node)) other = true;
      else node.forEachChild(visit);
    };
    visit(expression);
    return names > 0 && !other;
  }

  /**
   * Source text of a value hoisted to where the query starts that does not throw
   * there, though the code passing it may only run behind a guard (`p && <C s={p.s} />`):
   * member accesses on a base that may be nullish by its declared type become
   * optional. Wherever the original does not throw, both evaluate the same. Undefined
   * when the expression can throw in another way (`in`, `instanceof`).
   */
  private totalText(expression: Ast.Node): string | undefined {
    const k = this.kind;
    const edits: Edit[] = [];
    let throws = false;
    const visit = (node: Ast.Node) => {
      node.forEachChild(visit);
      if (node.kind === k.BinaryExpression) {
        const operator = (node as Ast.BinaryExpression).operatorToken.kind;
        if (operator === k.InKeyword || operator === k.InstanceOfKeyword) throws = true;
        return;
      }
      if (node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) return;
      const access = node as Ast.PropertyAccessExpression;
      const base = access.expression;
      const shortened = edits.some((edit) => edit.start >= base.pos && edit.end <= base.end);
      if (!shortened && !this.mayBeNullish(base)) return;
      const at = this.tokenAfter(base.end, node.kind === k.PropertyAccessExpression ? '.' : '[');
      if (at === undefined) {
        throws = true;
        return;
      }
      if (access.questionDotToken) return;
      edits.push(node.kind === k.PropertyAccessExpression ? { start: at, end: at, text: '?' } : { start: at, end: at, text: '?.' });
    };
    visit(expression);
    if (throws) return undefined;
    return this.textWithEdits(expression.getStart(this.sourceFile), expression.end, edits);
  }

  /** Position of `char` after `from`, past whitespace and comments only. */
  private tokenAfter(from: number, char: string): number | undefined {
    const text = this.sourceFile.text;
    let at = from;
    while (at < text.length) {
      if (/\s/.test(text[at]!)) at++;
      else if (text.startsWith('//', at)) at = text.indexOf('\n', at) < 0 ? text.length : text.indexOf('\n', at);
      else if (text.startsWith('/*', at)) at = text.indexOf('*/', at) < 0 ? text.length : text.indexOf('*/', at) + 2;
      else if (text.startsWith('?.', at)) return at + 1;
      else return text[at] === char ? at : undefined;
    }
    return undefined;
  }

  /** Whether an expression may be null or undefined by the types it is declared with. */
  private mayBeNullish(expression: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.declaredType(expression);
    if (!type) return true;
    const nullish = TypeFlags.Undefined | TypeFlags.Null | TypeFlags.Void | TypeFlags.Any | TypeFlags.Unknown;
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.some((member) => !!(member.flags & (nullish | TypeFlags.TypeParameter)));
  }

  /** The type an expression has before narrowing: guards do not hold where the query starts. */
  private declaredType(expression: Ast.Node): Sync.Type | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind === k.Identifier) {
      const symbol = this.symbolAt(node);
      return symbol && this.checker.getTypeOfSymbol(symbol);
    }
    if (node.kind === k.PropertyAccessExpression) {
      const access = node as Ast.PropertyAccessExpression;
      const base = this.declaredType(access.expression);
      return base && this.checker.getTypeOfPropertyOfType(this.checker.getNonNullableType(base), access.name.text);
    }
    if (node.kind === k.ElementAccessExpression) return undefined;
    return this.typeAt(node);
  }

  /** Classifies what a caller passes for one slot, in the caller's own root. */
  private classifyPassed(
    expression: Ast.Node,
    root: RootIR,
    timely: boolean,
    context?: { when: string | undefined; unsure: boolean },
  ): PassedValue | undefined {
    const node = this.skipOuter(expression);
    const literal = this.literalOf(node);
    if (literal) return literal.value === undefined ? undefined : { kind: 'literal', value: literal.value };
    if (root.kind === 'operation') {
      if (!this.canHoist(node, root)) return this.unknownPassed('late', node);
      if (this.isReassigned(node)) return this.unknownPassed('written', node);
      const expr = this.totalText(node);
      if (expr === undefined) return this.unknownPassed('throws', node);
      const text = this.text(node);
      const hint = /^[\w$.]+$/.test(text) ? text.split('.').pop() : undefined;
      return { kind: 'hoist', expr, hint, timely, when: context?.when, unsure: context?.unsure ?? false };
    }
    const fn = this.fragmentFns.get(root);
    const param = fn && this.slotOf(node, fn);
    if (!param) return this.unknownPassed('local', node);
    const slot: ArgSlot = { index: param.index, path: param.path };
    return { kind: 'slot', slot, label: this.slotLabel(param), defaults: this.defaultsOf(node, param), timely };
  }

  /**
   * What a call passes for each parameter slot of the callee that is not schema data,
   * classified in the root the spread lands in. Linking matches these against the
   * arguments the callee's fragments turn out to have.
   */
  private passedValues(node: CallLike, entry: Entry, root: RootIR): PassedValues {
    const cacheKey = `${keyOf(node)}@${root.kind}:${root.name}`;
    const cached = this.passedCache.get(cacheKey);
    if (cached) return cached;
    const k = this.kind;
    const values = new Map<string, PassedValue>();
    const literal = new Set<number>();
    const open = new Set<number>();
    let restFrom: number | undefined;
    const timely = this.isTimely(node, root);
    const context = root.kind === 'operation' ? this.hoistContext(node, root) : undefined;
    const isSchemaSlot = (index: number, name?: string) =>
      entry.slots.some((slot) =>
        slot.index === index && (name === undefined ? !slot.path.length : slot.path.length === 1 && slot.path[0] === name));

    // Properties of an object: JSX attributes or an object literal argument, in order,
    // the later winning as in JavaScript. A spread, or a computed key the compiler
    // cannot name, may override any property before it and supply any not listed.
    const properties = (index: number, list: readonly Ast.Node[], read: (property: Ast.Node) => PropertyEntry | undefined) => {
      literal.add(index);
      const entries = list.map(read);
      this.prefetchTypes(entries.flatMap((entry) => (entry?.kind === 'property' && entry.value ? [this.skipOuter(entry.value)] : [])));
      // Names listed so far, and where: a later override is reported at the property.
      const listed = new Map<string, Ast.Node>();
      entries.forEach((entry, position) => {
        if (!entry) return;
        const node = list[position]!;
        if (entry.kind === 'spread') {
          open.add(index);
          const reason = node.kind === k.SpreadAssignment || node.kind === k.JsxSpreadAttribute ? 'spread' : 'computed';
          for (const [name, at] of listed) {
            // Points at the property overridden; a computed key's message quotes the key.
            const unknown = this.unknownPassed(reason, at) as Extract<PassedValue, { kind: 'unknown' }>;
            values.set(passedValueKey(index, name), reason === 'computed' ? { ...unknown, text: this.text(node) } : unknown);
          }
          return;
        }
        const names = entry.kind === 'property' ? [entry.name] : entry.names;
        for (const name of names) {
          if (isSchemaSlot(index, name)) continue;
          listed.set(name, node);
          const key = passedValueKey(index, name);
          if (entry.kind === 'computed') values.set(key, this.unknownPassed('computed', node));
          else if (!entry.value) values.set(key, { kind: 'literal', value: true });
          else {
            const value = this.classifyPassed(entry.value, root, timely, context);
            if (value) values.set(key, value);
            else values.delete(key);
          }
        }
      });
    };

    if (!this.isCallLike(node)) {
      properties(0, node.attributes.properties, (attribute) => {
        if (attribute.kind === k.JsxSpreadAttribute) return { kind: 'spread' };
        if (attribute.kind !== k.JsxAttribute) return undefined;
        const { name, initializer } = attribute as Ast.JsxAttribute;
        if (name.kind !== k.Identifier || (name as Ast.Identifier).text === 'key') return undefined;
        const text = (name as Ast.Identifier).text;
        if (initializer && initializer.kind === k.JsxExpression) {
          const expression = (initializer as Ast.JsxExpression).expression;
          return expression ? { kind: 'property', name: text, value: expression } : undefined;
        }
        // A bare attribute is `true`; `attr="text"` is a string literal.
        return { kind: 'property', name: text, value: initializer };
      });
      // Children are a prop too, but not one the compiler can see as a value.
      const element = node.parent as Ast.JsxElement;
      if (node.kind === k.JsxOpeningElement && element.children.length && !isSchemaSlot(0, 'children')) {
        values.set(passedValueKey(0, 'children'), this.unknownPassed('local', element));
      }
    } else {
      const args = node.arguments ?? [];
      this.prefetchTypes(args.map((arg) => this.skipOuter(arg)));
      for (let index = 0; index < args.length; index++) {
        const arg = args[index]!;
        if (arg.kind === k.SpreadElement) {
          restFrom = index;
          break;
        }
        if (isSchemaSlot(index)) continue;
        const value = this.classifyPassed(arg, root, timely, context);
        if (value) values.set(passedValueKey(index), value);
        const object = this.skipOuter(arg);
        if (object.kind !== k.ObjectLiteralExpression) continue;
        properties(index, (object as Ast.ObjectLiteralExpression).properties, (property) => {
          if (property.kind === k.SpreadAssignment) return { kind: 'spread' };
          const key = (property as Ast.PropertyAssignment).name;
          let name = this.nameOfProperty(key);
          if (name === undefined && key && key.kind === k.ComputedPropertyName) {
            const names = this.computedNames((key as Ast.ComputedPropertyName).expression);
            if (!names) return { kind: 'spread' };
            if (names.length !== 1) return { kind: 'computed', names };
            name = names[0]!;
          }
          if (name === undefined) return { kind: 'spread' };
          if (property.kind === k.PropertyAssignment) return { kind: 'property', name, value: (property as Ast.PropertyAssignment).initializer };
          if (property.kind === k.ShorthandPropertyAssignment) {
            return { kind: 'property', name, value: (property as Ast.ShorthandPropertyAssignment).name };
          }
          return { kind: 'property', name, value: property }; // a method or accessor: never a literal, so unknown
        });
      }
    }

    const passed: PassedValues = { values, literal, open, restFrom };
    this.passedCache.set(cacheKey, passed);
    return passed;
  }

  /**
   * The property names a computed key can evaluate to, from its type: one for a
   * literal (`['n']`), several for a union of literals; undefined when it can be any.
   */
  private computedNames(expression: Ast.Node): string[] | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(this.skipOuter(expression));
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const names: string[] = [];
    for (const member of members) {
      if (member.flags & TypeFlags.StringLiteral) names.push((member as Sync.StringLiteralType).value);
      else if (member.flags & TypeFlags.NumberLiteral) names.push(String((member as Sync.NumberLiteralType).value));
      else return undefined;
    }
    return names.length ? names : undefined;
  }

  // ---------------------------------------------------------------------------
  // Arguments
  // ---------------------------------------------------------------------------

  /** A value the checker knows exactly (`const PAGE = 5`) is as good as a literal. */
  private constantValue(expression: Ast.Node, type: GraphQLInputType): ArgValue | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const nullable = getNullableType(type) as GraphQLInputType;
    if (isListType(nullable) || isInputObjectType(nullable)) return undefined;
    const known = this.typeAt(expression);
    if (known.flags & TypeFlags.NumberLiteral) return constant(String((known as Sync.NumberLiteralType).value));
    if (known.flags & TypeFlags.StringLiteral) {
      const value = (known as Sync.StringLiteralType).value;
      return constant(isEnumType(nullable) ? value : JSON.stringify(value));
    }
    return undefined;
  }

  private dynamicValue(expression: Ast.Node, type: GraphQLInputType, hint: string, root: RootIR): ArgValue | undefined {
    // Inlining drops the expression, so only one that cannot have effects (`next()` typed 'fixed' can).
    const constant = this.isEffectFree(expression) ? this.constantValue(expression, type) : undefined;
    if (constant !== undefined) return constant;
    if (root.kind !== 'operation') {
      const fn = this.fragmentFns.get(root);
      const param = fn && this.slotOf(expression, fn);
      if (param) return this.valueArgument(root, param, expression, type);
      const owner = (fn && this.functionName(fn)) ?? 'this function';
      const reference = this.skipOuter(expression);
      if (fn && (reference.kind === this.kind.Identifier || reference.kind === this.kind.PropertyAccessExpression) &&
          same(this.resolve(reference).param?.fn, fn)) {
        this.report('error', codes.dynamicInFragment, expression,
          `"${this.text(expression)}" is a parameter of ${owner}, but ${owner} assigns to it or changes it through an alias, so it may not ` +
          'hold what the caller passed when the query starts. Read the parameter without changing it, or compute the value in the parent and pass it in.');
        return undefined;
      }
      this.report('error', codes.dynamicInFragment, expression,
        `"${this.text(expression)}" is neither a constant nor a parameter of ${owner}, so the query cannot know it when it starts. ` +
        `Pass it in as a prop (a parameter of ${owner}), or compute it in the parent and pass the result.`);
      return undefined;
    }
    if (!this.canHoist(expression, root)) {
      if (root.operation !== 'query') this.notKnownWhenSent(expression, root);
      else this.report('error', codes.notHoistable, expression,
        `"${this.text(expression)}" must be known when ${START_QUERY}() runs: use values declared before the query starts, without calling functions.`);
      return undefined;
    }
    return { kind: 'variable', name: this.addVariable(root, hint, String(type), this.text(expression), expression) };
  }

  /** An argument of a field read from a mutation/subscription result that is not known when it is sent. */
  private notKnownWhenSent(expression: Ast.Node, operation: OperationIR): void {
    const field = this.operationMeta.get(operation)!.executor!.field.name;
    this.report('error', codes.notKnownWhenSent, expression,
      `"${this.text(expression)}" must be known when the ${operation.operation} is sent, because fields read from the result of ` +
      `${field}() are part of the same request. Use values declared before the ${field}() call, without calling functions. ` +
      'If the value comes from the result itself, read the field in a follow-up query.');
  }

  /** Prints a JavaScript expression as a GraphQL value, hoisting whatever is not a literal. */
  private argumentValue(expression: Ast.Node, type: GraphQLInputType, hint: string, root: RootIR): ArgValue | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    const nullable = getNullableType(type) as GraphQLInputType;
    switch (node.kind) {
      case k.NullKeyword:
        return constant('null');
      case k.TrueKeyword:
        return constant('true');
      case k.FalseKeyword:
        return constant('false');
      case k.NumericLiteral:
        return constant((node as Ast.NumericLiteral).text);
      case k.PrefixUnaryExpression: {
        const unary = node as Ast.PrefixUnaryExpression;
        if (unary.operator === k.MinusToken && unary.operand.kind === k.NumericLiteral) {
          return constant(`-${(unary.operand as Ast.NumericLiteral).text}`);
        }
        break;
      }
      case k.StringLiteral:
      case k.NoSubstitutionTemplateLiteral: {
        const text = (node as Ast.StringLiteral).text;
        return constant(isEnumType(getNamedType(nullable)) && !isListType(nullable) ? text : JSON.stringify(text));
      }
      case k.Identifier:
        if ((node as Ast.Identifier).text === 'undefined') return undefined;
        break;
      case k.ArrayLiteralExpression: {
        if (!isListType(nullable)) break;
        const elements = (node as Ast.ArrayLiteralExpression).elements;
        if (elements.some((element) => element.kind === k.SpreadElement || element.kind === k.OmittedExpression)) break;
        const items = elements.map((element) => this.argumentValue(element, nullable.ofType, hint, root) ?? constant('null'));
        return { kind: 'list', items };
      }
      case k.ObjectLiteralExpression: {
        if (!isInputObjectType(nullable)) break;
        const fields = nullable.getFields();
        const pairs: Argument[] = [];
        let literal = true;
        for (const property of (node as Ast.ObjectLiteralExpression).properties) {
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          const field = name === undefined ? undefined : fields[name];
          let value: Ast.Node | undefined;
          if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
          else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
          if (!field || !value) {
            literal = false;
            break;
          }
          const printed = this.argumentValue(value, field.type, field.name, root);
          if (printed !== undefined) pairs.push({ name: field.name, value: printed });
        }
        if (literal) return { kind: 'object', fields: pairs };
        break;
      }
    }
    return this.dynamicValue(node, type, hint, root);
  }

  /** The arguments of a field call such as `x.todos({ limit: 10 })`, in printing order. */
  private fieldArguments(field: GraphQLField<unknown, unknown>, call: Ast.CallExpression, root: RootIR): Argument[] | undefined {
    const k = this.kind;
    const first = call.arguments[0] && this.skipOuter(call.arguments[0]);
    if (!first || (first.kind === k.Identifier && (first as Ast.Identifier).text === 'undefined')) return [];
    if (first.kind !== k.ObjectLiteralExpression) {
      this.report('error', codes.argsNotLiteral, first,
        `Arguments of "${field.name}" must be written as an object literal, so the compiler can see each argument.`);
      return undefined;
    }
    const pairs: Argument[] = [];
    for (const property of (first as Ast.ObjectLiteralExpression).properties) {
      const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
      let value: Ast.Node | undefined;
      if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
      else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
      if (name === undefined || !value) {
        this.report('error', codes.argsNotLiteral, property,
          `Arguments of "${field.name}" must be plain "name: value" properties.`);
        return undefined;
      }
      const definition = field.args.find((arg) => arg.name === name);
      if (!definition) continue; // the type checker reports unknown arguments
      const printed = this.argumentValue(value, definition.type, name, root);
      if (printed !== undefined) pairs.push({ name, value: printed });
    }
    // Sorted as printed, so the alias does not depend on the order they are written in.
    const sortKey = (arg: Argument) => printArguments([arg]);
    return pairs.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
  }

  // ---------------------------------------------------------------------------
  // Selections
  // ---------------------------------------------------------------------------

  private selectField(
    targets: readonly Target[],
    typenames: readonly string[],
    fieldName: string,
    access: Ast.Node,
  ): readonly Target[] {
    const out: Target[] = [];
    const call = this.callOf(access);
    for (const target of targets) {
      const cond = this.conditionOf(access, target.root);
      if (fieldName === '__typename') {
        const existing = target.set.fields.get(fieldName);
        if (existing) existing.cond = mergeCondition(existing.cond, cond);
        else target.set.fields.set(fieldName, { key: fieldName, name: fieldName, args: [], set: undefined, cond });
        this.recordRead(access, fieldName, { root: target.root, set: target.set, key: fieldName });
        continue;
      }

      // Select on the narrowest types the checker allows at this point: the whole
      // abstract type when nothing was ruled out, inline fragments otherwise.
      const possible = this.schema.possibleTypes(target.set.type);
      const narrowed = typenames.filter((name) => possible.includes(name));
      if (!narrowed.length) continue;
      const sets: SelectionSet[] = [];
      if (narrowed.length === possible.length && this.schema.field(target.set.type, fieldName)) {
        sets.push(target.set);
      } else {
        for (const name of narrowed) {
          if (!this.schema.field(name, fieldName)) continue;
          if (name === target.set.type) {
            sets.push(target.set);
            continue;
          }
          let inline = target.set.inline.get(name);
          if (!inline) target.set.inline.set(name, (inline = createSelectionSet(name)));
          sets.push(inline);
        }
      }

      for (const set of sets) {
        const definition = this.schema.field(set.type, fieldName)!;
        let args: Argument[] = [];
        if (definition.args.length) {
          if (!call) {
            this.report('error', codes.argsNotCalled, access,
              `"${fieldName}" takes arguments, so it has to be called: ${fieldName}({ ... }).`, this.callFix(definition, access));
            continue;
          }
          const printed = this.fieldArguments(definition, call, target.root);
          if (printed === undefined) continue;
          args = printed;
        }
        const key = args.length ? `${fieldName}_${shortHash(printArguments(args))}` : fieldName;
        if (definition.args.length && call) this.rewriteFieldCall(access, call, key);

        let field = set.fields.get(key);
        if (field) field.cond = mergeCondition(field.cond, cond);
        else set.fields.set(key, (field = { key, name: fieldName, args, set: undefined, cond }));
        this.recordRead(access, fieldName, { root: target.root, set, key });

        const childType = this.schema.compositeFieldType(definition);
        if (childType) {
          field.set ??= createSelectionSet(childType);
          out.push({ set: field.set, root: target.root });
        }
      }
    }
    return dedupeTargets(out);
  }

  /** Calling a field whose arguments are all optional is a certain fix: `todo.comments()`. */
  private callFix(field: GraphQLField<unknown, unknown>, access: Ast.Node): Pick<Diagnostic, 'fix'> | undefined {
    if (field.args.some((arg) => isNonNullType(arg.type) && arg.default === undefined && arg.defaultValue === undefined)) return undefined;
    return {
      fix: {
        description: `Call ${field.name}() without arguments`,
        edits: [{ file: this.file, start: access.end, end: access.end, text: '()' }],
      },
    };
  }

  /** Compiled code reads the response key instead of calling the field. */
  private rewriteFieldCall(access: Ast.Node, call: Ast.CallExpression, key: string): void {
    const id = keyOf(access);
    // Two separate edits, the member name and the argument list, so everything
    // between them survives: `?.`, and parentheses around the callee.
    let edit: Edit;
    if (access.kind === this.kind.PropertyAccessExpression) {
      const name = (access as Ast.PropertyAccessExpression).name;
      edit = { start: name.getStart(this.sourceFile), end: name.end, text: key };
    } else if (access.kind === this.kind.ElementAccessExpression) {
      const argument = (access as Ast.ElementAccessExpression).argumentExpression;
      const bracket = this.sourceFile.text.lastIndexOf('[', argument.getStart(this.sourceFile));
      edit = { start: bracket, end: access.end, text: `[${JSON.stringify(key)}]` };
    } else {
      return;
    }
    const existing = this.aliasEdits.get(id);
    if (existing && existing.text !== edit.text) {
      this.report('error', codes.untraceable, access,
        'This call feeds more than one query with different arguments. Read it from a single query.');
      return;
    }
    this.aliasEdits.set(id, edit);
    this.aliasEdits.set(`${id}:call`, { start: call.expression.end, end: call.end, text: '' });
  }

  // ---------------------------------------------------------------------------
  // Resolution: where does the data in an expression come from?
  // ---------------------------------------------------------------------------

  private resolve(node: Ast.Node): Value {
    const key = keyOf(node);
    const known = this.values.get(key);
    if (known) return known;
    if (this.resolving.has(key)) return EMPTY;
    this.resolving.add(key);
    const value = this.resolveUncached(node);
    this.resolving.delete(key);
    this.values.set(key, value);
    return value;
  }

  private union(nodes: readonly (Ast.Node | undefined)[]): Value {
    const targets: Target[] = [];
    for (const node of nodes) if (node) targets.push(...this.resolve(node).targets);
    return targets.length ? { targets: dedupeTargets(targets) } : EMPTY;
  }

  private resolveUncached(node: Ast.Node): Value {
    const k = this.kind;
    switch (node.kind) {
      case k.Identifier: {
        const declaration = this.declarationOf(node);
        if (!declaration || declaration.getSourceFile().fileName !== this.file) return EMPTY;
        return this.resolveDeclaration(declaration);
      }
      case k.PropertyAccessExpression: {
        const access = node as Ast.PropertyAccessExpression;
        return this.resolveMember(access, access.expression, access.name.text);
      }
      case k.ElementAccessExpression: {
        const access = node as Ast.ElementAccessExpression;
        const name = this.nameOfProperty(access.argumentExpression);
        if (name !== undefined && this.facts.direct(this.typeAt(access.expression)).length) {
          return this.resolveMember(access, access.expression, name);
        }
        // Indexing into a list keeps reading from the same selection.
        return { targets: this.resolve(access.expression).targets };
      }
      case k.CallExpression:
        return this.resolveCall(node as Ast.CallExpression);
      case k.ParenthesizedExpression:
      case k.NonNullExpression:
      case k.AsExpression:
      case k.SatisfiesExpression:
      case k.TypeAssertionExpression:
      case k.AwaitExpression:
      case k.SpreadElement:
        return this.resolve((node as Ast.ParenthesizedExpression).expression);
      case k.ConditionalExpression: {
        const conditional = node as Ast.ConditionalExpression;
        return this.union([conditional.whenTrue, conditional.whenFalse]);
      }
      case k.BinaryExpression: {
        const binary = node as Ast.BinaryExpression;
        switch (binary.operatorToken.kind) {
          case k.QuestionQuestionToken:
          case k.BarBarToken:
          case k.AmpersandAmpersandToken:
            return this.union([binary.left, binary.right]);
          case k.CommaToken:
            return this.resolve(binary.right);
        }
        return EMPTY;
      }
      case k.ArrayLiteralExpression:
        return this.union((node as Ast.ArrayLiteralExpression).elements);
    }
    return EMPTY;
  }

  private resolveMember(access: Ast.Node, receiver: Ast.Node, name: string): Value {
    const typenames = this.facts.direct(this.typeAt(receiver));
    if (typenames.length) {
      if (name !== '__typename' && !typenames.some((typename) => this.schema.field(typename, name))) return EMPTY;
      const base = this.resolve(receiver);
      if (!base.targets.length) {
        this.untraceable(receiver, access, name);
        return EMPTY;
      }
      return { targets: this.selectField(base.targets, typenames, name, access) };
    }
    const base = this.resolve(receiver);
    if (base.param) return this.paramMember(base.param, name, access);
    return EMPTY;
  }

  /** Reading `props.todo`: either the fragment's data, or a deeper plain object. */
  private paramMember(param: ParamPath, name: string, node: Ast.Node): Value {
    const next: ParamPath = { fn: param.fn, index: param.index, path: [...param.path, name] };
    if (this.carriedAt(node).length) return { targets: this.slotTarget(next) };
    return { targets: EMPTY.targets, param: next };
  }

  private untraceable(node: Ast.Node, read?: Ast.Node, field?: string): void {
    if (read && field !== undefined) this.recordUntraced(read, field, node);
    this.report('error', codes.untraceable, node,
      `Cannot tell where "${this.text(node)}" comes from. Schema data has to be read from ${START_QUERY}() or from a ` +
      'parameter of the function it is used in, so the compiler knows which query to add the fields to.');
  }

  private compatible(targets: readonly Target[], typenames: readonly string[]): readonly Target[] {
    return targets.filter((target) =>
      this.schema.possibleTypes(target.set.type).some((name) => typenames.includes(name)),
    );
  }

  /** Expressions a function can return. */
  private returnsOf(fn: FnNode): Ast.Node[] {
    const k = this.kind;
    if (!fn.body) return [];
    if (fn.body.kind !== k.Block) return [fn.body];
    const out: Ast.Node[] = [];
    const visit = (node: Ast.Node) => {
      if (this.isFunctionBoundary(node)) return;
      if (node.kind === k.ReturnStatement) {
        const expression = (node as Ast.ReturnStatement).expression;
        if (expression) out.push(expression);
        return;
      }
      node.forEachChild(visit);
    };
    fn.body.forEachChild(visit);
    return out;
  }

  private resolveCall(call: Ast.CallExpression): Value {
    const k = this.kind;
    const operation = this.operationFor(call);
    if (operation?.operation === 'query') return { targets: [{ set: operation.set, root: operation }] };
    if (operation) return this.executorResult(call, operation);

    const callee = this.skipOuter(call.expression);
    let receiver: Ast.Node | undefined;
    if (callee.kind === k.PropertyAccessExpression || callee.kind === k.ElementAccessExpression) {
      receiver = (callee as Ast.PropertyAccessExpression).expression;
      const name =
        callee.kind === k.PropertyAccessExpression
          ? (callee as Ast.PropertyAccessExpression).name.text
          : this.nameOfProperty((callee as Ast.ElementAccessExpression).argumentExpression);
      const typenames = this.facts.direct(this.typeAt(receiver));
      // A field with arguments: `x.todos({ limit: 10 })`.
      if (name !== undefined && typenames.some((typename) => this.schema.field(typename, name))) {
        return this.resolve(callee);
      }
    }

    // Any other call: the schema data it returns can only be data it was given, so
    // the result reads from the same selections as its receiver and arguments.
    const typenames = this.carriedAt(call);
    if (!typenames.length) return EMPTY;
    const sources: (Ast.Node | undefined)[] = [receiver];
    for (const arg of call.arguments) {
      if (this.isFunctionLiteral(arg)) sources.push(...this.returnsOf(arg));
      else sources.push(arg);
    }
    const targets = this.compatible(this.union(sources).targets, typenames);
    return targets.length ? { targets } : EMPTY;
  }

  private resolveDeclaration(declaration: Ast.Node): Value {
    const k = this.kind;
    switch (declaration.kind) {
      case k.VariableDeclaration:
        return this.resolveVariable(declaration as Ast.VariableDeclaration);
      case k.BindingElement:
        return this.resolveBindingElement(declaration as Ast.BindingElement);
      case k.Parameter:
        return this.resolveParameter(declaration as Ast.ParameterDeclaration);
    }
    return EMPTY;
  }

  private resolveVariable(declaration: Ast.VariableDeclaration): Value {
    if (declaration.initializer) return this.resolve(declaration.initializer);
    // `for (const todo of todos)`
    const statement = declaration.parent?.parent;
    if (statement && statement.kind === this.kind.ForOfStatement) {
      return { targets: this.resolve((statement as Ast.ForOfStatement).expression).targets };
    }
    return EMPTY;
  }

  private resolveBindingElement(element: Ast.BindingElement): Value {
    const key = `binding:${keyOf(element)}`;
    const known = this.values.get(key);
    if (known) return known;
    const value = this.resolveBindingElementUncached(element);
    this.values.set(key, value);
    return value;
  }

  private resolveBindingElementUncached(element: Ast.BindingElement): Value {
    const k = this.kind;
    const pattern = element.parent;
    const owner = pattern.parent;
    let source: Value;
    if (owner.kind === k.VariableDeclaration) source = this.resolveVariable(owner as Ast.VariableDeclaration);
    else if (owner.kind === k.Parameter) source = this.resolveParameter(owner as Ast.ParameterDeclaration);
    else if (owner.kind === k.BindingElement) source = this.resolveBindingElement(owner as Ast.BindingElement);
    else return EMPTY;

    // Array patterns and rest elements keep reading from the same selection.
    if (pattern.kind === k.ArrayBindingPattern || element.dotDotDotToken) return { targets: source.targets };

    const name = this.nameOfProperty(element.propertyName ?? element.name);
    if (name === undefined) return EMPTY;
    const typenames = this.facts.direct(this.typeAt(pattern));
    if (typenames.length) {
      if (name !== '__typename' && !typenames.some((typename) => this.schema.field(typename, name))) return EMPTY;
      if (!source.targets.length) {
        this.untraceable(element, element, name);
        return EMPTY;
      }
      return { targets: this.selectField(source.targets, typenames, name, element) };
    }
    if (source.param) return this.paramMember(source.param, name, element.name ?? element);
    return EMPTY;
  }

  private resolveParameter(parameter: Ast.ParameterDeclaration): Value {
    const fn = parameter.parent as FnNode;
    if (!this.isFnNode(fn)) return EMPTY;

    // A reducer's event comes from its subscription; its previous value is whatever
    // it returned before, which is what the subscription call evaluates to.
    const subscription = this.reducerOf(fn);
    if (subscription) {
      const index = fn.parameters.findIndex((candidate) => same(candidate, parameter));
      const typenames = this.carriedAt(parameter);
      if (index > 1 || !typenames.length) return EMPTY;
      const { call, executor } = this.operationMeta.get(subscription)!;
      const event = executor!.target;
      const source = index === 0 ? this.resolve(call).targets : event ? [{ set: event, root: subscription }] : [];
      const targets = this.compatible(source, typenames);
      return targets.length ? { targets } : EMPTY;
    }

    const sources = this.callbackSources(fn);
    if (sources) {
      const typenames = this.carriedAt(parameter);
      if (!typenames.length) return EMPTY;
      const targets = this.compatible(this.union(sources).targets, typenames);
      return targets.length ? { targets } : EMPTY;
    }

    const index = fn.parameters.findIndex((candidate) => same(candidate, parameter));
    const entry = this.entryOf(fn);
    if (!entry || index < 0) return EMPTY;
    const param: ParamPath = { fn, index, path: [] };
    const whole = entry.slots.some((slot) => slot.index === index && !slot.path.length);
    return whole ? { targets: this.slotTarget(param) } : { targets: EMPTY.targets, param };
  }

  // ---------------------------------------------------------------------------
  // Fragment spreads: passing data into another function
  // ---------------------------------------------------------------------------

  private functionFromDeclaration(node: Ast.Node | undefined, depth = 0): FnNode | undefined {
    if (!node || depth > 4) return undefined;
    const k = this.kind;
    if (this.isFnNode(node)) return node.body ? node : undefined;
    if (node.kind === k.VariableDeclaration) {
      const initializer = (node as Ast.VariableDeclaration).initializer;
      return initializer ? this.functionFromExpression(initializer, depth + 1) : undefined;
    }
    return undefined;
  }

  /** Follows a function value to its implementation, through wrappers like `memo(fn)`. */
  private functionFromExpression(expression: Ast.Node, depth = 0): FnNode | undefined {
    if (depth > 4) return undefined;
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (this.isFunctionLiteral(node)) return node;
    if (node.kind === k.CallExpression) {
      for (const arg of (node as Ast.CallExpression).arguments) {
        const fn = this.functionFromExpression(arg, depth + 1);
        if (fn) return fn;
      }
      return undefined;
    }
    if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression) {
      const nameNode = node.kind === k.Identifier ? node : (node as Ast.PropertyAccessExpression).name;
      return this.functionFromDeclaration(this.declarationOf(nameNode), depth + 1);
    }
    return undefined;
  }

  private calleeFunction(node: CallLike): FnNode | undefined {
    const k = this.kind;
    const declaration = this.checker.getResolvedSignature(node).declaration;
    if (
      declaration &&
      !declaration.path.includes('/node_modules/') &&
      (declaration.kind === k.FunctionDeclaration ||
        declaration.kind === k.FunctionExpression ||
        declaration.kind === k.ArrowFunction ||
        declaration.kind === k.MethodDeclaration)
    ) {
      const fn = declaration.resolve() as FnNode | undefined;
      if (fn?.body) return fn;
    }
    // Wrapped components (`memo`, `forwardRef`, ...) resolve to the wrapper's signature.
    const callee = this.isCallLike(node) ? node.expression : node.tagName;
    return this.functionFromExpression(callee);
  }

  private jsxAttributes(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): Map<string, Ast.Node> {
    const k = this.kind;
    const out = new Map<string, Ast.Node>();
    for (const attribute of node.attributes.properties) {
      if (attribute.kind !== k.JsxAttribute) continue;
      const { name, initializer } = attribute as Ast.JsxAttribute;
      if (name.kind !== k.Identifier || !initializer || initializer.kind !== k.JsxExpression) continue;
      const expression = (initializer as Ast.JsxExpression).expression;
      if (expression) out.set((name as Ast.Identifier).text, expression);
    }
    return out;
  }

  private objectProperties(node: Ast.Node): Map<string, Ast.Node> | undefined {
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
   * Spreads a fragment where data is passed in. `call` is the call or JSX element doing
   * so, whose other arguments bind the fragment's arguments; without it (a function
   * handed over by reference) nothing is known about them.
   */
  private addSpread(targets: readonly Target[], slot: Slot, entry: Entry, site: Ast.Node, call: CallLike | undefined): void {
    const possible = this.schema.possibleTypes(slot.on);
    for (const target of this.compatible(targets, possible)) {
      const cond = this.conditionOf(site, target.root);
      const passed = call ? this.passedValues(call, entry, target.root) : UNKNOWN_PASSED;
      // Spreads passing different values stay apart; linking decides whether they differ
      // in a way the fragment cares about.
      const passedId = passedKey(passed);
      const key = passedId ? `${slot.fragment}(${passedId})` : slot.fragment;
      const existing = target.set.spreads.get(key);
      if (existing) existing.cond = mergeCondition(existing.cond, cond);
      else {
        const start = site.getStart(this.sourceFile);
        target.set.spreads.set(key, { name: slot.fragment, file: entry.file, cond, passed, start, end: site.end });
      }
    }
  }

  private spreadsFor(node: CallLike): void {
    const jsx = !this.isCallLike(node);
    const attributes = jsx ? this.jsxAttributes(node) : undefined;
    const args: readonly Ast.Node[] = jsx ? [] : (node.arguments ?? []);

    // Only calls that are handed schema data can need a fragment.
    const passed: Ast.Node[] = attributes ? [...attributes.values()] : [];
    for (const arg of args) {
      const properties = this.objectProperties(arg);
      if (properties) passed.push(...properties.values());
      else if (!this.isFunctionLiteral(arg)) passed.push(arg);
    }
    let receiver: Ast.Node | undefined;
    if (!jsx) {
      const callee = this.skipOuter(node.expression);
      if (callee.kind === this.kind.PropertyAccessExpression) receiver = (callee as Ast.PropertyAccessExpression).expression;
    }
    this.prefetchTypes(receiver ? [...passed, receiver] : passed);
    const carrying = passed.filter((expression) => this.carriedAt(expression).length);
    const receiverCarries = !!receiver && this.carriedAt(receiver).length > 0;
    if (!carrying.length && !receiverCarries) return;

    const spread = (expression: Ast.Node, slot: Slot, entry: Entry) => {
      if (!this.carriedAt(expression).length) return; // null, undefined, ...
      const targets = this.resolve(expression).targets;
      if (!targets.length) {
        this.untraceable(expression);
        return;
      }
      this.addSpread(targets, slot, entry, expression, node);
    };

    if (carrying.length) {
      const fn = this.calleeFunction(node);
      const entry = fn && this.host.entryFor(fn);
      for (const slot of entry?.slots ?? []) {
        if (attributes) {
          if (slot.index !== 0 || slot.path.length !== 1) continue;
          const expression = attributes.get(slot.path[0]!);
          if (expression) spread(expression, slot, entry!);
          continue;
        }
        const arg = args[slot.index];
        if (!arg) continue;
        if (!slot.path.length) {
          spread(arg, slot, entry!);
          continue;
        }
        const properties = this.objectProperties(arg);
        const expression = slot.path.length === 1 ? properties?.get(slot.path[0]!) : undefined;
        if (expression) spread(expression, slot, entry!);
        else if (!properties) {
          this.report('warning', codes.slotNotTraceable, arg,
            `Cannot see which value is passed as "${slot.path.join('.')}" here, so its fields are not added to the query. Pass an object literal instead.`);
        }
      }
    }

    // A function passed by reference (`todos.map(renderTodo)`) is called with the data
    // the call was given, so its fragments are spread on that data.
    if (!jsx) {
      const k = this.kind;
      for (const arg of args) {
        if (arg.kind !== k.Identifier && arg.kind !== k.PropertyAccessExpression) continue;
        if (this.carriedAt(arg).length) continue;
        const fn = this.functionFromExpression(arg);
        const entry = fn && this.host.entryFor(fn);
        if (!entry) continue;
        const sources = [receiver, ...args.filter((other) => other !== arg && !this.isFunctionLiteral(other))];
        const targets = this.union(sources).targets;
        for (const slot of entry.slots) if (!slot.path.length) this.addSpread(targets, slot, entry, node, undefined);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Driver
  // ---------------------------------------------------------------------------

  /** Turns conditions into `@include` variables once all reads of a module are known. */
  private finalize(operation: OperationIR): void {
    const variable = (cond: Condition): string | undefined => {
      if (!cond) return undefined;
      const parts = [...cond].sort();
      const expr = parts.length === 1 ? parts[0]! : parts.map((part) => `(${part})`).join(' || ');
      // `!!(props.showAuthor)` reads best as `$showAuthor`.
      const simple = /^(!!?)\(([\w$.]+)\)$/.exec(expr);
      const hint = simple ? `${simple[1] === '!' ? 'not_' : ''}${simple[2]!.split('.').pop()}` : 'include';
      return this.addVariable(operation, hint, 'Boolean!', expr);
    };
    walkSelectionSets(operation.set, (set) => {
      for (const field of set.fields.values()) field.include = variable(field.cond);
      for (const spread of set.spreads.values()) spread.include = variable(spread.cond);
    });
  }

  run(): this {
    if (this.ran) return this;
    this.ran = true;
    const k = this.kind;

    const accesses: Ast.Node[] = [];
    const bindings: Ast.BindingElement[] = [];
    const calls: CallLike[] = [];
    const typed: Ast.Node[] = [];
    const visit = (node: Ast.Node) => {
      switch (node.kind) {
        case k.PropertyAccessExpression:
        case k.ElementAccessExpression:
          accesses.push(node);
          typed.push((node as Ast.PropertyAccessExpression).expression);
          break;
        case k.BindingElement:
          if (node.parent.kind === k.ObjectBindingPattern && !(node as Ast.BindingElement).dotDotDotToken) {
            bindings.push(node as Ast.BindingElement);
            typed.push(node.parent);
          }
          break;
        case k.CallExpression:
        case k.NewExpression:
        case k.JsxSelfClosingElement:
        case k.JsxOpeningElement:
          calls.push(node as CallLike);
          break;
        case k.FunctionDeclaration:
        case k.FunctionExpression:
        case k.ArrowFunction:
        case k.MethodDeclaration:
          this.functions.push(node as FnNode);
          typed.push(...(node as FnNode).parameters);
          break;
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    this.prefetchTypes(typed);

    // Operations exist even when nothing is read from them yet.
    for (const call of calls) {
      if (call.kind === k.CallExpression) this.operationFor(call as Ast.CallExpression);
    }
    this.checkExecutorUses(accesses, bindings);

    for (const access of accesses) {
      const receiver = (access as Ast.PropertyAccessExpression).expression;
      if (this.facts.direct(this.typeAt(receiver)).length) this.resolve(access);
    }
    for (const binding of bindings) {
      if (this.facts.direct(this.typeAt(binding.parent)).length) this.resolveBindingElement(binding);
    }
    for (const call of calls) this.spreadsFor(call);
    for (const operation of this.operations) if (operation.operation === 'subscription') this.spreadReducer(operation);

    // Every fragment a caller may spread has to exist, even when nothing is read.
    for (const fn of this.functions) {
      const entry = this.entryOf(fn);
      if (!entry) continue;
      for (const slot of entry.slots) {
        const existing = this.fragments.get(slot.fragment);
        const fragment = this.fragmentFor(fn, slot);
        if (existing && existing.start !== fn.getStart(this.sourceFile)) {
          this.report('error', codes.duplicateName, fn,
            `Two functions in this module produce the fragment "${fragment.name}". Rename one of them.`);
        }
      }
    }

    for (const operation of this.operations) this.finalize(operation);
    for (const fragment of this.fragments.values()) this.finalizeFragment(fragment);
    this.edits.push(...this.aliasEdits.values());
    return this;
  }

  /**
   * Every rewrite of the module, composed inside-out: an edit that contains others
   * carries their rewritten text, so queries, executor calls and field reads nest in
   * any order. `queryArguments` gives the new argument list of a `startQuery()` call,
   * which is known once the operation is linked; so are an operation's final
   * variables (`variablesOf`), since linking adds those that fragment arguments need.
   */
  rewrites(
    queryArguments: (operation: OperationIR) => string,
    variablesOf: (operation: OperationIR) => readonly VariableDef[] = (operation) => operation.variables,
  ): Edit[] {
    const edits: Edit[] = [...this.edits];
    for (const operation of this.operations) {
      if (operation.operation === 'query') edits.push({ start: operation.argsStart, end: operation.end, text: queryArguments(operation) });
    }
    // Inner calls first, so that an outer call's text includes theirs.
    const executors = this.operations
      .filter((operation) => operation.operation !== 'query')
      .sort((a, b) => a.end - a.start - (b.end - b.start));
    for (const operation of executors) edits.push(...this.executorEdits(operation, edits, variablesOf(operation)));
    return outermost(edits);
  }

  // ---------------------------------------------------------------------------
  // Provenance, for `nogql why`
  // ---------------------------------------------------------------------------

  private provenanceOf(read: Ast.Node, field: string): ReadProvenance {
    const key = keyOf(read);
    let entry = this.provenance.get(key);
    if (!entry) this.provenance.set(key, (entry = { start: read.getStart(this.sourceFile), end: read.end, field, lands: [] }));
    return entry;
  }

  private recordRead(read: Ast.Node, field: string, land: ReadProvenance['lands'][number]): void {
    const { lands } = this.provenanceOf(read, field);
    if (!lands.some((other) => other.set === land.set && other.key === land.key)) lands.push(land);
  }

  private recordUntraced(read: Ast.Node, field: string, lost: Ast.Node): void {
    this.provenanceOf(read, field).untraced = { start: lost.getStart(this.sourceFile), end: lost.end, text: this.text(lost) };
  }

  /** The innermost read of schema data around an offset of this module. */
  readAt(offset: number): ReadProvenance | undefined {
    let best: ReadProvenance | undefined;
    for (const entry of this.provenance.values()) {
      if (offset < entry.start || offset > entry.end) continue;
      if (!best || entry.end - entry.start < best.end - best.start) best = entry;
    }
    return best;
  }

  /**
   * Executor fields compile to operations only where they are called directly; a field
   * read off an executor and called later cannot be tied to a call site.
   */
  private checkExecutorUses(accesses: readonly Ast.Node[], bindings: readonly Ast.BindingElement[]): void {
    const message = (name: string) =>
      `Call "${name}" directly, like ${name}({ ... }): each call of a mutation or subscription field is compiled into its ` +
      'own operation, so the field cannot be stored, passed around or picked at runtime.';
    for (const access of accesses) {
      if (!this.facts.executorKind(this.typeAt((access as Ast.PropertyAccessExpression).expression))) continue;
      const call = this.callOf(access);
      if (call && this.operationsByCall.get(keyOf(call))) continue;
      // A key that names no single field is already reported as such.
      if (access.kind === this.kind.ElementAccessExpression) {
        const key = (access as Ast.ElementAccessExpression).argumentExpression;
        if (this.reported.has(`${codes.executorKey}:${key.getStart(this.sourceFile)}:${key.end}`)) continue;
      }
      this.report('error', codes.executorNotCalled, access, message(this.text(access)));
    }
    for (const binding of bindings) {
      if (!this.facts.executorKind(this.typeAt(binding.parent))) continue;
      this.report('error', codes.executorNotCalled, binding, message(this.text(binding.propertyName ?? binding)));
    }
  }
}
