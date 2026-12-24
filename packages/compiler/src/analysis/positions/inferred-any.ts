/**
 * Variables and parameters inferred as `any` though they hold schema data.
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { OwnerGuards } from '../owners/owner-guards.ts';
import type { GenericFn } from '../generic-effects.ts';
import { letsOut } from '../loose-flows.ts';
import { same } from '../../shared/node-keys.ts';

export abstract class InferredAny extends OwnerGuards {
  /** Types that give no typed reads: nothing needs to be selected for them. */ /** A list of loosely typed items (`readonly unknown[]`, a hook's dependency list): nothing in it can be read either. */ /** Whether `any` stands in a type at the place of what is put there, or below it through lists, tuples, type arguments and the members of an object type (`readonly any[]`, `[any]`, `Promise<any>`, `Map<string, any>`, `{ items: any[] }`; an alias is the type it names). What is read of schema data through it is read untyped (TACTIQL1160). `unknown` is not: it is read only after a narrowing or a cast, the place then. Members are the data's places only in an object type of the project: not those of a library type (Promise's `then`, an array's methods: their type arguments and elements are followed instead) or of the generated module (a scalar typed `any` is what the schema says), not a method or a member typed as a function (what it is given is another place, followed where it is called), and not an index signature (`{ [k: string]: any }` reads by name: TACTIQL1013). Given `source`, the type of what is put there, only the members it has and holds schema data in are followed (a scalar under `any` loses no field; a member the data does not have holds none of it) (in `AnyPlaces`). */
  protected abstract anyStands(type: Sync.Type, source?: Sync.Type, seen?: Set<Sync.Type>, depth?: number): boolean;
  /** The name of a library hook that keeps a value across renders (`useState`, `useRef`, `useContext`, a store's hook). Hooks that recompute from the current render's values are not among them (in `SettledBindings`). */
  protected abstract stateHook(callee: Ast.Node): string | undefined;
  /** The fields to name in a plain object that stands for data of these types (in `UnnamedFields`). */
  protected abstract fieldsToHand(typenames: readonly string[]): string[];
  protected abstract unseenNote(fix: string, reads?: string): string;
  /** ` (import type { Issue } from '../graphql')`: how the module of `file` names the generated types of `type`; empty when it names none (in `HandedFunctions`). */
  protected abstract importNote(type: string, file: string): string;
  /** Follow query data in the body where a value loses its type (in `LooseUses`). */
  protected abstract checkLooseUse(node: Ast.Node, given: Ast.Node, type: Sync.Type, own?: boolean): void;

  /**
   * Whether data handed to a parameter of a function of the project (or a prop, `prop`) typed by plain values (`t: { id:
   * string }`, not loose, holding no schema type) is let out of that type in the body (see `letsOut`).
   */
  protected plainLetOut(fn: FnNode, parameter: Ast.ParameterDeclaration, prop: string | undefined, type: Sync.Type): boolean {
    const k = this.kind;
    let name: string | undefined;
    if (prop === undefined) name = parameter.name.kind === k.Identifier ? (parameter.name as Ast.Identifier).text : undefined;
    else if (parameter.name.kind === k.ObjectBindingPattern) {
      const element = (parameter.name as Ast.ObjectBindingPattern).elements.find((each) => !each.dotDotDotToken &&
        this.nameOfProperty((each.propertyName ?? each.name) as Ast.PropertyName) === prop);
      name = element?.name?.kind === k.Identifier ? (element.name as Ast.Identifier).text : undefined;
    }
    if (name === undefined || !letsOut(fn as GenericFn, name, k)) return false;
    const { TypeFlags } = this.host.backend.sync;
    return !!(type.flags & TypeFlags.Object) && !this.facts.isList(type) && !this.facts.callSignaturesOf(type).length &&
      !this.facts.direct(type).length && !this.heldTypenames(type).length && this.checker.getPropertiesOfType(type).length > 0;
  }

  /** The first use of `arguments` in a function's own body (not in a function within it that has its own). */
  protected argumentsUse(fn: Ast.FunctionExpression): Ast.Node | undefined {
    const k = this.kind;
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node): void => {
      if (found || node.kind === k.FunctionExpression || node.kind === k.FunctionDeclaration || node.kind === k.MethodDeclaration ||
        node.kind === k.GetAccessor || node.kind === k.SetAccessor || node.kind === k.Constructor) return;
      if (node.kind === k.Identifier && (node as Ast.Identifier).text === 'arguments' && !this.isDeclarationName(node)) found = node;
      else node.forEachChild(visit);
    };
    fn.body?.forEachChild(visit);
    return found;
  }

  /**
   * Schema data handed to a generic call (a hook, a helper of the project or a package) at a place of a type parameter that
   * the call infers as `any` from another of its arguments, where the call gives back what is put there
   * (`useReducer(reduce, todo)` with `reduce(state: any, ...)`; `apply(todo, (x: any) => x)`): what comes back is typed any,
   * so the fields read from it are not followed (TACTIQL1160), as with `useState<any>(todo)`. Said at the data, naming the
   * parameter typed any that made the call infer it, which is what to change. A place the declaration itself types `any` is
   * not this (TACTIQL1352 for a package, `anyParameter` for the project), nor a call whose result holds no `any`.
   */
  protected inferredAny(call: Ast.CallExpression, holding: (argument: Ast.Node) => Ast.Node | undefined): boolean {
    const k = this.kind;
    // Only a generic call the checker inferred any for, in a type argument or a list or object it is: what the rest asks of
    // the checker is asked of those alone.
    const signature = this.signatureOf(call);
    if (signature.target === undefined || this.checker.isUnknownSignature(signature)) return false;
    if (!call.arguments.some((argument) => this.mayInferAny(argument))) return false;
    if (!signature.getTypeArguments().some((type) => this.inferredAnyIn(type))) return false;
    const inputs = call.arguments.flatMap((argument, index) => {
      const input = argument.kind === k.SpreadElement || this.isFunctionLiteral(this.skipOuter(argument)) ? undefined : holding(argument);
      return input ? [{ argument, index, input }] : [];
    });
    // A function written in the call (or one of this module named there), which may return schema data: `(x) => x` given `todo`.
    const functions = call.arguments.flatMap((argument, index) => {
      if (argument.kind === k.SpreadElement || inputs.some((each) => each.index === index)) return [];
      const fn = this.functionGiven(argument);
      return fn ? [{ argument, index, fn }] : [];
    });
    if (!inputs.length && !functions.length) return false;
    const returning = functions.flatMap(({ argument, index, fn }) => {
      // (Data the call hands the function and it hands back, `(x) => x`, is known by its type: asked only of a read of a parameter.)
      const parameters = new Set(fn.parameters.flatMap((parameter) => parameter.name.kind === k.Identifier ? [this.text(parameter.name)] : []));
      const leaves = this.returnsOf(fn).filter((leaf) => {
        if (this.carriedAt(leaf).length > 0) return true;
        const inner = this.skipOuter(leaf);
        if (inner.kind === k.ObjectLiteralExpression || inner.kind === k.ArrayLiteralExpression) return !!this.dataPart(inner);
        const root = this.rootOf(leaf);
        return root.kind === k.Identifier && parameters.has(this.text(root)) && [k.Identifier, k.PropertyAccessExpression].includes(this.skipOuter(leaf).kind) &&
          this.facts.carried(this.withoutNullish(this.typeAt(leaf))).length > 0;
      });
      return leaves.length ? [{ argument, index, leaves }] : [];
    });
    if (!inputs.length && !returning.length) return false;
    // (What the call gives back is not used: nothing comes back to read.)
    let at: Ast.Node = call;
    while (at.parent?.kind === k.ParenthesizedExpression) at = at.parent;
    const used = at.parent?.kind !== k.ExpressionStatement && at.parent?.kind !== k.VoidExpression;
    // (A value typed any beside a function that returns data: the code may keep what it returns there, `useImperativeHandle(ref, () => todo)`.)
    const { TypeFlags } = this.host.backend.sync;
    const anyBeside = returning.length > 0 && call.arguments.some((argument) => !this.functionGiven(argument) && argument.kind !== k.SpreadElement &&
      !this.carriedAt(argument).length && this.anyKept(this.typeAt(argument)));
    if (!used && !anyBeside) return false;
    const comesBack = used && this.anyStands(this.checker.getReturnTypeOfSignature(signature));
    if (!comesBack && !anyBeside) return false;
    const declared = signature.getTarget();
    if (!declared) return false;
    const callee = this.shortText(this.skipOuter(call.expression));
    const said = (input: Ast.Node) => {
      const start = input.getStart(this.sourceFile);
      return this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start <= start && diagnostic.end >= input.end);
    };
    const report = (input: Ast.Node, index: number | undefined, how: string) => {
      if (said(input)) return;
      const own = this.checker.typeToString(this.typeAt(input));
      // (Beside a `null` it starts as, `reduce(..., null)`, the type is the data or null.)
      const typed = call.arguments.some((argument) => this.skipOuter(argument).kind === k.NullKeyword) && !/\bnull\b/.test(own) ? `${own} | null` : own;
      const source = this.anySource(call, index);
      const lost = `"${this.shortText(input)}" is schema data (${own}) ${how} ${callee}, which types it any because ${source?.why ?? 'another of its arguments is typed any'}, ` +
        'so the fields read from what comes back cannot be followed back to the query and are not fetched.';
      let advice = source?.advice?.(typed) ?? `Write the call's type arguments with ${typed} for the data (${callee}<${typed}>(...)), or type that argument without any`;
      // A hook that keeps what it is given across renders: typed by the data, it is TACTIQL1001 (where it is read, which query's
      // data it holds cannot be told), except a reducer's state, followed without an init function (see `findReducerUse`).
      const hook = this.stateHook(call.expression);
      const library = !!signature.declaration && isExternalPath(signature.declaration.path);
      if (hook === 'useReducer' && call.arguments.length > 2) advice += `, and compute the first state in place: ${callee}(reducer, init(arg))`;
      else if (hook && hook !== 'useReducer' && library) {
        const one = this.shortText(input);
        advice = `Keep its id instead (${one}.id, in what ${callee} keeps), and read the fields from ${one} where they are shown`;
      }
      this.report('error', codes.typedAny, input, `${lost} ${advice}${this.importNote(own, source?.file ?? this.file)}.`, { recipe: 'type-inferred-any' });
    };
    for (const { argument, index, input } of comesBack ? inputs : []) {
      const given = this.typeAt(argument);
      if (!this.anyStands(this.facts.parameterType(signature, index), given)) continue;
      if (this.anyStands(this.facts.parameterType(declared, index), given)) continue;
      report(input, index, 'handed to');
      return true;
    }
    const { SignatureKind } = this.host.backend.sync;
    const returnOf = (type: Sync.Type) => this.checker.getSignaturesOfType(this.withoutNullish(type), SignatureKind.Call).map((each) => this.checker.getReturnTypeOfSignature(each));
    for (const { index, leaves } of returning) {
      const into = returnOf(this.facts.parameterType(signature, index));
      const intoDeclared = returnOf(this.facts.parameterType(declared, index));
      if (comesBack && into.some((type) => this.anyStands(type)) && !intoDeclared.some((type) => this.anyStands(type))) {
        const leaf = leaves.find((each) => into.some((type) => this.anyStands(type, this.typeAt(each))));
        if (leaf) {
          report(leaf, undefined, 'that a function it is given returns to');
          return true;
        }
      }
      if (!anyBeside) continue;
      // What it returns is of a type parameter bound by another the call infers as any (`useImperativeHandle<T, R extends T>(ref:
      // Ref<T>, init: () => R)` given a `Ref<any>`): the code keeps it where that other one is, typed any, and reads of it there
      // are not followed. Only where another argument's declared type holds that type parameter inside it (a ref, a box).
      const bounds = intoDeclared.flatMap((type) => type.flags & TypeFlags.TypeParameter ? [this.checker.getConstraintOfTypeParameter(type as Sync.TypeParameter)] : [])
        .filter((bound): bound is Sync.Type => !!bound && !!(bound.flags & TypeFlags.TypeParameter));
      if (!bounds.length) continue;
      const parameters = declared.getTypeParameters();
      const typeArguments = signature.getTypeArguments();
      for (const bound of bounds) {
        const position = parameters.findIndex((parameter) => parameter.id === bound.id);
        if (position < 0 || !typeArguments[position] || !this.anyStands(typeArguments[position]!)) continue;
        const keeper = call.arguments.findIndex((argument, other) => other !== index && argument.kind !== k.SpreadElement && !this.functionGiven(argument) &&
          !(this.facts.parameterType(declared, other).flags & TypeFlags.TypeParameter) && this.holdsTypeParameter(this.facts.parameterType(declared, other), bound) &&
          this.anyKept(this.typeAt(argument)));
        const leaf = keeper >= 0 ? leaves[0] : undefined;
        if (!leaf || said(leaf)) continue;
        // (Data inside what it returns, `({ todo })`: the fields go in its place.)
        const inner = this.skipOuter(leaf);
        const data = this.dataPart(inner) ?? leaf;
        const own = this.checker.typeToString(this.typeAt(leaf));
        const holder = call.arguments[keeper]!;
        // (Which fields its readers read through the handle the compiler cannot see: `fieldsToHand`, with what to write there.)
        const fields = this.fieldsToHand(this.facts.carried(this.withoutNullish(this.typeAt(data))));
        const text = this.shortText(data);
        const plain = `{ ${fields.map((field) => `${field}: ${text}.${field}`).join(', ')} }`;
        this.report('error', codes.typedAny, leaf,
          `"${this.shortText(leaf)}" is schema data (${own}) that a function it is given returns to ${callee}, which keeps it in "${this.shortText(holder)}", typed ` +
            `${this.checker.typeToString(this.typeAt(holder))}, where any stands for it, so the fields read from it there cannot be followed back to the query and ` +
            `are not fetched. ${same(data, leaf) ? `Return the fields its readers need as a plain object: (${plain})` : `Put the fields its readers need in place of "${text}": ${plain}`}.` +
            this.unseenNote(plain, 'its readers read'),
          { recipe: 'return-read-fields' });
        return true;
      }
    }
    return false;
  }

  /** Whether a declared type holds a type parameter in its type arguments, union members or the members of an object type written out (3 levels): `RefObject<T | null> | null`, `{ current: T | null }`. */
  private holdsTypeParameter(type: Sync.Type, parameter: Sync.Type, depth = 0): boolean {
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    if (type.id === parameter.id) return true;
    if (depth > 3) return false;
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.holdsTypeParameter(member, parameter, depth + 1));
    if (!(type.flags & TypeFlags.Object)) return false;
    if (type.getAliasTypeArguments().some((argument) => this.holdsTypeParameter(argument, parameter, depth + 1))) return true;
    if ((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) return this.facts.typeArguments(type).some((argument) => this.holdsTypeParameter(argument, parameter, depth + 1));
    // (An object type written out, `{ current: T | null }`: its members.)
    if (!((type as Sync.ObjectType).objectFlags & ObjectFlags.Anonymous) || this.facts.callSignaturesOf(type).length) return false;
    const members = this.checker.getPropertiesOfType(type);
    return this.facts.typesOfSymbols(members).some((member) => this.holdsTypeParameter(member, parameter, depth + 1));
  }

  /**
   * Whether `any` is in a value's type anywhere a value can be kept: itself, a union's member, a type argument (of a
   * reference or an alias: `Ref<any>`, preact's `RefObject<any>`), a member of an object type written out (`{ current: any }`),
   * 3 levels, or where `anyStands` finds it (a member of an object type of the project).
   */
  private anyKept(type: Sync.Type, depth = 0): boolean {
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    if (type.flags & TypeFlags.Any) return true;
    if (depth > 3) return false;
    if (type.getAliasTypeArguments().some((argument) => this.anyKept(argument, depth + 1))) return true;
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.anyKept(member, depth + 1));
    if (!(type.flags & TypeFlags.Object)) return false;
    const flags = (type as Sync.ObjectType).objectFlags;
    if (flags & ObjectFlags.Reference) return this.facts.typeArguments(type).some((argument) => this.anyKept(argument, depth + 1));
    // (An object type written out, a library's too: `{ current: any }`.)
    if (flags & ObjectFlags.Anonymous && !this.facts.callSignaturesOf(type).length) {
      return this.facts.typesOfSymbols(this.checker.getPropertiesOfType(type)).some((member) => this.anyKept(member, depth + 1));
    }
    // (An object type of the project with a member typed any: `Ref<{ todo: any }>`.)
    return this.anyStands(type);
  }

  /** Whether a type the checker inferred is any, or a list or an object written out with any in it (`{ todo: any }`). */
  private inferredAnyIn(type: Sync.Type, depth = 0): boolean {
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    if (type.flags & TypeFlags.Any) return true;
    if (depth > 2) return false;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionType).getTypes().some((member) => this.inferredAnyIn(member, depth + 1));
    if (!(type.flags & TypeFlags.Object)) return false;
    if (this.facts.isList(type)) return this.listItemTypes(type).some((item) => this.inferredAnyIn(item, depth + 1));
    if (!((type as Sync.ObjectType).objectFlags & ObjectFlags.Anonymous) || this.facts.callSignaturesOf(type).length) return false;
    return this.facts.typesOfSymbols(this.checker.getPropertiesOfType(type)).some((member) => this.inferredAnyIn(member, depth + 1));
  }

  /** The first value of an object or list written out that is schema data by its type (`({ todo })`, `[todo]`), not inside a function. */
  private dataPart(literal: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    const parts: readonly Ast.Node[] = literal.kind === k.ObjectLiteralExpression ? (literal as Ast.ObjectLiteralExpression).properties.flatMap((property): Ast.Node[] =>
      property.kind === k.PropertyAssignment ? [(property as Ast.PropertyAssignment).initializer] : property.kind === k.ShorthandPropertyAssignment ? [property.name!] : [])
      : literal.kind === k.ArrayLiteralExpression ? (literal as Ast.ArrayLiteralExpression).elements.filter((element) => element.kind !== k.SpreadElement) : [];
    return parts.find((part) => !this.isFunctionLiteral(this.skipOuter(part)) && (this.carriedAt(part).length > 0 || this.skipOuter(part).kind === k.Identifier) &&
      this.facts.carried(this.withoutNullish(this.typeAt(part))).length > 0);
  }

  /** A function given as an argument: written there, or a function or a `const` of one this module declares, named there. */
  private functionGiven(argument: Ast.Node, anywhere = false): FnNode | undefined {
    const k = this.kind;
    const inner = this.skipOuter(argument);
    if (this.isFunctionLiteral(inner)) return inner as FnNode;
    if (inner.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(inner);
    if (!declaration || (anywhere ? isExternalPath(declaration.getSourceFile().fileName) : declaration.getSourceFile() !== this.sourceFile)) return undefined;
    if (declaration.kind === k.FunctionDeclaration && (declaration as Ast.FunctionDeclaration).body) return declaration as FnNode;
    if (declaration.kind !== k.VariableDeclaration || !this.isConstName((declaration as Ast.VariableDeclaration).name)) return undefined;
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    const fn = initializer && this.skipOuter(initializer);
    return fn && this.isFunctionLiteral(fn) ? fn as FnNode : undefined;
  }

  /**
   * Whether an argument can make a generic call infer `any`, asked before the checker is: a function of the project with
   * `any` written in a parameter's type or its return type (`reduce(state: any, ...)`, of another module too), or a value
   * whose type, known already for a name or a member, is `any` or an alias given `any` (`Ref<any>`, `Ref<{ todo: any }>`).
   */
  private mayInferAny(argument: Ast.Node): boolean {
    const k = this.kind;
    if (argument.kind === k.SpreadElement) return false;
    const fn = this.functionGiven(argument, true);
    if (fn) {
      const writesAny = (node: Ast.Node | undefined): boolean => {
        if (!node) return false;
        if (node.kind === k.AnyKeyword) return true;
        let found = false;
        node.forEachChild((child) => {
          found ||= writesAny(child);
        });
        return found;
      };
      return fn.parameters.some((parameter) => writesAny(parameter.type)) || writesAny(fn.type);
    }
    const inner = this.skipOuter(argument);
    if (inner.kind !== k.Identifier && inner.kind !== k.PropertyAccessExpression && inner.kind !== k.ElementAccessExpression) return false;
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    const type = this.typeAt(argument);
    if (type.flags & TypeFlags.Any) return true;
    return type.getAliasTypeArguments().some((given) => given.flags & TypeFlags.Any ||
      (given.flags & TypeFlags.Object && (given as Sync.ObjectType).objectFlags & ObjectFlags.Anonymous && this.inferredAnyIn(given)));
  }

  /**
   * The parameter typed `any` of a function given to a call beside schema data, which made the call infer `any` for the
   * data (`reduce(state: any, ...)` given to `useReducer`): written in the call, or a function or `const` of one of this
   * module named there. Each other argument is looked at; only one such parameter is named, and nothing when it is not one
   * written `any` of a function this module declares.
   */
  private anySource(call: Ast.CallExpression, dataIndex: number | undefined): { why: string; advice?: (own: string) => string; file?: string } | undefined {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    for (const [index, argument] of call.arguments.entries()) {
      if (index === dataIndex || argument.kind === k.SpreadElement) continue;
      const fn = this.functionGiven(argument, true);
      if (!fn) {
        if (this.typeAt(argument).flags & TypeFlags.Any) return { why: `"${this.shortText(argument)}" is typed any` };
        continue;
      }
      const named = this.isFunctionLiteral(this.skipOuter(argument)) ? 'the function it is given' : `"${this.shortText(argument)}"`;
      // (A function of another module: the type is imported there.)
      const file = fn.getSourceFile() === this.sourceFile ? undefined : fn.getSourceFile().fileName;
      for (const parameter of fn.parameters) {
        const type = parameter.type;
        if (!type || parameter.name.kind !== k.Identifier) continue;
        const name = this.foreignText(parameter.name);
        if (type.kind === k.AnyKeyword && !parameter.dotDotDotToken) {
          return {
            why: `"${name}" of ${named} is typed any`,
            advice: (own) => `Type "${name}" as ${own}${file ? ` where "${this.shortText(argument)}" is declared` : ''}`,
            file,
          };
        }
        if (parameter.dotDotDotToken && type.kind === k.ArrayType && (type as Ast.ArrayTypeNode).elementType.kind === k.AnyKeyword) {
          return {
            why: `the rest parameter "${name}" of ${named} is typed any[]`,
            advice: (own) => `Declare its first parameter on its own, typed ${own}, before "...${name}", and read that where the body reads ${name}[0]`,
            file,
          };
        }
      }
      if (fn.type?.kind === k.AnyKeyword) return { why: `${named} returns any`, advice: (own) => `Type what ${named} returns as ${own}`, file };
    }
    return undefined;
  }
}
