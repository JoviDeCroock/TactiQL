/**
 * Data read whole: compared, enumerated, serialized or copied by a built-in or a library (`checkWholeReads`), where no
 * field is named.
 */
import { getNamedType, getNullableType, isCompositeType, isListType } from 'graphql';
import type { CallLike } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { declarationOf, prefetchTypes, signatureOf, typeAt } from '../checker-access.ts';
import { isFunctionLiteral, isWrapper, literalKey, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { heldTypenames, partOfSchemaType } from '../resolution/loose-values.ts';
import { withoutNullish } from './expected-types.ts';
import { namedPaths, plainFields, resolve } from '../resolution/traced-values.ts';
import { selectPath, UNSEEN_FIELD, unseenNote } from '../packages/unnamed-fields.ts';
import { calleeText } from '../owners/record-slots.ts';
import { shortText } from '../provenance.ts';
import { isPlainOperand } from '../packages/sinks.ts';
import { listItemTypes, ownMembers, typeMentions, unionMembers } from '../packages/row-types.ts';
import { isGlobalObject } from '../spreads/held-values.ts';
import { isExternalCall } from '../spreads/actions.ts';

/** Follow parentheses and non-null assertions, stopping at casts (`todo as any` is TACTIQL1160's). */
function copySource(mod: ModuleAnalysis, node: Ast.Node): Ast.Node {
  const k = mod.kind;
  while (node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression) node = (node as Ast.ParenthesizedExpression).expression;
  return node;
}

/**
 * The schema data an expression hands on without being it: a copy (`{ ...todo }`, `[...todos]`, what a rest pattern of
 * it holds, `const { id, ...rest } = todo`) or an object or list literal holding it (`{ item: todo }`, `[todo]`). For
 * a callee the compiler cannot see into, as the data itself is (see `reportBlind`, `checkIndirectCalls`).
 */
export function copiedData(mod: ModuleAnalysis, expression: Ast.Node, depth = 0): string[] {
  const k = mod.kind;
  const node = copySource(mod, expression);
  const carried = depth ? carriedAt(mod, node) : [];
  if (carried.length || depth > 4) return [...carried];
  const each = (nodes: readonly Ast.Node[]) => {
    // The next level asks for every child's type, even at the depth limit.
    if (nodes.length > 1) prefetchTypes(mod, nodes.map((child) => copySource(mod, child)));
    return [...new Set(nodes.flatMap((child) => copiedData(mod, child, depth + 1)))];
  };
  switch (node.kind) {
    case k.ObjectLiteralExpression:
      return each((node as Ast.ObjectLiteralExpression).properties.flatMap((property) =>
        property.kind === k.SpreadAssignment ? [(property as Ast.SpreadAssignment).expression]
          : property.kind === k.PropertyAssignment ? [(property as Ast.PropertyAssignment).initializer]
            : property.kind === k.ShorthandPropertyAssignment ? [(property as Ast.ShorthandPropertyAssignment).name as Ast.Node] : []));
    case k.ArrayLiteralExpression:
      return each((node as Ast.ArrayLiteralExpression).elements.map((element) =>
        element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element));
    case k.Identifier: {
      // `rest` of `const { id, ...rest } = todo`: the rest of the object.
      const declaration = declarationOf(mod, node);
      if (declaration?.kind !== k.BindingElement || !(declaration as Ast.BindingElement).dotDotDotToken) return [];
      const pattern = declaration.parent;
      if (pattern?.kind !== k.ObjectBindingPattern) return [];
      const owner = pattern.parent;
      const source = owner?.kind === k.VariableDeclaration ? (owner as Ast.VariableDeclaration).initializer : owner?.kind === k.Parameter ? (owner as Ast.ParameterDeclaration).name : undefined;
      if (!source) return [];
      return source.kind === k.ObjectBindingPattern ? [...mod.facts.carried(typeAt(mod, source))] : copiedData(mod, source, depth + 1);
    }
  }
  return [];
}

/**
 * For `checkWholeReads`: a library's result typed as some fields of a schema type (`pick(todo, ['done'])`, typed
 * `Pick<Todo, 'done'>`; `omit(todo, ['text'])`, `Omit<Todo, 'text'>`), read whole. Its type lists what it holds: when each
 * is a field with no arguments and no selection of its own, those are read (selected here) and nothing is said
 * (`[]`); otherwise its schema types, read whole (TACTIQL1351), as `PartialObject<T>` is, which `pick` and `omit` of data
 * that may be null both return. Undefined for any other value.
 */
/**
 * For TACTIQL1351's help: a call that gives a part of a schema type (`pick(todo, ['done'])`) whose first argument may be
 * null, where an overload of the same function takes that argument only when it is not (lodash's
 * `pick<T, U extends keyof T>(object: T, ...)`): checked first, the call gives the fields it names. The argument's
 * text when it narrows (a name, or a property of one), else undefined.
 */
function pickedOfNullable(mod: ModuleAnalysis, value: Ast.Node): string | undefined {
  const k = mod.kind;
  if (value.kind !== k.CallExpression) return undefined;
  const call = value as Ast.CallExpression;
  const first = call.arguments[0] && skipOuter(mod, call.arguments[0]);
  if (!first || !partOfSchemaType(mod, withoutNullish(mod, typeAt(mod, call))).length) return undefined;
  let root: Ast.Node = first;
  while (root.kind === k.PropertyAccessExpression) root = (root as Ast.PropertyAccessExpression).expression;
  if (root.kind !== k.Identifier && root.kind !== k.ThisKeyword) return undefined;
  const { TypeFlags } = mod.host.backend.sync;
  const argument = typeAt(mod, first);
  const members = argument.flags & TypeFlags.Union ? (argument as Sync.UnionOrIntersectionType).getTypes() : [argument];
  if (!members.some((member) => member.flags & (TypeFlags.Null | TypeFlags.Undefined))) return undefined;
  const strict = mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, call.expression))).some((signature) =>
    signature.typeParameters?.length && signature.parameters.length > 0 && !!(mod.facts.parameterType(signature, 0).flags & TypeFlags.TypeParameter));
  return strict ? textOf(mod, first) : undefined;
}

