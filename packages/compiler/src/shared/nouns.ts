/** Names of schema types as the sentences of messages write them. */

/** A type's name with its article: `an Issue`, `a User`, `an Upload`. */
export const withArticle = (type: string): string => `${/^(?:[AEIO]|U(?:p|n(?!i)))/.test(type) ? 'an' : 'a'} ${type}`;

/** Many of a name: `todos`, `repositories`, `boxes`. */
export const pluralOf = (name: string): string => name.replace(/([^aeiou])y$/, '$1ie').replace(/(s|x|ch|sh)$/, '$1e') + 's';
