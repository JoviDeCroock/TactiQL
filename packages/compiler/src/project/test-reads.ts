/**
 * A test reads what the app fetches and nothing more. A test module (the config's `tests`)
 * that reads the data of an operation an app module starts (a definition's result, a hook's,
 * a context the app provides) makes fragments like any reader, but the app's operation links
 * them as selecting nothing (see `Compiler.appLinker`): the persisted document is the one the
 * app's modules make. Each read those fragments hold is checked here instead, against that
 * document: a field it does not have, with those arguments, is TACTIQL1320 at the read.
 *
 * The path of a read in the operation's response is the path to the test's fragment through
 * the operation's spreads (as `tactiql why` finds it), then the read's own path in the fragment.
 * A test fragment that renders an app component with the data (a spread of a fragment of an
 * app module) is checked whole, at the place it renders it: with the arguments the test passes,
 * as a component gets what the app fetched under its key, whatever the app passed there.
 */
import { BREAK, Kind, parse, print, visit, type DocumentNode, type FieldNode as DocumentField, type FragmentDefinitionNode, type SelectionSetNode } from 'graphql';
import type { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import { codes, type Diagnostic } from '../diagnostics/diagnostics.ts';
import type { Argument, ArgValue, FieldNode, FragmentIR, OperationIR, RootIR, SelectionSet, SpreadNode } from '../ir.ts';
import { collectVariables, substitute, substituteArguments, type Env } from '../link/link-functions.ts';
import { printArguments } from '../shared/print.ts';

/** What the check needs of the compiler. */
export interface TestReadsHost {
  /** A test module that only tests import (see `Compiler.testOnly`). */
  testOnly(file: string): boolean;
  analyze(file: string): ModuleAnalysis | undefined;
  siteKeys(root: RootIR, spread: SpreadNode): { renames: ReadonlyMap<string, string> } | undefined;
  passesOn(spread: SpreadNode, child: FragmentIR, root: RootIR): boolean;
  /** What a spread passes for the child's arguments, in the terms of the root it is written in (see `Linker.termsOf`). */
  termsOf(spread: SpreadNode, child: FragmentIR, root: RootIR): Env;
  /** The value the schema gives an argument that is left out, printed. */
  defaultOf(type: string, field: string, argument: string): string | undefined;
}

type Keys = { renames: ReadonlyMap<string, string> } | undefined;

/** A field on the way to a read: its response key, and for a field the test reads, the field with what the test passes. */
interface Step {
  key: string;
  read?: { type: string; field: string; args: readonly Argument[]; own: string };
}

/** Where a test's fragment is spread in the operation: the response path to it, the keys of its site, and its arguments. */
interface Found {
  fragment: FragmentIR;
  path: Step[];
  keys: Keys;
  env: Env | undefined;
}

/** What the document has at a path: the read's field, nothing, or that field with other arguments (as printed). */
type Has = 'field' | undefined | { fetched: string; read: string };

const constant = (args: readonly Argument[]): boolean => {
  const used = new Set<string>();
  for (const arg of args) collectVariables(arg.value, used);
  return !used.size;
};

const hasVariable = (node: DocumentField): boolean => {
  let found = false;
  for (const arg of node.arguments ?? []) visit(arg, { Variable: () => { found = true; return BREAK; } });
  return found;
};

/** Whether a field of the document has the arguments a read passes. Where a side has a variable, nobody knows: it may. */
function sameArguments(host: TestReadsHost, node: DocumentField, read: NonNullable<Step['read']>): boolean {
  const written = (each: DocumentField) => new Map((each.arguments ?? []).map((arg) => [arg.name.value, print(arg.value)]));
  const fetched = written(node);
  if (!constant(read.args) || hasVariable(node)) return true;
  const asked = parse(`{ field${printArguments(read.args)} }`, { noLocation: true }).definitions[0]!;
  const passed = written((asked as { selectionSet: SelectionSetNode }).selectionSet.selections[0] as DocumentField);
  const valueOf = (args: ReadonlyMap<string, string>, name: string) => args.get(name) ?? host.defaultOf(read.type, read.field, name);
  return [...new Set([...fetched.keys(), ...passed.keys()])].every((name) => valueOf(fetched, name) === valueOf(passed, name));
}

/** What the document has at these response keys (through fragments and inline fragments). */
function at(host: TestReadsHost, document: DocumentNode, path: readonly Step[]): Has {
  const fragments = new Map<string, FragmentDefinitionNode>();
  let root: SelectionSetNode | undefined;
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
    else if (definition.kind === Kind.OPERATION_DEFINITION) root ??= definition.selectionSet;
  }
  let sets = root ? [root] : [];
  for (const { key, read } of path) {
    const next: SelectionSetNode[] = [];
    let found = false;
    let other: DocumentField | undefined;
    const visit = (set: SelectionSetNode, seen: ReadonlySet<string>) => {
      for (const selection of set.selections) {
        if (selection.kind === Kind.FIELD) {
          const name = (selection.alias ?? selection.name).value;
          // A key of the site's own the app has no site for: what the app fetches under the field's key is of its own sites.
          if (name !== key && (!read || name !== read.own)) continue;
          if (name !== key || (read && !sameArguments(host, selection, read))) {
            other ??= selection;
            continue;
          }
          found = true;
          if (selection.selectionSet) next.push(selection.selectionSet);
        } else if (selection.kind === Kind.INLINE_FRAGMENT) {
          visit(selection.selectionSet, seen);
        } else {
          const fragment = fragments.get(selection.name.value);
          if (fragment && !seen.has(fragment.name.value)) visit(fragment.selectionSet, new Set([...seen, fragment.name.value]));
        }
      }
    };
    for (const set of sets) visit(set, new Set());
    if (!found) {
      if (!other || !read) return undefined;
      const { alias: _, directives: __, selectionSet: ___, ...field } = other;
      return { fetched: print(field), read: `${read.field}${printArguments(read.args)}` };
    }
    sets = next;
  }
  return 'field';
}