function wholePart(mod: ModuleAnalysis, value: Ast.Node): string[] | undefined {
  if (value.kind !== mod.kind.CallExpression) return undefined;
  const type = withoutNullish(mod, typeAt(mod, value));
  let typenames = partOfSchemaType(mod, type);
  // A copy the library computes (`merge(todo, extra)`, remeda's `pick(todo, ['text'])`): the data's fields it has, beside
  // what the other arguments add (`extra`'s).
  const copy = typenames.length ? undefined : libraryCopy(mod, value as Ast.CallExpression);
  if (Array.isArray(copy)) typenames = [...copy];
  if (!typenames.length) return undefined;
  const names = mod.checker.getPropertiesOfType(type).map((property) => property.name).filter((name) => name !== '__typename' &&
    (!copy || typenames.every((typename) => !!mod.schema.field(typename, name))));
  const leaves = names.every((name) => typenames.every((typename) => {
    const field = mod.schema.field(typename, name);
    return !!field && !field.args.length && !isCompositeType(getNamedType(field.type));
  }));
  if (!leaves) return [...typenames];
  const targets = resolve(mod, value).targets;
  for (const name of names) selectPath(mod, targets, typenames, [name], value, calleeText(mod, value as Ast.CallExpression));
  return [];
}

/**
 * For `checkWholeReads`: the schema types an object made around the data holds by its type (`{ todo: Todo }`, a list of
 * those), under names the code gave it. Not under the data's own fields (`Omit<Todo, 'note'>`): what is read of such a part
 * is said where it is handed on.
 */
function heldBeside(mod: ModuleAnalysis, type: Sync.Type, depth = 0): string[] {
  const { TypeFlags } = mod.host.backend.sync;
  const held = unionMembers(mod, [type]).flatMap((member) => {
    if (mod.facts.isList(member)) return listItemTypes(mod, member).flatMap((item) => heldAt(mod, item, depth));
    if (!(member.flags & (TypeFlags.Object | TypeFlags.Intersection)) || mod.facts.callSignaturesOf(member).length) return [];
    return mod.facts.typesOfSymbols(ownMembers(mod, member)).flatMap((each) => heldAt(mod, each, depth));
  });
  return [...new Set(held)].sort();
}

function heldAt(mod: ModuleAnalysis, type: Sync.Type, depth: number): readonly string[] {
  const carried = mod.facts.carried(type);
  return carried.length || depth > 2 ? carried : heldBeside(mod, type, depth + 1);
}

/** For TACTIQL1351's fix: the member of an object made around the data that is the data (`todo` of `{ todo }`, of each such item of a list). */
function holdingMember(mod: ModuleAnalysis, expression: Ast.Node): string | undefined {
  const members = unionMembers(mod, [typeAt(mod, expression)]).flatMap((member) => (mod.facts.isList(member) ? listItemTypes(mod, member) : [member]));
  return members.flatMap((member) => ownMembers(mod, withoutNullish(mod, member)))
    .find((property) => mod.facts.typesOfSymbols([property]).some((type) => mod.facts.direct(withoutNullish(mod, type)).length))?.name;
}

