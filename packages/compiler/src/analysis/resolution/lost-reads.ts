/**
 * Where a read loses the data's origin, and the diagnostic for it.
 */
import { basename } from 'node:path';
import type { Lost } from '../analysis-results.ts';
import { type FnNode, type Target, type Value } from '../analysis-types.ts';
import { LOSS_CAUSES, LOSS_HELP, LOSS_RECIPE, UNFOLLOWED_SOURCE, whyRecipe } from '../analyze-messages.ts';
import type { Ast } from '../../checker/backend.ts';
import { START_QUERY } from '../../schema/codegen.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { same } from '../../shared/node-keys.ts';
import { MemberTypes } from './member-types.ts';

export abstract class LostReads extends MemberTypes {
  protected reportUntraceable(node: Ast.Node, why: string | undefined, at: Lost | undefined): void {
    why = this.restParameterWhy(node) ?? why ?? this.prototypeMethodWhy(node) ?? this.chosenFunctionWhy(node) ?? this.keptFunctionWhy(node) ?? this.stateFunctionWhy(node) ??
      this.parameterMemberWhy(node) ?? this.unfollowedSourceWhy(node) ?? this.libraryPathWhy(node) ?? this.callbackPlaceWhy(node) ?? this.moduleMemberWhy(node);
    const reason = why ? `: ${why}.` : '.';
    // (memo's comparator is a parameter, and so are the ones `unfollowedSourceWhy` names: their reason says what to do instead.)
    const message = `Cannot tell where "${this.text(node)}" comes from${reason}` + (why && (/is memo's comparator/.test(why) || UNFOLLOWED_SOURCE.test(why)) ? '' : ` Schema data has to be read from ${START_QUERY}() or from a ` +
      'parameter of the function it is used in, so the compiler knows which query to add the fields to.');
    // Lost right in the expression, whose reason is already given: nothing to add.
    const inside = at && at.file === this.file && at.start >= node.getStart(this.sourceFile) && at.end <= node.end;
    // (Object.assign() onto an object made before it: the reason names the call, which is no code out of sight.)
    const copied = why !== undefined && whyRecipe(why) === 'copy-into-new';
    if (!at || copied || (inside && (why || (at.start === node.getStart(this.sourceFile) && at.end === node.end)))) {
      // Read where it is, from what a call returned somewhere else (`const rows = getRows()`): that call is what to change.
      const origin = why ? this.originNodeOf(node) : undefined;
      const call = origin && (origin.kind === this.kind.CallExpression || origin.kind === this.kind.NewExpression) &&
        !(origin.getStart(this.sourceFile) >= node.getStart(this.sourceFile) && origin.end <= node.end) ? origin : undefined;
      const recipe = why ? whyRecipe(why) : at ? LOSS_RECIPE[at.cause] : 'pass-as-parameter';
      this.report('error', codes.untraceable, node, message, call ? {
        related: [this.host.locate(this.file, call.getStart(this.sourceFile), call.end, `the data comes from here: "${this.shortText(call)}"`)],
        recipe,
      } : { recipe });
      return;
    }
    const where = this.host.locate(at.file, at.start, at.end, `the compiler loses the data here: ${LOSS_CAUSES[at.cause](at)}`);
    // (A reason with a recipe of its own, `return { first, box }` returned: what to change is what the reason says, not
    // where the data comes from. Its help is the place's only where the two agree.)
    const own = why !== undefined ? whyRecipe(why) : undefined;
    const recipe = own && own !== 'pass-as-parameter' ? own : LOSS_RECIPE[at.cause];
    this.report('error', codes.untraceable, node,
      `${message} "${at.text}" at ${basename(at.file)}:${where.line} is where the compiler loses it: ${LOSS_CAUSES[at.cause](at)}.`,
      recipe === LOSS_RECIPE[at.cause] ? { related: [where], help: LOSS_HELP[at.cause](at), recipe } : { related: [where], recipe });
  }

  /**
   * Where the data in an untraceable expression was lost: walking in from the
   * expression (through member reads, calls, casts and `const` bindings), the first
   * expression whose inside is traced. Inside an array callback, its return. Undefined
   * when nothing inside is traced either.
   */
  protected lossIn(expression: Ast.Node, depth = 0): Lost | undefined {
    const k = this.kind;
    const traced = (value: Value) =>
      value.targets.length > 0 || !!(value.param || value.members || value.lazy || value.result || value.feed || value.page || value.computed);
    let node = expression;
    for (let steps = 0; steps < 16 && depth < 4; steps++) {
      // Lost inside a function it calls, which says where.
      const own = this.resolve(node).lost;
      if (own) return own;
      const inner = this.lossInner(node);
      if (!inner) return undefined;
      if (node.kind === k.CallExpression) {
        // `feed.pages.flatMap((page) => page.slice(0, 3))`: lost in what the callback returns.
        for (const arg of (node as Ast.CallExpression).arguments) {
          const fn = this.skipOuter(arg);
          if (!this.isFunctionLiteral(fn)) continue;
          for (const returned of this.returnsOf(fn)) {
            if (!this.carriedAt(returned).length || traced(this.resolve(returned))) continue;
            const deeper = this.lossIn(returned, depth + 1);
            if (deeper) return deeper;
          }
        }
      }
      if (traced(this.resolve(inner))) return this.lostAt(node);
      node = inner;
    }
    return undefined;
  }

  /** The expression inside one that `lossIn` walks into: what a read, call or cast is made of. */
  private lossInner(node: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    switch (node.kind) {
      case k.ParenthesizedExpression:
      case k.NonNullExpression:
      case k.SatisfiesExpression:
      case k.AsExpression:
      case k.TypeAssertionExpression:
      case k.AwaitExpression:
      case k.PropertyAccessExpression:
      case k.ElementAccessExpression:
        return (node as Ast.PropertyAccessExpression).expression;
      case k.CallExpression: {
        const call = node as Ast.CallExpression;
        const callee = this.skipOuter(call.expression);
        const receiver = callee.kind === k.PropertyAccessExpression || callee.kind === k.ElementAccessExpression
          ? (callee as Ast.PropertyAccessExpression).expression
          : undefined;
        // The receiver or argument that carries the data.
        const candidates = [...(receiver ? [receiver] : []), ...call.arguments.filter((arg) => !this.isFunctionLiteral(this.skipOuter(arg)))];
        return candidates.find((candidate) => this.carriedAt(candidate).length > 0 || this.typeHolds(this.typeAt(candidate)));
      }
      case k.Identifier: {
        const declaration = this.declarationOf(node);
        if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return undefined;
        const variable = declaration as Ast.VariableDeclaration;
        return variable.initializer && variable.name.kind === k.Identifier && this.isConstName(variable.name) ? variable.initializer : undefined;
      }
    }
    return undefined;
  }

  /** `node` as the place data is lost, with what kind of expression loses it. */
  protected lostAt(node: Ast.Node): Lost {
    const k = this.kind;
    const base = { file: this.file, start: node.getStart(this.sourceFile), end: node.end, text: this.shortText(node) };
    if (node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression) return { ...base, cause: 'cast' };
    if (node.kind === k.ElementAccessExpression) return { ...base, cause: 'key' };
    if (node.kind !== k.CallExpression) return { ...base, cause: 'value' };
    const call = node as Ast.CallExpression;
    const callee = this.skipOuter(call.expression);
    const name = this.calleeName(call);
    const label = name ? this.text(name) : this.text(callee);
    if (!this.isExternalCall(call) && this.calleeBodies(call).length) return { ...base, cause: 'function', callee: label };
    const member = this.calleeMember(callee);
    const list = member && this.facts.isList(this.withoutNullish(this.typeAt(member.receiver)));
    return { ...base, cause: list ? 'array' : 'library', callee: label };
  }

  protected lineOf(node: Ast.Node): number {
    return this.sourceFile.getLineAndCharacterOfPosition(node.getStart(this.sourceFile)).line + 1;
  }

  /**
   * Whether a list or object written in the code names a value in a member, at any depth (`[{ label: 'Todos', options:
   * todos }]`), so it may be made around data: told by syntax alone, as column definitions of literals and functions are not.
   */
  protected madeAround(at: Ast.Node, depth: number): boolean {
    const k = this.kind;
    const value = this.skipOuter(at);
    if (depth > 3 || this.isFunctionLiteral(value) || [k.StringLiteral, k.NumericLiteral, k.NoSubstitutionTemplateLiteral, k.TemplateExpression,
      k.TrueKeyword, k.FalseKeyword, k.NullKeyword].includes(value.kind)) return false;
    if (value.kind === k.ObjectLiteralExpression) {
      return (value as Ast.ObjectLiteralExpression).properties.some((property) => property.kind === k.PropertyAssignment
        ? this.madeAround((property as Ast.PropertyAssignment).initializer, depth + 1)
        : property.kind === k.ShorthandPropertyAssignment || property.kind === k.SpreadAssignment);
    }
    if (value.kind === k.ArrayLiteralExpression) return (value as Ast.ArrayLiteralExpression).elements.some((element) => this.madeAround(element, depth + 1));
    // A name or a call at the top is not an object written here (see `writtenValue`); below one, any value it holds.
    return depth > 0 && !(value.kind === k.Identifier && (value as Ast.Identifier).text === 'undefined');
  }

  /**
   * Whether a name is a `const` of this module holding an object literal that is only placed: each use of it besides its
   * declaration is an element of a list written there (`[open, closed]`) or a prop's value (`rowProps={rowProps}`). Then
   * what is written in the literal is what it holds wherever it is read. Not where anything may write it or what it holds:
   * a member assigned (`own.items = closed`, also through an alias, `const alias = own`), `Object.assign(own, ...)`, handed
   * to a function or to code out of sight (`keep(own)`), a member read, a spread: each of those is a use that is not a
   * placement, so the object counts as one from elsewhere and its members' reads are said (TACTIQL1001).
   */
  protected placedObject(expression: Ast.Node): boolean {
    const k = this.kind;
    const name = this.skipOuter(expression);
    if (name.kind !== k.Identifier) return false;
    const declaration = this.declarationOf(name);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return false;
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier || !this.isConstName(variable.name) || !variable.initializer ||
      this.skipOuter(variable.initializer).kind !== k.ObjectLiteralExpression) return false;
    const symbol = this.symbolAt(variable.name);
    if (!symbol) return false;
    const uses = this.referencesTo(symbol)
      .map((handle) => handle.resolve())
      .filter((reference) => !reference || !same(reference, variable.name));
    return uses.every((reference) => {
      if (!reference) return false;
      let use: Ast.Node = reference;
      while (use.parent && (use.parent.kind === k.ParenthesizedExpression || use.parent.kind === k.AsExpression || use.parent.kind === k.SatisfiesExpression)) use = use.parent;
      const parent = use.parent;
      return parent?.kind === k.ArrayLiteralExpression || (parent?.kind === k.JsxExpression && parent.parent?.kind === k.JsxAttribute);
    });
  }

