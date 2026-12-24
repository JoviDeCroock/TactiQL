/**
 * The ways into a module's analysis from outside it: its public methods and getters, each run
 * (but those in `UNFRAMED`) under the analysis's frame (see text-reads.ts), so that what it reads of other files is owed by
 * it, and by whoever called it. Its private and protected members are reached only from its own
 * code, already under its frame; its public data was computed there. The lists must name every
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
  'fixtureSlotOf', 'fragmentFunction', 'functionMemberNames', 'genericEffects', 'guardSourcesOf', 'handedAt', 'heldValues',
  'importEdits', 'isFeed', 'isListAt', 'isPages', 'isPreviousFeed', 'keyParameter', 'keyReadsProblem', 'keyRewrites', 'keyedQueries', 'keysAt',
  'getterProblems', 'getterSources',
  'laterEdits', 'lazyComponent', 'literalBinders', 'liveAliasOf', 'liveFixtureOf', 'liveOf', 'liveReadersOf', 'livesOf',
  'looseEffects', 'mapUseIn', 'markFailed', 'memberFunctions', 'membersNamed', 'moduleLives', 'movableGuardFix', 'rendersAt', 'ownerOf',
  'parameterDefault', 'passedReason', 'plainReadsIn', 'propsOf', 'providedFunctionContexts', 'providesContext', 'readAt',
  'readContext', 'readsIn', 'readsLandingAt', 'readsOf', 'readsOfApi', 'renderWrites', 'resultUse', 'returnedValues', 'rewrites', 'run',
  'readsElementProps', 'runsOpaque', 'screenOf', 'signalRead', 'siteContext', 'stableUnderOf', 'stateOf', 'summaryOf', 'takesSignal', 'untracedTypes', 'untypedReadsIn',
  'variableOrigin', 'verifyDeclarations', 'writesList',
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

type Unlisted = Exclude<keyof ModuleAnalysis, (typeof ENTRIES)[number] | (typeof DATA)[number] | (typeof UNFRAMED)[number]>;
// A public member of ModuleAnalysis in no list: a method or getter goes in ENTRIES, plain data in DATA.
// A new public member of ModuleAnalysis fails to compile here until it is listed: a method or a
// getter in ENTRIES, a field the analysis computed in DATA.
const complete: [Unlisted] extends [never] ? true : `add ${Unlisted & string} to ENTRIES (a method or getter) or DATA (a field) in analysis-frames.ts` = true;
void complete;

frameMethods(ModuleAnalysis, ENTRIES, (analysis) => (analysis as unknown as { host?: AnalysisHost }).host?.frame);
