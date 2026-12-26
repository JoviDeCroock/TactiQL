/**
 * Diagnostics: their codes, what one holds, how it is written out, and the registry of codes with
 * their recipes.
 */
import { readSourceText, sourceText } from '../shared/source-text.ts';
import type { Topic } from './topics.ts';
import { registry1000 } from './registry-1000.ts';
import { registry1008 } from './registry-1008.ts';
import { registry1040 } from './registry-1040.ts';
import { registry1100 } from './registry-1100.ts';
import { registry1135 } from './registry-1135.ts';
import { registry1300 } from './registry-1300.ts';
import { registry2000 } from './registry-2000.ts';

/**
 * `error`: the code does not do what it reads as; the build fails. `warning`: it works, and
 * does something it likely does not mean to. `note`: it works as written, at a cost a reader
 * does not see (a guard the query cannot keep, say); a build or `check` with notes passes.
 */
export type Severity = 'error' | 'warning' | 'note';

/** A second place a diagnostic points at, such as the first of two conflicting spreads. */
export interface RelatedLocation {
  file: string;
  start: number;
  end: number;
  line: number;
  column: number;
  message: string;
}

export interface TextEdit {
  file: string;
  /** UTF-16 offsets into the file's text; an insertion has `start === end`. */
  start: number;
  end: number;
  text: string;
}

/** A machine-applicable fix: apply every edit and the diagnostic goes away. */
export interface Fix {
  description: string;
  edits: TextEdit[];
  /**
   * A guess, not what the code means (TACTIQL1019's nearest field: `total` for `totals` changes what a chart shows): a
   * person or an agent chooses it. Nothing applies it unasked; `tactiql check --fix` lists it and leaves it.
   */
  suggested?: boolean | undefined;
}

export interface Diagnostic {
  severity: Severity;
  code: string;
  message: string;
  file: string;
  /** UTF-16 offsets into the file's text. */
  start: number;
  end: number;
  line: number;
  column: number;
  /** Short name of the code, from the registry. */
  title?: string | undefined;
  /** How to fix it: the call site's own advice, or the chosen recipe. */
  help?: string | undefined;
  /**
   * The id of the registry's recipe for this cause (`tactiql explain <code>` lists them all):
   * the place that reports a code with several causes names the one that fixes it.
   */
  recipe?: string | undefined;
  /**
   * The recipe's before and after written for this site (and a line after them): the help shows
   * them in place of the registry's, and `--json` gives them as the recipe's, so both show one example.
   */
  example?: { before: string; after: string; note?: string | undefined } | undefined;
  related?: RelatedLocation[] | undefined;
  /** Only where the fix is unambiguous. */
  fix?: Fix | undefined;
}