/** A library's result of an object it is told the keys of (`pick({ row: todo }, ['row.text'])`): those are what it holds. */
function namesKeys(mod: ModuleAnalysis, value: Ast.Node): boolean {
  return value.kind === mod.kind.CallExpression && (value as Ast.CallExpression).arguments.length > 1 && isExternalCall(mod, value as Ast.CallExpression);
}

/**
 * Schema data handed whole to a library function that reads every field the object has: `JSON.stringify`,
 * `Response.json`, `Object.keys`, `values`, `entries`, `getOwnPropertyNames`, `Reflect.ownKeys`, a `for...in`,
 * `Object.assign` into an object that is not a literal made there. Not `structuredClone` or `Object.assign({}, todo)`:
 * copies the compiler follows to where they are read (`copyOf`). A selection cannot answer "every field" (fields with arguments, objects that refer back): it gets what other
 * code reads, and TACTIQL1351 says to name the fields. Whatever else the module reads of the data. (`console.log` prints
 * what the query fetched: TACTIQL1096's, a warning when nothing is read.) The globals as the module sees them (`isGlobalObject`).
 */
export function checkWholeReads(mod: ModuleAnalysis, calls: readonly CallLike[]): void {
  const k = mod.kind;
  // What is read whole: the data itself or anything holding it (`JSON.stringify({ todo })`). What is listed: the object's
  // own keys, so the data itself or a copy of it (`{ ...todo }`, a rest pattern's), not a literal that holds it, whose keys
  // are its own and whose values are followed (`Object.values({ item: todo })[0].text`).
  const data = (node: Ast.Node | undefined, lists: boolean): string[] => {
    if (!node) return [];
    const value = skipOuter(mod, node.kind === k.SpreadElement ? (node as Ast.SpreadElement).expression : node);
    // A list's own keys are its indices (`Object.values(todos)`, `for (const i in todos)`), and a dictionary's are its own
    // (`Object.keys(groupBy(todos, 'done'))`, typed with an index signature): its values, whose reads are followed.
    if (lists) {
      const type = withoutNullish(mod, typeAt(mod, value));
      const members = type.flags & mod.host.backend.sync.TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
      if (members.every((member) => mod.facts.isList(member) ||
        (mod.checker.getIndexInfosOfType(member).length > 0 && !mod.checker.getPropertiesOfType(member).length))) return [];
    }
    const carried = carriedAt(mod, value);
    // Typed with the fields it has (`todo: { id: string; text: string }`): those were selected where it was so typed.
    if (carried.length) return mod.facts.carried(typeAt(mod, value)).length ? [...carried] : [];
    const part = wholePart(mod, value);
    if (part) return part;
    if (!lists) {
      const copied = copiedData(mod, value);
      // (A name, a call or a member whose type holds the data: `const body = { todo }`, `wrap(todo)`, a component's props.)
      return copied.length || namesKeys(mod, value) ? copied : heldBeside(mod, typeAt(mod, value));
    }
    if (value.kind === k.ObjectLiteralExpression) {
      return [...new Set((value as Ast.ObjectLiteralExpression).properties.flatMap((property) =>
        property.kind === k.SpreadAssignment ? data((property as Ast.SpreadAssignment).expression, true) : []))];
    }
    return value.kind === k.Identifier ? copiedData(mod, value) : [];
  };
  const report = (expression: Ast.Node, typenames: readonly string[], reader: string, lists: boolean, before = '') => {
    const name = shortText(mod, expression);
    // Which fields are meant the compiler cannot see: the fix writes `UNSEEN_FIELD` in their place, not fields of the type.
    const named = [UNSEEN_FIELD];
    // The fields named on the data itself: in a literal that holds or copies it (`{ todo: one }`, `{ ...todo }`), there.
    const fieldsOf = (value: Ast.Node) => {
      const text = shortText(mod, value);
      const operand = isPlainOperand(mod, value) ? text : `(${text})`;
      if (lists) return named.map((field) => `${operand}.${field}`).join(', ');
      // A list of them: each item made a plain object of the fields.
      const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
      return mod.facts.isList(withoutNullish(mod, typeAt(mod, value)))
        ? `${operand}.map((${item}) => ({ ${named.map((field) => `${field}: ${item}.${field}`).join(', ')} }))`
        : `{ ${named.map((field) => `${field}: ${operand}.${field}`).join(', ')} }`;
    };
    const literal = skipOuter(mod, expression);
    // A name, a call or a member that is no data itself (`const body = { todo }`): the member of it that holds the data.
    const around = !lists && ![k.ObjectLiteralExpression, k.ArrayLiteralExpression].includes(literal.kind) && !mod.facts.carried(typeAt(mod, expression)).length &&
      !copiedData(mod, literal).length;
    const member = around ? holdingMember(mod, expression) : undefined;
    const aroundFix = () => {
      const text = shortText(mod, expression);
      const operand = isPlainOperand(mod, expression) ? text : `(${text})`;
      const listed = mod.facts.isList(withoutNullish(mod, typeAt(mod, expression)));
      const one = `{ ${member}: { ${UNSEEN_FIELD}: ${listed ? 'each' : operand}.${member}.${UNSEEN_FIELD} } }`;
      return listed ? `${operand}.map((each) => (${one}))` : one;
    };
    let fix = member === undefined ? fieldsOf(expression) : aroundFix();
    if (literal.kind === k.ObjectLiteralExpression) {
      for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.SpreadAssignment && carriedAt(mod, (property as Ast.SpreadAssignment).expression).length) {
          fix = fieldsOf((property as Ast.SpreadAssignment).expression);
          break;
        }
        const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name as Ast.Node : undefined;
        if (value && !lists && carriedAt(mod, value).length) {
          fix = `{ ${shortText(mod, (property as Ast.PropertyAssignment).name)}: ${fieldsOf(value)} }`;
          break;
        }
      }
    }
    const holds = around || literal.kind === k.ObjectLiteralExpression || literal.kind === k.ArrayLiteralExpression;
    // The data itself handed to a call (`JSON.stringify(row.author, ['name'])`, `_.omitBy(todo, f)` read by
    // `get(..., 'author.name')`): the call as written, the data replaced by a plain object of the paths the code names
    // around it (see `namedPaths`), else of two fields, null where the data may be null. Reading the fields by name
    // instead would change what the call gives (a key's value for the key).
    let outer: Ast.Node = expression;
    while (outer.parent && isWrapper(mod, outer.parent)) outer = outer.parent;
    const reading = outer.parent?.kind === k.CallExpression && (outer.parent as Ast.CallExpression).arguments.some((argument) => same(argument, outer))
      ? outer.parent as Ast.CallExpression : undefined;
    const readingText = reading ? mod.sourceFile.text.slice(reading.getStart(mod.sourceFile), reading.end) : '';
    let remade: string | undefined;
    if (reading && !holds && !before && readingText.length <= 160 && !readingText.includes('\n')) {
      // (`JSON.stringify(todo, ['id', 'author', 'email'])` keeps the keys its list names at every depth: those paths.)
      const replacer = replacerPaths(mod, reading, expression, typenames);
      const paths = replacer ?? namedPaths(mod, reading, expression, typenames);
      const text = shortText(mod, expression);
      const operand = isPlainOperand(mod, literal) ? text : `(${text})`;
      const type = typeAt(mod, expression);
      const nullable = !lists && isPlainOperand(mod, literal) && (type.flags & mod.host.backend.sync.TypeFlags.Union) !== 0 &&
        (type as Sync.UnionOrIntersectionType).getTypes().some((member) => !!(member.flags & (mod.host.backend.sync.TypeFlags.Null | mod.host.backend.sync.TypeFlags.Undefined)));
      // A list of them (`JSON.stringify(todos)`): each item made a plain object of the fields.
      const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
      const listed = !lists && mod.facts.isList(withoutNullish(mod, type));
      const of = listed ? item : operand;
      const fields = `{ ${(paths.length ? plainFields(mod, typenames, of, paths) : named.map((field) => `${field}: ${of}.${field}`)).join(', ')} }`;
      const object = listed ? `${operand}${nullable ? '?' : ''}.map((${item}) => (${fields}))` : fields;
      const at = expression.getStart(mod.sourceFile) - reading.getStart(mod.sourceFile);
      remade = `${readingText.slice(0, at)}${nullable && !listed ? `${operand} && ${object}` : object}${readingText.slice(at + expression.end - expression.getStart(mod.sourceFile))}`;
    }
    const checked = lists ? undefined : pickedOfNullable(mod, literal);
    if (checked) {
      reportAt(mod, 'error', codes.wholeRead, expression,
        `"${name}" is ${typenames.join(' | ')} data handed whole to ${reader}, which reads every field the object has: "${checked}" may be ` +
          `null, and ${calleeText(mod, literal as Ast.CallExpression)}() of data that may be null is typed with every field of it. Check it ` +
          `first, and what it gives has only the fields it names: ${checked} && ${reader.replace(/\(\)$/, '')}(${before}${shortText(mod, literal)}).`,
        { recipe: 'check-before-picking' });
      return;
    }
    reportAt(mod, 'error', codes.wholeRead, expression,
      `"${name}" ${holds ? 'holds' : 'is'} ${typenames.join(' | ')} data handed whole to ${reader}, which ${lists ? 'lists' : 'reads'} every field the object has. The query ` +
        'selects the fields code reads by name, and "every field" is no selection (fields with arguments, objects that refer back), so it would get ' +
        `only what other code happens to read. ` + (around && member === undefined ? `Hand it an object of the fields it needs, each read by name from "${name}".` : `Name the fields: ${remade ?? (lists ? `read them by name (${fix})` : `${reader.replace(/\(\)$/, '')}(${before}${fix})`)}.` +
        unseenNote(mod, remade ?? fix, 'the code reads')),
      { recipe: lists ? 'read-fields-by-name' : 'name-the-fields' });
  };
  // The arguments' types and their symbols in two round trips to the checker, not one per argument (`libraryCopy` asks
  // whether each call is handed a schema object).
  const handedValues = calls.flatMap((node) => node.kind === k.CallExpression
    ? (node as Ast.CallExpression).arguments.filter((argument) => argument.kind !== k.SpreadElement && !isFunctionLiteral(mod, skipOuter(mod, argument)))
    : []);
  prefetchTypes(mod, handedValues);
  mod.facts.prefetchInputs(handedValues.flatMap((argument) => unionMembers(mod, [typeAt(mod, argument)])));
  for (const node of calls) {
    if (node.kind !== k.CallExpression) continue;
    const call = node as Ast.CallExpression;
    if (libraryCopy(mod, call) === 'unrelated') unrelatedCopy(mod, call);
    const callee = skipOuter(mod, call.expression);
    let reader: string | undefined;
    let lists = false;
    let handed: readonly Ast.Node[] = call.arguments.slice(0, 1);
    // (`structuredClone()` is not one: a copy, followed where it is read.)
    if (callee.kind === k.PropertyAccessExpression) {
      const owner = (callee as Ast.PropertyAccessExpression).expression;
      const member = (callee as Ast.PropertyAccessExpression).name.text;
      if (isGlobalObject(mod, owner, 'JSON') && member === 'stringify') reader = 'JSON.stringify()';
      else if (isGlobalObject(mod, owner, 'Response') && member === 'json') reader = 'Response.json()';
      else if (isGlobalObject(mod, owner, 'Reflect') && member === 'ownKeys') [reader, lists] = ['Reflect.ownKeys()', true];
      else if (isGlobalObject(mod, owner, 'Object') && ['keys', 'values', 'entries', 'getOwnPropertyNames', 'getOwnPropertyDescriptors'].includes(member)) {
        [reader, lists] = [`Object.${member}()`, true];
      } else if (isGlobalObject(mod, owner, 'Object') && member === 'assign') {
        // Into an object made there (`Object.assign({}, todo)`): a copy, followed where it is read.
        const target = call.arguments[0] && skipOuter(mod, call.arguments[0]);
        const declaration = target?.kind === k.Identifier ? declarationOf(mod, target) : undefined;
        const fresh = target?.kind === k.ObjectLiteralExpression || (declaration?.kind === k.VariableDeclaration &&
          !!(declaration as Ast.VariableDeclaration).initializer && skipOuter(mod, (declaration as Ast.VariableDeclaration).initializer!).kind === k.ObjectLiteralExpression);
        if (!fresh) [reader, handed] = ['Object.assign()', call.arguments.slice(1)];
      }
    }
    // A library function whose declaration derives its result from every key of what it is handed (`keys<T>(x: T):
    // Array<keyof T>`, `values`, `toPairs`, `mapValues<T, K extends keyof T, V>(object: T, ...): Record<K, V>`).
    if (!reader && isExternalCall(mod, call)) {
      const at = call.arguments.findIndex((_, index) => enumeratesArgument(mod, call, index));
      if (at >= 0) [reader, lists, handed] = [`${calleeText(mod, call)}()`, true, [call.arguments[at]!]];
    }
    if (!reader) continue;
    // (Said already of the call or a value around it: `JSON.parse(JSON.stringify(todo)) as Todo` is TACTIQL1001.)
    if (mod.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start <= call.getStart(mod.sourceFile) && diagnostic.end >= call.end)) continue;
    for (const argument of handed) {
      // (Said already to be typed any where the call infers it, TACTIQL1160: what it lists then is no schema data to it.)
      const start = argument.getStart(mod.sourceFile);
      if (mod.diagnostics.some((diagnostic) => diagnostic.code === codes.typedAny && diagnostic.start <= start && diagnostic.end >= argument.end)) continue;
      const typenames = data(argument, lists || reader === 'Object.assign()');
      const before = reader === 'Object.assign()' ? `${shortText(mod, call.arguments[0]!)}, ` : '';
      if (typenames.length) report(argument.kind === k.SpreadElement ? (argument as Ast.SpreadElement).expression : argument, typenames, reader, lists, before);
    }
  }
  // `for (const key in todo)`: every key the object has.
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.ForInStatement) {
      const object = (node as Ast.ForInStatement).expression;
      const typenames = data(object, true);
      if (typenames.length) report(object, typenames, 'for...in', true);
    }
    node.forEachChild(visit);
  };
  mod.sourceFile.forEachChild(visit);
}

