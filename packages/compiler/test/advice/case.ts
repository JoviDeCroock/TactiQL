/** A program refused with a code, and the same with its advice applied: what `adviceFits.test.ts` compiles both of. */

/** A program's files by the suffix of their name (`.tsx`, `Lib.ts`); `$` is the program's own prefix. */
export type Files = string | Record<string, string>;
export interface Case {
  /** What the before is reported with, as CODE[recipe]: errors and warnings. */
  reported: string[];
  /** Text the before's message holds: the change the after makes. */
  says?: string;
  /** Text the before's message must not hold: advice that would not fix this program. */
  omits?: string;
  /**
   * The after applies `says` as it is written: `says`, with each of these replaced, is in the after. A fix that holds
   * `<field>` (the compiler cannot see which fields are read) is applied by writing the fields the program reads there.
   */
  applied?: Record<string, string>;
  /** Warnings the after keeps (another matter than the advice). */
  kept?: string[];
  /** Type.field the after selects. */
  reads: string[];
  before: Files;
  after: Files;
}