export const codes = {
  untraceable: 'TACTIQL1001',
  argsNotCalled: 'TACTIQL1002',
  argsNotLiteral: 'TACTIQL1003',
  notHoistable: 'TACTIQL1004',
  dynamicInFragment: 'TACTIQL1005',
  slotNotTraceable: 'TACTIQL1007',
  typeCondition: 'TACTIQL1008',
  notKnownWhenSent: 'TACTIQL1009',
  executorNotCalled: 'TACTIQL1010',
  missingArgument: 'TACTIQL1011',
  unknownArgument: 'TACTIQL1012',
  computedKey: 'TACTIQL1013',
  responseKeyCollision: 'TACTIQL1014',
  guardNotHoistable: 'TACTIQL1015',
  structuralArguments: 'TACTIQL1016',
  structuralDepth: 'TACTIQL1017',
  callbackData: 'TACTIQL1018',
  misspeltField: 'TACTIQL1019',
  orphanReads: 'TACTIQL1020',
  tooManyPassedThrough: 'TACTIQL1040',
  callbackUnbound: 'TACTIQL1055',
  callbackReturn: 'TACTIQL1056',
  pagesCallbacks: 'TACTIQL1060',
  startInPages: 'TACTIQL1061',
  queryRootEscapes: 'TACTIQL1062',
  pagesShape: 'TACTIQL1063',
  pageReadsNothing: 'TACTIQL1064',
  pageParameterData: 'TACTIQL1065',
  refetchTarget: 'TACTIQL1066',
  optimisticLiteral: 'TACTIQL1070',
  optimisticKey: 'TACTIQL1071',
  optimisticTypename: 'TACTIQL1072',
  optimisticArguments: 'TACTIQL1073',
  optimisticList: 'TACTIQL1074',
  optimisticTarget: 'TACTIQL1075',
  impossibleType: 'TACTIQL1085',
  definitionPlacement: 'TACTIQL1090',
  definitionShape: 'TACTIQL1091',
  definitionReads: 'TACTIQL1092',
  startInDefinition: 'TACTIQL1093',
  duplicateDefinition: 'TACTIQL1094',
  notADefinition: 'TACTIQL1095',
  serializedData: 'TACTIQL1096',
  adhocCallback: 'TACTIQL1097',
  watchListener: 'TACTIQL1098',
  streamUse: 'TACTIQL1099',
  errorsWithoutPartial: 'TACTIQL1100',
  rootGuardNotDecided: 'TACTIQL1101',
  queryOutsideComponent: 'TACTIQL1102',
  fixtureNeedsMock: 'TACTIQL1110',
  apiMethodNotCalled: 'TACTIQL1120',
  optimisticPatch: 'TACTIQL1125',
  removeTarget: 'TACTIQL1126',
  insertTarget: 'TACTIQL1127',
  insertArguments: 'TACTIQL1128',
  insertValue: 'TACTIQL1129',
  insertFeedUnchecked: 'TACTIQL1276',
  pagesBothWays: 'TACTIQL1295',
  insertAt: 'TACTIQL1296',
  insertAskedAnyway: 'TACTIQL1360',
  eventRead: 'TACTIQL1361',
  eventObject: 'TACTIQL1362',
  insertCounted: 'TACTIQL1363',
  eventCounted: 'TACTIQL1364',
  ambientNotExported: 'TACTIQL1135',
  ambientContext: 'TACTIQL1136',
  ambientProvider: 'TACTIQL1137',
  ambientContextOutsideRender: 'TACTIQL1138',
  contextData: 'TACTIQL1139',
  livePlacement: 'TACTIQL1145',
  liveArgument: 'TACTIQL1146',
  liveOption: 'TACTIQL1147',
  liveHandoff: 'TACTIQL1148',
  liveOwnResult: 'TACTIQL1149',
  feedDefinitionUse: 'TACTIQL1150',
  hookInServerComponent: 'TACTIQL1185',
  connectPerProcess: 'TACTIQL1186',
  visitorWithoutVisitor: 'TACTIQL1270',
  privateCacheNotPrefetched: 'TACTIQL1271',
  helperOnScalar: 'TACTIQL1161',
  typedAny: 'TACTIQL1160',
  nestedNoRefetchPath: 'TACTIQL1165',
  refetchFromType: 'TACTIQL1166',
  nestedCapture: 'TACTIQL1167',
  pageDefault: 'TACTIQL1168',
  pagesSource: 'TACTIQL1169',
  pagesForeignData: 'TACTIQL1170',
  refetchConfig: 'TACTIQL1171',
  nothingRead: 'TACTIQL1175',
  castBack: 'TACTIQL1215',
  pagesSourceNullable: 'TACTIQL1235',
  connectSignalValue: 'TACTIQL1245',
  graphcacheVersion: 'TACTIQL1250',
  graphcacheUnsaid: 'TACTIQL1251',
  importCasing: 'TACTIQL1260',
  stripWithGraphcache: 'TACTIQL1261',
  fileTwoNames: 'TACTIQL1262',
  importLeavesLink: 'TACTIQL1263',
  outsideProgram: 'TACTIQL1265',
  testReadsMore: 'TACTIQL1320',
  snapshotStale: 'TACTIQL1340',
  snapshotMissing: 'TACTIQL1341',
  guardDropped: 'TACTIQL1342',
  wideKey: 'TACTIQL1343',
  laterRead: 'TACTIQL1344',
  laterDefersNothing: 'TACTIQL1345',
  laterNotBuilt: 'TACTIQL1346',
  laterNoDefer: 'TACTIQL1347',
  keyedNotHere: 'TACTIQL1348',
  keyedPerItem: 'TACTIQL1349',
  mutationPromiseMember: 'TACTIQL1350',
  wholeRead: 'TACTIQL1351',
  libraryAny: 'TACTIQL1352',
  unresolvedRuntime: 'TACTIQL1353',
  optimisticValue: 'TACTIQL1370',
  optimisticValueKept: 'TACTIQL1371',
  deprecatedRead: 'TACTIQL1372',
  stableUnderUnread: 'TACTIQL1373',
  scalarMutation: 'TACTIQL1374',
  duplicateName: 'TACTIQL2001',
  fragmentCycle: 'TACTIQL2002',
  invalidDocument: 'TACTIQL2003',
  missingFragment: 'TACTIQL2004',
  argumentConflict: 'TACTIQL2005',
  untypeableSchema: 'TACTIQL2006',
  incompleteImplementation: 'TACTIQL2007',
  unparsable: 'TACTIQL2008',
  checkerFailed: 'TACTIQL2009',
  executorKey: 'TACTIQL1030',
  reducerNotTraceable: 'TACTIQL1031',
  executorSpread: 'TACTIQL1032',
  overlappingRewrite: 'TACTIQL1033',
} as const;

