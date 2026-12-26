/**
 * Selecting a field in the targets a read reaches (`selectField`), and the rewrite of a field call
 * into a read of its response key.
 */
import { dirname, relative, sep } from 'node:path';
import type { GraphQLField } from 'graphql';
import type { Edit } from './analysis-results.ts';
import type { Target } from './analysis-types.ts';
import { dedupeTargets, isOptionalArgument, readableWithout, responsePath, shortHash, variablePaths } from './analyze-functions.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import { START_QUERY } from '../schema/codegen.ts';
import { codes, type Diagnostic } from '../diagnostics/diagnostics.ts';
import { ambientBindingKey, createSelectionSet, mergeCondition, type Argument, type ArgValue, type RootIR, type SelectionSet } from '../ir.ts';
import { keyOf } from '../shared/node-keys.ts';
import { printArguments } from '../shared/print.ts';
import { isRequiredInput } from '../schema/schema-defaults.ts';
import type { ModuleAnalysis } from './module/module-analysis.ts';
import { callOf, literalKey, reportAt, skipOuter, textOf } from './syntax-helpers.ts';
import { checkRootGuard, conditionOf } from './hoisting/root-guards.ts';
import { recordRead, shortText } from './provenance.ts';
import { fieldArguments } from './contexts/argument-values.ts';
import { writtenTargets } from './resolution/object-members.ts';
import { typeAt } from './checker-access.ts';
import { isPure } from './operations/executor-calls.ts';

// ---------------------------------------------------------------------------
// Selections
// ---------------------------------------------------------------------------