/**
 * For `checkWholeReads`: whether a library call's declaration derives its result from every key of the argument at
 * `index`, by its shape (`keys`, `values`, `toPairs`, `entries`, `mapValues`): the argument fills a type parameter `T`
 * that no other parameter names, and only functions are handed beside it (a key, a path or a list of keys binds which
 * are read: `pick(todo, ['text'])`, `get(todo, 'a.b')`); a function handed beside it is called with each key or value
 * (`forOwn`, `findKey`), or the declared result is built from `T` (`Array<keyof T>`,
 * `ValueOfUnion<T>[]`, a type mapped over `keyof T`) but is not `T` or a list of it; and the result the call gets holds
 * none of the argument's own types (`clone(todo)`, `merge(todo, extra)`, `groupBy`'s record of rows are copies,
 * followed where they are read; a function returned is called later).
 */
export function enumeratesArgument(mod: ModuleAnalysis, call: Ast.CallExpression, index: number): boolean {
  const argument = call.arguments[index];
  if (!argument || argument.kind === mod.kind.SpreadElement) return false;
  // (A function another call returns, `prop('text')(todo)`: what it reads is in the call that made it.)
  if (skipOuter(mod, call.expression).kind === mod.kind.CallExpression) return false;
  const signature = signatureOf(mod, call);
  if (mod.checker.isUnknownSignature(signature)) return false;
  const declaration = signature.declaration;
  if (!declaration || !isExternalPath(declaration.path)) return false;
  const resolved = declaration.resolve();
  if (!resolved) return false;
  const declared = mod.facts.declaredSignature(resolved);
  const parameters = declared.typeParameters ?? [];
  if (!parameters.length || index >= declared.parameters.length) return false;
  const filled = parameters.filter((parameter) => typeMentions(mod, mod.facts.parameterType(declared, index), parameter, 0));
  if (!filled.length) return false;
  // `keyof T`, `T[keyof T]`: one key of the argument, or the value at one.
  const keyed = (type: Sync.Type) => unionMembers(mod, [type]).some((member) => filled.some((parameter) =>
    (member.isIndexType() && typeMentions(mod, member.getTarget(), parameter, 0)) ||
    (member.isIndexedAccessType() && typeMentions(mod, member.getObjectType(), parameter, 0) && member.getIndexType().isIndexType())));
  let iterated = false;
  for (let other = 0; other < declared.parameters.length; other++) {
    if (other === index) continue;
    const type = withoutNullish(mod, mod.facts.parameterType(declared, other));
    const callable = mod.facts.callSignaturesOf(type);
    if (callable.length) {
      // A function called with each key or value (`forOwn(todo, iteratee)`, `findKey(todo, predicate)`).
      iterated ||= !!call.arguments[other] && callable.some((each) =>
        each.parameters.some((_, at) => keyed(withoutNullish(mod, mod.facts.parameterType(each, at)))));
      continue;
    }
    // A value handed beside it may name what is read, typed by `T` or not (`get(todo, 'author.name')`).
    if (call.arguments[other]) return false;
    // (Through a type parameter's constraint too: `prop<K extends keyof U, U>(key: K, obj: U)`.)
    if (filled.some((parameter) => typeMentions(mod, type, parameter, 0))) return false;
  }
  // (A function made of it, `fn.bind(todo)`: what it reads is in the function's body. Asked last: what the declaration
  // says is the same for every call of it.)
  const makesFunction = () => mod.facts.callSignaturesOf(withoutNullish(mod, mod.checker.getReturnTypeOfSignature(signature))).length > 0;
  if (iterated) return !makesFunction();
  const result = mod.checker.getReturnTypeOfSignature(declared);
  if (mod.facts.callSignaturesOf(withoutNullish(mod, result)).length) return false;
  if (!filled.some((parameter) => typeMentions(mod, result, parameter, 0))) return false;
  // Built from `T` itself, not its keys (`T`, `T[]`, `T | undefined`): the data, followed where it is read.
  if (unionMembers(mod, [withoutNullish(mod, result)]).some((member) => filled.includes(member.id) ||
    listItemTypes(mod, member).some((item) => filled.includes(item.id)))) return false;
  if (makesFunction()) return false;
  // The rows themselves, or a copy of them (`groupBy`'s record, `merge(todo, extra)`): followed where they are read. Data
  // the argument holds in its fields is not a copy of it (`values(todo)` lists its author with its text).
  const own = mod.facts.carried(withoutNullish(mod, mod.checker.getTypeAtLocation(argument)));
  const got = withoutNullish(mod, mod.checker.getReturnTypeOfSignature(signature));
  return ![...heldTypenames(mod, got), ...mod.facts.carried(got)].some((name) => own.includes(name));
}

