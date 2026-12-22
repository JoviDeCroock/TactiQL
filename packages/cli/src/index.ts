import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  applyFixes,
  readSourceText,
  mutationAsks,
  laterMount,
  laterMountLine,
  retryLine,
  patchAsks,
  patchLines,
  patchReaches,
  keptLines,
  refetchLines,
  eventLines,
  afterMutationLines,
  compactPlaces,
  Compiler,
  formatDiagnostic,
  formatExplanation,
  fixturesOf,
  screenFixtureOf,
  loadConfig,
  manifestText,
  printFragment,
  findTopic,
  TOPIC_NAMES,
  TOPICS,
  recipeOf,
  registry,
  topicOf,
  rootFieldsOf,
  scalarsHint,
  SchemaModel,
  skipCondition,
  unconfiguredScalars,
  useColor,
  callsOnLine,
  untypedReadsOnLine,
  why,
  whyLine,
  boundLine,
  didYouMean,
  fieldReads,
  schemaCoordinate,
  schemaUsage,
  type SchemaUsage,
  UnknownType,
  UnknownCoordinate,
  type FieldRead,
  guardedFields,
  ambientText,
  type WhyCall,
  type WhyUntyped,
  writeManifestFile,
  writeSchemaModule,
  generatedFiles,
  staleGeneratedFiles,
  dependsOnGraphcache,
  companionPath,
  BECAUSE_KINDS,
  fieldModules,
  formatConditions,
  operationFields,
  queryOpportunities,
  readIndex,
  type FieldRow,
  graphcacheVersionDiagnostic,
  inProjectOrder,
  noteProjectScope,
  operationsIncluding,
  operationsNamed,
  modulesNamingOperations,
  doingOf,
  during,
  questionScope,
  resetQuestionScope,
  type Diagnostic,
  type LinkedOperation,
  type UnsentOperation,
  type ScreenFixture,
  type ResolvedConfig,
  type WhyResult,
  namesakesIn,
  renamedNote,
  snapshotFile,
  snapshotState,
  nearestCodes,
  nearestNames,
  nearestTypeNames,
  swapDistance,
  writeSnapshot,
  CHANGE_KINDS,
  type WhyGuarded,
} from '@tactiql/compiler';
import { atCommand, fieldReadJson, fieldReadLine } from './at.ts';
import { diffCommand } from './diff.ts';
import { UsageError } from './errors.ts';
import { agentGuide, fullGuide, staleGuide, topicAlone, topicList, VERSION as CLI_VERSION } from './guide.ts';
import { initProject } from './init.ts';
import { runnable, runner, runtimeInstall } from './runner.ts';
import { impactCommand } from './impact.ts';
import { snapshotCheck } from './snapshot-check.ts';
import { transform } from './transform.ts';
import { checkWatch } from './watch.ts';

/** Version of the `--json` envelope. Bumped on incompatible changes. */
export const JSON_VERSION = 1;

interface Command {
  usage: string;
  summary: string;
  details?: string;
  example: string;
  /** Its own options block, for a command that takes none of the common options (`lsp`). */
  options?: string;
}

const COMMANDS: Record<string, Command> = {
  init: {
    usage: 'tactiql init [--schema <file-or-url> [--header "Name: value"]...] [--dry-run] [--agents]',
    summary: 'Set TactiQL up in a project, an existing urql app included: config, schema module, Vite plugin',
    details:
      'Finds the schema (schema.graphql or another *.graphql file, here or in src/, graphql/, schema/); --schema <file>\n' +
      'takes an SDL file or a saved introspection result (.json); --schema <url> introspects an endpoint into\n' +
      'schema.graphql, sending each --header (write "Authorization: Bearer $TOKEN": the shell reads it from your\n' +
      'environment; tactiql writes it nowhere). Writes tactiql.config.ts (pointing at the tsconfig\n' +
      'that includes the generated module: a tsconfig.json that only references tsconfig.app.json is followed), the\n' +
      'generated module and src/QueryRoot.tsx; adds tactiql() to the Vite config when the edit is unambiguous and prints\n' +
      'the two lines otherwise; finds the app\'s urql Provider and client and adds no second one. Prints every decision\n' +
      'and the first component to write, on the schema\'s first query field. Writes nothing the project already has:\n' +
      'running it again changes nothing. --dry-run prints the same and writes nothing. With --agents, also writes the\n' +
      'guide for coding agents into AGENTS.md, between markers, replacing the section when it is already there.',
    example: 'tactiql init --schema https://api.example.com/graphql --header "Authorization: Bearer $API_TOKEN"',
  },
  codegen: {
    usage: 'tactiql codegen [--check] [--snapshot]',
    summary: 'Generate the TypeScript schema module from the GraphQL schema, and the operations snapshot',
    details:
      'Writes the schema module (output), and next to it graphql.cache.ts (Graphcache\'s possibleTypes and keys) when the\n' +
      'package depends on @urql/exchange-graphcache or the config says graphcache: true. --check writes nothing and\n' +
      'exits 1 when a generated file is not what codegen would write (for CI). Warns (TACTIQL1250) when the installed\n' +
      'Graphcache is older than 8.1, which ignores possibleTypes.\n' +
      'The operations snapshot (tactiql.operations.graphql, the config\'s snapshot): every request the app sends, field by\n' +
      'field, with where each field is read and how many times it is fetched, for pull requests to show what a change\n' +
      'costs. Written when the config names it or the file is there; --snapshot writes it the first time. It compiles the\n' +
      'project, and is not written while the project has errors. After a merge conflict in it, run codegen: it never\n' +
      'reads the old one.',
    example: 'tactiql codegen --check',
  },
  diff: {
    usage: 'tactiql diff [files...] [--base <ref>] [--json | --markdown] [--fail-on <kinds>]',
    summary: 'Say what a change costs on the network: the operations against the base branch\'s snapshot',
    details:
      'Compiles the working tree\'s operations and compares them with the snapshot committed at the base, read with git\n' +
      'show (no checkout, no install): by default where this branch left origin/HEAD (its merge base), which the first\n' +
      'line names; --base <ref> names another branch or commit (its merge base with HEAD). Most expensive first: a new\n' +
      'request, a field fetched per item of a list (with the page size, and why every item when one item was picked out\n' +
      'of the list), a field fetched always that was under @include, a query a mutation now has asked again, a field,\n' +
      'arguments changed, a field a read elsewhere puts in a mutation\'s response (mutationResults: \'shared\'), then a\n' +
      'field put under @include, a query a mutation now patches, a field the schema now deprecates, removed fields and\n' +
      'operations; a changed persisted id once per operation. A field or request that comes says the deprecated fields\n' +
      'in it. --markdown: a summary line per operation with the details folded, for a pull request comment. --json:\n' +
      '{ base: { ref, commit, mergeBase }, operations: [{ name, kind, at, status, id?: { before, after }, changes: [{\n' +
      'kind, field?, path?, perItemOf?, provenance?, everyItem?, because?, before?, after?, query?, deprecated? }] }],\n' +
      `counts }. Exit code 0, or 1 with --fail-on <kinds> (comma-separated: ${CHANGE_KINDS.join(', ')}) when a change of\n` +
      'one of them is there. A base without a snapshot: says how to get one, exit code 0.\n' +
      'Files given: what an edit of them costs. Only the operations they start, those their fragments are part of, one\n' +
      'removed from them, and the mutations whose changes name those queries or their reads; the first line names the\n' +
      'files, --json adds files, --fail-on counts only these. The same whole check: every change, nothing left out.',
    example: 'tactiql diff --base origin/main --markdown',
  },
  check: {
    usage: 'tactiql check [files...] [--fix | --watch [--poll [ms]]]',
    summary: 'Analyze the project, or only the given modules and what their queries spread',
    details:
      'Exit code 0: no errors. 1: there are errors. 2: usage or config problem.\n' +
      '--watch checks the project again on every change (its files, the tsconfig, the schema, the config) and prints\n' +
      'what changed and a summary line; --json: one line per check, the envelope plus changed (the files) and\n' +
      'configError if a config edit failed (ok is false, operations use the previous config). Ctrl-C exits with 1 on errors.\n' +
      'An unreadable initial config or schema gives an error and no operations. Checking resumes when you fix the file.\n' +
      'It follows the file system\'s events and also looks at every file\'s time once a second, for an event that comes late\n' +
      'or never. --poll [ms]: no file system events, only looking, every ms (1000 by default): for a network volume.\n' +
      '--fix applies the edits of every diagnostic that has a fix (a fix whose edits overlap another\'s waits for the\n' +
      'next round, up to 10), prints each fix and the files it changed (--json: fixed), then checks again: the exit\n' +
      'code is that check\'s. A fix of the config file (TACTIQL1147) regenerates the schema module. A suggested fix\n' +
      '(TACTIQL1019\'s nearest field, a guess) is not applied: each is printed with what it would write (--json: suggested).\n' +
      'Checking a module that only has fragments reports its own problems; problems of a fragment inside a query\n' +
      '(arguments, conflicts) are reported for the module that starts the query. The operations of other modules\n' +
      'that its reads are part of (the query of a hook it reads from) are checked too and listed (--json: feeds).',
    example: 'tactiql check src/TodoList.tsx --json',
  },
  print: {
    usage: 'tactiql print [files-or-names...] [--json --fields] [--opportunities] | tactiql print [files...] --fixture <Component> [--type <Name>]',
    summary: 'Print the GraphQL documents: what each component fetches',
    details:
      'Arguments that are files select the operations and fragments of those modules; other arguments select\n' +
      'operations whose name contains them. A fragment prints as the operations that include it send it (what\n' +
      'callers and callbacks read merged in, one copy per set of argument values); a merged fragment says where\n' +
      'its fields landed. Each operation lists the object types its response can contain (typenames): a mutation\n' +
      'returning one of them refetches it. With --json: name, kind, id, document, variables (GraphQL type and the\n' +
      'source expression each is computed from), rootFields (the response key of each root field), typenames and the\n' +
      'fragments each operation includes, with their modules; each fragment as written (document, with its\n' +
      'arguments in the syntax of the fragment arguments RFC) and as sent (sent).\n' +
      'A field no read selected is commented with why it is there (key, the call, for the cache, ...). --json --fields\n' +
      'adds fields to each operation: a row per field, { path, on, field, when?, because: [{ kind, ... }] } (kinds:\n' +
      `${BECAUSE_KINDS.join(', ')}); path by response keys, as \`why --brief\` rows have it. With --fields the exit\n` +
      'code is about the operations asked for: 0 when they compiled, whatever other modules have (errors: their\n' +
      'count), 1 when a module given or one they are built from has an error; nothing to print is 0.\n' +
      '--opportunities compares the selected queries. It shows matching root fields and lists needed by only some readers of a shared definition.\n' +
      'Check runtime values, cache policy and error boundaries before combining requests.\n' +
      '--fixture <Component>: the smallest object each parameter of the component that receives schema data reads\n' +
      '(with the fragments it spreads), as a mock() call of @tactiql/runtime/testing to paste into a test; for a live\n' +
      'query the component reads itself, a mockLive(current, mock<T>(...)) call. A value of\n' +
      'an interface or union is printed as one of its object types (the first one the component narrows to), with\n' +
      'that type\'s fields; a comment names the others, and --type <Name> prints that one instead. A list prop is\n' +
      'printed as a list ([mock<Todo>(...)]); a custom scalar as a value of its configured type, listed in\n' +
      '{ scalars } so mock() hands it out as it is. --json adds parameter ({ index, property }), list (how many\n' +
      'lists) and needs (fields given `undefined as never`: a type the compiler cannot make a value of).\n' +
      'A function that starts a query (there or in the components it renders, the hooks it calls) prints the\n' +
      'mockClient({ query, subscription }) call of the generated graphql.testing.ts that answers every query below\n' +
      'it: what the documents select, each field once (a plain value answers every alias and argument), lists of\n' +
      'one, the same placeholders, as a const: const fixture = { ... } satisfies ClientFixture (satisfies keeps\n' +
      'literal types a const alone widens); render <Provider value={mockClient(fixture)}><Screen /></Provider>. Files\n' +
      'given narrow where the function is looked for. --json adds screen ({ code, const, operations, import }).',
    example: 'tactiql print src/TodoList.tsx --json',
  },
  why: {
    usage: 'tactiql why <file>:<line>[:<column>] [--brief]',
    summary: 'Explain where the reads at a position or on a line end up, or why they cannot be traced',
    details:
      'Prints the field a read selects, the fragment or operation it lands in, the response path, and every\n' +
      'operation that includes it through which fragments, and when that operation fetches it: the @include\n' +
      'variables on the way, what each is computed as, and where its guards are written. Lines and columns start at 1; a column anywhere in\n' +
      '"todo.author.avatar({ size: 48 })" past "author" means avatar. Without a column, explains every read on the line.\n' +
      'Each answer has a kind: read (selected), untraced (an error: which hop was lost), structural (a value typed\n' +
      'like { name: string }: selected where callers pass schema data in, listed with their positions), or none\n' +
      '(no read there: the nearest read on the line is named). A line without reads lists its calls (array methods,\n' +
      'functions) and what each does with schema data. --brief: one row per read and operation that includes it:\n' +
      'line, column, text, kind, operation, path, when (its conditions), and lost (the expression the compiler could not follow).\n' +
      'why Type.field: every read of the field in the project, with the operations that fetch it because of it.',
    example: 'tactiql why src/TodoItem.tsx:5 --brief --json',
  },
  at: {
    usage: 'tactiql at <file>[:<line>[:<column>]] [--reads | --resolve]',
    summary: 'What the editor shows at a position: the read\'s operations, the schema\'s definition, the reads of the field',
    details:
      'Takes a position as tools print it: file:line:column, file(line,column) (tsc), file:line:column-line:column (its\n' +
      'start), file:line; the file relative to here or to the project root. Lines and columns start at 1, as diagnostics\n' +
      'and grep -n count them. At a read: its field and the fragment or operation it lands in, each operation that fetches\n' +
      'it with when and how many objects (up to 50 todos · at most 250), where the schema defines the field (file:line:column,\n' +
      'description, deprecation), and how many reads of the field the project has; --reads lists them as "why Type.field"\n' +
      'does. A read the compiler does not follow says its error. Without a column: every read on the line. On a field of\n' +
      'the generated module: the schema and the reads. Nothing read there: says so and names the nearest reads, exit 1.\n' +
      'A file alone: each request it starts and each fragment it makes, with its fields and lists; --resolve adds the\n' +
      'operations each fragment is part of and what the queries do after each mutation (a whole check).\n' +
      '--json: { file, line, column?, reads: [{ line, column, text, fields, landsIn?, deprecated?, operations?, error?,\n' +
      'schema, fieldReads }], nearest? }; a file alone: { file, lenses: [{ name, kind, line, column, title, ... }] }.\n' +
      'Exit code 0; 1 when nothing is read there or the read is not followed; 2 for a usage problem. "tactiql why" at the\n' +
      'same position traces the read through every fragment to each operation.',
    example: 'tactiql at src/TodoItem.tsx:27:56 --reads',
  },
  usage: {
    usage: 'tactiql usage [Type...] [--unused | --deprecated]',
    summary: 'What the app fetches of the schema, for the API\'s owner: each field, the unused ones, the deprecated ones in use',
    details:
      'Every field of the schema the app\'s operations fetch (not those of tests), by type: the reads in the code that\n' +
      'make it fetched (and the modules they are in), the operations that fetch it, a key field fetched with no read.\n' +
      '--unused: the fields of the types the app fetches that no operation fetches. --deprecated: the deprecated\n' +
      'fields it fetches, with every read of each. Types given narrow it to them. Only this app is seen, not other\n' +
      'clients of the API. Where schema data goes that the compiler cannot follow (a library typed any, TACTIQL1352;\n' +
      'JSON.stringify of it whole, TACTIQL1351; a read it lost), any field of those types may be read: those places\n' +
      'are listed under "Not known", and --unused exits 1 while there are any (its list is then incomplete).\n' +
      '--json gives fetched, unused, deprecated, notKnown and incomplete. One check of the project. Before a change:\n' +
      'tactiql impact <next schema> says what it does to the app, read by read.',
    example: 'tactiql usage Todo --unused',
  },
  impact: {
    usage: 'tactiql impact <next-schema...> [--project <config>]... [--fail-on breaking|meaning|deprecated] | tactiql impact <next-schema...> --manifest <file>... --schema <current>',
    summary: 'What a proposed schema change does to the app, read by read: what breaks, what gets something else, what is safe',
    details:
      'The next schema is read as the config reads its schema: SDL files, or an introspection result (.json). Each change\n' +
      'from the current schema is said with what depends on it: the reads (as "tactiql why Type.field" prints them),\n' +
      'the requests that fail against the next schema and not the current one (GraphQL\'s own validation, said in its\n' +
      'words), the code that names a field without a request (a mutation\'s patch, an insert value), the key fields the\n' +
      'cache finds objects by, and the directives the config\'s operationDirectives sends. Breaking: a request fails,\n' +
      'or code reads or writes a field that is gone. May break: only places the compiler cannot follow the data\n' +
      '(TACTIQL1001, 1351, 1352) may read it: never said to be safe. Changes what it gets: a field that may now be null,\n' +
      'another type, a default, an enum value; where TypeScript reports the code that does not handle it once the\n' +
      'schema module is generated, it says so. Deprecated and read. Safe: removed fields no request fetches, additions.\n' +
      '--project <config>, repeated: one report for several apps on one schema (each line says its project).\n' +
      '--manifest <file>, repeated, with --schema <current>: the documents of released builds instead of the source, in\n' +
      'a repository with no config and no TypeScript; beside --project, the requests deployed builds still send that\n' +
      'the source no longer does. --json: { against, projects, counts, changes: [{ kind, coordinate, change, severity,\n' +
      'typescript?, reads, requests, mentions, sends, notKnown }], safe, current, incomplete }. Exit code 0; 1 when a\n' +
      'change is at the --fail-on level or worse (default breaking: breaking and may break); 2 for a schema it cannot\n' +
      'read or a usage problem. One check of each project.',
    example: 'tactiql impact ../api/next.graphql',
  },
  transform: {
    usage: 'tactiql transform [files...] (--out-dir <dir> | --stdout) [--verify]',
    summary: 'Write the compiled modules, for build systems without a plugin (a plain tsc pipeline)',
    details:
      'Compiles the given modules, or the whole project (its modules, its own declaration files and the generated\n' +
      'schema module; not the declarations of a linked package), into --out-dir at the same paths relative to the root\n' +
      '(a shared package\'s modules outside it: by their path from the directory above both), with a source map next\n' +
      'to each compiled module; then compile that directory with anything. Compiled TypeScript reads response keys\n' +
      'its types do not name, so it starts with // @ts-nocheck: type-check the sources (npx --no -- tsc --noEmit),\n' +
      'not the output.\n' +
      '--stdout prints one compiled module. Nothing is written when there are errors (exit code 1).\n' +
      "Documents are stripped as persisted.stripDocuments says; 'production' when NODE_ENV is production.\n" +
      '--verify compiles the development check of hoisted arguments in. The manifest: "tactiql persist".\n' +
      "A module's output depends on other files: a query's document holds what the modules that read its data read\n" +
      'and the fragments of the components it renders, and the compiler follows the types those modules import (a\n' +
      'constant used as a key, an interface, a Pick<> alias), the schema and the tsconfig. A pipeline that keeps\n' +
      'outputs between runs keys each module on its own text and its --json "dependencies", and when a file changes\n' +
      'transforms again: that file, the modules whose dependencies list it, and the modules in its "dependents" as the\n' +
      'run after the change reports them (a module that starts running a definition is not among its dependencies yet).',
    example: 'tactiql transform --out-dir build/compiled && npx --no -- tsc -p build/compiled',
  },
  persist: {
    usage: 'tactiql persist [file]',
    summary: 'Write the persisted operations manifest ({ id: document })',
    example: 'tactiql persist dist/persisted-operations.json',
  },
  agents: {
    usage: 'tactiql agents [topic] [--topics | --all]',
    summary: 'Print the guide for coding agents, to pipe into AGENTS.md or CLAUDE.md, or one of its topics',
    details:
      'Without arguments: the guide, with the list of topics at its top. A topic (or one of its other names, such as\n' +
      'sign-in for auth or load-more for pagination) prints that topic; --topics lists them, one line each; --all\n' +
      'prints the guide and every topic. An unknown name prints the list (exit code 1). "tactiql init --agents" writes\n' +
      'the guide into AGENTS.md instead, replacing the tactiql section when there is one; "tactiql check" notes when that\n' +
      'section is another version\'s.',
    example: 'tactiql agents sign-in',
  },
  lsp: {
    usage: 'tactiql lsp --stdio',
    summary: 'Run the language server: diagnostics of unsaved edits in the editor, and the fixes as code actions',
    details:
      'Speaks the language server protocol on stdin and stdout, for an editor that starts it for TypeScript files. Each\n' +
      'project (the nearest tactiql config above an open file) gets a checker of its own, started when its first file\n' +
      'opens and stopped 30 seconds after its last one closes. After each change it reports what the edited module\n' +
      'reads; when you stop typing, what the queries of every open file fetch; on save, the whole project. It writes\n' +
      'nothing: the schema module, when the one on disk is out of date, is generated in memory. --stdio is the only\n' +
      'transport.',
    example: 'tactiql lsp --stdio',
    options: `Options:
  --stdio           Speak the protocol on stdin and stdout (required: the only transport)
  -h, --help        Show help`,
  },
  explain: {
    usage: 'tactiql explain [code]',
    summary: 'Explain a diagnostic code and how to fix it; lists all codes without one',
    example: 'tactiql explain TACTIQL1001',
  },
};

