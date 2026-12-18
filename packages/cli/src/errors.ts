/**
 * A problem with how a command was called (`usage`) or with the project's config
 * (`config`, with the config file when known): exit code 2.
 */
/** ` Did you mean "check"?`, or ` Did you mean "a" or "b"?`, after the sentence that names what was not found; empty for none. */
export function didYouMean(nearest: readonly string[]): string {
  if (!nearest.length) return '';
  const quoted = nearest.map((name) => `"${name}"`);
  return ` Did you mean ${quoted.length > 1 ? `${quoted.slice(0, -1).join(', ')} or ${quoted.at(-1)}` : quoted[0]}?`;
}

export class UsageError extends Error {
  readonly kind: 'usage' | 'config';
  readonly file: string | undefined;
  /** The names a misspelt one most likely meant, said in the message (`Did you mean "check"?`) and in `--json` as `nearest`. */
  readonly nearest: readonly string[] | undefined;

  constructor(message: string, kind: 'usage' | 'config' = 'usage', file?: string, nearest?: readonly string[]) {
    super(message);
    this.kind = kind;
    this.file = file;
    this.nearest = nearest?.length ? nearest : undefined;
  }
}
