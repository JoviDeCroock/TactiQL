/**
 * How a function is handed on as a value, for `orphanReads`: held in a const or an object, given to a call or an element,
 * returned, put in a map; and whether what holds it is used.
 */
import type { Ast } from '../checker/backend.ts';
import type { Compiler } from '../compiler/compiler.ts';
import type { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import { bindingScope, declaredName, exported, identifiersNamed, importedAnywhere, leftmost, propertyName } from './orphan-names.ts';

/** How a function is handed on: the words of the message, and the expression that holds it at the top. */
export interface HandedOn {
  /** `wrap(...)`, `an object handed to formatAll(...)`, `the prop onPick of <Row>`. */
  readonly to: string;
  /** The outermost expression the function is part of (what is held, returned or passed). */
  readonly top: Ast.Node;
  /** The function it is handed to, as the call names it (`bus.on`, `useTodoStore`). */
  readonly callee?: Ast.Node | undefined;
  /**
   * The names on the way, which a refused call or read of the same thing names: what holds it (`inLoop` of
   * `const inLoop = [{ cell: (t) => ... }]`), the member it is (`cell`, also of `column.cell = f`), the function
   * that returns it, the function's own name.
   */
  readonly names: readonly string[];
  /** The const it is held in, once handed on (`text` of `const text = wrap(format)`). */
  readonly holder?: Ast.Identifier | undefined;
}

/** The members of a function that run it. */
const CALLS_IT: ReadonlySet<string> = new Set(['call', 'apply', 'bind']);

/**
 * How a function is handed on as a value, or undefined when it is not: a declaration or a const nobody refers to but
 * by calling it, or what holds it (a const, an export) nobody refers to at all.
 */
export function handedOn(compiler: Compiler, analysis: ModuleAnalysis, fn: Ast.Node): HandedOn | undefined {
  const k = compiler.backend.ast.SyntaxKind;
  const sourceFile = compiler.sourceFileOf(analysis.file)!;
  // A function written as a declaration, or as the value of a const: handed on where its name is used as a value.
  const declared = fn.kind === k.FunctionDeclaration ? (fn as Ast.FunctionDeclaration).name
    : fn.parent?.kind === k.VariableDeclaration && (fn.parent as Ast.VariableDeclaration).initializer === fn ? (fn.parent as Ast.VariableDeclaration).name : undefined;
  if (declared) {
    if (declared.kind !== k.Identifier) return undefined;
    const use = valueUse(compiler, sourceFile, declared as Ast.Identifier);
    return use && { ...use, names: [...use.names, (declared as Ast.Identifier).text] };
  }
  // A method of a class is a member, called by its name.
  if (fn.kind === k.MethodDeclaration && fn.parent?.kind !== k.ObjectLiteralExpression) return undefined;
  return walkUp(compiler, fn);
}

/**
 * From a function, or a name of one used as a value, up to where it is handed: through the calls it is an argument
 * of, the objects and lists it is in, to what holds, returns, renders or assigns it. Undefined where that is nothing
 * that runs it: an object member replaced later, a const or function nobody refers to, a parameter written over.
 */
export function walkUp(compiler: Compiler, start: Ast.Node): HandedOn | undefined {
  const k = compiler.backend.ast.SyntaxKind;
  const sourceFile = start.getSourceFile();
  const transparent = (node: Ast.Node) => node.kind === k.ParenthesizedExpression || node.kind === k.AsExpression ||
    node.kind === k.SatisfiesExpression || node.kind === k.NonNullExpression || node.kind === k.TypeAssertionExpression;
  const fn = start;
  let node: Ast.Node = start;
  let to: string | undefined;
  /** What it is a member or an item of on the way up, before any call: `an object`, `a list`. */
  let via: string | undefined;
  let callee: Ast.Node | undefined;
  /** The name of the member the function is (`get` of `{ get(t) { ... } }`), once inside an object literal. */
  let memberName: string | null | undefined;
  /** Whether it is so as the entry of a `Map` written out, under the key `memberName`. */
  let inMap = false;
  const names: string[] = [];
  for (;;) {
    const parent: Ast.Node | undefined = node.parent;
    if (!parent) return undefined;
    if (transparent(parent)) { node = parent; continue; }
    // A member of the function (`<Card.Header>`, `Card.displayName`) is read, not the function handed on; but for the
    // three that call it.
    if (!callee && !via && parent.kind === k.PropertyAccessExpression && (parent as Ast.PropertyAccessExpression).expression === node &&
      !CALLS_IT.has((parent as Ast.PropertyAccessExpression).name.text)) return undefined;
    if (parent.kind === k.CallExpression || parent.kind === k.NewExpression) {
      const call = parent as Ast.CallExpression;
      // Called in place: the function itself is followed (an IIFE), what a call made of it is called (`wrap(f)(todo)`).
      if (call.expression === node) return node === fn ? undefined : { to: to ?? 'a call', top: call, callee, names };
      if (!callee && overwritten(compiler, call, node)) return undefined;
      // Members written onto a class's prototype are run by their name, which the compiler looks up across the project.
      if (!callee && prototypePatch(compiler, call)) return undefined;
      to ??= `${call.expression.getText(sourceFile)}(...)${via ? ` in ${via}` : ''}`;
      callee ??= call.expression;
      node = parent;
      continue;
    }
    if (parent.kind === k.PropertyAssignment || parent.kind === k.ShorthandPropertyAssignment || parent.kind === k.ObjectLiteralExpression) {
      // A member a later one of the same name may replace (`{ ...{ f: a }, f: b }`) is not known to run: not said.
      const member = parent.kind === k.ObjectLiteralExpression ? node : parent;
      const literal = (parent.kind === k.ObjectLiteralExpression ? parent : parent.parent!) as Ast.ObjectLiteralExpression;
      memberName = propertyName(compiler, member, sourceFile);
      if (memberName) names.push(memberName);
      if (replacedLater(compiler, literal, member, memberName, sourceFile)) return undefined;
      node = literal;
      via ??= 'an object';
      continue;
    }
    if (parent.kind === k.SpreadAssignment) {
      const literal = parent.parent as Ast.ObjectLiteralExpression;
      if (replacedLater(compiler, literal, parent, memberName, sourceFile)) return undefined;
      node = literal;
      continue;
    }
    if (parent.kind === k.ArrayLiteralExpression || parent.kind === k.SpreadElement || parent.kind === k.ConditionalExpression) {
      // `new Map([['mail', (todo) => ...]])`: the function `get('mail')` gives.
      const entry = !callee && !via ? mapEntry(compiler, parent, node) : undefined;
      if (entry) {
        memberName = entry.key;
        node = entry.map;
        inMap = true;
        via = 'a Map';
        continue;
      }
      node = parent;
      if (parent.kind !== k.ConditionalExpression) via ??= 'a list';
      continue;
    }
    if (parent.kind === k.JsxExpression) {
      const attribute = parent.parent;
      if (attribute?.kind === k.JsxAttribute) {
        const element = attribute.parent?.parent as Ast.JsxOpeningElement | undefined;
        to ??= `the prop ${(attribute as Ast.JsxAttribute).name.getText(sourceFile)} of <${element?.tagName.getText(sourceFile) ?? '?'}>${via ? ` in ${via}` : ''}`;
      }
      return { to: to ?? 'a JSX child', top: parent, callee, names };
    }
    if (parent.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).initializer === node) {
      const name = (parent as Ast.VariableDeclaration).name;
      if (name.kind !== k.Identifier) return { to: to ?? 'a pattern', top: node, callee, names };
      const held = `"${(name as Ast.Identifier).text}"`;
      if (!referenced(compiler, sourceFile, name as Ast.Identifier)) return undefined;
      if (!callee && patchesOnly(compiler, sourceFile, name as Ast.Identifier)) return undefined;
      // A member of an object held here that every use reads another member of (`formats.summary(todo)` beside `mail`).
      if (!callee && (inMap || node.kind === k.ObjectLiteralExpression) && memberName && !memberUsed(compiler, sourceFile, name as Ast.Identifier, memberName, inMap)) return undefined;
      return { to: to ?? (via ? `${via} held in ${held}` : held), top: node, callee, names: [...names, (name as Ast.Identifier).text], holder: name as Ast.Identifier };
    }
    if (parent.kind === k.ReturnStatement || (parent.kind === k.ArrowFunction && (parent as Ast.ArrowFunction).body === node)) {
      // What a function returns is handed to who calls it: a function nobody refers to hands it to no one.
      let owner: Ast.Node | undefined = parent;
      while (owner && owner.kind !== k.FunctionDeclaration && owner.kind !== k.ArrowFunction && owner.kind !== k.FunctionExpression && owner.kind !== k.MethodDeclaration) owner = owner.parent;
      const ownerName = owner && declaredName(compiler, owner);
      if (ownerName && !referenced(compiler, sourceFile, ownerName)) return undefined;
      // Where the function that returns it is handed on in turn (`apply(flag ? makeText : makeDone, todo)`): what that
      // is handed to names it too, a few steps deep (a ring of functions returning each other ends).
      const further = ownerName && returnDepth < 4 ? (returnDepth++, valueUseOnce(compiler, sourceFile, ownerName)) : undefined;
      const passed = ownerName && !further ? passedTo(compiler, sourceFile, ownerName) : undefined;
      return {
        to: to ?? (ownerName ? `the callers of "${ownerName.text}"` : 'the caller it is returned to'), top: node, callee: callee ?? further?.callee ?? passed,
        names: [...names, ...ownerName ? [ownerName.text] : [], ...further?.names ?? [], ...passed ? [leftmost(compiler, passed)].filter((name): name is string => !!name) : []],
      };
    }
    if (parent.kind === k.ExportAssignment) return undefined;
    if (parent.kind === k.BinaryExpression && (parent as Ast.BinaryExpression).operatorToken.kind === k.EqualsToken &&
        (parent as Ast.BinaryExpression).right === node) {
      const target = (parent as Ast.BinaryExpression).left;
      return { to: to ?? `"${target.getText(sourceFile)}"`, top: parent, callee, names: [...names, ...[leftmost(compiler, target), memberOf(compiler, target)].filter((name): name is string => !!name)] };
    }
    if (parent.kind === k.ExpressionStatement || parent.kind === k.BinaryExpression) {
      return { to: to ?? 'an assignment', top: node, callee, names };
    }
    if (parent.kind === k.PropertyDeclaration) return undefined;
    return { to: to ?? 'code the compiler does not follow', top: node, callee, names };
  }
}

