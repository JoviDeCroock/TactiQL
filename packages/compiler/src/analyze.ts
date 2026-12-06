import { createHash } from 'node:crypto';
import { basename, dirname } from 'node:path';
import {
  getNamedType,
  getNullableType,
  isEnumType,
  isInputObjectType,
  isListType,
  type GraphQLField,
  type GraphQLInputType,
} from 'graphql';
import type { Ast, Backend, Sync } from './backend.ts';
import { START_QUERY } from './codegen.ts';
import { codes, type Diagnostic, type Severity } from './diagnostics.ts';
import type { TypeFacts } from './facts.ts';
import {
  createSelectionSet,
  mergeCondition,
  type Argument,
  type ArgValue,
  walkSelectionSets,
  type Condition,
  type FragmentIR,
  type OperationIR,
  type RootIR,
  type SelectionSet,
} from './ir.ts';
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
}

const EMPTY: Value = Object.freeze({ targets: Object.freeze([]) as readonly Target[] });

const keyOf = (node: Ast.Node): string => `${node.pos}:${node.end}:${node.kind}`;

const same = (a: Ast.Node | undefined, b: Ast.Node | undefined): boolean =>
  !!a && !!b && a.pos === b.pos && a.end === b.end && a.kind === b.kind;

const within = (node: Ast.Node, container: Ast.Node): boolean =>
  node.pos >= container.pos && node.end <= container.end;

const constant = (text: string): ArgValue => ({ kind: 'constant', text });

const shortHash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 8);

const graphqlName = (text: string): string => {
  const name = text.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[0-9]/.test(name) ? `_${name}` : name;
};

