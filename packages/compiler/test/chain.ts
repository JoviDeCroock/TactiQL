import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = join(import.meta.dirname, '../src');

/** The files of the analysis: `ModuleAnalysis`, and every file of functions that take one. */
export const analysisFiles = (): string[] =>
  (readdirSync(join(src, 'analysis'), { recursive: true }) as string[])
    .filter((file) => file.endsWith('.ts'))
    .map((file) => join('analysis', file))
    .filter((file) =>
      /\bmod: ModuleAnalysis\b|^export class ModuleAnalysis\b/m.test(readFileSync(join(src, file), 'utf8')),
    )
    .sort();

/** The files of a class written as a chain, one class to a file, from the one named to the bottom. */
export function chainOf(top: string): string[] {
  const out: string[] = [];
  for (let file: string | undefined = top; file;) {
    out.push(file);
    const text: string = readFileSync(join(src, file), 'utf8');
    const base: string | undefined = /^export (?:abstract )?class \w+(?:<[^{]*>)? extends (\w+)/m.exec(text)?.[1];
    const from: string | undefined =
      base && new RegExp(`import \\{[^}]*\\b${base}\\b[^}]*\\} from '([^']+)'`).exec(text)?.[1];
    if (base && !from) throw new Error(`${file}: ${base} is not imported from a file`);
    file = from && join(file, '..', from);
  }
  return out;
}
