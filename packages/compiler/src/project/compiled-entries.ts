/**
 * Imports of runtime entries whose calls the compiler has to rewrite, found in the text of a file
 * it does not compile.
 */
import type { Backend } from '../checker/backend.ts';

/**
 * The names a module must be compiled to use. A module the program does not hold (TACTIQL1265) is an error only when it
 * imports one of them from TactiQL: everything else TactiQL exports runs as written (a provider, `hydrate`, the fixture
 * client and the helpers of the testing entry, `isRefreshing`, the error classes), and a type import is erased. Data
 * such a module reads without one of these names cannot have come from the schema except through a callback of a
 * compiled module, whose analysis already reports what the callback is handed.
 */

/**
 * The entry points the runtime guards with "reached the runtime without being compiled" (`notCompiled` and
 * `guardUncompiled` in the runtime), by the name each guard passes. A test holds the two lists to each other: a new
 * entry point goes into both.
 */
export const UNCOMPILED_ENTRIES = [
  'startQuery',
  'startSubscription',
  'startMutation',
  'startPages',
  'defineQuery',
  'definePages',
  'connect(client).query',
  'connect(client).subscription',
] as const;

/** Names that run as written, but whose use the compiler checks only in a module of the program: `mock()`'s fixtures. */
export const CHECKED_ENTRIES = ['mock'] as const;

/** A name a module imports from TactiQL that it must be compiled to use: at its place in the import. */
export interface CompiledEntryImport {
  /** The name as exported (`startQuery` in `import { startQuery as start }`). */
  readonly name: string;
  /** The entry point it reaches (`connect(client).query` for `connect`). */
  readonly entry: string;
  readonly specifier: string;
  readonly start: number;
  readonly end: number;
}

const ENTRY_NAMES: ReadonlySet<string> = new Set([...UNCOMPILED_ENTRIES.filter((entry) => !entry.includes('(')), ...CHECKED_ENTRIES]);