/** What `tactiql lsp` takes besides `--help`: it reads no config and prints no JSON of its own. */
const LSP_OPTIONS = ['--stdio'];

/** The options every command but `lsp` is parsed with (`parseArgs`). */
const PARSED = {
  config: { type: 'string' },
  cwd: { type: 'string' },
  json: { type: 'boolean' },
  agents: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  schema: { type: 'string' },
  header: { type: 'string', multiple: true },
  brief: { type: 'boolean' },
  reads: { type: 'boolean' },
  resolve: { type: 'boolean' },
  unused: { type: 'boolean' },
  deprecated: { type: 'boolean' },
  fields: { type: 'boolean' },
  opportunities: { type: 'boolean' },
  'out-dir': { type: 'string' },
  stdout: { type: 'boolean' },
  verify: { type: 'boolean' },
  watch: { type: 'boolean' },
  poll: { type: 'string' },
  fixture: { type: 'string' },
  type: { type: 'string' },
  check: { type: 'boolean' },
  fix: { type: 'boolean' },
  topics: { type: 'boolean' },
  all: { type: 'boolean' },
  snapshot: { type: 'boolean' },
  base: { type: 'string' },
  markdown: { type: 'boolean' },
  'fail-on': { type: 'string' },
  manifest: { type: 'string', multiple: true },
  project: { type: 'string', multiple: true },
  version: { type: 'boolean', short: 'v' },
  help: { type: 'boolean', short: 'h' },
} as const;

/** The options a command takes, as its help would name them: what its parser accepts. */
export function optionsTaken(command: string): string[] {
  if (command === 'lsp') return [...LSP_OPTIONS, '--help', '-h'];
  return [...Object.keys(PARSED).filter((name) => name !== 'version').map((name) => `--${name}`), '-h'];
}

const OPTIONS = `Options:
  --json            Print one JSON object on stdout ({ "version": ${JSON_VERSION}, "ok": ..., "diagnostics": [...] }),
                    also when the command cannot run (a usage or config problem, exit code 2)
  --config <file>   Config file (default: tactiql.config.{ts,mts,mjs,js,json} in the directory). Relative paths
                    in it (schema, output, tsconfig, manifest) resolve against the config file's directory
  --cwd <dir>       Directory to run in
  -h, --help        Show help`;

const RUNNERS = `Run tactiql in the package that has the config and depends on @tactiql/cli: npx --no -- tactiql, pnpm exec tactiql, yarn tactiql
or bunx --no-install tactiql. Never plain npx tactiql: where @tactiql/cli is not installed, it downloads and runs an unrelated
package of that name.`;

function help(command?: string): string {
  const entry = command ? COMMANDS[command] : undefined;
  if (entry) {
    return `${entry.usage}\n\n${entry.summary}.\n${entry.details ? `\n${entry.details}\n` : ''}\nExample:\n  ${entry.example}\n\n${entry.options ?? OPTIONS}\n\n${RUNNERS}\n`;
  }
  const name = (usage: string) => usage.slice('tactiql '.length);
  const width = Math.max(...Object.values(COMMANDS).map((value) => name(value.usage).length));
  const lines = Object.values(COMMANDS).map((value) => `  ${name(value.usage).padEnd(width)}  ${value.summary}`);
  return `tactiql <command> [options]\n\nCommands:\n${lines.join('\n')}\n\n${OPTIONS}\n  -v, --version     Print the installed CLI version\n\n${RUNNERS}\n\nRun "tactiql <command> --help" for an example.\n`;
}


/** After the queries a mutation's result asks again, what the code can do about them. */
export function askFewer(rows: readonly { readonly outcome: string }[]): string[] {
  return rows.some((row) => row.outcome === 'asked')
    ? ["# to ask fewer: carry in the result what they read, put what the call adds into its list with insert ({ into }), or give the call refetch: false (asks none) or refetch: ['Type'] (only the queries that can hold those types): tactiql agents mutations"]
    : [];
}

/**
 * The operation name a mistyped part of one most likely meant: the one with a stretch of its name
 * fewest edits away (`IssueLst` → `IssueListQuery`, one edit from `IssueList`; a swap of two neighbouring
 * letters is one edit, `swapDistance`), case aside; none further than a third of what was typed.
 */
export function nearestName(typed: string, names: readonly string[]): string | undefined {
  const want = typed.toLowerCase();
  let best: { name: string; edits: number } | undefined;
  for (const name of names) {
    const lower = name.toLowerCase();
    for (let length = Math.max(1, want.length - 2); length <= want.length + 2; length++) {
      for (let start = 0; start + length <= lower.length; start++) {
        const edits = swapDistance(want, lower.slice(start, start + length));
        if (!best || edits < best.edits) best = { name, edits };
      }
    }
  }
  return best && best.edits <= Math.max(1, Math.floor(want.length / 3)) ? best.name : undefined;
}

/** Above this many types, an interface or union every one of whose types an operation holds is named, not listed. */
const LISTED = 12;

/**
 * An operation's typenames as `print` says them: an interface or union all of whose types it can
 * hold, when they are many (`node(id:)` holds every Node), as `any Node (290 types)`, the largest
 * first; the others by name. `--json` lists every one.
 */
export function typenamesText(schema: SchemaModel, typenames: readonly string[], operation: string): string {
  if (typenames.length <= LISTED) return typenames.join(', ');
  const left = new Set(typenames);
  const held = new Set(typenames);
  const groups = Object.values(schema.schema.getTypeMap())
    .filter((type) => !type.name.startsWith('__') && schema.isAbstract(type.name))
    .map((type) => ({ name: type.name, types: schema.possibleTypes(type.name) }))
    .filter(({ types }) => types.length > LISTED && types.every((type) => held.has(type)))
    .sort((a, b) => b.types.length - a.types.length || (a.name < b.name ? -1 : 1));
  const named: string[] = [];
  for (const group of groups) {
    if (!group.types.some((type) => left.has(type))) continue;
    named.push(`any ${group.name} (${group.types.length} types)`);
    for (const type of group.types) left.delete(type);
  }
  if (!named.length) return typenames.join(', ');
  return `${[...named, ...left].join(', ')}; every one: tactiql print ${operation} --json`;
}

/** Diagnostics by file, then line, then column, as an editor lists them. */
function byPlace(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  return [...diagnostics].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.column - b.column));
}

interface Position {
  line: number;
  column: number;
  offset: number;
}

interface JsonDiagnostic {
  code: string;
  severity: string;
  title: string | undefined;
  message: string;
  help: string | undefined;
  /** The registry's recipe for this cause: `id` tells causes of one code apart. */
  recipe: { id: string; title: string; before: string; after: string } | undefined;
  /** The topic of the agents' guide about its cause: \`tactiql agents <topic>\`. */
  topic?: string;
  file: string;
  range: { start: Position; end: Position };
  related: { file: string; range: { start: Position; end: Position }; message: string }[];
  /** `suggested`: a guess (TACTIQL1019's nearest field) a person or an agent chooses; `check --fix` leaves it. */
  fix: { description: string; suggested?: true; edits: { file: string; range: { start: Position; end: Position }; text: string }[] } | undefined;
}

/**
 * Turns offsets into 1-based lines and columns, reading each file once: its text without a byte order mark, which
 * the compiler's offsets are in (see `sourceText`).
 */
class Positions {
  private texts = new Map<string, string>();

  at(file: string, offset: number): Position {
    let text = this.texts.get(file);
    if (text === undefined) {
      try {
        text = readSourceText(file);
      } catch {
        text = '';
      }
      this.texts.set(file, text);
    }
    const before = text.slice(0, offset);
    const line = before.split('\n').length;
    return { line, column: offset - (before.lastIndexOf('\n') + 1) + 1, offset };
  }

  range(file: string, start: number, end: number): { start: Position; end: Position } {
    return { start: this.at(file, start), end: this.at(file, end) };
  }

  /** A file was written: its offsets are read again. */
  forget(file: string): void {
    this.texts.delete(file);
  }
}

class Context {
  readonly cwd: string;
  /** The command being run, for messages that say how to run it elsewhere. */
  command = '';
  readonly json: boolean;
  readonly color = useColor();
  readonly positions = new Positions();
  readonly started = performance.now();
  config!: ResolvedConfig;

  constructor(cwd: string, json: boolean) {
    this.cwd = cwd;
    this.json = json;
  }

  /** Paths in output are relative to the project root. */
  display(file: string): string {
    const root = this.config?.root ?? this.cwd;
    return relative(root, file) || file;
  }

  /** Logs go to stderr, so stdout stays machine-readable. */
  log(message: string): void {
    console.error(message);
  }

  /** One JSON document on stdout; nothing goes to stderr unless the command failed to run. */
  emit(payload: Record<string, unknown>): void {
    const durationMs = Math.round(performance.now() - this.started);
    console.log(JSON.stringify({ version: JSON_VERSION, ...payload, durationMs }, null, 2));
  }

  diagnostic(diagnostic: Diagnostic): JsonDiagnostic {
    const { positions } = this;
    return {
      code: diagnostic.code,
      severity: diagnostic.severity,
      title: diagnostic.title,
      message: diagnostic.message,
      help: diagnostic.help,
      // The site's own example where it has one, as its help shows it.
      recipe: recipeOf(diagnostic) && (({ id, title, before, after }) => ({ id, title, before: diagnostic.example?.before ?? before, after: diagnostic.example?.after ?? after }))(recipeOf(diagnostic)!),
      ...(topicOf(diagnostic) ? { topic: topicOf(diagnostic) } : {}),
      file: this.display(diagnostic.file),
      range: positions.range(diagnostic.file, diagnostic.start, diagnostic.end),
      related: (diagnostic.related ?? []).map((related) => ({
        file: this.display(related.file),
        range: positions.range(related.file, related.start, related.end),
        message: related.message,
      })),
      fix: diagnostic.fix && {
        description: diagnostic.fix.description,
        ...(diagnostic.fix.suggested ? { suggested: true as const } : {}),
        edits: diagnostic.fix.edits.map((edit) => ({
          file: this.display(edit.file),
          range: positions.range(edit.file, edit.start, edit.end),
          text: edit.text,
        })),
      },
    };
  }

  /** Diagnostics as `--json` gives them, in the order of their places: by file, line and column. */
  diagnostics(diagnostics: readonly Diagnostic[]): JsonDiagnostic[] {
    return byPlace(diagnostics).map((diagnostic) => this.diagnostic(diagnostic));
  }

