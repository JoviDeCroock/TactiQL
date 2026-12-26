/**
 * What the analysis says in its diagnostics: TACTIQL1001's causes, help and recipes, the codes a
 * kept value's reads are reported with, and TACTIQL1346's text.
 */
import { dirname, relative, sep } from 'node:path';
import type { Lost } from './analysis-results.ts';
import { LATER } from '../schema/codegen.ts';
import { codes, type RecipeId } from '../diagnostics/diagnostics.ts';

/**
 * TACTIQL1346's text: a part of a mutation's or a subscription's result. Its result comes whole, so
 * `<Later>` would wait for all of it: there is nothing to show earlier.
 */
export function laterRefusal(operation: 'mutation' | 'subscription', name: string, by?: string): string {
  const whole = operation === 'mutation'
    ? "a mutation's result is awaited whole (await mutation.addTodo(...) resolves once, with all of it)"
    : 'each event of a subscription comes whole';
  return `<${LATER}> cannot defer <${name}> in a ${operation}'s result${by ? ` (${by} renders it there)` : ''}: ${whole}, so nothing could show a part of it earlier. ` +
    `Render <${name}> outside <${LATER}> (it comes with the result), or start a query for its slow part where it is shown (startQuery(todo) in it).`;
}

/** Why data is lost at an expression (see `Lost`), for TACTIQL1001. */
export const LOSS_CAUSES: Record<Lost['cause'], (lost: Lost) => string> = {
  library: (lost) => `"${lost.callee}" is code the compiler does not see into, so it cannot tell what it returns`,
  array: (lost) => `".${lost.callee}()" is not an array method the compiler follows`,
  function: (lost) => `"${lost.callee}" returns data the compiler cannot trace back to what it is given or to its own query`,
  cast: () => 'a cast hides where the value comes from',
  key: () => 'the key does not name the property the compiler should follow',
  value: () => 'its value does not come from a query or a parameter the compiler can follow',
};

/** What to do about it. */
export const LOSS_HELP: Record<Lost['cause'], (lost: Lost) => string> = {
  library: (lost) =>
    `Read the fields where the data is still traced and hand "${lost.callee}" those values (or a plain object of them), ` +
    'or transform the list with array methods the compiler follows: map, filter, flat, flatMap, slice, at, find, concat, a spread.',
  array: () => 'Use one the compiler follows (map, filter, flat, flatMap, slice, at, find, concat, reduce, a spread), or copy first: [...list].sort(...).',
  function: (lost) =>
    `Fix the error inside "${lost.callee}" (\`tactiql check\` lists it), or have it return the data it is given or reads from its own query unchanged.`,
  cast: () => 'Remove the cast and type the value with the generated types (Todo, Query[\'todos\']).',
  key: () => 'Read the property by name, or type the key as the names it can be.',
  value: () => 'Pass the data in as a parameter, or read it from startQuery() where it is used.',
};

/** The codes a state or a store's handoff, reads and actions are reported with (see `groupKept`). */
export const KEPT_CODES = new Set<string>([codes.untraceable, codes.slotNotTraceable, codes.structuralArguments, codes.callbackData, codes.callbackUnbound]);

/** The recipe for each, under TACTIQL1001. */
export const LOSS_RECIPE: Record<Lost['cause'], RecipeId<'TACTIQL1001'>> = {
  library: 'use-followed-code',
  array: 'use-followed-code',
  function: 'return-what-it-is-given',
  cast: 'drop-the-cast',
  key: 'read-by-name',
  value: 'pass-as-parameter',
};

/** The recipe for a reason TACTIQL1001 gives (see `Value.why`): the phrases are this module's own. */
/** What to do of a function whose code is out of sight (the `write-the-function-inline` recipe). */
export const WRITE_IN_SIGHT = 'write the function where the compiler sees its code (inline, or declared with its body in the project)';

