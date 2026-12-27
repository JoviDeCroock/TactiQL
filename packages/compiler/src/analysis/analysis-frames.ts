/**
 * The ways into a module's analysis from outside it: its public methods and getters, each run
 * (but those in `UNFRAMED`) under the analysis's frame (see text-reads.ts), so that what it reads of other files is owed by
 * it, and by whoever called it. The functions of the analysis call each other directly, already under
 * its frame; the data other code reads was computed there. The lists must name every
 * public member (`Unlisted` below fails to compile otherwise).
 */
import { ModuleAnalysis } from './module/module-analysis.ts';
import type { AnalysisHost } from './analysis-types.ts';
import { frameMethods } from '../checker/text-reads.ts';

const ENTRIES = [
  'againDeclarations', 'ambientImports', 'ambientOf', 'ambientVariables', 'argumentsIn', 'artifactBinding', 'binding',
  'callbacksPassed', 'calledFunctions', 'callersOf', 'carriedTypesAt', 'callsIn', 'clonedProps', 'computedOf', 'computedReadersOf', 'consumerBase', 'contextFeeds',
  'contextFunctions', 'contextReadersOf', 'dataContext', 'dataContextOf', 'dataProps', 'definitionOf', 'definitionUse', 'diagnostic', 'elementPropErrors', 'elementReach',
  'dynamicLoadOf', 'enclosingFunctions', 'entryOf', 'failurePlace', 'feedOriginOf', 'feedsPassed', 'fieldWrites', 'firstReads',
  'fixtureSlotOf', 'fragmentFunction', 'functionMemberNames', 'genericEffects', 'guardSourcesOf', 'handedAt', 'handedOn', 'handsLooseObject', 'handsOnGetter', 'heldValues', 'holdsData',
  'importEdits', 'isFeed', 'isListAt', 'isPages', 'isPreviousFeed', 'keyParameter', 'keyReadsProblem', 'keyRewrites', 'keyedQueries', 'keysAt',
  'getterProblems', 'getterSources',
  'laterEdits', 'lazyComponent', 'literalBinders', 'liveAliasOf', 'liveFixtureOf', 'liveOf', 'liveReadersOf', 'livesOf',
  'looseEffects', 'looseGifts', 'looseMemberErrors', 'looseName', 'looseNames', 'looseUses', 'mapUseIn', 'markFailed', 'memberFunctions', 'membersNamed', 'moduleLives', 'movableGuardFix', 'namedBy', 'originsAt', 'refersTo', 'rendersAt', 'ownerOf',
  'parameterDefault', 'passedReason', 'plainReadsIn', 'propsOf', 'providedFunctionContexts', 'providesContext', 'readAt',
  'readContext', 'readsIn', 'readsLandingAt', 'readsOf', 'readsOfApi', 'renderWrites', 'resultCalled', 'resultUse', 'returnedValues', 'rewrites', 'run',
  'readsElementProps', 'runsOpaque', 'screenOf', 'signalRead', 'siteContext', 'stableUnderOf', 'stateOf', 'summaryOf', 'takesSignal', 'untracedTypes', 'untypedReadsIn',
  'variableOrigin', 'verifyDeclarations', 'widenedGifts', 'writesList',
  // Getters.
  'insertion', 'sourceText',
] as const satisfies readonly (keyof ModuleAnalysis)[];

/** Public data: what the analysis computed under its own frame, read without running its code. */
const DATA = [
  'argumentSites', 'callbackFeeds', 'diagnostics', 'edits', 'feeds', 'file', 'fixtures', 'fragments', 'getterReaders', 'importedMemos', 'laterSites',
  'memoProblems', 'moduleName', 'namesWritten', 'operations', 'ownFields', 'stableStarts', 'structural', 'typeDispatched',
] as const satisfies readonly (keyof ModuleAnalysis)[];

/**
 * Read with no frame: the compiler's watchdog asks the innermost analysis running where it last asked
 * the checker, under whatever frame is on top, often another module's. The answer is a position the
 * analysis holds (no file is read), and taking it is no dependency: framed, it made that frame enter
 * the running analysis, and an edit of one module fell nearly every frame of the soundness fixture.
 */
const UNFRAMED = ['askedAt'] as const satisfies readonly (keyof ModuleAnalysis)[];

type Method = { [Name in keyof ModuleAnalysis]-?: ModuleAnalysis[Name] extends (...args: never[]) => unknown ? Name : never }[keyof ModuleAnalysis];
type Unlisted = Exclude<Method, (typeof ENTRIES)[number] | (typeof DATA)[number] | (typeof UNFRAMED)[number]>;
// A new method or getter of ModuleAnalysis fails to compile here until it is listed.
const complete: [Unlisted] extends [never] ? true : `add ${Unlisted & string} to ENTRIES in analysis-frames.ts` = true;
void complete;

/**
 * Entries that run under a frame of their own for each module, not under the module's (`AnalysisHost.frameOfQuestion`):
 * those other modules ask most, of nearly every module, that read little to answer. Under the module's frame, whoever
 * asked one owed all that module's analysis ever read, and through the modules those ask, nearly the project. What one
 * finds that another frame of the module worked out is owed as it was made (`OwedMap`).
 */
const QUESTIONS: ReadonlySet<string> = new Set([
  'dynamicLoadOf', 'handedOn', 'looseGifts', 'membersNamed', 'summaryOf', 'writesList',
] satisfies (typeof ENTRIES)[number][]);

const hostOf = (analysis: object) => (analysis as { host?: AnalysisHost }).host;
frameMethods(ModuleAnalysis, ENTRIES.filter((name) => !QUESTIONS.has(name)), (analysis) => hostOf(analysis)?.frame);
for (const name of QUESTIONS) frameMethods(ModuleAnalysis, [name], (analysis) => hostOf(analysis)?.frameOfQuestion?.(name) ?? hostOf(analysis)?.frame);
