// The calls for an editor (hover, find reads, lenses, go to the schema, what an edit costs, list hints): `EDITOR_API`
// in editor-api.ts names each, the positions it takes, and which stage of it can cost a whole check.
export { EDITOR_API, type EditorCall } from './editor-api.ts';
export { CheckCancelled, Compiler, generatedFiles, manifestOf, manifestText, rootFieldsOf, sentOperations, staleGeneratedFiles, writeSchemaModule } from './compiler.ts';
export { doingOf, during } from './doing.ts';
export { liveWatchdogs } from './checker-watchdog.ts';
export type { Doing } from './doing.ts';
export { companionPath, dependsOnGraphcache, finiteKeysNotes, generateGraphcacheModule, generateTestingModule, graphcacheVersionDiagnostic, keylessInSchema, schemaTable, installedGraphcache } from './companions.ts';
export type { GraphcacheOptions, SchemaTableData } from './companions.ts';
export { BuildSession, fileStamp, stripsDocuments } from './build.ts';
export { writeManifestFile } from './manifest-file.ts';
export type { BuildMessage, BuildMode, BuildOptions } from './build.ts';
export type { CheckOptions, CheckResult, CompilerOptions, LinkedOperation, LinkedRoute, ModuleDependencies, TransformOptions, TransformResult, UnsentOperation, UpdateOptions } from './compiler.ts';
export { configFileOf, defineConfig, findConfigFile, loadConfig, reloadConfig, resolveConfig, RUNTIME_ENTRIES, signalsFix, SNAPSHOT_FILE } from './config.ts';
export type { TactiqlConfig, PersistedConfig, ResolvedConfig } from './config.ts';
export { loadNextOptions, nextOptionsOf, nextRoutes } from './next.ts';
export type { NextOptions, NextRoutes } from './next.ts';
export { generateSchemaModule, scalarsHint, unconfiguredScalars } from './codegen.ts';
export type { DirectiveVariable, OperationDirective } from './directives.ts';
export { skipCondition } from './skip.ts';
export { retryLine, type PartRetry, type PartRetryWay } from './later.ts';
export type { SkipInfo } from './skip.ts';
export type { CodegenOptions } from './codegen.ts';
export { introspectSchema, SchemaModel } from './schema.ts';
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
} from './diagnostics.ts';
export type { Code, CodeInfo, Diagnostic, Fix, FormatOptions, Recipe, RecipeId, RelatedLocation, Severity, TextEdit } from './diagnostics.ts';
export { applyFixes } from './fixes.ts';
export { BYTE_ORDER_MARK, hasByteOrderMark, readSourceText, sourceText, withMarkOf } from './source-text.ts';
export { findTopic, TOPIC_NAMES, TOPICS } from './topics.ts';
export type { Topic, TopicInfo } from './topics.ts';
export type { FixedFile } from './fixes.ts';
export { printFragment, printOperation } from './print.ts';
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
export type { BackendName, CheckerProcess } from './backend.ts';
export type { ArgumentSite, FixtureSite, ModuleAnalysis, ReadProvenance, StructuralSelection } from './analyze.ts';
export { callsOnLine, droppedIn, formatConditions, guardedAt, untypedReadsOnLine, why, whyFile, whyLine } from './why.ts';
export { boundLine, LIMIT_ARGUMENTS, listBounds, listLabel, listLimit, type ListBound, type ListField, type ListStep } from './list-bounds.ts';
export { lensesIn, resolveLens, type Lens, type LensAfter, type LensList, type LensOperation, type LensOptions } from './lenses.ts';
export { fieldReads, generatedMember, hoverAt, listHintsIn, readAt, readsAt, readsIn, schemaAt, schemaCoordinate, UnknownCoordinate, type FieldCoordinate, type FieldRead, type HoverOptions, type ListHint, type ListHintOptions, type ReadAt, type ReadDiagnostic, type ReadHover, type ReadOperation, type ReadOptions, type ReadRoot, type ReadsAt, type SchemaDefinition } from './reads.ts';
export { manifestImpact, projectImpact, requestFailures, schemaChanges, type ChangeImpact, type ChangeKind as ImpactChangeKind, type FieldMention, type ImpactDocument, type ImpactReport, type RequestFailure, type SchemaChange, type Severity as ImpactSeverity } from './impact.ts';
export { notKnownSites, schemaUsage, UnknownType, type DeprecatedUsage, type FieldUsage, type NotKnownSite, type SchemaUsage, type UnusedField } from './usage.ts';
export type { WhyOptions } from './why.ts';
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
} from './scope.ts';
export type { QuestionScope } from './scope.ts';
export { BECAUSE_KINDS, BECAUSE_NOTES, becauseOfNote, fieldModules, guardedFields, operationFields, queryOpportunities, readIndex } from './fields.ts';
export type { BecauseKind, FieldBecause, FieldRow, IgnoredGuard, OperationFields, QueryOpportunities, ReadBecause, ReadIndex } from './fields.ts';
export { fixtureCode, fixtureOf, fixturesOf, screenFixtureOf } from './fixture.ts';
export type { Fixture, ScreenFixture, ScreenFixtureOptions } from './fixture.ts';
export type { WhyArgument, WhyCall, WhyCondition, WhyDroppedGuard, WhyGuarded, WhyInclusion, WhyKind, WhyLanding, WhyResult, WhySite, WhyUntyped } from './why.ts';
export { afterMutation, afterMutationGraphcache, afterMutationLines, compactPlaces, countsAsReturned, eventLines, keptAfter, keptLines, laterMount, laterMountLine, pagedArguments, mutationAsks, patchAsks, patchLines, patchReaches, queryPlaces, refetchLines, selectionsOn, type KeptAfter, type LaterMount, type MutationAsk, type MutationCache, type PatchAsk, type PatchCall, type PatchReach } from './refetch-rule.ts';
export type { AfterMutation, CompactPlaces, QueryPlaces } from './refetch-rule.ts';
export {
  LIST_ITEM_COST,
  parseSnapshot,
  readSnapshot,
  renderSnapshot,
  SNAPSHOT_HEADER,
  namesakesIn,
  snapshotFile,
  snapshotOf,
  snapshotState,
  writeSnapshot,
} from './snapshot.ts';
export type { Snapshot, SnapshotState, SnapshotField, SnapshotOperation } from './snapshot.ts';
export { concerning, decidedElsewhere, editCost, NOT_COUNTED, type EditCost, type EditCostOptions } from './edit-cost.ts';
export { CHANGE_KINDS, changesOfKinds, diffJson, diffSnapshots, formatDiff, formatDiffMarkdown, operationLines, renamedNote, renameNote, snapshotDiagnostic } from './snapshot-diff.ts';
export type { Change, ChangeKind, DiffBase, OperationDiff, PartRename, SnapshotDiff } from './snapshot-diff.ts';
export type { RefetchOption } from './optimistic.ts';
export { hasDefault, isRequiredInput, type Defaulted } from './schema-defaults.ts';
export { didYouMean, nearestCodes, nearestNames, nearestNote, nearestPhrase, nearestTypeNames, swapDistance } from './nearest-names.ts';