/** `Object.assign(C.prototype, ...)`, `Object.setPrototypeOf(C.prototype, ...)`, `Object.defineProperty(C.prototype, ...)`. */
function prototypePatch(compiler: Compiler, call: Ast.CallExpression): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  const sourceFile = call.getSourceFile();
  if (!/^Object\.(assign|setPrototypeOf|defineProperty|defineProperties)$/.test(call.expression.getText(sourceFile))) return false;
  const target = call.arguments[0];
  return !!target && target.kind === k.PropertyAccessExpression && (target as Ast.PropertyAccessExpression).name.text === 'prototype';
}

/** The `Map` written out that `value` is an entry's value in (`new Map([['mail', value]])`), and the entry's key, a string. */
function mapEntry(compiler: Compiler, pair: Ast.Node, value: Ast.Node): { map: Ast.Node; key: string } | undefined {
  const k = compiler.backend.ast.SyntaxKind;
  const list = pair.parent;
  const map = list?.parent;
  if (pair.kind !== k.ArrayLiteralExpression || list?.kind !== k.ArrayLiteralExpression || map?.kind !== k.NewExpression) return undefined;
  const [key, held] = (pair as Ast.ArrayLiteralExpression).elements;
  const { expression, arguments: given } = map as Ast.NewExpression;
  if (held !== value || key?.kind !== k.StringLiteral || expression.getText(map.getSourceFile()) !== 'Map' || given?.[0] !== list) return undefined;
  return { map, key: (key as Ast.StringLiteral).text };
}