function dedupeTargets(targets: readonly Target[]): readonly Target[] {
  if (targets.length < 2) return targets;
  const seen = new Set<SelectionSet>();
  return targets.filter((target) => (seen.has(target.set) ? false : (seen.add(target.set), true)));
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
  /** Rewrites of field-with-arguments calls into reads of their response key. */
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
  private hoistable = new Map<string, boolean>();
  private aliasEdits = new Map<string, Edit>();
  private reported = new Set<string>();
  private functions: FnNode[] = [];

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
    return { severity, code, message, file: this.file, start, end, line: position.line + 1, column: position.character + 1 };
  }

  private report(severity: Severity, code: string, node: Ast.Node, message: string): void {
    const start = node.getStart(this.sourceFile);
    const id = `${code}:${start}:${node.end}`;
    if (this.reported.has(id)) return;
    this.reported.add(id);
    this.diagnostics.push(this.diagnostic(severity, code, start, node.end, message));
  }

  get sourceText(): string {
    return this.sourceFile.text;
  }

  /** End of the directive prologue ("use client"), where module-level code may be inserted. */
  get prologueEnd(): number {
    let end = 0;
    for (const statement of this.sourceFile.statements) {
      const expression = (statement as Ast.ExpressionStatement).expression;
      if (statement.kind !== this.kind.ExpressionStatement || expression.kind !== this.kind.StringLiteral) break;
      end = statement.end;
    }
    return end;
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

    if (!fn.body || this.callbackSources(fn)) return undefined;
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
        start: fn.getStart(this.sourceFile),
        end: fn.end,
      };
      this.fragments.set(slot.fragment, fragment);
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

  private operationFor(call: Ast.CallExpression): OperationIR | undefined {
    const key = keyOf(call);
    let operation = this.operationsByCall.get(key);
    if (operation !== undefined) return operation ?? undefined;
    if (!this.schema.queryType || !this.isStartQuery(call)) {
      this.operationsByCall.set(key, null);
      return undefined;
    }

    let boundary: Ast.Node | undefined;
    let name: string | undefined;
    for (let node = call.parent; node; node = node.parent) {
      if (!this.isFunctionBoundary(node)) continue;
      boundary ??= node;
      if (this.isFnNode(node)) name = this.functionName(node);
      if (name) break;
    }

    let operationName = `${this.qualifiedName(name)}Query`;
    for (let suffix = 2; this.operations.some((other) => other.name === operationName); suffix++) {
      operationName = `${this.qualifiedName(name)}Query${suffix}`;
    }

    operation = {
      kind: 'operation',
      operation: 'query',
      name: operationName,
      file: this.file,
      set: createSelectionSet(this.schema.queryType),
      variables: [],
      start: call.getStart(this.sourceFile),
      end: call.end,
      argsStart: call.expression.end,
    };
    this.operations.push(operation);
    this.operationsByCall.set(key, operation);
    this.operationMeta.set(operation, { call, callStart: operation.start, boundary });
    return operation;
  }

  // ---------------------------------------------------------------------------
  // Hoisting: expressions that become operation variables
  // ---------------------------------------------------------------------------

  /**
   * Whether an expression can be evaluated where the query starts: it must be free of
   * side effects (no calls or assignments) and only use bindings that exist by then.
   */
  private canHoist(expression: Ast.Node, operation: OperationIR): boolean {
    const cacheKey = `${keyOf(expression)}@${operation.name}`;
    let result = this.hoistable.get(cacheKey);
    if (result === undefined) {
      result = this.checkHoist(expression, this.operationMeta.get(operation)!);
      this.hoistable.set(cacheKey, result);
    }
    return result;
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

  private addVariable(operation: OperationIR, hint: string, type: string, expr: string): string {
    const existing = operation.variables.find((variable) => variable.expr === expr && variable.type === type);
    if (existing) return existing.name;
    const base = graphqlName(hint);
    let name = base;
    for (let suffix = 2; operation.variables.some((variable) => variable.name === name); suffix++) {
      name = `${base}_${suffix}`;
    }
    operation.variables.push({ name, type, expr });
    return name;
  }

  /**
   * The condition under which an access runs, as far as it can be decided where the
   * query starts. Guards that depend on later values are dropped, which only ever
   * widens the condition, so the data is there whenever the access happens.
   */
  private conditionOf(access: Ast.Node, root: RootIR): Condition {
    if (root.kind !== 'operation') return null;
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
    const constant = this.constantValue(expression, type);
    if (constant !== undefined) return constant;
    if (root.kind !== 'operation') {
      this.report('error', codes.dynamicInFragment, expression,
        `"${this.text(expression)}" is not a constant. Arguments that vary at runtime are only supported in the function that calls ${START_QUERY}().`);
      return undefined;
    }
    if (!this.canHoist(expression, root)) {
      this.report('error', codes.notHoistable, expression,
        `"${this.text(expression)}" must be known when ${START_QUERY}() runs: use values declared before the query starts, without calling functions.`);
      return undefined;
    }
    return { kind: 'variable', name: this.addVariable(root, hint, String(type), this.text(expression)) };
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
              `"${fieldName}" takes arguments, so it has to be called: ${fieldName}({ ... }).`);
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

        const childType = this.schema.compositeFieldType(definition);
        if (childType) {
          field.set ??= createSelectionSet(childType);
          out.push({ set: field.set, root: target.root });
        }
      }
    }
    return dedupeTargets(out);
  }

  /** Compiled code reads the response key instead of calling the field. */
  private rewriteFieldCall(access: Ast.Node, call: Ast.CallExpression, key: string): void {
    const id = keyOf(access);
    let edit: Edit;
    if (access.kind === this.kind.PropertyAccessExpression) {
      const name = (access as Ast.PropertyAccessExpression).name;
      edit = { start: name.getStart(this.sourceFile), end: call.end, text: key };
    } else if (access.kind === this.kind.ElementAccessExpression) {
      const expression = (access as Ast.ElementAccessExpression).expression;
      edit = { start: expression.end, end: call.end, text: `[${JSON.stringify(key)}]` };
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
        this.untraceable(receiver);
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

  private untraceable(node: Ast.Node): void {
    this.report('error', codes.untraceable, node,
      `Cannot tell where "${this.text(node)}" comes from. Schema data has to be read from ${START_QUERY}() or from a ` +
      'parameter of the function it is used in, so the compiler knows which query to add the fields to.');
  }

  private compatible(targets: readonly Target[], typenames: readonly string[]): readonly Target[] {
    return targets.filter((target) =>
      this.schema.possibleTypes(target.set.type).some((name) => typenames.includes(name)),
    );
  }

  /** Expressions a function literal can return. */
  private returnsOf(fn: Ast.ArrowFunction | Ast.FunctionExpression): Ast.Node[] {
    const k = this.kind;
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
    const operation = call.arguments.length === 0 ? this.operationFor(call) : undefined;
    if (operation) return { targets: [{ set: operation.set, root: operation }] };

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
        this.untraceable(element);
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

  private addSpread(targets: readonly Target[], slot: Slot, entry: Entry, site: Ast.Node): void {
    const possible = this.schema.possibleTypes(slot.on);
    for (const target of this.compatible(targets, possible)) {
      const cond = this.conditionOf(site, target.root);
      const existing = target.set.spreads.get(slot.fragment);
      if (existing) existing.cond = mergeCondition(existing.cond, cond);
      else target.set.spreads.set(slot.fragment, { name: slot.fragment, file: entry.file, cond });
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
      this.addSpread(targets, slot, entry, expression);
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
        for (const slot of entry.slots) if (!slot.path.length) this.addSpread(targets, slot, entry, node);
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

    // Queries exist even when nothing is read from them yet.
    for (const call of calls) {
      if (call.kind === k.CallExpression && !(call as Ast.CallExpression).arguments.length) {
        this.operationFor(call as Ast.CallExpression);
      }
    }

    for (const access of accesses) {
      const receiver = (access as Ast.PropertyAccessExpression).expression;
      if (this.facts.direct(this.typeAt(receiver)).length) this.resolve(access);
    }
    for (const binding of bindings) {
      if (this.facts.direct(this.typeAt(binding.parent)).length) this.resolveBindingElement(binding);
    }
    for (const call of calls) this.spreadsFor(call);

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
    this.edits.push(...this.aliasEdits.values());
    return this;
  }
}
