/** Each artifact compiled code holds, by operation name, as its JSON text. */
export function artifactsIn(code: string): [string, string][] {
  return [...code.matchAll(/const \$tactiql_(\w+) = \{/g)].map((match) => {
    let depth = 0;
    let quoted = false;
    let end = match.index + match[0].length - 1;
    for (; end < code.length; end++) {
      const char = code[end];
      if (quoted) {
        if (char === '\\') end++;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === '{' || char === '[') depth++;
      else if ((char === '}' || char === ']') && --depth === 0) break;
    }
    return [match[1]!, code.slice(match.index + match[0].length - 1, end + 1)];
  });
}

/** The artifact of an operation, as the compiled module holds it. */
export function artifactOf(code: string, name: string): Record<string, unknown> {
  const text = new Map(artifactsIn(code)).get(name);
  if (text === undefined) throw new Error(`no artifact ${name} in\n${code.slice(0, 2000)}`);
  return JSON.parse(text) as Record<string, unknown>;
}