/** Whether every use of a held object is as what a prototype patch copies from (`Object.assign(C.prototype, other)`). */
function patchesOnly(compiler: Compiler, sourceFile: Ast.SourceFile, name: Ast.Identifier): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  const uses = identifiersNamed(compiler, sourceFile, name.text).filter((id) => id !== name);
  return !exported(compiler, name) && uses.length > 0 && uses.every((id) => id.parent?.kind === k.CallExpression &&
    (id.parent as Ast.CallExpression).expression !== id && prototypePatch(compiler, id.parent as Ast.CallExpression));
}

/** Whether a declared name is used anywhere in its module, or exported (an importer may use it). */
function referenced(compiler: Compiler, sourceFile: Ast.SourceFile, name: Ast.Identifier): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  return identifiersNamed(compiler, sourceFile, name.text).some((id) => id !== name && id.parent?.kind !== k.VoidExpression) || exported(compiler, name) && importedAnywhere(compiler, sourceFile, name.text);
}

/** The function a name is handed to as an argument (`apply` of `apply(flag ? makeText : makeDone, todo)`), in its module. */
function passedTo(compiler: Compiler, sourceFile: Ast.SourceFile, name: Ast.Identifier): Ast.Node | undefined {
  const k = compiler.backend.ast.SyntaxKind;
  for (const id of identifiersNamed(compiler, sourceFile, name.text)) {
    let node: Ast.Node = id;
    while (node.parent && (node.parent.kind === k.ConditionalExpression || node.parent.kind === k.ParenthesizedExpression ||
        node.parent.kind === k.ArrayLiteralExpression || node.parent.kind === k.PropertyAssignment || node.parent.kind === k.ObjectLiteralExpression)) node = node.parent;
    const call = node.parent;
    if (call && (call.kind === k.CallExpression || call.kind === k.NewExpression) && (call as Ast.CallExpression).expression !== node) return (call as Ast.CallExpression).expression;
  }
  return undefined;
}