/**
 * A library's copy of schema data whose type the library computes from the data's (`merge(todo, { done: true })`,
 * ramda's `mergeRight`, remeda's `set(todo, 'done', true)`, typed `Merge<T, S>`, `O.Assign<L, [R]>`, a mapped type):
 * the declared result is built from a type parameter that an argument of one schema type fills, and the result the
 * call gets is an object whose properties are fields of that type, at least one, or properties of what the call is
 * handed beside it. Its fields are the argument's, read where they are read (`libraryResult`), and listing or
 * serializing it reads every one (`wholePart`). `'unrelated'` where the result is built from the data but the
 * checker reduces it to `any` or to an index signature, so nothing ties what is read of it to the data's fields
 * (TACTIQL1352 at the call, see `checkWholeReads`). Undefined for any other call. The data itself or a list of it
 * (`clone`, `sortBy`), `Pick<T, K>` and `Omit<T, K>` are `heldTypenames`'.
 */
export function libraryCopy(mod: ModuleAnalysis, call: Ast.CallExpression): readonly string[] | 'unrelated' | undefined {
  if (mod.copies.has(keyOf(call))) return mod.copies.get(keyOf(call));
  const found = libraryCopyUncached(mod, call);
  mod.copies.set(keyOf(call), found);
  return found;
}

