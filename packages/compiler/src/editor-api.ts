/**
 * The compiler's calls for an editor, in one list (`EDITOR_API`): what each answers, the positions it takes, and which
 * of its stages can cost a whole check of the project. A whole check is made once per snapshot (until a file changes)
 * and kept: every later call in that snapshot reuses it. A language server or a third-party editor plugin reads this
 * list; `editorApi.test.ts` holds it to the calls the package exports.
 *
 * Offsets are into the text the compiler has for the file (`ModuleAnalysis.sourceText`, overlays included); every call
 * runs under the compiler's question frame when no frame is running, so it can be asked between edits.
 */

export interface EditorCall {
  /** The exported function. */
  name: 'hoverAt' | 'readsAt' | 'lensesIn' | 'resolveLens' | 'schemaAt' | 'editCost' | 'listHintsIn';
  /** What an editor shows with it. */
  shows: string;
  /** The positions it takes. */
  positions: string;
  /** What of it can cost a whole check (`none`: never more than the modules a position is in and spreads). */
  wholeCheck: string;
  /**
   * What one call asks of the checker and links, measured on the compiler tests' fixture app (340 modules, 1,045
   * operations, typescript), where a whole check makes 26,343 checker requests and links every operation: `cold`, of a
   * compiler that holds no whole check (the module's own analysis included); `held`, of one that holds a whole check
   * of the current texts; a repeat in the same snapshot asks nothing new unless it says so.
   */
  requests: { cold: string; held: string };
}

export const EDITOR_API: readonly EditorCall[] = [
  {
    name: 'hoverAt',
    shows: "a hover: the read's field, where it lands, each operation that fetches it with its condition and list bound; for a read the compiler does not follow, the error",
    positions: "(file, offset) on a read in a module of the app; `{ operations: 'known' }` for the first stage alone",
    wholeCheck: "the operations of a read in a fragment's module: a walk up its importers (a whole check when it cannot be complete), then the link of each operation that includes it, which analyses every module it spreads (on a large app, most of a check); after a whole check of the snapshot, a lookup. With `operations: 'known'`: none, the read's module only; the operations where the snapshot holds them, else `pending` (ask again without it)",
    requests: {
      cold: "a whole check where the walk cannot be complete (26,339 requests, 658 operations linked, on a read in TodoItem.tsx, whose importers reach a module that declares globals); with `operations: 'known'`, the module's own (55)",
      held: '3 requests, nothing linked',
    },
  },
  {
    name: 'readsAt',
    shows: '"find reads": every read of the field in the project, where each lands, its operations (the list `tactiql why Type.field` prints)',
    positions: "(file, offset) on a read in a module of the app, or on a field's name on its member line in the generated module (`config.output`)",
    wholeCheck: 'the first call in a snapshot: the index of every read of the project',
    requests: { cold: 'a whole check, then the index (26,680 requests, every operation linked)', held: 'the first call in a snapshot: the index, 338 requests, nothing linked' },
  },
  {
    name: 'lensesIn',
    shows: 'a lens above each request a module starts (fields, list bounds, persisted id) and each fragment its reads make',
    positions: '(file) a module of the app; `{ operations: true }` for the second stage of every lens',
    wholeCheck: "only with `operations`: a fragment's operations (a walk up its importers) and a mutation's `after` (every query)",
    requests: { cold: "the module's own (55 requests), its operations linked; with `operations`, as `hoverAt`'s walk (26,339 on TodoItem.tsx)", held: 'none; with `operations`, 3 requests' },
  },
  {
    name: 'resolveLens',
    shows: "one lens's second stage: a fragment's operations with their bounds, a mutation's `after it: ... asked again`",
    positions: "(file, name) a lens's name, as `lensesIn` gives it",
    wholeCheck: "a mutation's `after` (every query); a fragment's walk when it cannot be complete",
    requests: {
      cold: "a mutation's: a whole check (26,341 requests, every operation linked); a fragment's: as `hoverAt`'s walk (26,339 on TodoItem.tsx's Author)",
      held: "a fragment's: 3 requests, nothing linked; a mutation's: 1 request, nothing linked, on every call (a repeat too)",
    },
  },
  {
    name: 'schemaAt',
    shows: '"go to definition" into the schema: the field\'s name in the SDL file that defines it, its description and deprecation',
    positions: "(file, offset) as `readsAt`: a read, or a field's member in the generated module",
    wholeCheck: 'none',
    requests: { cold: "the module's own (55 requests), nothing linked", held: 'none' },
  },
  {
    name: 'editCost',
    shows: "what an edit costs: `tactiql diff`'s lines for a module's requests against the snapshot at the base",
    positions: "(file, base) a module of the app and the operations snapshot's text at the base (`''` without one); `{ operations: true }` for the second stage",
    wholeCheck: "only with `operations`: the requests its fragments are part of and the mutations whose refetch it changes; the first stage is `partial`",
    requests: {
      cold: "the module's own (55 requests), its operations linked; with `operations`, a whole check and the snapshot of its operations (26,680 requests, every operation linked)",
      held: "none; with `operations`, the first call in a snapshot makes the snapshot of the held check's operations (337 requests, nothing linked), later ones, of any module and base, a lookup",
    },
  },
  {
    name: 'listHintsIn',
    shows: 'an inlay hint after a list read inside a list: `×250`, `×unbounded`, `×$limit×5`',
    positions: "(file, start, end) the range of a module the editor shows; `{ operations: 'known' }` for the first stage alone (asked on every scroll)",
    wholeCheck: "reads in a fragment's module, as `hoverAt`. With `operations: 'known'`: none, never a link; hints of reads that land only in the module's own requests linked already, and hints made before in the snapshot, else `pending` (ask again without it)",
    requests: {
      cold: "the module's reads and their operations: a walk up its importers (708 requests, 7 operations linked, on ArgItem.tsx), a whole check where it cannot be complete; with `operations: 'known'`, the module's own (55 on ArgItem.tsx), nothing linked",
      held: '5 requests, nothing linked',
    },
  },
];