export const WHY_RECIPE: [RegExp, RecipeId<'TACTIQL1001'>][] = [
  // (Before the reason it quotes: what to do is start the promise where it can be followed and pass it as a prop.)
  [/^use\(\) waits for the promise/, 'pass-as-parameter'],
  // (What a function whose code is out of sight returns, passed on or not schema data: write the function in sight.)
  [/is a function whose code the compiler cannot see|so it may return data from anywhere\. Write the function where/, 'write-the-function-inline'],
  // (A function run through a value the compiler does not follow to it: a `let`, what .bind() made, a tag, one of two
  // chosen with ?:. What to do is call it by its name.)
  [/may run "[^"]*" \(or any function of its type\)|runs what \.bind\(\) made of|^it is what the tag "|is a parameter of one of the two functions "[^"]*" chooses between/, 'call-it-by-name'],
  [/may come from an object spread where this one is made/, 'read-before-the-spread'],
  [/keeps its value across renders/, 'keep-the-id'],
  [/may return what a function written in it is given/, 'keep-the-id'],
  [/is memo's comparator/, 'compare-a-prop'],
  [/passes through .+? here and comes back typed as|a cast hides/, 'drop-the-cast'],
  [/as the seed of the reduce over "[^"]*" inside the reduce that fills it/, 'one-list'],
  [/is an object made before Object\.assign\(\) puts data into it/, 'copy-into-new'],
  [/is filled |Fill it |is handed on at line|is given data at line \d+ /, 'fill-where-read'],
  [/is returned at line \d+, and where it goes its methods/, 'return-what-is-read'],
  [/belongs to "[^"]*", declared (at module level|in )/, 'keep-the-id'],
  [/is a field of a class instance|is declared (at module level|in )/, 'local-list'],
  [/cannot tell what it returns of what it is given/, 'use-followed-code'],
  [/returns "[^"]*", which cannot be traced|returns data (the compiler cannot trace|of types no GraphQL type covers)/, 'return-what-it-is-given'],
  [/the key does not name/, 'read-by-name'],
  [/gives back from a path, to where it is read/, 'whole-path-in-call'],
  [/is a parameter of the default of "/, 'call-it-by-name'],
  [/which makes a context inside a function/, 'context-at-module-level'],
  [/is a parameter of a function in a pair of /, 'items-as-objects'],
  [/is a parameter of a function in the list written as </, 'list-in-a-const'],
  [/is a parameter of a function put in "/, 'write-in-the-list'],
  [/holds the data inside a type of the project's own/, 'type-the-parameter'],
  [/in a member of the union|in one member of the union and /, 'type-each-member'],
  [/not for the values of a record/, 'take-a-list'],
  [/returns data of "[^"]*", which it takes from the function around it/, 'hand-the-data'],
  [/a function written in (it|"[^"]*" \([^)]*\)), and the compiler follows what such a\s+function returns/, 'write-at-module-level'],
  [/is an object this code writes|returns an object it writes/, 'drop-the-annotation'],
  // (Data that is a parameter already, or a loop's, where the compiler does not follow what hands it over: see `UNFOLLOWED_SOURCE`.)
  [/\(\S+:\d+:\d+\), and the compiler follows what a call returns only where the function is called by name/, 'call-it-by-name'],
  [/is a parameter of a function called where it is written|is a parameter of a function kept in state at /, 'call-it-by-name'],
  [/is a generator, and the compiler does not follow what it yields|is what "for await" gets of|is spread by its iterator|is made by Promise\.withResolvers\(\)|run through \.(call|apply)\(\) hands it|is an event, and the compiler does not follow/, 'use-followed-code'],
];

/**
 * The reasons TACTIQL1001 gives for data that is a parameter already, or a loop's, where what hands it over is not followed
 * (a generator's yield, `for await`, an iterator, `Promise.withResolvers`, `.call()`, a function called where it is
 * written, an event's detail, what a library gives back from a path): said without "read it from startQuery() or a parameter", which would change nothing.
 */
export const UNFOLLOWED_SOURCE = /is a generator, and the compiler does not follow what it yields|is what "for await" gets of|is spread by its iterator|is made by Promise\.withResolvers\(\)|run through \.(call|apply)\(\) hands it|is a parameter of a function called where it is written|is a parameter of a function kept in state at |is an event, and the compiler does not follow|gives back from a path, to where it is read|is a parameter of the default of "|is a parameter of a function in a pair of |is a parameter of a function in the list written as <|which makes a context inside a function/;

export const whyRecipe = (why: string | undefined): RecipeId<'TACTIQL1001'> =>
  WHY_RECIPE.find(([pattern]) => why !== undefined && pattern.test(why))?.[1] ?? 'pass-as-parameter';

/**
 * The import a module needs to name the generated types a type's text names, from where `file` is:
 * `import type { Issue } from '../graphql'`; undefined when it names none.
 */
export function typeImport(typeText: string, file: string, generated: string, isSchemaType: (name: string) => boolean): string | undefined {
  const names = [...new Set(typeText.match(/\b[A-Za-z_]\w*\b/g) ?? [])].filter(isSchemaType);
  if (!names.length) return undefined;
  const path = relative(dirname(file), generated).split(sep).join('/').replace(/(\.d)?\.[mc]?tsx?$/, '');
  return `import type { ${names.join(', ')} } from '${path.startsWith('.') ? path : `./${path}`}'`;
}