export function selectField(mod: ModuleAnalysis, 
  targets: readonly Target[],
  typenames: readonly string[],
  fieldName: string,
  access: Ast.Node,
  known?: { readonly args: readonly Argument[]; readonly key: string },
  structural?: Sync.Symbol,
): readonly Target[] {
  const out: Target[] = [];
  // `known` arguments come from another function's selection (see `Returned`).
  const call = known ? undefined : callOf(mod, access);
  // Read through a nested feed's page (page one with the parent, later pages in its pages
  // operation): compiled code reads one response key, the pages operation's, in every root.
  const feed = targets.find((target) => target.root.kind === 'operation' && mod.operationMeta.get(target.root)?.pages?.nested)?.root;
  let feedKey: string | undefined;
  if (feed) targets = [...targets].sort((a, b) => Number(b.root === feed) - Number(a.root === feed));
  for (const target of targets) {
    // Written over by the copy that is read (`{ ...run, status: run.runStatus }`): what it is written as is read below.
    if (target.over?.has(fieldName)) continue;
    const cond = target.late ? null : conditionOf(mod, access, target.root);
    if (!target.late && target.set === target.root.set && target.root.kind === 'operation') checkRootGuard(mod, access, target.root, fieldName);
    if (fieldName === '__typename') {
      const existing = target.set.fields.get(fieldName);
      if (existing) existing.cond = mergeCondition(existing.cond, cond);
      else target.set.fields.set(fieldName, { key: fieldName, name: fieldName, args: [], set: undefined, cond });
      recordRead(mod, access, { root: target.root, set: target.set, key: fieldName, field: fieldName }, structural);
      continue;
    }

    // Select on the narrowest types the checker allows at this point: the whole
    // abstract type when nothing was ruled out, inline fragments otherwise.
    const possible = mod.schema.possibleTypes(target.set.type);
    const narrowed = typenames.filter((name) => possible.includes(name));
    if (!narrowed.length) continue;
    const sets: SelectionSet[] = [];
    if (narrowed.length === possible.length && mod.schema.field(target.set.type, fieldName)) {
      sets.push(target.set);
    } else {
      for (const name of narrowed) {
        if (!mod.schema.field(name, fieldName)) continue;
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
      const definition = mod.schema.field(set.type, fieldName)!;
      let args: readonly Argument[] = known?.args ?? [];
      if (definition.args.length && !known && !call && !readableWithout(definition)) {
        const optional = definition.args.every(isOptionalArgument);
        const required = definition.args.filter((arg) => !isOptionalArgument(arg)).map((arg) => `${arg.name}: <${String(arg.type)}>`);
        const byKey = keyNamesMore(mod, access, set.type);
        if (byKey) {
          // Read by a key that names other fields too (`user[field]`, `field: 'name' | 'avatar'`): no call after the read
          // passes the arguments, since what it reads is not always this field.
          reportAt(mod, 'error', codes.argsNotCalled, access,
            `"${fieldName}" takes arguments, and "${textOf(mod, byKey.key)}" may name it, but a read by key passes none. Read "${fieldName}" by name, ` +
              `${textOf(mod, byKey.receiver)}.${fieldName}(${optional ? '' : `{ ${required.join(', ')} }`}), ` +
              (byKey.others.length
                ? `and read by the key only the other fields, typed as their names (for example ${keyTypeExample(mod, set.type, byKey.others)}).`
                : 'and read no field by that key.'),
            { recipe: 'read-by-name' });
          mod.rejectedFields.add(keyOf(access));
          continue;
        }
        if (access.kind === mod.kind.BindingElement) {
          // (Its name in the braces: a call written there is no code.)
          const holder = holderOf(mod, access);
          reportAt(mod, 'error', codes.argsNotCalled, access,
            `"${fieldName}" takes arguments, so it has to be called on its object: write ${holder.text}.${fieldName}(${optional ? '' : `{ ${required.join(', ')} }`}) ` +
              `where it is read${holder.how}, instead of taking it out in braces.`,
            { recipe: 'call-on-data' });
          mod.rejectedFields.add(keyOf(access));
          continue;
        }
        reportAt(mod, 'error', codes.argsNotCalled, access,
          optional
            ? `"${fieldName}" takes arguments, so it has to be called: ${fieldName}({ ... }). Its arguments are optional, but it can be null, ` +
              `so reading it without a call would lose that: ${fieldName}() reads it with none.`
            : `"${fieldName}" takes arguments, so it has to be called with the ones it requires: ${textOf(mod, access)}({ ${required.join(', ')} }).`,
          { ...callFix(mod, definition, access), recipe: optional ? 'call-with-none' : 'pass-arguments' });
        mod.rejectedFields.add(keyOf(access));
        continue;
      }
      if (definition.args.length && !known && call) {
        const printed = fieldArguments(mod, definition, call, target.root);
        if (printed === undefined) {
          mod.rejectedFields.add(keyOf(access));
          continue;
        }
        args = printed;
      }
      let key = known?.key ?? (args.length ? `${fieldName}_${shortHash(printArguments(args) + ambientIn(mod, args, target.root))}` : fieldName);
      let note: string | undefined;
      if (feed && target.root === feed) feedKey ??= key;
      else if (feed && feedKey !== undefined && feedKey !== key) {
        // The page parameter at its default here, a variable there: the parent's page one.
        if (definition.args.length) note = `first page of ${feed.name}`;
        key = feedKey;
      }
      if (definition.args.length && call) {
        rewriteFieldCall(mod, access, call, key);
        recordCheck(mod, access, call, key, args, target.root, set);
      }

      let field = set.fields.get(key);
      if (field && (field.name !== fieldName || printArguments(field.args) !== printArguments(args))) {
        // The key is a short hash of the arguments, so that every module computes the
        // same one on its own; two argument lists can still hash alike.
        reportAt(mod, 'error', codes.responseKeyCollision, access,
          `${fieldName}${printArguments(args)} and ${field.name}${printArguments(field.args)} get the same response key "${key}" ` +
          `in this selection, so one would overwrite the other. Read one of them from its own query (a component with its own ${START_QUERY}()).`);
        continue;
      }
      if (field) field.cond = mergeCondition(field.cond, cond);
      else set.fields.set(key, (field = { key, name: fieldName, args, set: undefined, cond }));
      if (note) field.note ??= note;
      if (note && feed && feed.kind === 'operation') field.firstPageOf ??= feed;
      recordRead(mod, access, { root: target.root, set, key, field: fieldName }, structural);

      const childType = mod.schema.compositeFieldType(definition);
      if (childType) {
        field.set ??= createSelectionSet(childType);
        out.push(target.late ? { set: field.set, root: target.root, late: true } : { set: field.set, root: target.root });
      }
    }
  }
  if (targets.some((target) => target.written)) out.push(...writtenTargets(mod, targets, fieldName, access));
  return dedupeTargets(out);
}

/**
 * What the values a fragment's arguments take from its module are (`SMALL.size`), for the response key: a fragment calls
 * its variable by the argument, so two components given one object would read `avatar({ size: SMALL.size })` and
 * `avatar({ size: LARGE.size })` under one key. By the declarations read, their files as the generated module sees them:
 * one key wherever the project is checked out, and in lower case, as a checker names files on a disk that ignores case.
 */
function ambientIn(mod: ModuleAnalysis, args: readonly Argument[], root: RootIR): string {
  if (root.kind !== 'fragment' || !root.ambient) return '';
  const names = new Set(args.flatMap((arg) => variablesIn(arg.value)));
  const from = dirname(mod.host.generatedFile).toLowerCase();
  const fileOf = (file: string) => relative(from, file.toLowerCase()).split(sep).join('/');
  return root.ambient.filter((value) => names.has(value.name)).map((value) => `|${JSON.stringify([value.name, value.template,
    value.bindings.map((binding) => (binding.file === undefined ? ambientBindingKey(binding) : `${fileOf(binding.file)}#${binding.local}`))])}`).join('');
}

/**
 * For a read by a key that is not written as one name (`user[field]`, `todo.author[key as keyof User]`): the key, what
 * it is read of, and the other fields of `typename` its type names that take no arguments. Undefined for any other read.
 */
function keyNamesMore(mod: ModuleAnalysis, access: Ast.Node, typename: string): { key: Ast.Node; receiver: Ast.Node; others: string[] } | undefined {
  if (access.kind !== mod.kind.ElementAccessExpression) return undefined;
  const { argumentExpression: key, expression: receiver } = access as Ast.ElementAccessExpression;
  if (literalKey(mod, key) !== undefined) return undefined;
  const { TypeFlags } = mod.host.backend.sync;
  const type = typeAt(mod, key);
  const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  const others = members.flatMap((member) => member.flags & TypeFlags.StringLiteral ? [(member as Sync.StringLiteralType).value] : [])
    .filter((name) => name !== '__typename' && !!mod.schema.field(typename, name) && !mod.schema.field(typename, name)!.args.length);
  return { key, receiver, others: [...new Set(others)].sort() };
}

/**
 * Up to three of the names a key reads, as an example of the type to give it: scalars that are not deprecated where there
 * are any (a key typed 'author' | 'details' would be reported again, TACTIQL1343).
 */
function keyTypeExample(mod: ModuleAnalysis, typename: string, names: readonly string[]): string {
  const examples = mod.schema.keyExamples([typename], names);
  return (examples.length ? examples : names).slice(0, 3).map((name) => `'${name}'`).join(' | ');
}

/** What to call a field on that a pattern takes out (`const { note } = todo`), and what to write first where that has no name. */
export function holderOf(mod: ModuleAnalysis, binding: Ast.Node): { text: string; how: string } {
  const k = mod.kind;
  const of = binding.parent?.parent;
  const given = of?.kind === k.VariableDeclaration ? (of as Ast.VariableDeclaration).initializer : undefined;
  if (!given) return { text: '<data>', how: ' (with the object it is a field of kept under a name)' };
  const text = textOf(mod, skipOuter(mod, given));
  if (/^[\w$]+(?:\.[\w$]+)*$/.test(text)) return { text, how: '' };
  const name = text === `${START_QUERY}()` ? 'query' : 'data';
  return { text: name, how: ` (after const ${name} = ${shortText(mod, given)})` };
}

/** Calling a field whose arguments are all optional is a certain fix: `todo.comments()`. */
function callFix(mod: ModuleAnalysis, field: GraphQLField<unknown, unknown>, access: Ast.Node): Pick<Diagnostic, 'fix'> | undefined {
  if (field.args.some(isRequiredInput)) return undefined;
  return {
    fix: {
      description: `Call ${field.name}() without arguments`,
      edits: [{ file: mod.file, start: access.end, end: access.end, text: '()' }],
    },
  };
}

/** Remembers a read whose arguments hoist values, for the development check (see `rewrites`). */
function recordCheck(mod: ModuleAnalysis, access: Ast.Node, call: Ast.CallExpression, key: string, args: readonly Argument[], root: RootIR, set: SelectionSet): void {
  // Literal arguments are checked too: nothing to compare, but a fixture of `mock()` the
  // read is made on is handed the arguments (see `verifyArguments` of the runtime).
  const paths = variablePaths(args);
  const id = keyOf(access);
  let known = mod.checkedReads.get(id);
  // Equal keys mean equal printed arguments, so the same variables at the same paths.
  if (!known) mod.checkedReads.set(id, (known = { access, call, key, roots: new Map(), rootFiles: new Set(), paths, rootPaths: new Map() }));
  else if (known.key !== key) return;
  known.rootFiles.add(root.file);
  if (!known.rootPaths.has(root.name)) known.rootPaths.set(root.name, paths);
  let places = known.roots.get(root.name);
  if (!places) known.roots.set(root.name, (places = new Set()));
  if (root.kind !== 'fragment') return;
  const place = responsePath(root.set, set);
  // A set that is not found has no place to tell spreads apart by: the runtime skips the check there.
  places.add(place === undefined ? '?' : place.join('.'));
}

/** Compiled code reads the response key instead of calling the field. */
function rewriteFieldCall(mod: ModuleAnalysis, access: Ast.Node, call: Ast.CallExpression, key: string): void {
  const id = keyOf(access);
  // Two separate edits, the member name and the argument list, so everything
  // between them survives: `?.`, and parentheses around the callee.
  let edit: Edit;
  if (access.kind === mod.kind.PropertyAccessExpression) {
    const name = (access as Ast.PropertyAccessExpression).name;
    edit = { start: name.getStart(mod.sourceFile), end: name.end, text: key };
  } else if (access.kind === mod.kind.ElementAccessExpression) {
    // The `[` token ends where the key's leading trivia starts, comments included, so
    // its position comes from the tree rather than from searching the text.
    const argument = (access as Ast.ElementAccessExpression).argumentExpression;
    const bracket = argument.pos - 1;
    const close = access.end - 1;
    if (mod.sourceFile.text[bracket] !== '[' || mod.sourceFile.text[close] !== ']') return;
    if (isPure(mod, argument)) {
      edit = { start: bracket, end: access.end, text: `[${JSON.stringify(key)}]` };
    } else {
      // The key has effects (`q[(n++, 'todo')]`): it still runs, then the response key is read.
      edit = { start: bracket, end: bracket + 1, text: '[(' };
      const after: Edit = { start: close, end: access.end, text: `, ${JSON.stringify(key)})]` };
      const known = mod.aliasEdits.get(`${id}:close`);
      if (known && known.text !== after.text) {
        reportAt(mod, 'error', codes.untraceable, access,
          'This call feeds more than one query with different arguments. Read it from a single query.', { recipe: 'pass-as-parameter' });
        return;
      }
      mod.aliasEdits.set(`${id}:close`, after);
    }
  } else {
    return;
  }
  const existing = mod.aliasEdits.get(id);
  if (existing && existing.text !== edit.text) {
    reportAt(mod, 'error', codes.untraceable, access,
      'This call feeds more than one query with different arguments. Read it from a single query.', { recipe: 'pass-as-parameter' });
    return;
  }
  mod.aliasEdits.set(id, edit);
  mod.aliasEdits.set(`${id}:call`, { start: call.expression.end, end: call.end, text: '' });
}

/** The names of the variables in an argument's value. */
const variablesIn = (value: ArgValue): string[] =>
  value.kind === 'variable' ? [value.name] : value.kind === 'list' ? value.items.flatMap(variablesIn) : value.kind === 'object' ? value.fields.flatMap((field) => variablesIn(field.value)) : [];