let returnDepth = 0;

function valueUseOnce(compiler: Compiler, sourceFile: Ast.SourceFile, name: Ast.Identifier): HandedOn | undefined {
  try {
    return valueUse(compiler, sourceFile, name);
  } finally {
    returnDepth--;
  }
}

/** The uses of a declared function's name as a value: not a call of it, not a JSX tag, not an export of it. */
export function valueUses(compiler: Compiler, sourceFile: Ast.SourceFile, name: Ast.Identifier, within?: ReadonlySet<string>): Ast.Identifier[] {
  const k = compiler.backend.ast.SyntaxKind;
  const files = !within || within.has(sourceFile.fileName) ? [sourceFile] : [];
  if (exported(compiler, name)) {
    for (const file of within ?? compiler.importersOf([sourceFile.fileName])) {
      const other = compiler.sourceFileOf(file);
      if (other && other !== sourceFile && !compiler.testOnly(file)) files.push(other);
    }
  }
  const out: Ast.Identifier[] = [];
  // (The name of another function's own is another function's: two components may each have their `show`.)
  const scope = bindingScope(compiler, name.parent!, name.text);
  for (const file of files) {
    for (const id of identifiersNamed(compiler, file, name.text)) {
      if (id === name || bindingScope(compiler, id, name.text) !== (file === sourceFile ? scope : undefined)) continue;
      const parent = id.parent;
      if (!parent) continue;
      if ((parent.kind === k.CallExpression || parent.kind === k.NewExpression) && (parent as Ast.CallExpression).expression === id) continue;
      if (parent.kind === k.JsxOpeningElement || parent.kind === k.JsxSelfClosingElement || parent.kind === k.JsxClosingElement) continue;
      if (parent.kind === k.ExportSpecifier || parent.kind === k.ImportSpecifier || parent.kind === k.ImportClause || parent.kind === k.ExportAssignment) continue;
      if (parent.kind === k.TypeQuery || parent.kind === k.QualifiedName || parent.kind === k.PropertyAccessExpression && (parent as Ast.PropertyAccessExpression).name === id) continue;
      if (parent.kind === k.PropertyAssignment && (parent as Ast.PropertyAssignment).name === id) continue;
      if (parent.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).name === id) continue;
      // (`namespace Card { ... }` beside a function `Card` gives it members.)
      if (parent.kind === k.FunctionDeclaration || parent.kind === k.ModuleDeclaration || parent.kind === k.Parameter || parent.kind === k.BindingElement) continue;
      // `void f` discards it.
      if (parent.kind === k.VoidExpression) continue;
      out.push(id);
    }
  }
  return out;
}

/** The first use of a declared function's name as a value that hands it on (see `walkUp`). */
function valueUse(compiler: Compiler, sourceFile: Ast.SourceFile, name: Ast.Identifier): HandedOn | undefined {
  for (const id of valueUses(compiler, sourceFile, name)) {
    const handed = walkUp(compiler, id);
    if (handed) return handed;
  }
  return undefined;
}