  /** Human output of diagnostics on stderr, by file, line and column; returns whether there were no errors. */
  report(diagnostics: readonly Diagnostic[]): boolean {
    const errors = diagnostics.filter((diagnostic) => diagnostic.severity === 'error').length;
    if (this.json) return errors === 0;
    for (const diagnostic of byPlace(diagnostics)) {
      this.log(formatDiagnostic(diagnostic, { cwd: this.config.root, color: this.color }) + '\n');
    }
    const notes = diagnostics.filter((diagnostic) => diagnostic.severity === 'note').length;
    const warnings = diagnostics.length - errors - notes;
    if (errors || warnings || notes) this.log(`${errors} error(s), ${warnings} warning(s)${notes ? `, ${notes} note(s)` : ''}`);
    return errors === 0;
  }

  variables(variables: LinkedOperation['variables']) {
    return variables.map((variable) => ({
      name: variable.name,
      type: variable.type,
      expression: variable.expr,
      ...(variable.default !== undefined ? { default: variable.default } : {}),
      // A value the operation computes for itself where the query starts, read in a fragment.
      ...(variable.ambient ? { ambient: { readIn: this.display(variable.ambient.file), contexts: variable.ambient.contexts } } : {}),
    }));
  }

  /** A feed read again by each parent's path: never sent itself, so no id or document; the pages operation of each route is. */
  unsent(operation: UnsentOperation, compiler: Compiler) {
    const { feed } = operation;
    return {
      name: operation.name,
      kind: operation.kind,
      file: this.display(operation.file),
      sent: false,
      variables: this.variables(operation.variables),
      firstPageWith: feed.parent,
      refetch: { type: feed.type, via: feed.via, ...(feed.path ? { path: feed.path } : {}) },
      routes: routesOf(compiler, operation),
    };
  }

  operation(operation: LinkedOperation, compiler: Compiler) {
    return {
      name: operation.name,
      kind: operation.kind,
      id: operation.id,
      file: this.display(operation.file),
      // Only tests start it: not in the persisted manifest.
      ...(operation.test ? { test: true } : {}),
      // Test modules' reads of its data, checked against the document instead of added to it.
      ...(operation.leftOut?.length ? { leftOut: operation.leftOut.map((fragment) => ({ name: fragment.name, file: this.display(fragment.file) })) } : {}),
      document: operation.document,
      ...(operation.optimized ? { sentDocument: operation.sent } : {}),
      ...(operation.persistedDocument !== operation.sent ? { persistedDocument: operation.persistedDocument } : {}),
      variables: this.variables(operation.variables),
      // The config's operation directives: each argument a variable whose value is the client's `directives`.
      ...(operation.directiveVariables?.length ? {
        directiveVariables: operation.directiveVariables.map((variable) => ({ ...variable, from: directiveSource(variable) })),
      } : {}),
      // Where the data of each root field is: aliased when it has arguments.
      rootFields: rootFieldsOf(operation.document).map((field) => ({ responseKey: field.key, field: field.field })),
      // The object types its response can contain: what mutations returning them refetch.
      typenames: operation.typenames,
      // A query whose every root field is conditional sends nothing when this holds.
      ...(operation.skip ? { notSentWhen: skipCondition(operation.skip, expressionsOf(operation)) } : {}),
      // A feed read from its end (`{ previous }`); a feed without it reads forward.
      ...(operation.direction ? { direction: operation.direction } : {}),
      // The pages operation of a list whose first page is selected in `parent` (a query or fragment).
      ...(operation.feed ? { firstPageWith: operation.feed.parent, refetch: { type: operation.feed.type, via: operation.feed.via, ...(operation.feed.path ? { path: operation.feed.path } : {}) } } : {}),
      fragments: operation.fragments.map((fragment) => ({
        name: fragment.name,
        file: this.display(fragment.file),
        ...ownerOf(compiler, fragment),
        ...(fragment.merged ? { merged: true, into: fragment.into ?? [] } : {}),
      })),
    };
  }
}

/**
 * The function a fragment holds the reads of, and for the fragment of a call that returns
 * another function's query data (a hook), that function: who contributes to an operation.
 */
function ownerOf(
  compiler: Compiler,
  fragment: { name: string; file: string },
): { function?: string; readsFrom?: string; definition?: true; context?: true; live?: string; signal?: true; calledBy?: { function: string; as: string } } {
  const analysis = compiler.analyze(fragment.file);
  const ir = analysis?.fragments.get(fragment.name);
  if (!analysis || !ir) return {};
  const owner = analysis.ownerOf(ir);
  return {
    ...(owner.function ? { function: owner.function } : {}),
    ...(owner.readsFrom ? { readsFrom: owner.readsFrom } : {}),
    ...(owner.definition ? { definition: owner.definition } : {}),
    ...(owner.context ? { context: owner.context } : {}),
    ...(owner.live ? { live: owner.live } : {}),
    ...(owner.signal ? { signal: owner.signal } : {}),
    ...(owner.calledBy ? { calledBy: owner.calledBy } : {}),
  };
}

/**
 * Runs the CLI. Every command what it prints names is written as this project runs it (`runnable`):
 * the form of the directory it runs in, the `--cwd` one once the arguments are read.
 */
export async function main(argv: string[]): Promise<void> {
  // The language server owns stdout: nothing else may write there, and nothing it writes is rewritten.
  if (argv[0] === 'lsp' && !argv.includes('--help') && !argv.includes('-h')) {
    process.exit(await lsp(argv.slice(1)));
  }
  let form = runner(process.cwd());
  const saved = { log: console.log, error: console.error, write: process.stdout.write };
  const rewrite = (values: unknown[]) => values.map((value) => (typeof value === 'string' ? runnable(value, form) : value));
  console.log = (...values: unknown[]) => saved.log(...rewrite(values));
  console.error = (...values: unknown[]) => saved.error(...rewrite(values));
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) =>
    (saved.write as (...args: unknown[]) => boolean).call(process.stdout, typeof chunk === 'string' ? runnable(chunk, form) : chunk, ...rest)) as typeof process.stdout.write;
  try {
    await mainIn(argv, (directory) => (form = runner(directory)));
  } finally {
    console.log = saved.log;
    console.error = saved.error;
    process.stdout.write = saved.write;
  }
}

/** `tactiql lsp --stdio`: serves until the client says exit; the exit code is 0 after a shutdown request. */
async function lsp(args: readonly string[]): Promise<number> {
  if (!args.includes('--stdio') || args.some((arg) => !LSP_OPTIONS.includes(arg))) {
    console.error(`tactiql lsp takes --stdio, the only transport (got ${args.length ? args.join(' ') : 'nothing'}).\n\n${help('lsp')}`);
    return 2;
  }
  // What the compiler or a library prints would break the protocol's framing: it goes to stderr.
  for (const name of ['log', 'info', 'debug', 'warn'] as const) console[name] = (...values: unknown[]) => console.error(...values);
  const { serve } = await import('./lsp/server.ts');
  return serve(process.stdin, process.stdout, CLI_VERSION);
}

async function mainIn(argv: string[], runsIn: (directory: string) => void): Promise<void> {
  const started = performance.now();
  let context: Context | undefined;
  try {
    const { values, positionals } = parseArgs({
      // A bare `--poll` (no number after it) looks every second.
      args: argv.map((arg, index) => (arg === '--poll' && !/^\d+$/.test(argv[index + 1] ?? '') ? '--poll=1000' : arg)),
      allowPositionals: true,
      options: PARSED,
    });
    const [command, ...rest] = positionals;
    runsIn(resolve(values.cwd ?? process.cwd()));
    if (values.version) {
      if (command) throw new UsageError('Run "tactiql --version" without a command.');
      if (values.json) new Context(resolve(values.cwd ?? process.cwd()), true).emit({ ok: true, cliVersion: CLI_VERSION, diagnostics: [] });
      else console.log(CLI_VERSION);
      return;
    }
    if (!command || values.help) {
      console.log(help(command));
      return;
    }
    if (!COMMANDS[command]) throw unknownCommand(command, `\n\n${help()}`);
    context = new Context(resolve(values.cwd ?? process.cwd()), values.json ?? false);
    context.command = command;
    process.exitCode = await run(context, command, rest, { ...values, outDir: values['out-dir'], failOn: values['fail-on'], dryRun: values['dry-run'] });
  } catch (error) {
    const usage = error instanceof UsageError || (error as { code?: string }).code?.startsWith('ERR_PARSE_ARGS');
    // What the compiler says to the user starts with `tactiql:` (a config it cannot use); anything else is a bug in tactiql.
    const internal = !usage && !String((error as Error)?.message).startsWith('tactiql:');
    const ended = (error as Error)?.name === 'CheckerEnded';
    const said = internal ? internalMessage(context?.command ?? argv.find((arg) => !arg.startsWith('-')), error, context)
      : ended ? endedMessage(error as Error, context) : (error as Error).message;
    if (context?.json || argv.includes('--json')) {
      // The envelope of every other answer, so tools read one shape; `error` repeats the message.
      const kind = error instanceof UsageError ? error.kind : usage ? 'usage' : internal ? 'internal' : ended ? 'checker' : 'config';
      const file = error instanceof UsageError ? error.file : doingOf(error)?.file;
      const nearest = error instanceof UsageError ? error.nearest : undefined;
      const failure = failedEnvelope(kind, said, file ? context?.display(file) ?? file : null, context?.started ?? started, nearest);
      console.log(JSON.stringify(failure, null, 2));
    }
    // Where it was thrown only when asked: what it was doing is what a report needs.
    console.error(process.env.TACTIQL_DEBUG && process.env.TACTIQL_DEBUG !== '0' ? `${said}\n${(error as Error)?.stack ?? ''}` : said);
    // Config problems surface as errors from loading the config or the project.
    process.exitCode = 2;
  }
}

/** A failed command or a failed check while watching. Neither has operations to hand out. */
function failedEnvelope(kind: string, said: string, file: string | null, started: number, nearest?: readonly string[]) {
  const diagnostic = {
    code: kind,
    severity: 'error',
    title: kind === 'config' ? 'Config problem' : kind === 'usage' ? 'Usage problem' : kind === 'checker' ? 'The TypeScript checker process ended' : 'tactiql failed',
    message: said,
    help: kind === 'internal' ? 'This is a bug in tactiql: report it with the command and the message.'
      : kind === 'checker' ? 'Run the command again; if the process ends at the same place, report it with the message.'
      : 'Run "tactiql <command> --help" for the options.',
    file,
    range: null,
    related: [],
  };
  const durationMs = Math.round(performance.now() - started);
  return { version: JSON_VERSION, ok: false, error: said, ...(nearest ? { nearest } : {}), diagnostics: [diagnostic], operations: [], durationMs };
}

/** The checker process ended (`CheckerEnded`): its message, with the module and place the compiler was at. */
function endedMessage(error: Error, context: Context | undefined): string {
  const file = placeOf(doingOf(error), context);
  return file ? error.message.replace(/^(tactiql: the TypeScript checker process ended \([^)]*\))/, `$1 while ${doingOf(error)?.task ?? 'compiling'} ${file}`) : error.message;
}

/** `file:line:column` of what the compiler was doing, as the command shows paths. */
function placeOf(doing: ReturnType<typeof doingOf>, context: Context | undefined): string | undefined {
  const shown = doing?.file ? context?.display(doing.file) ?? doing.file : undefined;
  return shown && doing?.line !== undefined ? `${shown}:${doing.line}:${doing.column ?? 1}` : shown;
}

/**
 * A throw in tactiql itself, as the command boundary says it: the command, what the compiler was
 * doing (`during`: the operation and module), the message, and that it is a bug to report.
 */
function internalMessage(command: string | undefined, error: unknown, context: Context | undefined): string {
  const doing = doingOf(error);
  const file = placeOf(doing, context);
  const what = doing?.task || doing?.operation
    ? ` while ${[doing.task, doing.operation].filter(Boolean).join(' ')}${file ? ` in ${file}` : ''}`
    : file ? ` in ${file}` : '';
  const message = error instanceof Error ? error.message : String(error);
  return `tactiql${command ? ` ${command}` : ''} stopped on an error in tactiql itself${what}: ${message}\n` +
    'This is a bug in tactiql: report it with this message and the command. TACTIQL_DEBUG=1 prints where it was thrown.';
}

const CONFIG_FILES = ['tactiql.config.ts', 'tactiql.config.mts', 'tactiql.config.mjs', 'tactiql.config.js', 'tactiql.config.json'];

function configPath(context: Context, file: string | undefined): string {
  const path = file ? resolve(context.cwd, file) : CONFIG_FILES.map((name) => join(context.cwd, name)).find((candidate) => existsSync(candidate));
  if (!path) {
    // A monorepo root: the config is in an app's package, where `tactiql` is installed too.
    const below = configsBelow(context.cwd).map((directory) => relative(context.cwd, directory));
    const looked = `No tactiql config in ${context.cwd} (looked for ${CONFIG_FILES.join(', ')}).`;
    if (below.length) {
      throw new UsageError(
        `${looked} ${below.length === 1 ? 'The project below it is in' : 'Projects below it are in'} ${below.join(', ')}: run tactiql ` +
          `in ${below.length === 1 ? 'that package' : 'one of those packages'}, which has the config and depends on @tactiql/cli ` +
          `(cd ${below[0]} && ${runner(join(context.cwd, below[0]!))} ${context.command}), ` +
          `or pass --cwd ${below[0]}.`,
        'config',
      );
    }
    throw new UsageError(
      `${looked} Run tactiql in the package that has ` +
        'the config and depends on @tactiql/cli, or point at the config with --config <file> (paths in it resolve against ' +
        'its directory) or at its directory with --cwd <dir>. "tactiql init" creates one.',
      'config',
    );
  }
  if (!existsSync(path)) throw new UsageError(`The config file ${path} does not exist.`, 'config', path);
  return path;
}

async function load(context: Context, file: string | undefined): Promise<ResolvedConfig> {
  const path = configPath(context, file);
  try {
    context.config = await loadConfig(context.cwd, path);
  } catch (error) {
    throw new UsageError((error as Error).message, 'config', path);
  }
  return context.config;
}

/** Directories below this one (not in dependencies or build output) that have a tactiql config, nearest first. */
function configsBelow(root: string, depth = 4): string[] {
  const found: string[] = [];
  let level = [root];
  for (let step = 0; step < depth && level.length && found.length < 10; step++) {
    const next: string[] = [];
    for (const directory of level) {
      let entries;
      try {
        entries = readdirSync(directory, { withFileTypes: true });
      } catch {
        continue;
      }
      if (directory !== root && entries.some((entry) => entry.isFile() && CONFIG_FILES.includes(entry.name))) found.push(directory);
      for (const entry of entries) {
        if (entry.isDirectory() && !entry.name.startsWith('.') && !['node_modules', 'dist', 'build', 'coverage', 'out'].includes(entry.name)) {
          next.push(join(directory, entry.name));
        }
      }
    }
    level = next.sort();
  }
  return found.slice(0, 10);
}

/**
 * Where commands get their compiler: one made for the command and closed after it, or,
 * for a process that runs many commands (the CLI's tests), one kept between them.
 */
export interface CompilerPool {
  take(config: ResolvedConfig): Promise<Compiler>;
  give(compiler: Compiler): void;
}

let compilerPool: CompilerPool | undefined;

/** Runs the commands that follow on compilers from a pool (undefined: a new one per command). */
export function useCompilerPool(pool: CompilerPool | undefined): void {
  compilerPool = pool;
}

async function withCompiler<T>(context: Context, file: string | undefined, use: (compiler: Compiler) => T, schema?: SchemaModel): Promise<T> {
  const config = await load(context, file);
  let compiler: Compiler;
  try {
    compiler = compilerPool ? await compilerPool.take(config) : await Compiler.create(config, schema);
  } catch (error) {
    throw new UsageError((error as Error).message, 'config');
  }
  // Whether this command's questions needed the whole project (`scope` in --json).
  resetQuestionScope(compiler);
  try {
    return use(compiler);
  } finally {
    if (compilerPool) compilerPool.give(compiler);
    else compiler.close();
  }
}

interface FixedEntry {
  code: string;
  file: string;
  line: number;
  column: number;
  description: string;
  changed: string[];
}

