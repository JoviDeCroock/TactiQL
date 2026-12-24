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
 * app module) is checked whole, at the place it renders it.
 */
import { Kind, parse, type DocumentNode, type FragmentDefinitionNode, type SelectionSetNode } from 'graphql';
import type { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import { codes, type Diagnostic } from '../diagnostics/diagnostics.ts';
import type { FragmentIR, OperationIR, RootIR, SelectionSet, SpreadNode } from '../ir.ts';

/** What the check needs of the compiler. */
export interface TestReadsHost {
  /** A test module that only tests import (see `Compiler.testOnly`). */
  testOnly(file: string): boolean;
  analyze(file: string): ModuleAnalysis | undefined;
  siteKeys(root: RootIR, spread: SpreadNode): { renames: ReadonlyMap<string, string> } | undefined;
  passesOn(spread: SpreadNode, child: FragmentIR, root: RootIR): boolean;
}

type Keys = { renames: ReadonlyMap<string, string> } | undefined;

/** Where a test's fragment is spread in the operation: the response path to it, and the keys of its site. */
interface Found {
  fragment: FragmentIR;
  path: string[];
  keys: Keys;
}

/** Whether the document has a field at these response keys (through fragments and inline fragments). */
function hasPath(document: DocumentNode, path: readonly string[]): boolean {
  const fragments = new Map<string, FragmentDefinitionNode>();
  let root: SelectionSetNode | undefined;
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
    else if (definition.kind === Kind.OPERATION_DEFINITION) root ??= definition.selectionSet;
  }
  let sets = root ? [root] : [];
  for (const key of path) {
    const next: SelectionSetNode[] = [];
    let found = false;
    const visit = (set: SelectionSetNode, seen: ReadonlySet<string>) => {
      for (const selection of set.selections) {
        if (selection.kind === Kind.FIELD) {
          if ((selection.alias ?? selection.name).value !== key) continue;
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
    if (!found) return false;
    sets = next;
  }
  return true;
}

/** Response keys from a set down to a nested one; undefined when it is not inside. */
function pathTo(from: SelectionSet, to: SelectionSet): string[] | undefined {
  if (from === to) return [];
  for (const [key, field] of from.fields) {
    if (!field.set) continue;
    const rest = pathTo(field.set, to);
    if (rest) return [key, ...rest];
  }
  for (const inline of from.inline.values()) {
    const rest = pathTo(inline, to);
    if (rest) return rest;
  }
  return undefined;
}

/** Every field a set selects, with its path under the set: its fragments' fields too. */
function fieldsOf(host: TestReadsHost, set: SelectionSet, path: string[], out: { path: string[]; type: string; field: string }[], seen: Set<string>): void {
  for (const [key, field] of set.fields) {
    out.push({ path: [...path, key], type: set.type, field: field.name });
    if (field.set) fieldsOf(host, field.set, [...path, key], out, seen);
  }
  for (const inline of set.inline.values()) fieldsOf(host, inline, path, out, seen);
  for (const spread of set.spreads.values()) {
    if (seen.has(spread.name)) continue;
    const child = host.analyze(spread.file)?.fragments.get(spread.name);
    if (child) fieldsOf(host, child.set, path, out, new Set([...seen, spread.name]));
  }
}

/** The test modules' fragments an operation spreads (directly or through other fragments), with where. */
function testFragments(host: TestReadsHost, operation: OperationIR): { found: Found[]; rendered: { spread: SpreadNode; in: FragmentIR; child: FragmentIR; path: string[] }[] } {
  const found: Found[] = [];
  const rendered: { spread: SpreadNode; in: FragmentIR; child: FragmentIR; path: string[] }[] = [];
  const visit = (set: SelectionSet, path: string[], root: RootIR, via: readonly string[], keys: Keys, inTest: FragmentIR | undefined) => {
    for (const spread of set.spreads.values()) {
      if (via.includes(spread.name)) continue;
      const fragment = host.analyze(spread.file)?.fragments.get(spread.name);
      if (!fragment) continue;
      const own = keys && host.passesOn(spread, fragment, root) ? keys : host.siteKeys(root, spread);
      const test = host.testOnly(fragment.file);
      if (test) found.push({ fragment, path, keys: own });
      // An app component the test renders with the operation's data: what it reads, the test makes it read.
      else if (inTest) {
        rendered.push({ spread, in: inTest, child: fragment, path: path.map((key) => own?.renames.get(key) ?? key) });
        continue;
      }
      visit(fragment.set, path, fragment, [...via, spread.name], own, test ? fragment : inTest);
    }
    for (const [key, field] of set.fields) if (field.set) visit(field.set, [...path, keys?.renames.get(key) ?? key], root, via, keys, inTest);
    for (const inline of set.inline.values()) visit(inline, path, root, via, keys, inTest);
  };
  visit(operation.set, [], operation, [], undefined, undefined);
  return { found, rendered };
}

/** The diagnostic for a field a test reads (or makes an app component read) that the operation does not fetch. */
function problem(analysis: ModuleAnalysis, start: number, end: number, read: string, field: string, operation: OperationIR, rendered?: string): Diagnostic {
  const what = rendered ? `${rendered}, which this test renders with the data of ${operation.name}, reads ${field}` : `${read} reads ${field} from ${operation.name}`;
  return analysis.diagnostic(
    'error',
    codes.testReadsMore,
    start,
    end,
    `${what}, which the app does not fetch: a test cannot add to what the app fetches (its modules are the config's "tests"). ` +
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
  const rename = (keys: Keys, key: string) => keys?.renames.get(key) ?? key;
  for (const { fragment, path, keys } of found) {
    const analysis = host.analyze(fragment.file);
    if (!analysis) continue;
    for (const read of analysis.readsOf(fragment)) {
      for (const land of read.lands) {
        if (land.root !== fragment || land.structural) continue;
        const inner = pathTo(fragment.set, land.set);
        if (!inner) continue;
        const full = [...path, ...inner.map((key) => rename(keys, key)), rename(keys, land.key)];
        if (hasPath(parsed, full)) continue;
        report(fragment.file, problem(analysis, read.start, read.end, analysis.sourceText.slice(read.start, read.end), `${land.set.type}.${land.field}`, operation));
      }
    }
  }
  for (const { spread, in: test, child, path } of rendered) {
    const analysis = host.analyze(test.file);
    if (!analysis) continue;
    const fields: { path: string[]; type: string; field: string }[] = [];
    fieldsOf(host, child.set, [], fields, new Set([child.name]));
    const missing = fields.find((field) => !hasPath(parsed, [...path, ...field.path]));
    if (!missing) continue;
    const owner = host.analyze(child.file)?.ownerOf(child).function ?? child.name;
    report(test.file, problem(analysis, spread.start, spread.end, owner, `${missing.type}.${missing.field}`, operation, owner));
  }
  return out;
}