  /** What an expression is written as: itself, or the value a `const` of this module is declared with. */
  protected writtenValue(expression: Ast.Node): Ast.Node {
    const value = this.skipOuter(expression);
    if (value.kind !== this.kind.Identifier) return value;
    const declaration = this.declarationOf(value);
    return declaration?.kind === this.kind.VariableDeclaration && declaration.getSourceFile().fileName === this.file &&
      this.isConstName((declaration as Ast.VariableDeclaration).name) && (declaration as Ast.VariableDeclaration).initializer
      ? (declaration as Ast.VariableDeclaration).initializer! : value;
  }

  /** Data of `typenames` in the members of objects the code made (see `resolveParameter`'s callbacks), a few levels down. */
  protected heldWithin(value: Value, typenames: readonly string[], at: Ast.Node, depth: number): readonly Target[] {
    const found = [...this.compatible(value.targets, typenames)];
    if (depth > 3) return found;
    for (const name of new Set([...(value.members?.keys() ?? []), ...(value.lazy?.keys() ?? [])])) {
      for (const target of this.heldWithin(this.memberOf(value, name, at, undefined), typenames, at, depth + 1)) {
        if (!found.includes(target)) found.push(target);
      }
    }
    return found;
  }

  protected compatible(targets: readonly Target[], typenames: readonly string[]): readonly Target[] {
    return targets.filter((target) =>
      this.schema.possibleTypes(target.set.type).some((name) => typenames.includes(name)),
    );
  }

  /** Expressions a function can return. */
  protected returnsOf(fn: FnNode): Ast.Node[] {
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

  /** Whether a TACTIQL1092 already covers `node` (an argument it is part of). */
  protected definitionReadReported(node: Ast.Node): boolean {
    const start = node.getStart(this.sourceFile);
    return this.diagnostics.some((diagnostic) => diagnostic.code === codes.definitionReads && diagnostic.start <= start && diagnostic.end >= node.end);
  }
}