/**
 * The paths `JSON.stringify(data, ['id', 'author', 'email'])` keeps of data of `typenames`: each key its list names, at
 * every depth (`id`, `author.id`, `author.email`), so a fix that writes them out gives the same text. Not into a list of
 * objects, nor a field that takes arguments. Undefined where `reading` is no such call with `data` first.
 */
function replacerPaths(mod: ModuleAnalysis, reading: Ast.CallExpression, data: Ast.Node, typenames: readonly string[]): string[] | undefined {
  const k = mod.kind;
  const [first, second] = reading.arguments;
  if (!first || !second || shortText(mod, reading.expression) !== 'JSON.stringify' ||
    data.getStart(mod.sourceFile) < first.getStart(mod.sourceFile) || data.end > first.end) return undefined;
  const list = skipOuter(mod, second);
  if (list.kind !== k.ArrayLiteralExpression) return undefined;
  const keys = (list as Ast.ArrayLiteralExpression).elements.map((element) => literalKey(mod, element));
  if (keys.some((key) => key === undefined)) return undefined;
  const out: string[] = [];
  const walk = (types: readonly string[], prefix: string, depth: number): void => {
    for (const key of keys as string[]) {
      const field = types.map((typename) => mod.schema.field(typename, key)).find((each) => !!each);
      if (!field || field.args.length) continue;
      const named = getNamedType(field.type);
      if (!isCompositeType(named)) out.push(`${prefix}${key}`);
      else if (depth < 4 && !isListType(getNullableType(field.type))) walk([named.name], `${prefix}${key}.`, depth + 1);
    }
  };
  walk(typenames, '', 0);
  return out;
}