export interface Recipe {
  /** Stable within its code: what a diagnostic's `recipe` names, so tools can tell causes apart. */
  readonly id: string;
  /** The situation it is for, in one line; `tactiql explain` lists it. Needed where a code has several recipes. */
  readonly when?: string;
  /** What the change does, in a few words. */
  readonly title: string;
  readonly before: string;
  readonly after: string;
  /**
   * For the test that compiles every recipe (recipes.test.ts): the module around
   * `before` and `after`, which stand where it says `{{recipe}}`. The test adds the
   * imports of the generated module. Without it, the program is the module.
   */
  readonly setup?: string;
  /** For that test: `Type.field`s the documents of `after` select, so it still does what `before` meant. */
  readonly reads?: readonly string[];
  /** The topic of the agents' guide about this cause, when it is not its code's. */
  readonly topic?: Topic;
}

export interface CodeInfo {
  readonly title: string;
  /** What to do whatever the cause, in a few words: the agent guide's table row. */
  readonly rule: string;
  /** Why tactiql needs this, in one paragraph. */
  readonly explanation: string;
  readonly recipes: readonly Recipe[];
  /** The topic of the agents' guide (`tactiql agents <topic>`) its causes belong to. */
  readonly topic?: Topic;
}

/**
 * What every code means and how to fix it, a recipe per cause. Kept apart from `codes`
 * so that call sites only ever pass a code (and, for a code with several causes, the id
 * of the recipe for theirs); a code without an entry still works, with just its message.
 * The agent guide and `tactiql explain` are generated from this.
 */
const entries = {
  ...registry1000,
  ...registry1008,
  ...registry1040,
  ...registry1100,
  ...registry1135,
  ...registry1300,
  ...registry2000,
} as const satisfies Record<string, CodeInfo>;

export const registry: Readonly<Record<string, CodeInfo>> = entries;

type Entries = typeof entries;
/** A code of the registry. */
export type Code = keyof Entries;
/** The ids of a code's recipes. */
export type RecipeId<C extends Code> = Entries[C]['recipes'][number]['id'];