/** Whether a spread's place (the data handed, `todo` of `format(todo)` or of `<Row todo={todo} />`) is a call of a name. */
export function calledByName(compiler: Compiler, file: string, place: { start: number; end: number }, name: string): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  const sourceFile = compiler.sourceFileOf(file);
  if (!sourceFile) return false;
  let found: Ast.Node | undefined;
  const visit = (node: Ast.Node): void => {
    if (found || node.end < place.start || node.pos > place.end) return;
    if (node.getStart(sourceFile) === place.start && node.end === place.end) found = node;
    node.forEachChild(visit);
  };
  visit(sourceFile);
  let node = found;
  while (node?.parent && (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.NonNullExpression || node.parent.kind === k.AsExpression ||
      node.parent.kind === k.JsxExpression || node.parent.kind === k.JsxAttribute || node.parent.kind === k.JsxAttributes || node.parent.kind === k.SpreadElement ||
      node.parent.kind === k.JsxSpreadAttribute)) node = node.parent;
  const parent = node?.parent;
  if (!parent) return false;
  if (parent.kind === k.CallExpression) {
    const callee = (parent as Ast.CallExpression).expression;
    return callee.kind === k.Identifier && (callee as Ast.Identifier).text === name;
  }
  if (parent.kind === k.JsxOpeningElement || parent.kind === k.JsxSelfClosingElement) {
    return (parent as Ast.JsxOpeningElement).tagName.getText(sourceFile) === name;
  }
  return false;
}

/** Whether a member after `member` in the literal may replace the one named `name`: one of that name, a computed one, a spread. */
function replacedLater(compiler: Compiler, literal: Ast.ObjectLiteralExpression, member: Ast.Node, name: string | null | undefined, sourceFile: Ast.SourceFile): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  const index = literal.properties.findIndex((each) => each === member);
  if (index < 0) return false;
  return literal.properties.slice(index + 1).some((later) => {
    if (later.kind === k.SpreadAssignment) return true;
    const laterName = propertyName(compiler, later, sourceFile);
    return laterName === null || name === null || laterName === name;
  });
}

/** The member an assignment writes (`cell` of `column.cell`, `showLoose` of `C.prototype.showLoose`). */
function memberOf(compiler: Compiler, target: Ast.Node): string | undefined {
  const k = compiler.backend.ast.SyntaxKind;
  if (target.kind === k.PropertyAccessExpression) return (target as Ast.PropertyAccessExpression).name.text;
  if (target.kind === k.ElementAccessExpression) {
    const argument = (target as Ast.ElementAccessExpression).argumentExpression;
    if (argument.kind === k.StringLiteral) return (argument as Ast.StringLiteral).text;
  }
  return undefined;
}

/**
 * Whether the function a call hands `argument` to writes over that parameter before anything reads it
 * (`function passOnLast(value, other) { value = other; return value; }`): what is handed there never runs, and the
 * compiler, which follows the callee, knows. Only a callee of the project the call names, found by its name in the
 * module or the module it is imported from, and only its first statements, in order.
 */
function overwritten(compiler: Compiler, call: Ast.CallExpression, argument: Ast.Node): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  const index = (call.arguments ?? []).findIndex((each) => each === argument);
  if (index < 0 || call.expression.kind !== k.Identifier) return false;
  const name = (call.expression as Ast.Identifier).text;
  const file = call.getSourceFile();
  const files = [file, ...compiler.callerIndexOfProgram().resolvedImportsOf(file.fileName).flatMap((each) => each.target ? [compiler.sourceFileOf(each.target) ?? []].flat() : [])];
  for (const each of files) {
    for (const id of identifiersNamed(compiler, each, name)) {
      const fn = id.parent?.kind === k.FunctionDeclaration ? id.parent as Ast.FunctionDeclaration : undefined;
      if (!fn || fn.name !== id || !fn.body) continue;
      const parameter = fn.parameters[index];
      if (!parameter || parameter.dotDotDotToken || parameter.name.kind !== k.Identifier) return false;
      const own = (parameter.name as Ast.Identifier).text;
      const mentions = (node: Ast.Node): boolean => (node.kind === k.Identifier && (node as Ast.Identifier).text === own) || !!node.forEachChild(mentions);
      for (const statement of fn.body.statements) {
        const expression = statement.kind === k.ExpressionStatement ? (statement as Ast.ExpressionStatement).expression : undefined;
        if (expression?.kind === k.BinaryExpression && (expression as Ast.BinaryExpression).operatorToken.kind === k.EqualsToken &&
            (expression as Ast.BinaryExpression).left.kind === k.Identifier && ((expression as Ast.BinaryExpression).left as Ast.Identifier).text === own &&
            !mentions((expression as Ast.BinaryExpression).right)) return true;
        if (mentions(statement)) return false;
      }
      return false;
    }
  }
  return false;
}

/**
 * Whether a member of the object a const holds may be used: some use of the const is not a read of another member by
 * its name (`formats.summary`, `formats['summary']`): it is handed on whole, spread, read by a computed key. In the
 * module and in those importing it (by the const's name, or the name a default import gives it). Under another name of
 * the module too (`const format = long ? longer : shorter`), by the uses of that.
 */