interface Token {
  readonly kind: number;
  /** The text, or a string literal's value. */
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

/** Tokens after which a `/` divides: anything else starts a regular expression. */
const endsExpression = (k: Backend['ast']['SyntaxKind']): ReadonlySet<number> => new Set([
  k.Identifier, k.NumericLiteral, k.BigIntLiteral, k.StringLiteral, k.RegularExpressionLiteral,
  k.NoSubstitutionTemplateLiteral, k.TemplateTail, k.CloseParenToken, k.CloseBracketToken,
  k.CloseBraceToken, k.ThisKeyword, k.SuperKeyword, k.TrueKeyword, k.FalseKeyword,
  k.NullKeyword, k.PlusPlusToken, k.MinusMinusToken,
]);

/**
 * A module's tokens, by the backend's scanner (TypeScript's own, loaded with the checker: this module loads nothing), without
 * comments and whitespace: a comment, a string and a template literal are one token each, so nothing written in them
 * reads as an import. The scanner alone does not know where a template's `${…}` ends or whether a `/` starts a regular
 * expression; both are decided here as the parser would, from the tokens before.
 */
function tokensOf(code: string, jsx: boolean, backend: Pick<Backend, 'ast' | 'scanner'>): Token[] {
  const SyntaxKind = backend.ast.SyntaxKind;
  const ENDS_EXPRESSION = endsExpression(SyntaxKind);
  const scanner = backend.scanner.createScanner(true, jsx ? backend.ast.LanguageVariant.JSX : backend.ast.LanguageVariant.Standard, code);
  const out: Token[] = [];
  // For each template substitution open, the braces opened inside it.
  const substitutions: number[] = [];
  for (;;) {
    let kind = scanner.scan();
    if (kind === SyntaxKind.EndOfFile) return out;
    // The scanner stays where it is at a `#` that starts no name, which JSX text may hold (`<b>#{n}</b>`): step over it.
    if (scanner.getTokenEnd() === scanner.getTokenStart()) {
      scanner.resetTokenState(scanner.getTokenStart() + 1);
      continue;
    }
    const previous = out.at(-1)?.kind;
    if (kind === SyntaxKind.TemplateHead) substitutions.push(0);
    else if (kind === SyntaxKind.OpenBraceToken && substitutions.length) substitutions[substitutions.length - 1]!++;
    else if (kind === SyntaxKind.CloseBraceToken && substitutions.length) {
      if (substitutions.at(-1) === 0) {
        kind = scanner.reScanTemplateToken(false);
        if (kind === SyntaxKind.TemplateTail) substitutions.pop();
      } else substitutions[substitutions.length - 1]!--;
    } else if ((kind === SyntaxKind.SlashToken || kind === SyntaxKind.SlashEqualsToken) && (previous === undefined || !ENDS_EXPRESSION.has(previous))) {
      kind = scanner.reScanSlashToken();
    }
    const text = kind === SyntaxKind.StringLiteral ? scanner.getTokenValue() : scanner.getTokenText();
    out.push({ kind, text, start: scanner.getTokenStart(), end: scanner.getTokenEnd() });
  }
}

/**
 * The value imports of entry points in a module, from the modules `fromTactiql` accepts: `import { startQuery }` (also
 * renamed), `import * as tactiql` with `tactiql.startQuery` in the module, and `connect` when the module calls `.query(`
 * or `.subscription(` (`connect(client).preload()` runs as written). Type imports, `import type` and `{ type X }`, are left
 * out. Read from the tokens (`tokensOf`): the module is not in the program, so no parser gives its imports. What it
 * cannot see stays loud at run time through the runtime's guards: a dynamic `import()`, a `require()`, a re-export, an
 * entry point reached through another module. JSX text, which the scanner reads as code, could spell an import; nothing
 * else outside the module's own imports can.
 */
export function compiledEntryImports(code: string, fromTactiql: (specifier: string) => boolean, jsx: boolean, backend: Pick<Backend, 'ast' | 'scanner'>): CompiledEntryImport[] {
  const SyntaxKind = backend.ast.SyntaxKind;
  const tokens = tokensOf(code, jsx, backend);
  const at = (index: number) => tokens[index];
  const is = (index: number, kind: number, text?: string) => at(index)?.kind === kind && (text === undefined || at(index)!.text === text);
  const connectCall = tokens.findIndex((token, index) => is(index - 1, SyntaxKind.DotToken) && token.kind === SyntaxKind.Identifier &&
    (token.text === 'query' || token.text === 'subscription') && (is(index + 1, SyntaxKind.OpenParenToken) || is(index + 1, SyntaxKind.LessThanToken)));
  const out: CompiledEntryImport[] = [];
  for (let index = 0; index < tokens.length; index++) {
    // An import declaration: not `import(…)`, `import.meta` or a property named `import`.
    if (!is(index, SyntaxKind.ImportKeyword) || is(index - 1, SyntaxKind.DotToken) || is(index + 1, SyntaxKind.OpenParenToken) || is(index + 1, SyntaxKind.DotToken)) continue;
    let end = index + 1;
    while (end < tokens.length && !is(end, SyntaxKind.FromKeyword) && !is(end, SyntaxKind.StringLiteral) && !is(end, SyntaxKind.SemicolonToken)) end++;
    // `import './side-effect'` has no clause.
    if (!is(end, SyntaxKind.FromKeyword) || !is(end + 1, SyntaxKind.StringLiteral)) continue;
    const specifier = at(end + 1)!.text;
    const clause = tokens.slice(index + 1, end);
    index = end + 1;
    if (clause[0]?.kind === SyntaxKind.TypeKeyword && clause.length > 1 && clause[1]!.kind !== SyntaxKind.CommaToken) continue;
    if (!fromTactiql(specifier)) continue;
    const add = (name: string, token: Token) => {
      const entry = ENTRY_NAMES.has(name) ? name : name === 'connect' && connectCall >= 0 ? `connect(client).${tokens[connectCall]!.text}` : undefined;
      if (entry) out.push({ name, entry, specifier, start: token.start, end: token.end });
    };
    const open = clause.findIndex((token) => token.kind === SyntaxKind.OpenBraceToken);
    if (open >= 0) {
      // Elements: `name`, `name as local`, `type name`, `"name" as local`.
      let element: Token[] = [];
      for (const token of [...clause.slice(open + 1), { kind: SyntaxKind.CommaToken, text: ',', start: 0, end: 0 }]) {
        if (token.kind !== SyntaxKind.CommaToken && token.kind !== SyntaxKind.CloseBraceToken) {
          element.push(token);
          continue;
        }
        const typeOnly = element[0]?.kind === SyntaxKind.TypeKeyword && element.length > 1 && element[1]!.kind !== SyntaxKind.AsKeyword;
        if (element[0] && !typeOnly) add(element[0].text, element[0]);
        element = [];
        if (token.kind === SyntaxKind.CloseBraceToken) break;
      }
    }
    const star = clause.findIndex((token) => token.kind === SyntaxKind.AsteriskToken);
    const namespace = star >= 0 && clause[star + 1]?.kind === SyntaxKind.AsKeyword ? clause[star + 2] : undefined;
    if (namespace) {
      tokens.forEach((token, use) => {
        if (token.kind === SyntaxKind.Identifier && token.text === namespace.text && !is(use - 1, SyntaxKind.DotToken) && is(use + 1, SyntaxKind.DotToken) && at(use + 2)) {
          add(at(use + 2)!.text, namespace);
        }
      });
    }
  }
  // Once per name: the first place it is imported.
  return out.filter((each, index) => out.findIndex((other) => other.name === each.name) === index);
}