/**
 * What the place that reports a code adds to the diagnostic. A code with several causes
 * has several recipes, and the place names the one for its cause; the types make it.
 */
export type Extra<C extends Code | '', Base = Pick<Diagnostic, 'fix' | 'related' | 'help'>> = Base &
  (C extends Code ? (Single<C> extends true ? { recipe?: RecipeId<C> } : { recipe: RecipeId<C> }) : { recipe?: undefined });

/** `[extra?]` for a code with one recipe (or none, for a position), `[extra]` for one with several. */
export type ExtraArgs<C extends Code | '', Base = Pick<Diagnostic, 'fix' | 'related' | 'help' | 'example'>> = C extends Code
  ? Single<C> extends true ? [extra?: Extra<C, Base>] : [extra: Extra<C, Base>]
  : [extra?: Extra<C, Base>];

/** Whether a code has one recipe, so its call sites need not choose. */
type Single<C extends Code> = Entries[C]['recipes'] extends readonly [Recipe] ? true : false;

/** Lowercase code, so `tactiql explain tactiql1001` works too. */
export function infoOf(code: string): CodeInfo | undefined {
  return registry[code.toUpperCase()];
}

/** The recipe a diagnostic names, or the only one of its code. */
export function recipeOf(diagnostic: Pick<Diagnostic, 'code' | 'recipe'>): Recipe | undefined {
  const recipes = infoOf(diagnostic.code)?.recipes ?? [];
  return diagnostic.recipe !== undefined ? recipes.find((recipe) => recipe.id === diagnostic.recipe) : recipes.length === 1 ? recipes[0] : undefined;
}

/** The topic of the agents' guide a diagnostic's cause belongs to: its recipe's, else its code's. */
export function topicOf(diagnostic: Pick<Diagnostic, 'code' | 'recipe'>): Topic | undefined {
  return recipeOf(diagnostic)?.topic ?? infoOf(diagnostic.code)?.topic;
}

export function formatRecipe(recipe: Recipe): string {
  return `${recipe.title}:\n${indent(recipe.before, '  - ')}\n${indent(recipe.after, '  + ')}`;
}

/** Every recipe of a code, each under the situation it is for. */
export function formatRecipes(info: CodeInfo): string {
  return info.recipes
    .map((recipe) => (recipe.when && info.recipes.length > 1 ? `[${recipe.id}] ${recipe.when}\n` : '') + formatRecipe(recipe))
    .join(info.recipes.length > 1 ? '\n\n' : '\n');
}

const indent = (text: string, prefix: string) =>
  text.split('\n').map((line) => prefix + line).join('\n');

/**
 * Adds what the registry knows about a diagnostic's code: its title, and as help the
 * recipe its place chose (the call site's own advice, when it has some, comes first).
 * A code with several recipes and none chosen gets them all; a test keeps that from
 * happening.
 */
export function enrich(diagnostic: Diagnostic): Diagnostic {
  const info = infoOf(diagnostic.code);
  if (!info) return diagnostic;
  diagnostic.title ??= info.title;
  const recipe = recipeOf(diagnostic);
  if (diagnostic.recipe !== undefined && !recipe) throw new Error(`tactiql: ${diagnostic.code} has no recipe "${diagnostic.recipe}"`);
  if (recipe) diagnostic.recipe = recipe.id;
  const example = recipe && diagnostic.example;
  diagnostic.help ??= example ? `${formatRecipe({ ...recipe, before: example.before, after: example.after })}${example.note ? `\n${example.note}` : ''}`
    : recipe ? formatRecipe(recipe) : formatRecipes(info);
  return diagnostic;
}

export interface FormatOptions {
  /** Paths are printed relative to this directory. */
  cwd?: string | undefined;
  /** The file's text; read from disk when absent. */
  source?: string | undefined;
  color?: boolean | undefined;
  /** Leave out `help:` (the recipes). */
  brief?: boolean | undefined;
}