function memberUsed(compiler: Compiler, sourceFile: Ast.SourceFile, name: Ast.Identifier, member: string, inMap = false, depth = 0): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  const uses: Ast.Identifier[] = identifiersNamed(compiler, sourceFile, name.text).filter((id) => id !== name);
  const exportedDefault = sourceFile.statements.some((statement) => statement.kind === k.ExportAssignment &&
    (statement as Ast.ExportAssignment).expression.kind === k.Identifier && ((statement as Ast.ExportAssignment).expression as Ast.Identifier).text === name.text);
  if (exported(compiler, name) || exportedDefault) {
    for (const file of compiler.importersOf([sourceFile.fileName])) {
      const other = compiler.sourceFileOf(file);
      if (!other || other === sourceFile) continue;
      const locals = new Set<string>([name.text]);
      for (const statement of other.statements) {
        const clause = statement.kind === k.ImportDeclaration ? (statement as Ast.ImportDeclaration).importClause : undefined;
        if (!clause) continue;
        if (exportedDefault && clause.name) locals.add(clause.name.text);
        const bindings = clause.namedBindings;
        if (bindings?.kind === k.NamedImports) {
          for (const element of (bindings as Ast.NamedImports).elements) if ((element.propertyName ?? element.name).text === name.text) locals.add(element.name.text);
        } else if (bindings?.kind === k.NamespaceImport) return true;
      }
      for (const local of locals) uses.push(...identifiersNamed(compiler, other, local));
    }
  }
  const whole = (id: Ast.Node): boolean => {
    const parent = id.parent;
    if (!parent) return true;
    // One of two, or under a wrapper of the syntax: where that goes. Compared with another: read of nothing.
    if (parent.kind === k.ParenthesizedExpression || parent.kind === k.NonNullExpression || parent.kind === k.AsExpression || parent.kind === k.SatisfiesExpression) return whole(parent);
    if (parent.kind === k.ConditionalExpression) return (parent as Ast.ConditionalExpression).condition !== id && whole(parent);
    if (parent.kind === k.BinaryExpression) {
      const operator = (parent as Ast.BinaryExpression).operatorToken.kind;
      if (operator === k.EqualsEqualsEqualsToken || operator === k.ExclamationEqualsEqualsToken) return false;
      if (operator === k.BarBarToken || operator === k.QuestionQuestionToken || operator === k.AmpersandAmpersandToken) return whole(parent);
    }
    if (depth < 4 && parent.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).initializer === id) {
      const alias = (parent as Ast.VariableDeclaration).name;
      const list = parent.parent as Ast.VariableDeclarationList;
      if (alias.kind === k.Identifier && list.flags & compiler.backend.ast.NodeFlags.Const && !exported(compiler, alias as Ast.Identifier)) {
        return memberUsed(compiler, id.getSourceFile(), alias as Ast.Identifier, member, inMap, depth + 1);
      }
    }
    // An import or export of it says nothing of which member is read.
    if (parent.kind === k.ImportSpecifier || parent.kind === k.ImportClause || parent.kind === k.ExportSpecifier || parent.kind === k.ExportAssignment) return false;
    if (parent.kind === k.PropertyAccessExpression && (parent as Ast.PropertyAccessExpression).expression === id) {
      const method = (parent as Ast.PropertyAccessExpression).name.text;
      if (!inMap) return method === member;
      // `formats.get('mail')`: that entry. What asks for no entry reads none.
      if (method === 'has' || method === 'size' || method === 'keys' || method === 'delete') return false;
      const key = method === 'get' && parent.parent?.kind === k.CallExpression && (parent.parent as Ast.CallExpression).expression === parent
        ? (parent.parent as Ast.CallExpression).arguments[0] : undefined;
      return key?.kind !== k.StringLiteral || (key as Ast.StringLiteral).text === member;
    }
    if (parent.kind === k.ElementAccessExpression && (parent as Ast.ElementAccessExpression).expression === id) {
      const key = (parent as Ast.ElementAccessExpression).argumentExpression;
      return key.kind !== k.StringLiteral || (key as Ast.StringLiteral).text === member;
    }
    if (parent.kind === k.PropertyAccessExpression && (parent as Ast.PropertyAccessExpression).name === id) return false;
    if (parent.kind === k.TypeQuery) return false;
    return true;
  };
  return uses.some(whole);
}
