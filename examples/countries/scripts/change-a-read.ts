// Shows what one read costs: compiles this app, adds `{country.<field>}` to CountryRow, compiles it again,
// then deletes the read and compiles once more. Every query shown is what the compiler wrote for that code.
// The edit is an overlay, as an editor's unsaved buffer is: no file changes.
// Run it from the repository root, after `pnpm build`: `pnpm demo`, or `pnpm demo phone` for another field.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { diff, styleText } from 'node:util';
import { Compiler, formatDiagnostic, loadConfig, useColor } from '@tactiql/compiler';
import { buildSchema, getNamedType, isLeafType, isObjectType } from 'graphql';

const root = join(import.meta.dirname, '..');
const row = join(root, 'src', 'CountryRow.tsx');
const anchor = '{country.name}';

const field = process.argv[2] ?? 'capital';
// A misspelt property is TypeScript's error to give, not the compiler's, and this script does not run `tsc`.
const country = buildSchema(readFileSync(join(root, 'schema.graphql'), 'utf8')).getType('Country');
const fields = isObjectType(country) ? Object.values(country.getFields()).filter(({ type }) => isLeafType(getNamedType(type))).map(({ name }) => name) : [];
if (!fields.includes(field)) fail(`Country has no field "${field}" that a row can show as text. Pick one of: ${fields.join(', ')}`);

const code = readFileSync(row, 'utf8');
if (!code.includes(anchor)) fail(`src/CountryRow.tsx has no ${anchor} to put the new read after. Undo your edit and run this again.`);
const edited = code.replace(anchor, `${anchor} {country.${field}}`);

const compiler = await Compiler.create(await loadConfig(root), undefined, { writes: false });
try {
  const before = compile();
  compiler.update({ overlay: { [row]: edited } });
  const added = compile();
  compiler.update({ restored: [row] });
  const removed = compile();

  show(`Add {country.${field}} to the row`, code, edited, before, added);
  show('Delete it again', edited, code, added, removed);
} finally {
  compiler.close();
}

/** The document of each operation in the app, by name. Stops on an error, which says how to fix it. */
function compile(): Map<string, string> {
  const { diagnostics, operations } = compiler.check();
  const errors = diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
  if (errors.length) fail(errors.map((error) => formatDiagnostic(error, { cwd: root, color: useColor() })).join('\n'));
  return new Map(operations.map((operation) => [operation.name, operation.document.trimEnd()]));
}

function show(title: string, from: string, to: string, before: Map<string, string>, after: Map<string, string>): void {
  console.log(`# ${title}: src/CountryRow.tsx`);
  print(changed(from, to).filter((line) => !line.startsWith(' ')));
  let same = 0;
  for (const [name, document] of after) {
    // Only the query or fragment that changed, out of all that the document holds.
    const parts = changed(before.get(name) ?? '', document).join('\n').split(/\n *\n/).filter((part) => /^[+-]/m.test(part));
    if (parts.length) {
      console.log(`\n# ${name}`);
      print(parts.join('\n\n').split('\n'));
    } else same++;
  }
  console.log(`\n# ${same} of ${after.size} queries stay the same\n`);
}

/** Every line of `to`, and those only `from` has, marked as in a diff. */
function changed(from: string, to: string): string[] {
  // `diff` marks what its first argument alone has with 1, and what its second alone has with -1.
  return diff(from.split('\n'), to.split('\n')).map(([kind, line]) => `${kind === 0 ? ' ' : kind === 1 ? '-' : '+'}${line}`);
}

/** Prints lines of a diff, in color on a terminal. */
function print(lines: string[]): void {
  for (const line of lines) console.log(line.startsWith('+') ? styleText('green', line) : line.startsWith('-') ? styleText('red', line) : line);
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
