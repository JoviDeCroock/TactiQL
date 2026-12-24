/**
 * The names a module's operations and fragments start with: its base name, and the directories
 * that tell it apart from another module of that name (`moduleNamesFor`).
 */
import { basename, dirname, join, relative } from 'node:path';

export const graphqlName = (text: string): string => {
  const name = text.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[0-9]/.test(name) ? `_${name}` : name;
};

/** The files Next.js's app router gives a meaning by their name: every route has its own `page.tsx`. */
const ROUTE_FILE = /^(page|layout|template|default|loading|error|global-error|not-found|forbidden|unauthorized|route)$/;

/**
 * A module's base name (`moduleParts`), without the directories that tell it apart from another
 * module of that name: the compiler's `moduleNameFor` gives the name its operations and fragments start with.
 */
export function moduleNameOf(file: string): string {
  return moduleParts(file).base;
}

/**
 * What a module is named from: its `base` name (an `index` file by its directory), the
 * directories above it that can tell it apart from another module of the same base name
 * (`moduleNamesFor`), nearest last, and whether a directory taken replaces the base name:
 * `packages/ui/src/index.tsx` is `src`, and `ui` beside another package's index. `root` is
 * the project's root; `isPackage` says whether a directory holds a package.json, whose `src`
 * tells no module apart.
 */
export function moduleParts(file: string, root?: string, isPackage: (dir: string) => boolean = () => false): { base: string; dirs: string[]; secondary: boolean; replaced: boolean } {
  let name = basename(file).replace(/\.[cm]?[jt]sx?$/, '');
  let dir = dirname(file);
  let replaced = false;
  if (name === 'index') {
    name = basename(dir);
    dir = dirname(dir);
    // A package's `src/index.tsx`: the package is the module.
    replaced = name === 'src' && isPackage(dir);
  }
  // `List.test.tsx`, `List.stories.tsx`: a file about the module `List`.
  const secondary = name.includes('.');
  name = name.replace(/\..*$/, '');
  // A route file under `app/` is named by its route (`app/todos/[id]/page.tsx`: todos_id_page),
  // without brackets and route groups' parentheses: the names of its fragments stay apart from
  // every other route's. One directly in `app/` keeps its own name.
  const segments = dirname(file).split(/[\\/]/);
  const app = segments.lastIndexOf('app');
  let above = dir;
  if (ROUTE_FILE.test(name) && app >= 0) {
    const route = segments.slice(app + 1).map((segment) => segment.replace(/[^A-Za-z0-9_]/g, '')).filter(Boolean);
    if (route.length) name = `${route.join('_')}_${name}`;
    // The route names it: what tells it apart is above `app/`.
    above = segments.slice(0, app).join('/') || '/';
  }
  const dirs: string[] = [];
  if (root !== undefined) {
    let at = root;
    for (const segment of relative(root, above).split(/[\\/]/)) {
      const parent = at;
      at = join(at, segment);
      if (!segment || segment === '.' || segment === '..' || (segment === 'src' && isPackage(parent))) continue;
      // `[id]`, `(shop)`: the name inside.
      const named = graphqlName(segment.replace(/^[([]+|[)\]]+$/g, ''));
      // A directory named as the file (`shapes/shapes.tsx`) tells nothing apart: the one above it does.
      if (/[A-Za-z0-9]/.test(named) && named.toLowerCase() !== graphqlName(name).toLowerCase()) dirs.push(named);
    }
  }
  return { base: graphqlName(name), dirs, secondary, replaced };
}

/**
 * The name of each module of the project (`files`): its base name (`moduleParts`) where no
 * other module has it, in any case. Where several do, each takes as few of the directories
 * above it as tell it apart, nearest first (`features/users/List.tsx` and
 * `features/orders/List.tsx`: `users_List` and `orders_List`); the one module nearer the
 * root than the others, where there is one, keeps its base name. Modules in one directory with one base name
 * (`List.tsx`, `List.test.tsx`) are one place and share the name. A file about a module
 * (`test/List.test.tsx`, `List.stories.tsx`) elsewhere never renames one: only it takes
 * directories. A name depends on the paths of the files of its base name, nothing else.
 */
export function moduleNamesFor(files: readonly string[], root: string, isPackage: (dir: string) => boolean): Map<string, string> {
  const names = new Map<string, string>();
  const groups = new Map<string, { file: string; base: string; dirs: string[]; secondary: boolean; replaced: boolean }[]>();
  for (const file of files) {
    const parts = moduleParts(file, root, isPackage);
    const key = parts.base.toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), { file, ...parts }]);
  }
  for (const group of groups.values()) {
    // One place per directory: the files of one directory share their name.
    const places = new Map<string, { base: string; dirs: string[]; files: string[]; taken: number; module: boolean; replaced: boolean }>();
    // In path order, a module before a file about it: the spelling a place takes is never the order files were found in.
    const ordered = [...group].sort((a, b) => Number(a.secondary) - Number(b.secondary) || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
    for (const member of ordered) {
      const at = member.dirs.join('/').toLowerCase();
      const place = places.get(at) ?? { base: member.base, dirs: member.dirs, files: [], taken: 0, module: false, replaced: member.replaced };
      place.files.push(member.file);
      place.module ||= !member.secondary;
      places.set(at, place);
    }
    const nameOf = (place: { base: string; dirs: string[]; taken: number; replaced: boolean }) =>
      [...place.dirs.slice(place.dirs.length - place.taken), ...(place.replaced && place.taken ? [] : [place.base])].join('_');
    // Places whose names are the same, in any case, take one more directory each, while they
    // have one, but for the one nearest the root where one is; where one module meets only
    // files about modules, only those files do.
    for (let grew = true; grew;) {
      grew = false;
      const byName = new Map<string, (typeof places extends Map<string, infer P> ? P : never)[]>();
      for (const place of places.values()) byName.set(nameOf(place).toLowerCase(), [...(byName.get(nameOf(place).toLowerCase()) ?? []), place]);
      for (const same of byName.values()) {
        if (same.length < 2) continue;
        const modules = same.filter((place) => place.module);
        let growing = modules.length > 1 ? same : same.filter((place) => !place.module);
        // The one module nearest the root, where there is one, keeps its name.
        const nearest = Math.min(...modules.map((place) => place.dirs.length));
        const keeps = modules.filter((place) => place.dirs.length === nearest);
        if (modules.length > 1 && keeps.length === 1) growing = growing.filter((place) => place !== keeps[0]);
        for (const place of growing) {
          if (place.taken < place.dirs.length) {
            place.taken++;
            grew = true;
          }
        }
      }
    }
    for (const each of places.values()) for (const file of each.files) names.set(file, nameOf(each));
  }
  return names;
}