/** Colors when writing to a terminal, unless `NO_COLOR` is set. */
export function useColor(stream: { isTTY?: boolean } = process.stderr): boolean {
  return !!stream.isTTY && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
}

const paint = (on: boolean, code: string, text: string) => (on ? `\x1b[${code}m${text}\x1b[0m` : text);

function relativeTo(file: string, cwd: string | undefined): string {
  if (!cwd || !file.startsWith(cwd)) return file;
  const rest = file.slice(cwd.length);
  // (`/repo/app-ui/Row.tsx` is not in `/repo/app`.)
  return /^[\\/]/.test(rest) || /[\\/]$/.test(cwd) ? rest.replace(/^[\\/]/, '') : file;
}

/** The lines a range covers, with a caret line under the exact columns. */
function codeFrame(source: string, start: number, end: number, color: boolean): string {
  const lineStart = source.lastIndexOf('\n', start - 1) + 1;
  let lineEnd = source.indexOf('\n', start);
  if (lineEnd === -1) lineEnd = source.length;
  const line = source.slice(lineStart, lineEnd).replace(/\r$/, '');
  const number = source.slice(0, lineStart).split('\n').length;
  const gutter = String(number);
  const pad = ' '.repeat(gutter.length);
  // Ranges spanning lines underline to the end of the first one.
  const width = Math.max(1, Math.min(end, lineStart + line.length) - start);
  const prefix = line.slice(0, start - lineStart).replace(/[^\t]/g, ' ');
  return [
    `${pad} |`,
    `${gutter} | ${line}`,
    `${pad} | ${prefix}${paint(color, '31', '^'.repeat(width))}`,
  ].join('\n');
}

function readSource(file: string): string | undefined {
  try {
    return readSourceText(file);
  } catch {
    return undefined;
  }
}

/**
 * `file:line:col - error CODE: message`, then a code frame, related locations and the
 * help. A string second argument is the `cwd`, as before.
 */
export function formatDiagnostic(diagnostic: Diagnostic, options: string | FormatOptions = {}): string {
  const { cwd, source, color = false, brief = false } = typeof options === 'string' ? { cwd: options } : options;
  const file = relativeTo(diagnostic.file, cwd);
  const severity = paint(color, diagnostic.severity === 'error' ? '1;31' : diagnostic.severity === 'note' ? '1;36' : '1;33', diagnostic.severity);
  const lines = [
    `${paint(color, '36', `${file}:${diagnostic.line}:${diagnostic.column}`)} - ${severity} ${paint(color, '2', diagnostic.code)}: ${diagnostic.message}`,
  ];
  // A module's text as a bundler gives it may start with a byte order mark: offsets are in the text without it.
  const text = source !== undefined ? sourceText(source) : readSource(diagnostic.file);
  if (text !== undefined && diagnostic.start <= text.length) lines.push(codeFrame(text, diagnostic.start, diagnostic.end, color));
  for (const related of diagnostic.related ?? []) {
    lines.push(`  ${paint(color, '36', `${relativeTo(related.file, cwd)}:${related.line}:${related.column}`)}: ${related.message}`);
  }
  if (diagnostic.fix) lines.push(`${paint(color, '1;32', 'fix:')} ${diagnostic.fix.description}`);
  if (!brief && diagnostic.help) {
    lines.push(`${paint(color, '1;34', 'help:')} ${diagnostic.help.split('\n').join('\n      ')}`);
  }
  return lines.join('\n');
}

/** The registry entry for a code, as `tactiql explain` prints it. */
export function formatExplanation(code: string): string | undefined {
  const info = infoOf(code);
  if (!info) return undefined;
  return `${code.toUpperCase()}: ${info.title}\n\n${info.explanation}\n\n${formatRecipes(info)}`;
}

/** Codes listed in `codes` that have no registry entry yet. */
export function undocumentedCodes(): string[] {
  return Object.values(codes).filter((code) => !registry[code]);
}