/** The fields from a set down to a nested one; undefined when it is not inside. */
function pathTo(from: SelectionSet, to: SelectionSet): { type: string; field: FieldNode }[] | undefined {
  if (from === to) return [];
  for (const field of from.fields.values()) {
    if (!field.set) continue;
    const rest = pathTo(field.set, to);
    if (rest) return [{ type: from.type, field }, ...rest];
  }
  for (const inline of from.inline.values()) {
    const rest = pathTo(inline, to);
    if (rest) return rest;
  }
  return undefined;
}

const step = (type: string, field: FieldNode, keys: Keys, env: Env | undefined): Step => ({
  key: keys?.renames.get(field.key) ?? field.key,
  read: { type, field: field.name, args: substituteArguments(field.args, env), own: field.key },
});

/** The keys and arguments a spread gives the fragment it spreads, in the operation's terms. */
function site(host: TestReadsHost, spread: SpreadNode, child: FragmentIR, root: RootIR, keys: Keys, env: Env | undefined): { keys: Keys; env: Env } {
  const own = new Map<string, ArgValue | undefined>();
  for (const [name, value] of host.termsOf(spread, child, root)) own.set(name, value && substitute(value, env));
  return { keys: keys && host.passesOn(spread, child, root) ? keys : host.siteKeys(root, spread), env: own };
}

/** Every field a fragment selects, with its path under it: the fields of the fragments it spreads too. */
function fieldsOf(host: TestReadsHost, root: FragmentIR, path: Step[], keys: Keys, env: Env | undefined, out: { path: Step[]; type: string; field: string }[], above: readonly string[]): void {
  const visit = (set: SelectionSet, path: Step[]) => {
    for (const field of set.fields.values()) {
      const inner = [...path, step(set.type, field, keys, env)];
      out.push({ path: inner, type: set.type, field: field.name });
      if (field.set) visit(field.set, inner);
    }
    for (const inline of set.inline.values()) visit(inline, path);
    for (const spread of set.spreads.values()) {
      if (above.includes(spread.name)) continue;
      const child = host.analyze(spread.file)?.fragments.get(spread.name);
      if (!child) continue;
      const own = site(host, spread, child, root, keys, env);
      fieldsOf(host, child, path, own.keys, own.env, out, [...above, spread.name]);
    }
  };
  visit(root.set, path);
}

interface Rendered extends Found {
  spread: SpreadNode;
  in: FragmentIR;
}

