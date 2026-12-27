/**
 * What linking one operation keeps while it runs: the document's fields and fragments so far, its variables, and the
 * problems found.
 */
import { type ArgValue, type FieldNode, type FragmentIR, type OperationIR, type RootIR, type SpreadNode, type VariableDef } from '../../ir.ts';
import { type Env, type Keys, type Specialization } from '../link-functions.ts';
import type { FragmentArgumentsMode, Linker, LinkHost, LinkProblem } from '../link.ts';

export abstract class LinkState {
  protected sharedReads?: Map<string, readonly string[]>;
  protected readonly linker: Linker;
  protected readonly host: LinkHost;
  protected readonly operation: OperationIR;
  protected readonly mode: FragmentArgumentsMode;
  protected readonly variables: VariableDef[];
  protected readonly problems = new Map<string, LinkProblem>();
  protected readonly fragments = new Map<string, FragmentIR>();
  /** Modules whose fragment a spread names but whose analysis reported an error and did not make it (see `failedModules` in `LinkResult`). */
  protected readonly failedModules = new Set<string>();
  /** See `leftOut` in `LinkResult`. */
  protected readonly leftOut = new Set<FragmentIR>();
  protected readonly inlineFragments = new Map<string, FragmentIR>();
  protected readonly specializations = new Map<string, Specialization>();
  /** The fragment each specialization was made from, by the specialization's name. */
  protected readonly specializedFrom = new Map<string, string>();
  /** The root whose selections each spread (of either document) was written in. */
  protected readonly spreadRoots = new Map<SpreadNode, RootIR>();
  protected readonly nativeFragments = new Map<string, FragmentIR>();
  /** Names in `nativeFragments` whose entry is a specialization of the inline document. */
  protected readonly nativeInlined = new Set<string>();
  /** Each spread of the native document, with the spread it was made from and its fragment. */
  protected readonly nativeOrigins = new Map<SpreadNode, { spread: SpreadNode; child: FragmentIR }>();
  protected readonly bindings = new Map<SpreadNode, Map<string, ArgValue | undefined>>();
  /** Arguments a spread passes a value for that is not known as the query starts (reported as TACTIQL1012). */
  protected readonly unknownBound = new Map<SpreadNode, Set<string>>();
  /** Those arguments, by the env of the specialization they are missing from. */
  protected readonly unknownEnvs = new WeakMap<Env, ReadonlySet<string>>();
  /** Fields read without an argument whose value was not known: a conflict of theirs is that TACTIQL1012, not another code. */
  protected readonly unknownFields = new WeakSet<FieldNode>();
  /** Each fragment's argument values; null when two spreads pass different ones. */
  protected readonly envs = new Map<string, { signature: string; env: Env } | null>();
  /** Fragments merged into a set at some spread, and those printed at another. */
  protected readonly mergedNames = new Set<string>();
  protected readonly printedNames = new Set<string>();
  /** For each merged fragment, the roots (operation or fragment) whose set it was merged into. */
  protected readonly mergedRoots = new Map<string, Set<string>>();
  /** Fields that only callers of a hook read, merged in from consumer fragments (see `isMerged`). */
  protected readonly consumerFields = new WeakSet<FieldNode>();
  /** Fragments that select nothing (see `selectsNothing`). */
  protected readonly empty = new Map<FragmentIR, boolean>();
  /** `sameLevelCycle`, by fragment name. */
  protected readonly sameLevel = new Map<string, boolean>();
  /** Each fragment's ambient values, bound to the operation's variables (see `ambientEnv`). */
  protected readonly ambientEnvs = new Map<FragmentIR, Map<string, ArgValue | undefined>>();
  /** The fragments data of an earlier render reaches (see `isLate`). */
  protected lateFragments: ReadonlySet<FragmentIR> | undefined;
  /** Spreads of the inline document linked under keys of their own. */
  protected readonly keyedNodes = new Set<SpreadNode>();
  /** Each spread of the inline document, with the spread of the analysis it was made from. */
  protected readonly originals = new Map<SpreadNode, SpreadNode>();
  protected readonly siteKeys = new Map<SpreadNode, Keys>();

  /** Labels of parts spread without `@defer` (see `Linker.link`). */
  protected readonly skip: ReadonlySet<string> | undefined;

  /** Fields an optimistic value (or a subscription's event) writes whole whose every read in the project the result carries (see `optimisticValues`). */
  protected readonly carriedWhole = new Set<FieldNode>();
  /** A subscription: what queries read of the objects its event holds that the event cannot bring (see `forTheCache`). */
  protected readonly unbrought = new Set<string>();

  constructor(linker: Linker, operation: OperationIR, mode: FragmentArgumentsMode, skip?: ReadonlySet<string>) {
    this.skip = skip;
    this.linker = linker;
    this.host = linker.host;
    this.operation = operation;
    this.mode = mode;
    this.variables = [...operation.variables];
  }
}