/** A suggested fix `check --fix` left (TACTIQL1019's nearest field): where, and the edits that would apply it. */
interface SuggestedEntry {
  code: string;
  file: string;
  line: number;
  column: number;
  description: string;
  edits: { file: string; range: { start: Position; end: Position }; text: string }[];
}

/**
 * `tactiql check --fix`: the fixes of what check reports, applied and written, in rounds (a fix
 * whose edits overlap one taken in this round is reported again, at its new offsets, by the
 * next check). A round that changes the config file starts the compiler again from it, with
 * the schema module generated for it (signals: true changes what connect() returns). A suggested
 * fix (a guess, TACTIQL1019's nearest field) is not applied: each one the last check reports is
 * listed, with the edits that would apply it.
 */
async function fixProject(context: Context, configFile: string | undefined, args: string[]): Promise<{ fixed: FixedEntry[]; suggested: SuggestedEntry[] }> {
  const fixed: FixedEntry[] = [];
  let left: Diagnostic[] = [];
  let regenerate = false;
  for (let round = 0, restart = true; restart && round < 10;) {
    restart = false;
    await withCompiler(context, configFile, (compiler) => {
      if (regenerate) {
        writeSchemaModule(compiler.config, SchemaModel.fromFiles(compiler.config.schema, compiler.config.later, compiler.config.root));
        compiler.update({ changed: [compiler.config.output] });
        regenerate = false;
      }
      const files = args.length ? modules(context, compiler, args) : undefined;
      for (; round < 10; round++) {
        // The whole project's check adds the snapshot's diagnostic, as `tactiql check` reports it.
        const checked = compiler.check(files);
        const diagnostics = files ? checked.diagnostics : [...checked.diagnostics, ...snapshotCheck(compiler, checked, (file) => context.display(file))];
        const fixable = diagnostics.filter((diagnostic) => diagnostic.fix?.edits.length && !diagnostic.fix.suggested);
        left = diagnostics.filter((diagnostic) => diagnostic.fix?.edits.length && diagnostic.fix.suggested);
        const changes = applyFixes(fixable, (file) => readFileSync(file, 'utf8'));
        if (!changes.length) return;
        for (const { file, text } of changes) {
          writeFileSync(file, text);
          context.positions.forget(file);
        }
        // One line per fix, with every file it changed.
        const entries = new Map<string, FixedEntry>();
        for (const change of changes) {
          for (const fix of change.fixes) {
            const key = `${fix.code} ${fix.file}:${fix.line}:${fix.column}`;
            const entry = entries.get(key) ?? { code: fix.code, file: context.display(fix.file), line: fix.line, column: fix.column, description: fix.description, changed: [] };
            entry.changed.push(context.display(change.file));
            entries.set(key, entry);
          }
        }
        for (const entry of entries.values()) {
          fixed.push(entry);
          if (!context.json) context.log(`Fixed ${entry.code} at ${entry.file}:${entry.line}:${entry.column}: ${entry.description} (changed ${entry.changed.join(', ')})`);
        }
        const config = context.config.configFile;
        if (config && changes.some(({ file }) => file === config)) {
          regenerate = restart = true;
          round++;
          return;
        }
        compiler.update({ changed: changes.map(({ file }) => file) });
      }
    });
  }
  const { positions } = context;
  const suggested = left.map((diagnostic): SuggestedEntry => ({
    code: diagnostic.code,
    file: context.display(diagnostic.file),
    line: diagnostic.line,
    column: diagnostic.column,
    description: diagnostic.fix!.description,
    edits: diagnostic.fix!.edits.map((edit) => ({ file: context.display(edit.file), range: positions.range(edit.file, edit.start, edit.end), text: edit.text })),
  }));
  if (!context.json) {
    for (const entry of suggested) {
      context.log(`Left ${entry.code} at ${entry.file}:${entry.line}:${entry.column}: ${entry.description} (a suggestion: --fix does not apply it)`);
    }
    context.log(fixed.length ? `Applied ${fixed.length} fix(es)` : 'Nothing to fix');
  }
  return { fixed, suggested };
}

/**
 * Codegen's operations snapshot: compiled from the whole project, written when it differs
 * (never with --check). Not written while the project has errors or cannot be compiled.
 */
async function codegenSnapshot(context: Context, configFile: string | undefined, check: boolean, schema: SchemaModel): Promise<{ file: string; stale: boolean; written: boolean; skipped?: string; renamed?: string; unparsable?: Diagnostic[] }> {
  const file = context.display(context.config.snapshot!.file);
  try {
    return await withCompiler(context, configFile, (compiler) => {
      const result = compiler.check();
      if (result.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
        // A module that does not parse is said here, where it is: codegen fails on it (TACTIQL2008).
        const unparsable = result.diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL2008');
        return { file, stale: false, written: false, skipped: 'the project has errors ("tactiql check" lists them); run codegen again once it compiles', ...(unparsable.length ? { unparsable } : {}) };
      }
      const state = snapshotState(compiler, result.operations, true)!;
      const stale = state.current !== state.text;
      // Operations renamed since the file was written: said where the file is, in CI too.
      const renamed = stale && state.current !== undefined ? renamedNote(state, namesakesIn(compiler)) : '';
      return { file, stale, written: !check && writeSnapshot(state), ...(renamed ? { renamed } : {}) };
    }, schema);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    return { file, stale: false, written: false, skipped: `the project does not compile: ${error.message}` };
  }
}

/** Resolves module arguments, which must be part of the project. */
/** The modules given, each relative to the directory tactiql runs in or else to the project's root (the config's directory). */
function modules(context: Context, compiler: Compiler, files: readonly string[]): string[] {
  return files.map((file) => {
    const here = resolve(context.cwd, file);
    const path = existsSync(here) ? here : resolve(compiler.config.root, file);
    if (!existsSync(path)) throw new UsageError(`${file}: no such file.`);
    if (!compiler.analyze(path)) throw new UsageError(`${file} is not a module of the TypeScript project ${context.display(compiler.config.tsconfig)}.`);
    return path;
  });
}

