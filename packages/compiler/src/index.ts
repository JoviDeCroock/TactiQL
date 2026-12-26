// The calls for an editor (hover, find reads, lenses, go to the schema, what an edit costs, list hints): `EDITOR_API`
// in editor-api.ts names each, the positions it takes, and which stage of it can cost a whole check.
export { EDITOR_API, type EditorCall } from './editor/editor-api.ts';
export { CheckCancelled, generatedFiles, manifestOf, manifestText, rootFieldsOf, sentOperations, staleGeneratedFiles, writeSchemaModule } from './compiler/compiler-types.ts';
export { Compiler } from './compiler/compiler.ts';
export { doingOf, during } from './shared/doing.ts';
export { liveWatchdogs } from './checker/checker-watchdog.ts';
export type { Doing } from './shared/doing.ts';
export { companionPath, finiteKeysNotes, generateGraphcacheModule, generateTestingModule, graphcacheVersionDiagnostic, keylessInSchema, schemaTable, installedGraphcache } from './schema/companions.ts';
export type { GraphcacheOptions, SchemaTableData } from './schema/companions.ts';
export { BuildSession } from './build.ts';
export { stripsDocuments } from './build/options.ts';
export { compareNames } from './shared/compare-names.ts';
export { inNodeModules, isBelow } from './shared/file-paths.ts';
export { fileStamp, realpath } from './shared/files-on-disk.ts';
export { writeManifestFile } from './project/manifest-file.ts';
export type { BuildMessage, BuildMode, BuildOptions } from './build/options.ts';
export type { CheckOptions, CheckResult, CompilerOptions, LinkedOperation, LinkedRoute, ModuleDependencies, TransformOptions, TransformResult, UnsentOperation, UpdateOptions } from './compiler/compiler-types.ts';
export { configFileOf, defineConfig, findConfigFile, loadConfig, reloadConfig, resolveConfig, RUNTIME_ENTRIES, signalsFix, SNAPSHOT_FILE } from './project/config.ts';
export type { TactiqlConfig, PersistedConfig, ResolvedConfig } from './project/config.ts';
export { loadNextOptions, nextOptionsOf, nextRoutes } from './project/next.ts';
export type { NextOptions, NextRoutes } from './project/next.ts';
export { convertedScalarsNote, generateSchemaModule, scalarsHint, unconfiguredScalars } from './schema/codegen.ts';
export type { DirectiveVariable, OperationDirective } from './schema/directives.ts';
export { skipCondition } from './link/skip.ts';
export { retryLine, type PartRetry, type PartRetryWay } from './link/later.ts';
export type { SkipInfo } from './link/skip.ts';
export type { CodegenOptions } from './schema/codegen.ts';
export { introspectSchema, SchemaModel } from './schema/schema.ts';
export {
  codes,
  formatDiagnostic,
  formatExplanation,
  formatRecipe,
  formatRecipes,
  infoOf,
  recipeOf,
  registry,
  topicOf,
  undocumentedCodes,
  useColor,
} from './diagnostics/diagnostics.ts';
export type { Code, CodeInfo, Diagnostic, Fix, FormatOptions, Recipe, RecipeId, RelatedLocation, Severity, TextEdit } from './diagnostics/diagnostics.ts';
export { applyFixes } from './diagnostics/fixes.ts';
export { BYTE_ORDER_MARK, hasByteOrderMark, readSourceText, sourceText, withMarkOf } from './shared/source-text.ts';
export { findTopic, TOPIC_NAMES, TOPICS } from './diagnostics/topics.ts';
export type { Topic, TopicInfo } from './diagnostics/topics.ts';
export type { FixedFile } from './diagnostics/fixes.ts';
export { printFragment, printOperation } from './shared/print.ts';
export { ambientText } from './ir.ts';
export type {
  ArgValue,
  Argument,
  FragmentArgument,
  FragmentIR,
  OperationIR,
  OperationType,
  SelectionSet,
  SpreadNode,
  VariableDef,
} from './ir.ts';
export type { BackendName, CheckerProcess } from './checker/backend.ts';
export type { ArgumentSite, FixtureSite, ReadProvenance, StructuralSelection } from './analysis/analysis-results.ts';
export type { ModuleAnalysis } from './analysis/module/module-analysis.ts';
export { formatConditions } from './reports/why-conditions.ts';
export { callsOnLine, droppedIn, guardedAt, untypedReadsOnLine, why, whyFile, whyLine } from './reports/why.ts';
export { boundLine, LIMIT_ARGUMENTS, listBounds, listLabel, listLimit, type ListBound, type ListField, type ListStep } from './reports/list-bounds.ts';
export { lensesIn, resolveLens, type Lens, type LensAfter, type LensList, type LensOperation, type LensOptions } from './editor/lenses.ts';
export { fieldReads, generatedMember, hoverAt, listHintsIn, readAt, readsAt, readsIn, schemaAt, schemaCoordinate, UnknownCoordinate, type FieldCoordinate, type FieldRead, type HoverOptions, type ListHint, type ListHintOptions, type ReadAt, type ReadDiagnostic, type ReadHover, type ReadOperation, type ReadOptions, type ReadRoot, type ReadsAt, type SchemaDefinition } from './reports/reads.ts';
export { manifestImpact, projectImpact, requestFailures, schemaChanges, type ChangeImpact, type ChangeKind as ImpactChangeKind, type FieldMention, type ImpactDocument, type ImpactReport, type RequestFailure, type SchemaChange, type Severity as ImpactSeverity } from './reports/impact.ts';
export { notKnownSites, schemaUsage, UnknownType, type DeprecatedUsage, type FieldUsage, type NotKnownSite, type SchemaUsage, type UnusedField } from './reports/usage.ts';
export type { WhyOptions } from './reports/why.ts';
export {
  answerFromProject,
  answersFromProject,
  inProjectOrder,
  mayNameOperation,
  modulesNamingFunction,
  modulesNamingOperations,
  noteProjectScope,
  operationsIncluding,
  operationsNamed,
  projectReason,
  questionScope,
  resetQuestionScope,
} from './reports/scope.ts';
export type { QuestionScope } from './reports/scope.ts';
export { BECAUSE_KINDS, BECAUSE_NOTES, becauseOfNote, fieldModules, guardedFields, operationFields, queryOpportunities, readIndex } from './reports/fields.ts';
export type { BecauseKind, FieldBecause, FieldRow, IgnoredGuard, OperationFields, QueryOpportunities, ReadBecause, ReadIndex } from './reports/fields.ts';
export { screenFixtureOf } from './reports/screen-fixture.ts';
export { fixtureCode, fixtureOf, fixturesOf } from './reports/fixture.ts';
export type { ScreenFixture, ScreenFixtureOptions } from './reports/screen-fixture.ts';
export type { Fixture } from './reports/fixture.ts';
export type { WhyArgument, WhyCall, WhyCondition, WhyDroppedGuard, WhyGuarded, WhyInclusion, WhyKind, WhyLanding, WhyResult, WhySite, WhyUntyped } from './reports/why.ts';
export { compactPlaces, countsAsReturned, pagedArguments, queryPlaces, selectionsOn } from './link/query-places.ts';
export { eventLines, laterMount, laterMountLine, patchAsks, patchLines, patchReaches, type LaterMount, type PatchAsk, type PatchCall, type PatchReach } from './link/list-asks.ts';
export { afterMutation, afterMutationGraphcache, afterMutationLines, keptAfter, keptLines, mutationAsks, refetchLines, type KeptAfter, type MutationAsk, type MutationCache } from './link/refetch-rule.ts';
export type { CompactPlaces, QueryPlaces } from './link/query-places.ts';
export type { AfterMutation } from './link/refetch-rule.ts';
export { namesakesIn, snapshotFile, snapshotOf, snapshotState, writeSnapshot } from './reports/snapshot.ts';
export { LIST_ITEM_COST, parseSnapshot, readSnapshot, renderSnapshot, SNAPSHOT_HEADER } from './reports/snapshot/format.ts';
export type { SnapshotState } from './reports/snapshot.ts';
export type { Snapshot, SnapshotField, SnapshotOperation } from './reports/snapshot/format.ts';
export { concerning, decidedElsewhere, editCost, NOT_COUNTED, type EditCost, type EditCostOptions } from './reports/edit-cost.ts';
export { CHANGE_KINDS, changesOfKinds, diffJson, diffSnapshots, formatDiff, formatDiffMarkdown, operationLines, renamedNote, renameNote, snapshotDiagnostic } from './reports/snapshot-diff.ts';
export type { Change, ChangeKind, DiffBase, OperationDiff, PartRename, SnapshotDiff } from './reports/snapshot-diff.ts';
export type { RefetchOption } from './analysis/mutation-options.ts';
export { hasDefault, isRequiredInput, type Defaulted } from './schema/schema-defaults.ts';
export { didYouMean, nearestCodes, nearestNames, nearestNote, nearestPhrase, nearestTypeNames, swapDistance } from './shared/nearest-names.ts';
