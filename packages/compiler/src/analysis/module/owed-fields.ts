/**
 * Which fields of a `ModuleAnalysis` a frame owes nothing for finding, or for finding nothing in (see `oweFields` in
 * text-reads.ts). A field in neither list is owed in both cases, which is always safe: a list is for one that would make
 * nearly every question owe the whole module.
 */

/**
 * The fields no frame owes anything for finding (see `oweFields`): each holds nothing read of a file, or only what the
 * code running now put there.
 */
export const APART: ReadonlySet<string> = new Set([
  // What the analysis is made with.
  'file', 'moduleName', 'sourceFile', 'kind', 'host', 'checker', 'schema', 'facts',
  // Has records of its own.
  'writeCycles',
  // Where a failure of the checker is said.
  'lastAsked',
  // What the checker answered: types, signatures and symbols, whose nodes are recorded where they resolve.
  'types', 'signatures', 'symbols', 'receiverTypes',
  // Whether what will be asked was asked for ahead.
  'returnsFetched', 'calleesFetched',
  // Compared before and after one computation, or set while it runs.
  'cycles', 'unknownYet', 'heldPartials', 'anewPartials', 'inRounds', 'preparing', 'throwingWalk',
]);

/**
 * The maps and sets a frame that finds nothing in owes nothing for (see `oweFields`): it works the answer out there and
 * then, reading what that takes, or they hold what is being worked out now. Finding nothing in any other owes the whole
 * analysis: they record what some other part of it came upon (`rejectedPages`), which an edit elsewhere can make it come upon.
 */
export const WORKED: ReadonlySet<string> = new Set([
  'ambientReads', 'anewSettled', 'callbacks', 'changeables', 'comparators', 'containedBindings', 'copies', 'copyTypes', 'dataContexts',
  'dataPut', 'dataTypes', 'definitionUses', 'erasures', 'escapes', 'fieldSites', 'fieldSummaries', 'filledByOthers', 'fillSearches',
  'handedOnIn', 'heldStates', 'hoistable', 'lazyComponents', 'lives', 'looseSummaries', 'opaqueRuns', 'passedCache', 'places',
  'reassignments', 'reducerUses', 'refChanges', 'replacedPaths', 'sealed', 'settledBindings', 'signalMembers', 'staleWrites', 'summaries', 'takenIn',
  'throwingBodies', 'throwingCalls', 'values', 'variableNames', 'windowCalls', 'writes',
  // What is being worked out.
  'bodiesInProgress', 'checkingListWrites', 'helpersFilling', 'opaqueComputing', 'resolving', 'statesResolving', 'throwingWaiting',
]);