async function run(
  context: Context,
  command: string,
  args: string[],
  options: {
    config?: string | undefined;
    agents?: boolean | undefined;
    dryRun?: boolean | undefined;
    schema?: string | undefined;
    header?: string[] | undefined;
    brief?: boolean | undefined;
    reads?: boolean | undefined;
    resolve?: boolean | undefined;
    fields?: boolean | undefined;
    opportunities?: boolean | undefined;
    outDir?: string | undefined;
    stdout?: boolean | undefined;
    verify?: boolean | undefined;
    watch?: boolean | undefined;
    fixture?: string | undefined;
    type?: string | undefined;
    check?: boolean | undefined;
    fix?: boolean | undefined;
    topics?: boolean | undefined;
    all?: boolean | undefined;
    snapshot?: boolean | undefined;
    base?: string | undefined;
    markdown?: boolean | undefined;
    failOn?: string | undefined;
    poll?: string | undefined;
    unused?: boolean | undefined;
    deprecated?: boolean | undefined;
    manifest?: string[] | undefined;
    project?: string[] | undefined;
  },
): Promise<number> {
  if (options.opportunities && (command !== 'print' || options.fixture !== undefined)) {
    throw new UsageError('Use --opportunities with tactiql print [files-or-names...] without --fixture.');
  }
  switch (command) {
    case 'explain':
      return explain(context, args[0]);
    case 'agents':
      return agents(args, options, runner(context.cwd));
    case 'init':
      return initProject(context, { agents: options.agents ?? false, dryRun: options.dryRun ?? false, schema: options.schema, headers: options.header ?? [] });
    case 'codegen': {
      const config = await load(context, options.config);
      let files: string[];
      let stale: string[];
      let unconfigured: string[];
      let schema: SchemaModel;
      try {
        schema = SchemaModel.fromFiles(config.schema, config.later, config.root);
        // Generated once: compared with the files on disk, and written as they are.
        const generated = generatedFiles(config, schema);
        files = generated.map((file) => file.path);
        stale = staleGeneratedFiles(config, schema, generated);
        if (!options.check) writeSchemaModule(config, schema, generated);
        unconfigured = unconfiguredScalars(schema, config.scalars);
      } catch (error) {
        throw new UsageError((error as Error).message, 'config');
      }
      const warning = (config.graphcache ?? dependsOnGraphcache(config.root)) ? graphcacheVersionDiagnostic(config.root) : undefined;
      const diagnostics = warning ? [warning] : [];
      // The operations snapshot: when the project keeps one, or --snapshot asks for it the first time.
      if (options.snapshot && !config.snapshot) throw new UsageError('--snapshot: the config turns the operations snapshot off (snapshot: false).', 'config');
      const snapshot = options.snapshot || snapshotFile(config) ? await codegenSnapshot(context, options.config, options.check ?? false, schema) : undefined;
      // --check: a generated file that differs, or a snapshot that could not be compared, is an error, for CI.
      // A module that does not parse fails codegen too: the snapshot would be made from a guess of its reads.
      if (snapshot?.unparsable) diagnostics.push(...snapshot.unparsable);
      const ok = (!options.check || (!stale.length && !snapshot?.stale && !snapshot?.skipped)) && !snapshot?.unparsable;
      if (context.json) {
        context.emit({
          ok,
          diagnostics: context.diagnostics(diagnostics),
          output: context.display(config.output),
          files: files.map((file) => context.display(file)),
          changed: options.check ? false : stale.length > 0 || !!snapshot?.written,
          ...(options.check ? { stale: [...stale.map((file) => context.display(file)), ...(snapshot?.stale ? [snapshot.file] : [])] } : {}),
          unconfiguredScalars: unconfigured,
          ...(snapshot ? { snapshot } : {}),
        });
      } else {
        context.report(diagnostics);
        for (const file of files) {
          const changed = stale.includes(file);
          console.log(`${options.check ? (changed ? 'Out of date:' : 'Up to date:') : changed ? 'Wrote' : 'Up to date:'} ${context.display(file)}`);
        }
        if (snapshot?.skipped) context.log(`Not written: ${snapshot.file}: ${snapshot.skipped}`);
        else if (snapshot) console.log(`${options.check ? (snapshot.stale ? 'Out of date:' : 'Up to date:') : snapshot.written ? 'Wrote' : 'Up to date:'} ${snapshot.file}`);
        if (snapshot?.renamed) console.log(snapshot.renamed);
        if (!ok) console.log('Run "tactiql codegen" and commit what it writes.');
        const hint = scalarsHint(unconfigured);
        if (hint) console.log(hint);
      }
      return ok ? 0 : 1;
    }
    case 'check': {
      if (options.watch) {
        if (args.length) throw new UsageError('--watch checks the whole project: pass no files.');
        if (options.fix) throw new UsageError('--fix and --watch do not go together: run check --fix once, then --watch.');
        const poll = options.poll === undefined ? undefined : Number(options.poll);
        if (poll !== undefined && !(Number.isInteger(poll) && poll >= 50)) throw new UsageError(`--poll takes a number of milliseconds, at least 50 (got "${options.poll}").`);
        const path = configPath(context, options.config);
        const watching = context;
        return checkWatch({
          json: context.json,
          color: context.color,
          get config() {
            return watching.config;
          },
          set config(config) {
            watching.config = config;
          },
          display: (file) => context.display(file),
          log: (message) => context.log(message),
          failure: (message, started) => failedEnvelope('config', message, null, started),
          envelope: (result, ok, started) => ({
            version: JSON_VERSION,
            ok,
            diagnostics: context.diagnostics(result.diagnostics),
            operations: result.operations.map((operation) => ({ name: operation.name, kind: operation.kind, id: operation.id, file: context.display(operation.file) })),
            durationMs: Math.round(performance.now() - started),
          }),
        }, path, { poll });
      }
      if (options.poll !== undefined) throw new UsageError('--poll goes with --watch: tactiql check --watch --poll.');
      const { fixed, suggested } = options.fix ? await fixProject(context, options.config, args) : { fixed: undefined, suggested: undefined };
      return withCompiler(context, options.config, (compiler) => {
        const files = args.length ? modules(context, compiler, args) : undefined;
        const checked = compiler.check(files);
        // The notes (TACTIQL1342) of what is checked: made only here and in a dev server, by place and line (and those
        // of operations elsewhere that land here: a definition's rows, see `checkedNotes`).
        const notes = compiler.checkedNotes(checked, files);
        const result = { ...checked, diagnostics: [...checked.diagnostics, ...notes] };
        // The whole project: its operations snapshot is what codegen would write (once it compiles).
        let diagnostics = result.diagnostics;
        let unkept: string | undefined;
        if (!files) {
          diagnostics = [...diagnostics, ...snapshotCheck(compiler, result, (file) => context.display(file))];
          const asked = compiler.config.snapshot;
          if (asked && !asked.explicit && !snapshotFile(compiler.config)) {
            unkept = `no operations snapshot: "tactiql codegen --snapshot" writes ${context.display(asked.file)} (every request, field by field, ` +
              'with where each field is read): commit it, and pull requests show what a change costs ("tactiql diff"). "snapshot: false" in the config stops this note.';
          }
        }
        const ok = context.report(diagnostics);
        // The topics of the agents' guide these files use, and a guide another version wrote.
        const topics = compiler.topics(files);
        const stale = staleGuide(context.config.root);
        // Object types the operations select without a key, once, where Graphcache stores objects by theirs.
        const keyless = compiler.keylessNote(result.operations);
        // Key fields that are enums or Booleans only: how few objects such a key tells apart.
        const finite = compiler.finiteKeysNotes();
        const note = stale && `${context.display(stale.file)} holds the tactiql guide of ${stale.version ? `version ${stale.version}` : 'an earlier version'}; ` +
          `this is ${CLI_VERSION}. Run "tactiql init --agents" to write this version's (topics printed by "tactiql agents" are always current).`;
        // What graphql-js says of the server's schema, once: documents are validated against it as it is.
        const problems = compiler.schema.problems;
        const invalid = problems.length ? `the server's schema has ${problems.length} problem${problems.length === 1 ? '' : 's'} graphql-js reports; ` +
          `TactiQL compiles against it as it is: ${problems.slice(0, 3).join(' ')}${problems.length > 3 ? ` (and ${problems.length - 3} more)` : ''}` : undefined;
        // TACTIQL1353: the package the generated module is in does not list the runtime it imports.
        const install = diagnostics.some((diagnostic) => diagnostic.code === 'TACTIQL1353' && diagnostic.recipe === 'install-runtime')
          ? runtimeInstall(compiler.config.output) : undefined;
        const missing = install && `@tactiql/runtime is not a dependency of ${context.display(join(install.directory, 'package.json'))}, the package of ` +
          `${context.display(compiler.config.output)}, which imports it: run "${install.command}" there.`;
        const time = Math.round(performance.now() - context.started);
        if (context.json) {
          context.emit({
            ok,
            ...(fixed ? { fixed } : {}),
            ...(suggested?.length ? { suggested } : {}),
            topics,
            ...(missing || note || unkept || invalid || keyless || finite.length ? { notes: [missing, invalid, note, unkept, keyless, ...finite].filter(Boolean) } : {}),
            diagnostics: context.diagnostics(diagnostics),
            operations: result.operations.map((operation) => ({
              name: operation.name,
              kind: operation.kind,
              id: operation.id,
              file: context.display(operation.file),
              // Only tests start it: not in the persisted manifest.
              ...(operation.test ? { test: true } : {}),
            })),
            // Operations elsewhere that the modules' reads are part of.
            ...(files ? {
              feeds: result.fed.map((operation) => ({
                name: operation.name,
                kind: operation.kind,
                id: operation.id,
                file: context.display(operation.file),
              })),
            } : {}),
          });
        } else {
          if (ok) console.log(`${result.operations.length} operation(s) OK${testOnlySummary(result.operations)}`);
          for (const operation of result.fed) {
            console.log(`Reads here are fetched by ${operation.kind} ${operation.name} in ${context.display(operation.file)}`);
          }
          if (missing) context.log(`Note: ${missing}`);
          if (invalid) context.log(`Note: ${invalid}`);
          if (note) context.log(`Note: ${note}`);
          if (unkept) context.log(`Note: ${unkept}`);
          if (keyless) context.log(`Note: ${keyless}`);
          for (const each of finite) context.log(`Note: ${each}`);
          context.log(`Checked ${files ? `${files.length} module(s)` : 'the project'} in ${time}ms`);
          if (topics.length) console.log(`More on what these files use: ${topics.map((topic) => `\`tactiql agents ${topic}\``).join(', ')}`);
        }
        return ok ? 0 : 1;
      });
    }
    case 'diff':
      return withCompiler(context, options.config, (compiler) => diffCommand(context, compiler, { ...options, files: modules(context, compiler, args) }));
    case 'print':
      if (options.fixture !== undefined) return withCompiler(context, options.config, (compiler) => printFixture(context, compiler, options.fixture!, options.type, args));
      return withCompiler(context, options.config, (compiler) => print(context, compiler, args, options.fields ?? false, options.opportunities ?? false));
    case 'transform':
      return withCompiler(context, options.config, (compiler) =>
        transform(context, compiler, args, { outDir: options.outDir, stdout: options.stdout ?? false, verify: options.verify ?? false }));
    case 'why':
      return withCompiler(context, options.config, (compiler) => explainRead(context, compiler, args[0], options.brief ?? false));
    case 'at':
      return withCompiler(context, options.config, (compiler) =>
        atCommand(context, compiler, args[0], { reads: options.reads, resolve: options.resolve }, (files) => modules(context, compiler, files)));
    case 'impact':
      return impactCommand(context, args, { manifests: options.manifest ?? [], schema: options.schema, projects: options.project ?? [], failOn: options.failOn },
        (config, use) => withCompiler(context, config ?? options.config, use));
    case 'usage':
      return withCompiler(context, options.config, (compiler) => usageCommand(context, compiler, args, { unused: options.unused ?? false, deprecated: options.deprecated ?? false }));
    case 'persist':
      return withCompiler(context, options.config, (compiler) => {
        const result = compiler.check();
        const ok = context.report(result.diagnostics);
        const config = compiler.config;
        const file = resolve(context.cwd, args[0] ?? config.persisted?.manifest ?? 'persisted-operations.json');
        if (ok) {
          try {
            writeManifestFile(file, manifestText(result.operations, config.root));
          } catch (error) {
            const why = (error as NodeJS.ErrnoException).code === 'EISDIR' ? 'it is a directory' : (error as Error).message;
            throw new UsageError(`Cannot write the manifest to ${context.display(file)}: ${why}. Give the file to write, like dist/persisted-operations.json.`);
          }
        }
        if (context.json) {
          context.emit({
            ok,
            diagnostics: context.diagnostics(result.diagnostics),
            manifest: ok ? context.display(file) : undefined,
            operations: result.operations.filter((operation) => !operation.test).map((operation) => ({ name: operation.name, kind: operation.kind, id: operation.id })),
          });
        } else if (ok) {
          console.log(`Wrote ${Object.keys(result.manifest).length} operation(s) to ${context.display(file)}${testOnlySummary(result.operations)}`);
        }
        return ok ? 0 : 1;
      });
  }
  throw unknownCommand(command, '');
}

/** `Unknown command "chek". Did you mean "check"?`, then what follows. */
function unknownCommand(command: string, after: string): UsageError {
  const nearest = nearestNames(command, Object.keys(COMMANDS));
  return new UsageError(`Unknown command "${command}".${didYouMean(nearest)}${after}`, 'usage', undefined, nearest);
}

/** `, 3 operations only tests use, not in the manifest`, or nothing. */
function testOnlySummary(operations: readonly LinkedOperation[]): string {
  const count = operations.filter((operation) => operation.test).length;
  return count ? ` (${count} operation${count === 1 ? '' : 's'} only tests use, not in the manifest)` : '';
}

/** `tactiql agents [topic] [--topics | --all]`. */
function agents(args: string[], options: { topics?: boolean | undefined; all?: boolean | undefined }, form: string): number {
  if (options.all) {
    process.stdout.write(fullGuide(form));
    return 0;
  }
  if (options.topics) {
    process.stdout.write(topicList());
    return 0;
  }
  if (!args.length) {
    process.stdout.write(agentGuide(form));
    return 0;
  }
  const topic = findTopic(args.join(' '));
  if (!topic) {
    // A usage problem, as an unknown code or operation name.
    const typed = args.join(' ').trim().toLowerCase().replace(/[\s_]+/g, '-');
    const nearest = [...new Set(nearestNames(typed, TOPIC_NAMES.flatMap((name) => [name, ...TOPICS[name].aliases]))
      .map((name) => findTopic(name)!))].sort();
    console.error(`No topic "${args.join(' ')}".${didYouMean(nearest)} The topics:`);
    process.stdout.write(topicList());
    return 2;
  }
  process.stdout.write(topicAlone(topic, form));
  return 0;
}

function explain(context: Context, code: string | undefined): number {
  if (!code) {
    // By code, as the guide's table lists them.
    const codes = Object.entries(registry).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    if (context.json) {
      context.emit({ ok: true, diagnostics: [], codes: codes.map(([key, info]) => ({ code: key, ...info })) });
    } else {
      for (const [key, info] of codes) console.log(`${key}  ${info.title}`);
    }
    return 0;
  }
  // `TACTIQL1349`, any case, or the number alone; an O typed for a 0 in the number.
  // A code by the name it had before the rename (NOGQL1342): explained by the name it has now, and said so.
  const upper = code.trim().toUpperCase();
  const renamed = /^NOGQL\d{4}$/.test(upper);
  const key = renamed ? `TACTIQL${upper.slice(-4)}`
    : /^(TACTIQL)?[\dO]{4}$/.test(upper) ? `TACTIQL${upper.slice(-4).replace(/O/g, '0')}` : /^\d+$/.test(upper) ? `TACTIQL${upper}` : upper;
  const info = registry[key];
  if (!info) {
    const nearest = nearestCodes(key, Object.keys(registry));
    throw new UsageError(`Unknown code "${code}".${didYouMean(nearest)} Run "tactiql explain" for the list.`, 'usage', undefined, nearest);
  }
  if (renamed) console.error(`${code} is ${key} now: tactiql's codes are named TACTIQL.`);
  if (context.json) context.emit({ ok: true, diagnostics: [], codes: [{ code: key, ...info }] });
  else console.log(formatExplanation(key));
  return 0;
}

/**
 * The functions `print --fixture` prints, for the nearest to a name none has: those whose parameters receive schema data
 * or that read a live query (the owners of the fragments of the modules looked in).
 */
function fixtureNames(compiler: Compiler, paths: ReadonlySet<string> | undefined): string[] {
  const names = new Set<string>();
  for (const file of paths ?? compiler.sourceFiles()) {
    const analysis = compiler.analyze(file);
    for (const fragment of analysis?.fragments.values() ?? []) {
      const owner = analysis!.ownerOf(fragment);
      if (owner.function && !owner.calledBy) names.add(owner.function);
    }
  }
  return [...names];
}

/**
 * `print --fixture <Component>`: a `mock()` call per parameter of the component that
 * receives schema data, a `mockLive()` call per live query it reads (with what the components
 * it renders read of it themselves); for a function that
 * starts a query (there or in what it renders), the `mockClient({ ... })` call that answers
 * them all. Files given narrow where the function is looked for.
 */
function printFixture(context: Context, compiler: Compiler, component: string, type: string | undefined, files: readonly string[]): number {
  const paths = files.length ? new Set(modules(context, compiler, files)) : undefined;
  const fixtures = fixturesOf(compiler, component, { type }).filter((fixture) => !paths || paths.has(fixture.file));
  // A component that receives data is printed as it is in its module: its screen is that module's.
  const screen = screenFixtureOf(compiler, component, { type, files: paths ? [...paths] : fixtures.length ? [...new Set(fixtures.map((fixture) => fixture.file))] : undefined });
  if (!fixtures.length && !screen) {
    const nearest = nearestNames(component, fixtureNames(compiler, paths));
    const what = 'a component whose parameter has a schema type, that reads a live query, or that starts a query (there or in a component it renders).';
    throw new UsageError(
      `No function named "${component}"${paths ? ` in ${files.join(', ')}` : ''} receives schema data or starts a query` +
        (nearest.length ? `.${didYouMean(nearest)} Name ${what}` : `: name ${what}`),
      'usage', undefined, nearest,
    );
  }
  const types = [...new Set([...fixtures.flatMap((fixture) => fixture.types ?? []), ...(screen?.types ?? [])])];
  if (type !== undefined && !types.includes(type)) {
    const nearest = nearestTypeNames(type, types);
    throw new UsageError(
      types.length
        ? `--type ${type}: no interface or union value ${component} reads can be a ${type}.${didYouMean(nearest)} It can be: ${types.join(', ')}.`
        : `--type ${type}: ${component} reads no value of an interface or union, so there is no type to choose.`,
      'usage', undefined, nearest,
    );
  }
  if (context.json) {
    context.emit({
      ok: true,
      diagnostics: [],
      fixtures: fixtures.map((fixture) => ({ ...fixture, file: context.display(fixture.file) })),
      ...(screen ? {
        screen: {
          ...screen,
          file: context.display(screen.file),
          import: importOfTesting(context, compiler, screen.file),
          // Kept in a const, `satisfies` keeps its literal types (`status: 'OPEN'`), which a const alone widens.
          const: constFixture(screen.code),
          ...(screen.others ? { others: screen.others.map((file) => context.display(file)) } : {}),
          ...(screen.clients ? { clients: screen.clients.map((client) => ({ ...client, file: context.display(client.file), declaredIn: context.display(client.declaredIn) })) } : {}),
        },
      } : {}),
      scope: questionScope(compiler),
    });
    return 0;
  }
  const parts = fixtures.map((fixture) => {
    const prop = fixture.parameter?.property ?? `parameter ${(fixture.parameter?.index ?? 0) + 1}`;
    // A list prop takes a list: the code is one, and the header says so.
    const list = fixture.list ? `, ${prop} is a list${fixture.list > 1 ? ` of ${fixture.list} levels` : ''}` : '';
    const needs = (fixture.needs ?? []).map((need) => `\n// needs a value: ${need}`).join('');
    // What the components it renders read of the same live query themselves is in it too.
    const readers = fixture.readers?.length
      ? `, with what ${fixture.readers.map((reader) => `${reader.component} (${context.display(reader.file)})`).join(', ')} read${fixture.readers.length > 1 ? '' : 's'} of it itself`
      : '';
    return `// ${fixture.fragment} in ${context.display(fixture.file)}${list}${readers}\n${fixture.code}${needs}`;
  });
  if (screen) {
    const needs = (screen.needs ?? []).map((need) => `\n// needs a value: ${need}`).join('');
    parts.push(
      `// ${component} in ${context.display(screen.file)} starts ${screen.operations.join(', ')}: ` +
        `${/^[A-Z]/.test(component) ? `<Provider value={mockClient(fixture)}><${component}${propsText(screen.props ?? [])} /></Provider>, or ` : ''}connect(mockClient(fixture)) where it gets its api\n` +
        propsHint(screen.props ?? []) +
        (screen.others ? `// also a screen of this name in ${screen.others.map((file) => context.display(file)).join(', ')}: name the module to print it\n` : '') +
        clientHint(context, screen.file, screen.clients ?? []) +
        `// ${importOfTesting(context, compiler, screen.file, true)}\n${constFixture(screen.code)}${needs}`,
    );
  }
  console.log(parts.join('\n\n'));
  return 0;
}

/** The props a screen is rendered with: ` filter={{}}`, `undefined as never` for one the compiler has no value of. */
function propsText(props: NonNullable<ScreenFixture['props']>): string {
  return props.map((prop) => ` ${prop.name}={${prop.value ?? 'undefined as never'}}`).join('');
}

/** A line per prop that sends a variable (which the fixture answers whatever it is) or has no value written for it (which the test provides). */
function propsHint(props: NonNullable<ScreenFixture['props']>): string {
  return props.filter((prop) => prop.variables || prop.value === undefined).map((prop) =>
    `// ${prop.name}: ${prop.type}${prop.value === undefined ? ', which the test provides' : ''}` +
      (prop.variables ? `; sent as ${prop.variables.join(', ')}: the fixture's answer is the same for every value, unless its function reads it\n` : '\n'),
  ).join('');
}

/**
 * For a module-level `connect(client)` the screen's operations run on (a live query, a preload:
 * no Provider reaches them): the test sets the client's signal to the fixture client, as code;
 * a client that is no signal is made one first; a computed one, the test cannot set.
 */
function clientHint(context: Context, screen: string, clients: NonNullable<ScreenFixture['clients']>): string {
  return clients.map((client) => {
    let path = relative(dirname(screen), client.declaredIn).replaceAll('\\', '/').replace(/\.[cm]?tsx?$/, '');
    if (!path.startsWith('.')) path = `./${path}`;
    const set = `// import { ${client.client} } from '${path}';\n// ${client.client}.value = mockClient(fixture);\n`;
    const runs = `// ${context.display(client.file)} runs on ${client.api} = connect(${client.client})`;
    if (client.holds === 'signal') return `${runs}, a signal of the client: the test sets it\n${set}`;
    if (client.holds === 'computed') {
      return `${runs}, computed from other signals, which a test cannot set: the test sets what ${client.client} computes from, ` +
        `or ${client.client} becomes a signal it sets\n`;
    }
    return `${runs}, made once, which no Provider reaches: hold the client in a signal ` +
      `(in ${context.display(client.declaredIn)}: export const ${client.client} = signal(new Client({ ... }))), and the test sets it\n${set}`;
  }).join('');
}

/** The import of the generated `graphql.testing.ts`'s `mockClient` (and `ClientFixture`), from a module next to `file`. */
function importOfTesting(context: Context, compiler: Compiler, file: string, type = false): string {
  const testing = companionPath(compiler.config.output, 'testing');
  let path = relative(dirname(file), testing).replaceAll('\\', '/').replace(/\.[cm]?tsx?$/, '');
  if (!path.startsWith('.')) path = `./${path}`;
  return `import { mockClient${type ? ', type ClientFixture' : ''} } from '${path}';`;
}

/** `mockClient({ ... })` as a const to hand to it: `const fixture = { ... } satisfies ClientFixture;`. */
function constFixture(code: string): string {
  return `const fixture = ${code.slice('mockClient('.length, -1)} satisfies ClientFixture;`;
}

/** The pages operations of a derived feed's routes (see `LinkedOperation.routes`), by name. */
function routesOf(compiler: Compiler, feed: Pick<UnsentOperation, 'name' | 'file' | 'feed'>): string[] {
  const names = feedOperations(compiler, feed).flatMap((operation) =>
    (operation.routes ?? []).filter((route) => route.feed === feed.name).map((route) => route.pages.name));
  return [...new Set(names)].sort();
}

/**
 * Where the first page of a list that comes with its parent is sent, and how later pages
 * read the entity again: `page one comes with IssueQuery; Issue through node(id:)`.
 */
function feedLine(feed: NonNullable<LinkedOperation['feed']>, operations: () => readonly LinkedOperation[]): string {
  // The operations that can be or include the parent, in the order of the project's (see `feedOperations`).
  const all = operations();
  const parents = all.some((operation) => operation.name === feed.parent)
    ? [feed.parent]
    : all.filter((operation) => operation.fragments.some((fragment) => fragment.name === feed.parent || fragment.into?.includes(feed.parent))).map((operation) => operation.name);
  const comes = `page one comes with ${parents.length ? parents.join(', ') : feed.parent}`;
  if (feed.via === 'root') return `${comes}; later pages from the query root`;
  if (feed.via === 'path') return feed.path ? `${comes}; ${feed.type} through the path ${feed.path}` : `later pages read ${feed.type} again by the path each query that selects page one took to it`;
  const how = feed.via === 'node' ? 'node(id:)' : feed.via === 'refetchFrom' ? 'refetchFrom' : `Query.${feed.via.replace(/^config:/, '')} (the config's refetch)`;
  return `${comes}; ${feed.type} through ${how}`;
}

/**
 * Where a nested feed's first page can be sent: an operation of the parent's name, and the
 * operations that may include the fragments of the module the feed is read in (where the
 * parent is), in project order.
 */
function feedOperations(compiler: Compiler, operation: { file: string; feed?: LinkedOperation['feed'] }): readonly LinkedOperation[] {
  const parent = operation.feed!.parent;
  const named = operationsNamed(compiler, [parent], true) ?? [];
  const fragments = [...(compiler.analyze(operation.file)?.fragments.values() ?? [])];
  return inProjectOrder(compiler, [...named, ...operationsIncluding(compiler, fragments)]);
}

function print(context: Context, compiler: Compiler, args: readonly string[], withFields: boolean, withOpportunities: boolean): number {
  const files = args.filter((arg) => existsSync(resolve(context.cwd, arg)));
  const names = args.filter((arg) => !files.includes(arg));
  // An operation's name is a GraphQL name: anything else is a path, and one that is not there.
  const missing = names.find((name) => !/^[_A-Za-z][_0-9A-Za-z]*$/.test(name));
  if (missing) throw new UsageError(`${missing}: no such file. "tactiql print" takes modules of the project, or operation names (a part of one is enough).`);
  const paths = modules(context, compiler, files);
  // Operations asked for by name are found in the modules whose text can make the name (see
  // scope.ts); only when none can is the whole project analysed for them.
  const named = names.length ? operationsNamed(compiler, names) : undefined;
  // A feed read again by each parent's path, asked for by name: never sent, so not among `named` (see `unsent`).
  const unsentFiles = names.length ? modulesNamingOperations(compiler, names).filter((file) =>
    compiler.analyze(file)?.operations.some((operation) => operation.derived && names.some((name) => operation.name.includes(name)))) : [];
  let looked: string | undefined;
  if (names.length && !named && !unsentFiles.length) {
    looked = `No module's text makes an operation name containing ${names.map((name) => `"${name}"`).join(', ')}: analysed the whole project to find one.`;
    noteProjectScope(compiler, looked);
  }
  // Only modules were asked for, or operations found by name: their analysis and what they spread is enough.
  const result = compiler.check(!args.length || (names.length && !named && !unsentFiles.length) ? undefined : [...paths, ...new Set([...(named ?? []).map((operation) => operation.file), ...unsentFiles])]);
  const ok = context.report(result.diagnostics);
  const canonical = new Set(paths.map((path) => compiler.analyze(path)!.file));
  const matching = result.operations.filter(
    (operation) =>
      !args.length || canonical.has(operation.file) || names.some((name) => operation.name.includes(name)),
  );
  // In the order the whole project lists them, as when names were looked for in all of it.
  const selected = names.length ? inProjectOrder(compiler, matching) : matching;
  const unsent = result.unsent.filter((operation) => !args.length || canonical.has(operation.file) || names.some((name) => operation.name.includes(name)));
  // A name no operation's contains is a usage error, as a path that is not there: a typo would
  // otherwise print nothing and exit 0. The diagnostics are reported first: a module that does
  // not compile has no operations.
  const unmatched = names.filter((name) => ![...selected, ...unsent].some((operation) => operation.name.includes(name)));
  if (unmatched.length) {
    const all = compiler.check();
    const known = [...all.operations, ...all.unsent].map((operation) => operation.name);
    const nearest = [...new Set(unmatched.flatMap((name) => nearestName(name, known) ?? []))];
    const listed = known.length <= 20 ? ` The operations: ${known.join(', ')}.` : ` The project has ${known.length} operations: tactiql print --json lists them.`;
    throw new UsageError(
      `No operation's name contains ${unmatched.map((name) => `"${name}"`).join(' or ')}.${didYouMean(nearest)}${listed} ` +
        '"tactiql print" takes modules of the project, or operation names (a part of one is enough), and with none prints every operation.',
      'usage', undefined, nearest,
    );
  }
  if (looked && !context.json) context.log(looked);
  // What a module fetches without starting a query is its fragments.
  // Not those no operation can include: a callback's whose reads the compiler follows where
  // it is passed (`pages.flatMap((page) => page.list)`) are in the selection it is called with.
  const written = [...canonical].flatMap((file) => [...compiler.analyze(file)!.fragments.values()]).filter((fragment) => compiler.spreadable(fragment));
  // The operations that include them, for what is sent: a fragment that spreads others
  // is sent with those merged into it, and one with arguments as its specializations.
  // Found by walking up from their modules (see scope.ts), in project order.
  const including = written.length ? operationsIncluding(compiler, written) : [];
  const fragments = written.map((fragment) => {
    const owner = ownerOf(compiler, fragment);
    const uses = including.flatMap((operation) =>
      operation.fragments.filter((used) => used.name === fragment.name && used.file === fragment.file).map((used) => ({ operation, used })));
    const sent = new Map<string, string[]>();
    const inlinedIn: string[] = [];
    for (const { operation } of uses) {
      const definitions = sentDefinitions(operation.optimized ? operation.sent : operation.document, fragment.name);
      if (operation.optimized && definitions.length < sentDefinitions(operation.document, fragment.name).length) inlinedIn.push(operation.name);
      for (const definition of definitions) {
        sent.set(definition, [...(sent.get(definition) ?? []), operation.name]);
      }
    }
    // Each root the fields landed in, with the operations where it did.
    const landed = new Map<string, string[]>();
    for (const { operation, used } of uses) {
      for (const root of used.into ?? []) landed.set(root, [...(landed.get(root) ?? []), operation.name]);
    }
    const into = [...landed].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([root, operations]) =>
      (operations.length === 1 && operations[0] === root ? root : `${root} (in ${operations.join(', ')})`));
    return {
      name: fragment.name,
      on: fragment.on,
      file: context.display(fragment.file),
      arguments: fragment.arguments.map((arg) => ({ name: arg.name, type: arg.type, use: arg.use })),
      // As written; `sent` holds it as the operations that include it send it.
      document: printFragment(fragment, { keyFields: (type) => compiler.keyFieldsOf(type), keyFragments: (type) => compiler.keyFragmentsOf(type) }),
      sent: [...sent].map(([document, operations]) => ({ document, operations })),
      ...(inlinedIn.length ? { inlinedIn } : {}),
      // What a call reads of a hook's data: merged into the hook's query, not spread.
      ...(fragment.consumer ? { mergedInto: owner.readsFrom ?? fragment.consumer } : {}),
      // The query merged into is a definition's (`defineQuery()`), not a function's.
      ...(fragment.consumer && owner.definition ? { definition: true } : {}),
      // What a component reads from a context: merged into the query of every provider.
      ...(fragment.consumer && owner.context ? { context: fragment.consumer } : {}),
      // What is read from a live query (`api.live(definition)`): merged into the definition's query.
      ...(owner.live ? { live: owner.live } : {}),
      // What is read from a computed signal of another module: merged into the query its function reads from.
      ...(owner.signal ? { signal: true } : {}),
      // What a callback reads of the data it is called with: merged where it is called.
      ...(owner.calledBy ? { calledBy: owner.calledBy } : {}),
      // Where a merged fragment's fields are: the operation, or the fragment as sent.
      ...(into.length ? { into } : {}),
    };
  });

  // Why each field is there: from the reads of the modules the operations are built from,
  // where they land in operations of these names (the index is by name).
  const built = fieldModules(selected);
  const sameNames = () => inProjectOrder(compiler, [...selected, ...(operationsNamed(compiler, [...new Set(selected.map((operation) => operation.name))], true) ?? [])]);
  const reads = !context.json || withFields || withOpportunities ? readIndex(compiler, built, { operations: sameNames() }) : undefined;
  const fieldsOf = (operation: LinkedOperation) => operationFields(compiler, operation, reads!);
  // After a mutation: what each query of the project that can hold its types does (see refetch-rule.ts).
  let queries: readonly LinkedOperation[] | undefined;
  const afterOf = (operation: LinkedOperation) => {
    if (operation.kind !== 'mutation') return undefined;
    queries ??= compiler.check().operations.filter((each) => each.kind === 'query');
    const { cache, rows } = compiler.afterMutation(operation, queries);
    return rows.length ? { cache, rows, others: queries.length - rows.length } : undefined;
  };
  // The types a query of the project can hold, by its name: what `refetch: ['Type']` asks.
  const typenamesOf = (name: string) => {
    queries ??= compiler.check().operations.filter((each) => each.kind === 'query');
    return queries.find((query) => query.name === name)?.typenames ?? [];
  };
  // A mutation call's `patch`: each field it writes, and the queries of the project that read it.
  const patchOf = (operation: LinkedOperation) => {
    if (!operation.patch) return undefined;
    queries ??= compiler.check().operations.filter((each) => each.kind === 'query');
    return patchReaches(compiler.schema, operation.patch, operation.entities, queries);
  };
  const queriesOf = () => (queries ??= compiler.check().operations.filter((each) => each.kind === 'query'));
  const asksOf = (operation: LinkedOperation) => mutationAsks(operation, queriesOf(), patchOf(operation) ?? [], compiler.afterMutation(operation, queriesOf()));
  // A call with its own `refetch`: what queries it leaves alone show that its result does not have.
  const keptOf = (operation: LinkedOperation) => (operation.kind === 'mutation' && operation.refetch ? compiler.keptAfter(operation, queriesOf(), asksOf(operation)) : []);
  // A mutation: what makes a cached result from before it older, per type and per field of `patch`.
  const laterOf = (operation: LinkedOperation) => (operation.kind === 'mutation' ? laterMount(operation.entities, operation, patchOf(operation) ?? []) : undefined);
  // With --fields, the answer is about the operations asked for: it holds when they compiled,
  // whatever errors other modules have (counted in `errors`). It fails when a module given or
  // one they are built from (theirs, their fragments') has an error. Nothing to print is no error:
  // an app or module without operations answers with empty lists, as without --fields.
  const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
  const answered = withFields ? !errors.some((diagnostic) => built.includes(diagnostic.file) || canonical.has(diagnostic.file)) : ok;
  const opportunities = withOpportunities && answered ? queryOpportunities(compiler, selected, reads!) : undefined;
  if (context.json) {
    context.emit({
      ok: answered,
      ...(opportunities ? { opportunities } : {}),
      ...(withFields ? { errors: errors.length } : {}),
      diagnostics: context.diagnostics(result.diagnostics),
      operations: [...selected.map((operation) => during({ task: 'printing', operation: operation.name, file: operation.file }, () => {
        const after = afterOf(operation);
        return {
          ...context.operation(operation, compiler),
          // A query: the keyed types it can hold, open to other objects or anchored by its arguments.
          ...(operation.places ? compactPlaces(operation.places) : {}),
          // A mutation: what the project's cache asks again after it, per query that can hold its types.
          ...(after ? { afterMutation: { cache: after.cache, queries: after.rows, others: after.others } } : {}),
          // A mutation call's `refetch` as the compiler reads it, and its `patch`: the fields it
          // writes, the queries that read each, and whether each is asked again.
          ...(operation.refetch ? { refetch: operation.refetch } : {}),
          // The types of the objects its `remove` takes out of lists: a query that holds one is asked again.
          ...(operation.removes ? { removes: operation.removes } : {}),
          // A subscription: what queries read of the objects its event holds that the event cannot bring.
          ...(operation.unbrought ? { unbrought: operation.unbrought } : {}),
          // A mutation: per query of the project, whether it is asked again once the call succeeds (the project's cache).
          ...(operation.kind === 'mutation' ? { asks: asksOf(operation) } : {}),
          // A call with its own `refetch`: per query it leaves alone, the fields it shows that the result does not have.
          ...(operation.kind === 'mutation' && keptOf(operation).length ? { kept: keptOf(operation) } : {}),
          ...(operation.patch ? { patch: patchOf(operation)!.map((reach) => ({ ...reach, asks: patchAsks(reach, operation, typenamesOf) })) } : {}),
          // A mutation: what makes a cached result from before it older (a query that mounts later with one asks once).
          ...(laterOf(operation) ? { laterMount: laterOf(operation) } : {}),
          ...(withFields ? { fields: fieldsOf(operation).rows.map((row) => fieldJson(context, row)) } : {}),
          // A query with parts: what a `<Later>`'s retry of each asks, the part alone (its operation, persisted with this one) or the whole query.
          ...(operation.retries?.length ? {
            retries: operation.retries.map((way) => (way.retry
              ? { label: way.label, alone: { operation: way.retry.name, id: way.retry.id, by: way.retry.by, document: way.retry.document } }
              : { label: way.label, whole: way.whole })),
          } : {}),
        };
      })), ...unsent.map((operation) => context.unsent(operation, compiler))],
      fragments,
      // 'project' when a question needed the whole project analysed (see scope.ts).
      scope: questionScope(compiler),
    });
    return answered ? 0 : 1;
  }

  for (const operation of selected) during({ task: 'printing', operation: operation.name, file: operation.file }, () => {
    const lines = [`# ${operation.name} (${operation.kind}) in ${context.display(operation.file)}`, `# id: ${operation.id}`, ...variableLines(context, operation)];
    if (operation.typenames.length) lines.push(`# typenames: ${typenamesText(compiler.schema, operation.typenames, operation.name)}`);
    if (operation.skip) lines.push(`# not sent when ${skipCondition(operation.skip, expressionsOf(operation))}`);
    if (operation.direction === 'previous') {
      lines.push('# a feed read from its end ({ previous }): page one is the newest, loadPrevious() asks the page before the first loaded');
    }
    if (operation.feed) lines.push(`# ${feedLine(operation.feed, () => feedOperations(compiler, operation))}`);
    for (const fragment of operation.fragments) {
      const owner = ownerOf(compiler, fragment);
      const via = owner.readsFrom
        ? owner.context
          ? `, read through ${owner.readsFrom}`
          : `, what it reads from ${owner.live ? `${owner.live}, a live query of the definition ${owner.readsFrom}` : owner.signal ? `the signal ${owner.readsFrom}` : owner.definition ? `the definition ${owner.readsFrom}` : `${owner.readsFrom}()`}`
        : owner.calledBy ? `, what ${owner.calledBy.function} passes to ${owner.calledBy.as}` : '';
      const who = owner.function ? ` (${owner.function}${via})` : '';
      // A caller's reads of a hook's data, and a callback's reads of what it is called
      // with, are merged into the selection, not spread.
      const into = fragment.merged ? ` into ${fragment.into?.length ? fragment.into.join(', ') : operation.name}` : '';
      lines.push(`# ${fragment.merged ? 'merges' : 'includes'} ${fragment.name} from ${context.display(fragment.file)}${who}${into}`);
    }
    if (operation.test) lines.push('# only tests start it: not in the persisted manifest');
    for (const fragment of operation.leftOut ?? []) {
      const owner = ownerOf(compiler, fragment);
      const who = owner.function && owner.function !== '(anonymous)' ? ` (${owner.function})` : '';
      lines.push(`# leaves out ${fragment.name} from ${context.display(fragment.file)}${who}: a test reads what the app fetches and adds nothing (the config's "tests")`);
    }
    // Why a field no read selected is there is commented (never sent).
    const fields = fieldsOf(operation);
    const ignored = fields.ignoredGuards
      ? `# ${fields.ignoredGuards} field${fields.ignoredGuards === 1 ? ' is' : 's are'} fetched whatever their guard says:\n` +
        fields.guards.map(({ guard, paths }) => `#   ${ignoredGuardLine(context, guard)}: ${paths.length === 1 ? paths[0] : `${paths.length} fields`}\n`).join('')
      : '';
    const after = afterOf(operation);
    const mutationField = rootFieldsOf(operation.document)[0]?.field ?? operation.name;
    const patched = patchOf(operation);
    // A call that gives `refetch` says what is asked again, in place of the cache's rule.
    const refetched = operation.kind === 'mutation' && operation.refetch
      ? refetchLines(mutationField, operation, (queries ??= compiler.check().operations.filter((each) => each.kind === 'query')), after?.rows ?? [])
      : undefined;
    // A call that gives `remove` without `refetch`: the queries that hold a removed object are asked again too.
    const removed = operation.kind === 'mutation' && operation.removes?.length && !operation.refetch
      ? `# the call removes ${operation.removes.join(', ')}: a query that holds the removed object is asked again (request log: '${operation.removes[0]} removed')\n`
      : '';
    const later = laterMountLine(laterOf(operation));
    // A subscription whose events go into a list, or out of the lists: what each event does there.
    const events = operation.kind === 'subscription' ? eventLines(mutationField, operation) : [];
    // A query with parts: what a `<Later>`'s retry of each asks.
    const retries = (operation.retries ?? []).map((way) => `# ${retryLine(way)}\n`).join('');
    const asked = (refetched ? `${[...refetched, ...keptLines(keptOf(operation))].join('\n')}\n` : after ? `${[...afterMutationLines(mutationField, after.rows, after.others, after.cache), ...askFewer(after.rows)].join('\n')}\n` : '') + removed +
      events.map((line) => `${line}\n`).join('') +
      (patched?.length ? `${patchLines(mutationField, patched, operation, typenamesOf).join('\n')}\n` : '') + later.map((line) => `${line}\n`).join('') + retries;
    console.log(`${lines.join('\n')}\n${fields.annotated.trimEnd()}\n${ignored}# why each field: tactiql print ${operation.name} --json --fields\n${asked}`);
    if (operation.optimized) console.log(`# sent after query optimization\n${operation.sent}\n`);
    // With `fragmentArguments: 'native'` the persisted document differs from what the client sends.
    if (operation.persistedDocument !== operation.sent) {
      console.log(`# persisted (fragment arguments)\n${operation.persistedDocument}`);
    }
  });
  for (const operation of unsent) {
    // Never sent: each query that selects page one has a pages operation of its own.
    const routes = routesOf(compiler, operation);
    const lines = [`# ${operation.name} (${operation.kind}) in ${context.display(operation.file)}`, '# never sent', ...variableLines(context, operation)];
    lines.push(`# ${feedLine(operation.feed, () => feedOperations(compiler, operation))}`);
    lines.push(routes.length ? `# its pages operations: ${routes.join(', ')}` : '# no query selects its page one');
    console.log(`${lines.join('\n')}\n`);
  }
  for (const fragment of fragments) {
    const into = fragment.into ? `: its fields are in ${fragment.into.join(', ')}` : '';
    const merged = fragment.mergedInto
      ? fragment.context
        ? ` (read through ${fragment.context}, merged into the query of every provider${into}; not sent as a fragment)`
        : fragment.signal
          ? ` (read from the signal ${fragment.mergedInto}, merged into the query it reads from${into}; not sent as a fragment)`
          : ` (merged into the query of ${fragment.definition ? `the definition ${fragment.mergedInto}` : `${fragment.mergedInto}()`}${fragment.live ? `, read from the live query ${fragment.live}` : ''}${into}; not sent as a fragment)`
      : fragment.calledBy
        ? ` (merged where ${fragment.calledBy.function} calls ${fragment.calledBy.as}${into}; not sent as a fragment)`
        : fragment.into ? ` (merged where it is spread${into}; not sent as a fragment)` : '';
    if (fragment.inlinedIn) {
      console.log(`# ${fragment.name} in ${fragment.file}, inlined in ${fragment.inlinedIn.join(', ')} (as written)\n${fragment.document}\n`);
      if (!fragment.sent.length) continue;
    }
    if (merged || !fragment.sent.length) {
      const unused = merged ? '' : ' (no operation includes it yet; as written)';
      console.log(`# ${fragment.name} in ${fragment.file}${merged}${unused}\n${fragment.document}\n`);
      continue;
    }
    for (const { document, operations } of fragment.sent) {
      console.log(`# ${fragment.name} in ${fragment.file}, as ${operations.join(', ')} send${operations.length > 1 ? '' : 's'} it\n${document}\n`);
    }
  }
  if (opportunities) {
    for (const { field, operations } of opportunities.sharedRoots) {
      console.log(`# ${operations.join(', ')} ask for ${field}. Consider sharing a definition if the values, timing, cache policy and error boundaries agree.`);
    }
    for (const { operation, field, readBy, otherReaders } of opportunities.readerLists) {
      console.log(`# ${operation} fetches ${field} for ${otherReaders.join(', ')} because ${readBy.join(', ')} ${readBy.length === 1 ? 'reads' : 'read'} it. Consider separate definitions if the list is expensive.`);
    }
    if (!opportunities.sharedRoots.length && !opportunities.readerLists.length) console.log('# No matching roots or lists specific to some readers among the selected queries.');
  }
  if (!selected.length && !unsent.length && !fragments.length) context.log('No operations or fragments match.');
  if (withFields && answered && errors.length) context.log(`${errors.length} error(s) in modules these operations are not built from: tactiql check`);
  return answered ? 0 : 1;
}

/** Where a directive variable's value comes from, as `print` says it. */
function directiveSource(variable: NonNullable<LinkedOperation['directiveVariables']>[number]): string {
  return `directives.${variable.directive}.${variable.argument}`;
}

/** An operation's variables, as `print` comments them: its own, then those of the config's operation directives. */
function variableLines(context: Context, operation: Pick<LinkedOperation, 'variables' | 'directiveVariables'>): string[] {
  const directives = (operation.directiveVariables ?? []).map((variable) =>
    `# $${variable.name}: ${variable.type} = ${directiveSource(variable)}, from connect({ directives }) (the config's operationDirectives)`);
  return [...ownVariableLines(context, operation.variables), ...directives];
}

function ownVariableLines(context: Context, variables: LinkedOperation['variables']): string[] {
  return variables.map((variable) => {
    // An ambient value: computed where the query starts, read where the fragment is.
    // Printed as the query computes it, by the names its modules export; the reader's own text, when it differs, too.
    const computed = variable.ambient ? ambientText(variable.ambient) : variable.expr;
    const as = computed !== variable.expr ? ` as \`${variable.expr}\`` : '';
    const ambient = variable.ambient ? ` (ambient, read${as} in ${context.display(variable.ambient.file)})` : '';
    return `# $${variable.name}: ${variable.type} = ${computed}${ambient}`;
  });
}

/**
 * The definitions of a fragment in an operation's document: itself, or its
 * specializations (`Name_<hash>`) when it takes arguments.
 */
function sentDefinitions(document: string, name: string): string[] {
  const escaped = name.replace(/[$]/g, '\\$&');
  const head = new RegExp(`^fragment ${escaped}(?:_[0-9a-f]{8,})? on `);
  return document.split(/\n+(?=fragment )/).filter((part) => head.test(part)).map((part) => part.trimEnd());
}

function explainRead(context: Context, compiler: Compiler, spec: string | undefined, brief: boolean): number {
  // `Todo.text`: a position always has a line (`:5`), and a module a file extension.
  if (spec && /^[_A-Za-z]\w*\.[_A-Za-z]\w*$/.test(spec) && !/\.[cm]?[jt]sx?$/.test(spec)) return explainField(context, compiler, spec);
  const match = spec && /^(.*?):(\d+)(?::(\d+))?$/.exec(spec);
  if (!match) throw new UsageError(`Expected <file>:<line> or <file>:<line>:<column>, like src/TodoItem.tsx:5:20, or a field, like Todo.text.\n\n${help('why')}`);
  const [, file, line, column] = match;
  const [path] = modules(context, compiler, [file!]);
  // A line past the end is a usage problem, as a file that is not there.
  // As an editor counts them: a last newline starts no line of its own.
  const lines = (compiler.analyze(path!)?.sourceText.replace(/\n$/, '') ?? '').split('\n').length;
  if (Number(line) < 1 || Number(line) > lines) throw new UsageError(`${context.display(path!)} has ${lines} line${lines === 1 ? '' : 's'}: line ${line} is past its end.`);
  const results = column === undefined ? whyLine(compiler, path!, Number(line))! : [why(compiler, path!, Number(line), Number(column))!];
  const diagnostics = [...new Set(results.flatMap((result) => result.diagnostics))];
  const ok = !diagnostics.some((diagnostic) => diagnostic.severity === 'error');
  // A line without reads: what is on it instead, first the reads the compiler does not follow (through a value typed any).
  const calls = column === undefined && !results.length ? callsOnLine(compiler, path!, Number(line))! : [];
  const untyped = column === undefined && !results.length ? untypedReadsOnLine(compiler, path!, Number(line)) : [];
  // A guard at the position that an operation does not keep: what it does not decide.
  const guarded = guardedFields(compiler, path!, Number(line), column === undefined ? undefined : Number(column));
  const guardedJson = guarded.length ? { guarded: guarded.map((entry) => ({ ...entry, guard: displayGuard(context, entry.guard), fields: entry.fields.map((field) => ({ ...field, file: context.display(field.file) })) })) } : {};
  if (brief) {
    const rows = results.flatMap((result) => briefRows(result, (file) => context.display(file)));
    if (context.json) {
      context.emit({
        ok,
        diagnostics: context.diagnostics(diagnostics),
        file: context.display(path!),
        reads: rows,
        ...(untyped.length ? { untyped } : {}),
        ...(calls.length ? { calls } : {}),
        ...guardedJson,
        scope: questionScope(compiler),
      });
    } else {
      const where = `${context.display(path!)}:${line}`;
      if (!results.length && !guarded.length) console.log(untyped.length ? formatUntyped(where, untyped) : formatCalls(where, calls));
      if (guarded.length) console.log(formatGuarded(context, guarded));
      for (const row of rows) {
        const at = row.kind === 'argument'
          ? row.variable ? `${row.operation} $${row.variable.name} = ${row.variable.expr}${row.ambient ? ' (ambient)' : ''}` : `${row.operation} ${row.literal}`
          : row.operation ? `${row.operation} data.${row.path}` : row.path ? `(no operation) ${row.path}` : '';
        const lost = row.lost ? `lost at ${row.lost.file ? `${row.lost.file}:` : ''}${row.lost.line}:${row.lost.column} ${row.lost.text}` : '';
        console.log([`${row.line}:${row.column}`, row.text, row.kind, at, row.when ? `when ${row.when}` : '', lost].filter(Boolean).join('  '));
      }
      context.report(diagnostics);
    }
    return ok ? 0 : 1;
  }
  if (context.json) {
    if (column === undefined) {
      context.emit({
        ok,
        diagnostics: context.diagnostics(diagnostics),
        file: context.display(path!),
        line: Number(line),
        reads: results.map((result) => ({ line: result.line, column: result.column, ...whyJson(context, result) })),
        ...(untyped.length ? { untyped } : {}),
        ...(calls.length ? { calls } : {}),
        ...guardedJson,
        scope: questionScope(compiler),
      });
    } else {
      context.emit({ ok, diagnostics: context.diagnostics(diagnostics), ...whyJson(context, results[0]!), ...guardedJson, scope: questionScope(compiler) });
    }
  } else {
    const where = `${context.display(path!)}:${line}`;
    const guards = guarded.length ? formatGuarded(context, guarded) : '';
    if (!results.length) console.log(guards || (untyped.length ? formatUntyped(where, untyped) : formatCalls(where, calls)));
    else if (column !== undefined && results[0]!.kind === 'none' && guards) console.log(guards);
    else console.log([...results.map((result) => formatWhy(context, result)), ...(guards ? [guards] : [])].join('\n\n'));
    context.report(diagnostics);
  }
  return ok ? 0 : 1;
}

/**
 * `why Type.field`: every read of the field in the project and the operations that fetch it because of each, from the
 * compiler's `fieldReads`. Exit 0, also when nothing reads it; 2 when the schema has no such type or field.
 */
function explainField(context: Context, compiler: Compiler, coordinate: string): number {
  let reads: FieldRead[];
  try {
    reads = fieldReads(compiler, coordinate);
  } catch (error) {
    if (error instanceof UnknownCoordinate) throw new UsageError(error.message, 'usage', undefined, error.nearest);
    throw error;
  }
  if (context.json) {
    context.emit({
      ok: true,
      diagnostics: [],
      coordinate,
      reads: reads.map((read) => fieldReadJson(context, read)),
    });
    return 0;
  }
  const asked = schemaCoordinate(compiler, coordinate);
  const deprecated = compiler.schema.field(asked.type, asked.field)?.deprecationReason;
  if (deprecated != null) console.log(`${asked.type}.${asked.field} is deprecated: ${deprecated}`);
  if (!reads.length) console.log(`Nothing in the project reads ${coordinate}.`);
  for (const read of reads) console.log(fieldReadLine(context, read, [coordinate]));
  return 0;
}

/** How many of a thing: `1 read`, `3 reads`. */
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** The most places `usage` lists in text under "Not known"; `--json` has them all. */
const USAGE_SITES = 20;

/**
 * `tactiql usage [Type...]`: what the app fetches of the schema (`schemaUsage`), for the API's owner. Exit 0; with
 * `--unused`, 1 while places the compiler cannot follow may read fields it would list (the list is incomplete); 2 for
 * a type the schema does not have.
 */
function usageCommand(context: Context, compiler: Compiler, types: readonly string[], options: { unused: boolean; deprecated: boolean }): number {
  if (options.unused && options.deprecated) throw new UsageError('Give --unused or --deprecated, not both: each is a list of its own.');
  let usage: SchemaUsage;
  try {
    usage = schemaUsage(compiler, types.length ? types : undefined);
  } catch (error) {
    if (error instanceof UnknownType) throw new UsageError(error.message, 'usage', undefined, error.nearest);
    throw error;
  }
  const incomplete = usage.notKnown.length > 0;
  const status = options.unused && incomplete ? 1 : 0;
  const place = (site: { file: string; line: number; column: number }) => `${context.display(site.file)}:${site.line}:${site.column}`;
  if (context.json) {
    context.emit({
      ok: status === 0,
      diagnostics: [],
      scope: "fetched by this app's operations",
      types: usage.types,
      fetched: usage.fetched,
      unused: usage.unused,
      deprecated: usage.deprecated.map((entry) => ({ ...entry, reads: entry.reads.map((read) => ({ ...read, file: context.display(read.file) })) })),
      notKnown: usage.notKnown.map((site) => ({ ...site, file: context.display(site.file) })),
      incomplete,
    });
    return status;
  }
  const lines: string[] = [];
  const byType = <T extends { type: string; field: string }>(entries: readonly T[], line: (entry: T, width: number) => string) => {
    let type: string | undefined;
    const width = Math.max(0, ...entries.map((entry) => entry.field.length));
    for (const entry of entries) {
      if (entry.type !== type) lines.push(entry.type);
      type = entry.type;
      lines.push(`  ${line(entry, width)}`.trimEnd());
    }
  };
  const scope = `${count(usage.types.length, 'type')}; other clients of the API are not seen`;
  if (options.unused) {
    if (incomplete) lines.push(`Incomplete: ${count(usage.notKnown.length, 'place')} the compiler cannot follow may read fields of these types (Not known, below).`);
    lines.push(`Fields no operation of this app fetches, of the types it fetches (${scope}):`, '');
    if (!usage.unused.length) lines.push('None: every field of these types is fetched.');
    byType(usage.unused, (entry, width) => {
      const notes = [
        ...(entry.deprecated !== undefined ? ['deprecated'] : []),
        ...(entry.mayBeReadAt ? [`may be read at ${place(usage.notKnown[entry.mayBeReadAt[0]!]!)}${entry.mayBeReadAt.length > 1 ? ` and ${entry.mayBeReadAt.length - 1} more` : ''}`] : []),
      ];
      return `${entry.field.padEnd(width)}  ${notes.join(' · ')}`;
    });
  } else if (options.deprecated) {
    lines.push(`Deprecated fields fetched by this app's operations (${scope}):`, '');
    if (!usage.deprecated.length) lines.push('None.');
    for (const entry of usage.deprecated) {
      lines.push(`${entry.type}.${entry.field}: ${entry.reason} (${count(entry.operations.length, 'operation')})`);
      if (!entry.reads.length) lines.push(entry.key ? '  fetched as a key field; nothing in the code reads it' : '  nothing in the code reads it (tactiql print --json --fields says why it is fetched)');
      for (const read of entry.reads) lines.push(`  ${place(read)}  ${read.text}`);
    }
  } else {
    lines.push(`Fields fetched by this app's operations (${scope}):`, '');
    byType(usage.fetched, (entry, width) => {
      const why = entry.reads ? `${count(entry.reads, 'read')} in ${count(entry.modules, 'module')}` : entry.key ? 'key, no read' : 'no read (tactiql print --json --fields says why)';
      return `${entry.field.padEnd(width)}  ${[why, count(entry.operations.length, 'operation'), ...(entry.deprecated !== undefined ? ['deprecated'] : [])].join(' · ')}`;
    });
  }
  if (incomplete) {
    lines.push('', `Not known: ${count(usage.notKnown.length, 'place')} where schema data goes that the compiler cannot follow; any field of these types may be read there:`);
    for (const site of usage.notKnown.slice(0, USAGE_SITES)) lines.push(`  ${place(site)}  ${site.types.join(', ') || '?'}  ${site.code ? `${site.code} ` : ''}${site.message}`);
    if (usage.notKnown.length > USAGE_SITES) lines.push(`  and ${usage.notKnown.length - USAGE_SITES} more (--json lists them; tactiql check shows each)`);
  }
  console.log(lines.join('\n'));
  return status;
}

/** The reads on a line the compiler does not follow, and the diagnostic on the type of what they read from. */
function formatUntyped(where: string, untyped: readonly WhyUntyped[]): string {
  return untyped.map((read) =>
    `${where}:${read.column}: ${read.text}: not followed: "${read.name}" is typed any where it is declared (${read.code} at ${read.at.line}:${read.at.column}), ` +
      'so the fields read from it are not fetched. Type it as that diagnostic says: tactiql check shows it.').join('\n');
}

/**
 * What a guard does not decide (`guardedAt`): `"open" (src/List.tsx:26) is not kept by the
 * query (declared at line 24, after startQuery()): query List fetches, whatever it says: ...`.
 */
function formatGuarded(context: Context, guarded: readonly WhyGuarded[]): string {
  const lines: string[] = [];
  const byGuard = new Map<string, WhyGuarded[]>();
  for (const entry of guarded) {
    const key = `${entry.guard.file}:${entry.guard.start}`;
    byGuard.set(key, [...(byGuard.get(key) ?? []), entry]);
  }
  for (const entries of byGuard.values()) {
    const { guard } = entries[0]!;
    const given = guard.passed ? `, given ${guard.passed.text} at ${context.display(guard.passed.file)}:${guard.passed.line}` : '';
    lines.push(`${context.display(guard.file)}:${guard.line}:${guard.column}: "${guard.text}" is a guard the query cannot compute where it starts (${guard.why}${given}).${lateHint(guard.why)}`);
    for (const entry of entries) {
      const every = entry.guard.list ? ` for every item of ${entry.guard.list}` : '';
      const shown = entry.fields.slice(0, 6).map((field) => field.path);
      const more = entry.fields.length > shown.length ? `, and ${entry.fields.length - shown.length} more` : '';
      lines.push(`  query ${entry.operation} fetches${every}, whatever it says: ${shown.join(', ')}${more}`);
    }
  }
  return lines.join('\n');
}

/**
 * State declared after the call that starts the query looks like state declared before it,
 * and does something else: said where `why` names such a guard.
 */
function lateHint(why: string): string {
  const late = /^declared at line \d+, after (.+)$/.exec(why);
  return late ? ` Declared before ${late[1]}, it would be @include: fetched only while it holds, and the query asked again when it changes.` : '';
}

/** What `why` says about a line without reads: its calls, or that there is nothing. */
function formatCalls(where: string, calls: readonly WhyCall[]): string {
  if (!calls.length) return `${where}: no read of schema data on this line.`;
  return [`${where}: no read of schema data on this line. Its calls:`, ...calls.map((call) => `  ${call.line}:${call.column} ${call.text}: ${call.note}.`)].join('\n');
}

interface BriefRow {
  line: number;
  column: number;
  text: string;
  kind: WhyResult['kind'];
  /** The operation that includes the read; null when none does (yet) or it is untraced. */
  operation: string | null;
  /** The response path in the operation's data, or in its fragment when no operation includes it. */
  path: string | null;
  /** For an untraced read: the expression the compiler could not follow. */
  lost?: { file?: string; text: string; line: number; column: number };
  /** For an argument expression: the variable it is sent as, with the expression computing it where the query starts. */
  variable?: { name: string; type: string; expr: string };
  /** For an argument expression folded into the document: the literal. */
  literal?: string;
  /** For an ambient value: computed by every operation including the fragment, where it starts. */
  ambient?: true;
  /** When the operation fetches the read (see `formatConditions`); absent when always. */
  when?: string;
}

/** `why --brief` rows of argument expressions: `operation` is the one whose variable (`path`: `$n`) it becomes. */
function argumentRows(result: WhyResult): BriefRow[] {
  return result.arguments.map((argument) => ({
    line: argument.line,
    column: argument.column,
    text: argument.text,
    kind: 'argument' as const,
    operation: argument.root.name,
    path: argument.variable ? `$${argument.variable.name}` : argument.ambient ? `$${argument.ambient.name}` : null,
    ...(argument.ambient
      ? { variable: argument.ambient, ambient: true as const }
      : argument.variable ? { variable: argument.variable } : { literal: argument.literal! }),
  }));
}

/** `why --brief`: a read as one row per operation that includes it. */
function briefRows(result: WhyResult, display: (file: string) => string): BriefRow[] {
  if (result.kind === 'argument') return argumentRows(result);
  return [...readRows(result, display), ...argumentRows(result)];
}

function readRows(result: WhyResult, display: (file: string) => string): BriefRow[] {
  // The position asked about: on a line, each read's name.
  const base = { line: result.line, column: result.column, text: result.read?.text ?? '', kind: result.kind };
  if (result.kind === 'untraced') {
    const lost = result.untraced?.lost ?? result.untraced;
    const file = lost && 'file' in lost && lost.file !== result.file ? { file: display(lost.file) } : {};
    return [{ ...base, operation: null, path: null, ...(lost ? { lost: { ...file, text: lost.text, line: lost.line, column: lost.column } } : {}) }];
  }
  if (result.kind === 'none') return [{ ...base, operation: null, path: null }];
  const rows = new Map<string, BriefRow>();
  for (const inclusion of result.operations) {
    const path = inclusion.path.join('.');
    const when = formatConditions(inclusion.conditions);
    rows.set(`${inclusion.operation.name} ${path}`, { ...base, operation: inclusion.operation.name, path, ...(when ? { when } : {}) });
  }
  if (!rows.size) {
    for (const landing of [...result.landings, ...result.selectedAt]) {
      const path = `${landing.root.name}.${landing.path.join('.')}`;
      rows.set(path, { ...base, operation: null, path });
    }
  }
  return rows.size ? [...rows.values()] : [{ ...base, operation: null, path: null }];
}

function whyJson(context: Context, result: WhyResult) {
  const landing = <T extends { root: { file: string } }>(value: T) => ({ ...value, root: { ...value.root, file: context.display(value.root.file) } });
  return {
    kind: result.kind,
    read: result.read && {
      field: result.read.field,
      text: result.read.text,
      range: context.positions.range(result.file, result.read.start, result.read.end),
    },
    landings: result.landings.map(landing),
    operations: result.operations.map((inclusion) => ({
      ...inclusion,
      operation: { ...inclusion.operation, file: context.display(inclusion.operation.file) },
      ...(inclusion.bound ? { limits: boundLine(inclusion.bound) } : {}),
      ...(inclusion.dropped ? { dropped: inclusion.dropped.map((guard) => displayGuard(context, guard)) } : {}),
      conditions: inclusion.conditions.map((conditions) =>
        conditions.map((condition) => ({
          ...condition,
          sources: condition.sources.map(({ file, text, start, end }) => ({ file: context.display(file), text, range: context.positions.range(file, start, end) })),
        })),
      ),
    })),
    untraced: result.untraced && {
      ...result.untraced,
      ...(result.untraced.lost ? { lost: { ...result.untraced.lost, file: context.display(result.untraced.lost.file) } } : {}),
    },
    selectedAt: result.selectedAt.map((site) => ({ ...landing(site), file: context.display(site.file) })),
    nearest: result.nearest,
    ...(result.arguments.length ? { arguments: result.arguments } : {}),
  };
}

/**
 * A guard an operation drops, as `print` and `why` say it: `for every item of todos whatever
 * "todo.done" says (query data, src/List.tsx:14), around <Details todo={todo} />`.
 */
function ignoredGuardLine(
  context: Context,
  guard: { text: string; file: string; line: number; why: string; list?: string | undefined; site?: { text: string } | undefined; around?: { text: string; spread?: string } | undefined; passed?: { text: string; file: string; line: number } | undefined },
): string {
  const every = guard.list ? `for every item of ${guard.list} ` : '';
  const site = guard.site?.text ?? (guard.around?.spread !== undefined ? guard.around.text : undefined);
  const where = `${context.display(guard.file)}:${guard.line}`;
  const why = guard.passed ? `${where}, given ${guard.passed.text} at ${context.display(guard.passed.file)}:${guard.passed.line}: ${guard.why}` : `${guard.why}, ${where}`;
  return `fetched ${every}whatever "${guard.text}" says (${why})${site ? `, around ${site}` : ''}`;
}

/** A guard's files (its own, the site's, where its value is passed) as the CLI shows them. */
function displayGuard<T extends { file: string; site?: { file: string } | undefined; around?: { file: string } | undefined; passed?: { file: string } | undefined }>(context: Context, guard: T): T {
  return {
    ...guard,
    file: context.display(guard.file),
    ...(guard.site ? { site: { ...guard.site, file: context.display(guard.site.file) } } : {}),
    ...(guard.around ? { around: { ...guard.around, file: context.display(guard.around.file) } } : {}),
    ...(guard.passed ? { passed: { ...guard.passed, file: context.display(guard.passed.file) } } : {}),
  };
}

/** A row of `print --json --fields`, its files as the CLI shows them. */
function fieldJson(context: Context, row: FieldRow) {
  const display = <T extends { file: string }>(value: T): T => ({ ...value, file: context.display(value.file) });
  return {
    ...row,
    because: row.because.map((entry) =>
      'file' in entry ? { ...display(entry), ...(entry.ignoredGuard ? { ignoredGuard: displayGuard(context, entry.ignoredGuard) } : {}) } : entry),
  };
}

/** What each argument expression becomes: `limit: p.n` is `$n` of the query, computed as `p.n` where it starts. */
function formatArguments(result: WhyResult): string[] {
  return result.arguments.map((argument) => {
    const at = `  ${argument.line}:${argument.column} ${argument.text} (argument ${argument.argument})`;
    const root = `${argument.root.kind} ${argument.root.name}`;
    if (argument.literal !== undefined) return `${at}: a constant, written into the document of ${root} as ${argument.literal}`;
    if (argument.ambient) {
      const { name, type, expr } = argument.ambient;
      return `${at}: ambient, $${name}: ${type} of ${root}; every query including it computes it where it starts, as: ${expr}`;
    }
    const variable = argument.variable!;
    return `${at}: variable $${variable.name}: ${variable.type} of ${root}, computed where it starts as: ${variable.expr}`;
  });
}

function formatWhy(context: Context, result: WhyResult): string {
  const where = `${context.display(result.file)}:${result.line}:${result.column}`;
  const text = formatWhyRead(context, result, where);
  return result.arguments.length ? [text, ...formatArguments(result)].join('\n') : text;
}

function formatWhyRead(context: Context, result: WhyResult, where: string): string {
  const lines: string[] = [];
  const operations = () => {
    for (const inclusion of result.operations) {
      // A fragment spread through a component loaded lazily says so at that hop: `Details_todo (through lazy(() => import('./Details')))`.
      const hop = (name: string) => {
        const lazy = inclusion.through?.find((each) => each.fragment === name);
        return lazy ? `${name} (through ${lazy.call})` : name;
      };
      const via = inclusion.via.length ? ` via ${inclusion.via.map(hop).join(' → ')}` : '';
      lines.push(`  in ${inclusion.operation.kind} ${inclusion.operation.name}${via}: data.${inclusion.path.join('.')}`);
      // Under lists: how many objects it is fetched for, as an editor's hover says it.
      if (inclusion.bound) lines.push(`    ${boundLine(inclusion.bound)}`);
      if (inclusion.test) {
        lines.push(`    a test's read: it adds nothing to the app's ${inclusion.operation.kind} (the config's "tests"), which ${inclusion.test.fetched ? 'fetches it' : 'does not fetch it: TACTIQL1320'}`);
      }
      if (inclusion.sent) lines.push(`    sent with ${inclusion.sent.join(', ')}`);
      if (inclusion.part) {
        lines.push(inclusion.part.first
          ? `    inside <Later> (part ${inclusion.part.label}), but it comes with the first part: it is also read outside <Later>`
          : `    arrives with part ${inclusion.part.label} (<Later>), after the first part`);
      }
      if (inclusion.key) {
        lines.push(`    under ${inclusion.key.key}, the key of its own of the site at ${inclusion.key.site} (${inclusion.key.why}); the compiler passes it in $tactiql`);
      }
      for (const guard of inclusion.dropped ?? []) lines.push(`    ${ignoredGuardLine(context, guard)}${lateHint(guard.why)}`);
      if (!inclusion.conditions.length) continue;
      lines.push(`    fetched only when ${formatConditions(inclusion.conditions)}`);
      for (const condition of new Map(inclusion.conditions.flat().map((condition) => [condition.variable, condition])).values()) {
        const sources = condition.sources.map((source) => `"${source.text}" (${context.display(source.file)}:${source.line}:${source.column})`);
        lines.push(`      $${condition.variable} = ${condition.expr}${sources.length ? `, from ${sources.join(', ')}` : ''}`);
      }
    }
  };
  switch (result.kind) {
    case 'argument':
      return `${where}: an argument expression, not a read of schema data:`;
    case 'none': {
      const nearest = result.nearest
        ? ` The nearest read on line ${result.nearest.line} is "${result.nearest.text}" at column ${result.nearest.column}.`
        : ` Line ${result.line} has no reads of schema data.`;
      return `${where}: no read of schema data at this position.${nearest}`;
    }
    case 'untraced':
      lines.push(
        `${where}: ${result.read!.text}`,
        `  "${result.read!.field}" is not fetched: the compiler cannot follow "${result.untraced!.text}" ` +
          `(${result.untraced!.line}:${result.untraced!.column}) back to a query or a parameter.`,
      );
      const lost = result.untraced!.lost;
      if (lost) {
        const file = lost.file === result.file ? '' : `${context.display(lost.file)}:`;
        lines.push(`  It is lost at "${lost.text}" (${file}${lost.line}:${lost.column}); the error there says why.`);
      }
      return lines.join('\n');
    case 'structural':
      lines.push(
        `${where}: ${result.read!.text}`,
        `  not schema-typed here: "${result.read!.field}" is read on a plain object type. It is selected where schema data is passed in:`,
      );
      for (const site of result.selectedAt) {
        lines.push(
          `  ${context.display(site.file)}:${site.line}:${site.column} ${site.text}: selects ${site.on}.${site.field} ` +
            `in ${site.root.kind} ${site.root.name} at ${site.path.join('.')}`,
        );
      }
      operations();
      return lines.join('\n');
    case 'read':
      lines.push(`${where}: ${result.read!.text}`);
      for (const landing of result.landings) {
        const passed = landing.structural ? ' (named by the type it is passed to)' : '';
        const state = landing.state
          ? `, read through state "${landing.state.name}" (${landing.state.line}:${landing.state.column}): fetched whatever the read's conditions, since it may hold an object of an earlier render`
          : '';
        lines.push(
          `  selects ${landing.on}.${landing.field}${passed} in ${landing.root.kind} ${landing.root.name} ` +
            `(${context.display(landing.root.file)}) at ${landing.path.join('.')}${state}`,
        );
      }
      if (!result.operations.length) lines.push('  no operation includes it yet: nothing renders this with query data.');
      operations();
      return lines.join('\n');
  }
}

export type { Context };

/** The source expression of each variable of an operation, by name. */
function expressionsOf(operation: LinkedOperation): Map<string, string> {
  return new Map(operation.variables.map((variable) => [variable.name, variable.expr]));
}
