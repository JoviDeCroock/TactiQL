/**
 * A problem with how a command was called (`usage`) or with the project's config
 * (`config`, with the config file when known): exit code 2.
 */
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