/** The test modules' fragments an operation spreads (directly or through other fragments), with where. */
function testFragments(host: TestReadsHost, operation: OperationIR): { found: Found[]; rendered: Rendered[] } {
  const found: Found[] = [];
  const rendered: Rendered[] = [];
  const visit = (set: SelectionSet, path: Step[], root: RootIR, via: readonly string[], keys: Keys, env: Env | undefined, inTest: FragmentIR | undefined) => {
    for (const spread of set.spreads.values()) {
      if (via.includes(spread.name)) continue;
      const fragment = host.analyze(spread.file)?.fragments.get(spread.name);
      if (!fragment) continue;
      const own = site(host, spread, fragment, root, keys, env);
      const test = host.testOnly(fragment.file);
      if (test) found.push({ fragment, path, ...own });
      // An app component the test renders with the operation's data: what it reads, the test makes it read.
      else if (inTest) {
        rendered.push({ spread, in: inTest, fragment, path, ...own });
        continue;
      }
      visit(fragment.set, path, fragment, [...via, spread.name], own.keys, own.env, test ? fragment : inTest);
    }
    // The fields of the app's own fragments are the document's: only their keys are followed.
    for (const field of set.fields.values()) {
      if (!field.set) continue;
      const next = step(set.type, field, keys, env);
      visit(field.set, [...path, inTest ? next : { key: next.key }], root, via, keys, env, inTest);
    }
    for (const inline of set.inline.values()) visit(inline, path, root, via, keys, env, inTest);
  };
  visit(operation.set, [], operation, [], undefined, undefined, undefined);
  return { found, rendered };
}

/** The diagnostic for a field a test reads (or makes an app component read) that the operation does not fetch. */
function problem(analysis: ModuleAnalysis, start: number, end: number, read: string, field: string, operation: OperationIR, has: Has, rendered?: string): Diagnostic {
  const type = field.slice(0, field.indexOf('.') + 1);
  if (typeof has === 'object') field = `${type}${has.read}`;
  const what = rendered ? `${rendered}, which this test renders with the data of ${operation.name}, reads ${field}` : `${read} reads ${field} from ${operation.name}`;
  return analysis.diagnostic(
    'error',
    codes.testReadsMore,
    start,
    end,
    `${what}, ${typeof has === 'object' ? `where it gets what the app fetches for its own components, ${type}${has.fetched}` : 'which the app does not fetch'}: a test cannot add to what the app fetches (its modules are the config's "tests"). ` +
      `Read it in the app where ${operation.name}'s data is shown, or start a query in the test, whose document is the test's own.`,
    { recipe: 'query-in-test' },
  );
}

/**
 * TACTIQL1320 for each read in a test module of an app operation's data that the operation's
 * document (as the app's modules make it) does not have.
 */
export function testReadProblems(host: TestReadsHost, operation: OperationIR, document: string): Diagnostic[] {
  const { found, rendered } = testFragments(host, operation);
  if (!found.length) return [];
  let parsed: DocumentNode;
  try {
    parsed = parse(document, { noLocation: true });
  } catch {
    return [];
  }
  const out: Diagnostic[] = [];
  const seen = new Set<string>();
  const report = (file: string, diagnostic: Diagnostic) => {
    const key = `${file}:${diagnostic.start}:${diagnostic.end}:${diagnostic.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(diagnostic);
    }
  };
  for (const { fragment, path, keys, env } of found) {
    const analysis = host.analyze(fragment.file);
    if (!analysis) continue;
    for (const read of analysis.readsOf(fragment)) {
      for (const land of read.lands) {
        if (land.root !== fragment || land.structural) continue;
        const inner = pathTo(fragment.set, land.set);
        if (!inner) continue;
        const field = land.set.fields.get(land.key);
        const last = field ? step(land.set.type, field, keys, env) : { key: keys?.renames.get(land.key) ?? land.key };
        const has = at(host, parsed, [...path, ...inner.map((each) => step(each.type, each.field, keys, env)), last]);
        if (has === 'field') continue;
        report(fragment.file, problem(analysis, read.start, read.end, analysis.sourceText.slice(read.start, read.end), `${land.set.type}.${land.field}`, operation, has));
      }
    }
  }
  for (const { spread, in: test, fragment: child, path, keys, env } of rendered) {
    const analysis = host.analyze(test.file);
    if (!analysis) continue;
    const fields: { path: Step[]; type: string; field: string }[] = [];
    fieldsOf(host, child, path, keys, env, fields, [child.name]);
    for (const field of fields) {
      const has = at(host, parsed, field.path);
      if (has === 'field') continue;
      const owner = host.analyze(child.file)?.ownerOf(child).function ?? child.name;
      report(test.file, problem(analysis, spread.start, spread.end, owner, `${field.type}.${field.field}`, operation, has, owner));
      break;
    }
  }
  return out;
}