/**
 * TACTIQL1352 for a library call whose result is built from schema data's type but typed so nothing ties it to the
 * data's fields (see `libraryCopy`): what is read of the result is not followed. Not where an error is already said
 * of the call.
 */
function unrelatedCopy(mod: ModuleAnalysis, call: Ast.CallExpression): void {
  const argument = call.arguments.find((each) => each.kind !== mod.kind.SpreadElement && mod.facts.direct(withoutNullish(mod, typeAt(mod, each))).length);
  if (!argument) return;
  // (Nor where one is said of the call: `get(todo, key)` with a key known only when it runs, TACTIQL1013.)
  const start = call.getStart(mod.sourceFile);
  if (mod.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start < call.end && diagnostic.end > start)) return;
  const typenames = mod.facts.direct(withoutNullish(mod, typeAt(mod, argument)));
  const text = shortText(mod, argument);
  const operand = isPlainOperand(mod, skipOuter(mod, argument)) ? text : `(${text})`;
  // (The paths read of the copy where the code names them, `get(omitBy(todo, f), 'author.name')`: see `namedPaths`.)
  const named = namedPaths(mod, call, argument, typenames);
  const fields = named.length ? named : [UNSEEN_FIELD];
  const fix = `{ ${plainFields(mod, typenames, operand, fields).join(', ')} }`;
  const callee = calleeText(mod, call);
  reportAt(mod, 'error', codes.libraryAny, argument,
    `"${text}" is ${typenames.join(' | ')} data handed to "${callee}", whose result is built from it but typed ` +
      `${mod.checker.typeToString(withoutNullish(mod, mod.checker.getReturnTypeOfSignature(signatureOf(mod, call))))}, which ties no field ` +
      'of it to the data: the compiler cannot see which fields are read of the result, and a field read would be missing at run time. ' +
      `Hand it the fields that are read of the copy as a plain object: ${fix}.${unseenNote(mod, fix, 'the code reads')}`,
    { recipe: 'copy-the-fields' });
}

function libraryCopyUncached(mod: ModuleAnalysis, call: Ast.CallExpression): readonly string[] | 'unrelated' | undefined {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  // (Asked of the arguments first: most calls are handed no schema object.)
  // (A function written in place is no schema object.)
  const data = call.arguments.map((argument) => argument.kind === k.SpreadElement || isFunctionLiteral(mod, skipOuter(mod, argument)) ? []
    : mod.facts.direct(withoutNullish(mod, typeAt(mod, argument))));
  if (!data.some((typenames) => typenames.length) || !isExternalCall(mod, call)) return undefined;
  const signature = signatureOf(mod, call);
  if (mod.checker.isUnknownSignature(signature)) return undefined;
  const declaration = signature.declaration;
  if (!declaration || !isExternalPath(declaration.path)) return undefined;
  const resolved = declaration.resolve();
  if (!resolved) return undefined;
  const declared = mod.facts.declaredSignature(resolved);
  const parameters = declared.typeParameters ?? [];
  if (!parameters.length) return undefined;
  const result = mod.checker.getReturnTypeOfSignature(declared);
  if (mod.facts.callSignaturesOf(withoutNullish(mod, result)).length) return undefined;
  const got = withoutNullish(mod, mod.checker.getReturnTypeOfSignature(signature));
  if (mod.facts.isList(got) || mod.facts.callSignaturesOf(got).length || mod.facts.direct(got).length) return undefined;
  for (let index = 0; index < call.arguments.length && index < declared.parameters.length; index++) {
    const typenames = data[index]!;
    if (!typenames.length) continue;
    const filled = parameters.filter((parameter) => typeMentions(mod, mod.facts.parameterType(declared, index), parameter, 0));
    if (!filled.some((parameter) => typeMentions(mod, result, parameter, 0))) continue;
    if (got.flags & TypeFlags.Any) return 'unrelated';
    if (!(got.flags & (TypeFlags.Object | TypeFlags.Intersection))) continue;
    const properties = mod.checker.getPropertiesOfType(got);
    if (!properties.length) return mod.checker.getIndexInfosOfType(got).length ? 'unrelated' : undefined;
    if (properties.length > 64) continue;
    // (And what the call that made a curried one was handed: `merge({ seen: true })(todo)`.)
    const maker = skipOuter(mod, call.expression);
    const beside = maker.kind === k.CallExpression ? (maker as Ast.CallExpression).arguments : [];
    const others = [...call.arguments.filter((other, at) => at !== index), ...beside]
      .filter((other) => other.kind !== k.SpreadElement).map((other) => typeAt(mod, other));
    const field = (name: string) => typenames.every((typename) => !!mod.schema.field(typename, name));
    const names = properties.map((property) => property.name).filter((name) => name !== '__typename');
    if (!names.some(field)) continue;
    if (names.every((name) => field(name) || others.some((other) => !!mod.checker.getPropertyOfType(withoutNullish(mod, other), name)))) return typenames;
  }
  return undefined;
}

