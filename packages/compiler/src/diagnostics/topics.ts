/**
 * The topics of the agents' guide (`tactiql agents <topic>`): one file each next to the CLI's
 * `agents.md`. `tactiql check` names the ones the files it checked use, found from their
 * syntax alone (imports, a few call shapes): no type is asked for.
 */
import { dirname, resolve } from 'node:path';
import type { Ast } from '../checker/backend.ts';

export interface TopicInfo {
  /** Other names that find it: the task, or a feature it covers. */
  readonly aliases: readonly string[];
  /** One line of the index: the task, and what goes wrong without the topic. */
  readonly task: string;
}

export const TOPICS = {
  'server-components': {
    aliases: ['rsc', 'server', 'next', 'nextjs', 'hydrate', 'server-actions', 'server-action', 'ssr'],
    task: 'Server components with live client parts (Next.js app router): a hook the server runs is an error, a client made once serves every request one cache, and what `<Hydrate>` does not get is fetched twice',
  },
  auth: {
    aliases: ['sign-in', 'signin', 'login', 'sign-out', 'signout', 'logout', 'cookies', 'session', 'sessions', 'tokens', 'token', 'visitor', 'signed-in'],
    task: "Sign-in, cookies, tokens, signed-in and prerendered pages: client components' queries go out anonymous from the server's HTML pass, and a flag on the server's own api puts its data in every visitor's page",
  },
  pagination: {
    aliases: ['load-more', 'infinite-scroll', 'feed', 'feeds', 'startpages', 'pages', 'paging', 'cursor'],
    task: 'A list with "load more", a cursor or an offset: `startPages()` takes two inline functions; pages fetched by hand are separate queries nothing keeps one list',
  },
  mutations: {
    aliases: ['mutation', 'optimistic', 'insert', 'remove', 'refetch', 'actions', 'startmutation'],
    task: 'Changing data, optimistic updates, adding or removing a list item: what is asked again after it (`tactiql print <mutation>`), and where `insert` and `remove` go or the list does not change',
  },
  'client-state': {
    aliases: ['state', 'local-state', 'client-fields', 'client-only', 'selection', 'drafts', 'derived', 'computed', 'store-updater', 'updater'],
    task: "The app's own state beside the data (a selection, drafts, computed values, objects not saved yet): there are no client fields or store writes; state keyed by the data's ids, and query data copied into state stops following the cache",
  },
  testing: {
    aliases: ['tests', 'test', 'mock', 'mocks', 'mockclient', 'fixtures', 'fixture', 'requestlog', 'vitest'],
    task: 'Tests of screens, components, server components and actions: response JSON written by hand breaks when aliases change; `mockClient()`, `mock()` and `print --fixture` answer by field name',
  },
  'later-parts': {
    aliases: ['defer', '@defer', 'stream', 'streaming', 'suspense', 'later', 'slow', 'incremental'],
    task: 'A part of a page that may come later: `<Later>` (one request, `@defer`) when the server answers it; else a component with its own query, both preloaded together, or the slow part waits for the fast one; `startQuery(todo)` reads an object again by its key, a request when its component mounts',
  },
  again: {
    aliases: ['same-object', 'refetch-by-key', 'by-key', 'keyed', 'startquery-object', 'per-row', 'on-demand'],
    task: 'A part fetched only where it is shown: `startQuery(todo)` reads an object again by its key, a request of its own when the component mounts; behind a guard a row asks only when it shows it, in every row it is a request per row (TACTIQL1349)',
  },
  costs: {
    aliases: ['cost', 'diff', 'snapshot', 'operations-snapshot', 'network', 'pull-request', 'review', 'performance'],
    task: 'What a change costs on the network: the operations snapshot and `tactiql diff`; a field read on one item picked out of a list is fetched for every item, and a read elsewhere can grow a mutation\'s response',
  },
  commands: {
    aliases: ['command', 'json', 'cli', 'fields', 'output', 'why-kinds'],
    task: "Reading a command's `--json`: the fields check, print, why, diff, at, impact and transform print, and what each of `why`'s kinds means",
  },
} as const satisfies Record<string, TopicInfo>;

export type Topic = keyof typeof TOPICS;

export const TOPIC_NAMES = Object.keys(TOPICS) as Topic[];

/** The topic a name or alias finds (case and spaces do not matter). */
export function findTopic(name: string): Topic | undefined {
  const key = name.trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (Object.hasOwn(TOPICS, key)) return key as Topic;
  return TOPIC_NAMES.find((topic) => (TOPICS[topic].aliases as readonly string[]).includes(key));
}

/** What the scan needs of the project: its syntax kinds, and a module's syntax by its path. */
export interface TopicHost {
  readonly kind: typeof Ast.SyntaxKind;
  readonly serverComponents: boolean;
  sourceFileOf(file: string): Ast.SourceFile | undefined;
  /** What the module's compiled operations say that its syntax does not: a startQuery(object) (again), parts (later-parts). */
  compiled?(file: string): Iterable<Topic>;
}

/** A module of the project or of tactiql: where names such as `mock` mean ours. */
const ours = (specifier: string) => specifier.startsWith('.') || specifier.startsWith('@tactiql/') || specifier.startsWith('/');

const IMPORTS: Record<string, Topic> = {
  startPages: 'pagination',
  startMutation: 'mutations',
  useAction: 'mutations',
  Hydrate: 'server-components',
  mock: 'testing',
  mockClient: 'testing',
  mockLive: 'testing',
  requestLog: 'testing',
};

/** Options of connect() that are about who asks: credentials, the visitor, an api of public data. */
const AUTH_OPTIONS = new Set(['fetchOptions', 'fetch', 'clientComponentsAsVisitor', 'shared']);
const QUERY_STARTS = new Set(['startQuery', 'startPages']);
const EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '/index.tsx', '/index.ts'];

/** The topics one module uses. */
function topicsOf(host: TopicHost, sourceFile: Ast.SourceFile): Set<Topic> {
  const k = host.kind;
  const found = new Set<Topic>();
  const directive = directiveOf(k, sourceFile);
  if (directive === 'use server') found.add('server-components');
  // Names imported from our modules, by their local name: what a call or a tag refers to.
  const imported = new Map<string, { name: string; from: string }>();
  for (const statement of sourceFile.statements) {
    if (statement.kind !== k.ImportDeclaration) continue;
    const declaration = statement as Ast.ImportDeclaration;
    const from = (declaration.moduleSpecifier as Ast.StringLiteral).text;
    if (from === 'next/headers') found.add('auth');
    const bindings = declaration.importClause?.namedBindings;
    if (!bindings || bindings.kind !== k.NamedImports) continue;
    for (const element of (bindings as Ast.NamedImports).elements) {
      const name = (element.propertyName ?? element.name).text;
      imported.set(element.name.text, { name, from });
      if (ours(from) && !element.isTypeOnly && declaration.importClause!.phaseModifier !== k.TypeKeyword && IMPORTS[name]) found.add(IMPORTS[name]!);
    }
  }
  const signals = [...imported.values()].some((entry) => entry.from.startsWith('@preact/signals'));
  const isOurs = (local: string, name: string) => {
    const entry = imported.get(local);
    return entry?.name === name && ours(entry.from);
  };
  // Components of this module that start a query, by name: what a <Suspense> around them defers.
  const starting = new Map<string, boolean>();
  const startsQuery = (node: Ast.Node): boolean => {
    let starts = false;
    const visit = (child: Ast.Node): void => {
      if (starts) return;
      if (child.kind === k.CallExpression) {
        const callee = (child as Ast.CallExpression).expression;
        if (callee.kind === k.Identifier && QUERY_STARTS.has((callee as Ast.Identifier).text)) starts = true;
      }
      child.forEachChild(visit);
    };
    visit(node);
    return starts;
  };
  const declared = new Map<string, Ast.Node>();
  for (const statement of sourceFile.statements) {
    if (statement.kind === k.FunctionDeclaration) {
      const name = (statement as Ast.FunctionDeclaration).name;
      if (name) declared.set(name.text, statement);
    } else if (statement.kind === k.VariableStatement) {
      for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) {
        if (declaration.name.kind === k.Identifier && declaration.initializer) declared.set((declaration.name as Ast.Identifier).text, declaration.initializer);
      }
    }
  }
  const componentStarts = (tag: string): boolean => {
    let starts = starting.get(tag);
    if (starts !== undefined) return starts;
    const local = declared.get(tag);
    const entry = imported.get(tag);
    if (local) starts = startsQuery(local);
    else if (entry && entry.from.startsWith('.')) {
      // The module it comes from, by its path: whether it starts a query anywhere in it.
      const base = resolve(dirname(sourceFile.fileName), entry.from);
      const target = EXTENSIONS.map((extension) => host.sourceFileOf(base + extension)).find(Boolean) ?? host.sourceFileOf(base);
      starts = !!target && startsQuery(target);
    } else starts = false;
    starting.set(tag, starts);
    return starts;
  };
  const tagName = (element: Ast.Node): string | undefined => {
    const tag = (element as Ast.JsxOpeningElement).tagName;
    if (tag.kind === k.Identifier) return (tag as Ast.Identifier).text;
    if (tag.kind === k.PropertyAccessExpression) return (tag as Ast.PropertyAccessExpression).name.text;
    return undefined;
  };
  /** A component under the <Suspense> that starts a query of its own. */
  const defersQuery = (node: Ast.Node): boolean => {
    let defers = false;
    const visit = (child: Ast.Node): void => {
      if (defers) return;
      if (child.kind === k.JsxElement || child.kind === k.JsxSelfClosingElement) {
        const opening = child.kind === k.JsxElement ? (child as Ast.JsxElement).openingElement : child;
        const name = tagName(opening);
        if (name && /^[A-Z]/.test(name) && componentStarts(name)) defers = true;
      }
      child.forEachChild(visit);
    };
    node.forEachChild(visit);
    return defers;
  };
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      const callee = call.expression;
      if (callee.kind === k.Identifier && isOurs((callee as Ast.Identifier).text, 'connect')) {
        const [argument] = call.arguments;
        if (host.serverComponents) found.add('server-components');
        if (argument?.kind === k.ObjectLiteralExpression) {
          const names = (argument as Ast.ObjectLiteralExpression).properties.map((property) => {
            const key = (property as Ast.PropertyAssignment).name;
            return key?.kind === k.Identifier ? (key as Ast.Identifier).text : '';
          });
          if (names.some((name) => AUTH_OPTIONS.has(name))) found.add('auth');
        } else if (argument?.kind === k.Identifier && signals) {
          // connect(session) in a module that makes signals: a signal of clients, one per account.
          found.add('auth');
        }
      }
      if (callee.kind === k.PropertyAccessExpression && host.serverComponents && directive !== 'use client') {
        // A server component awaiting a definition: api.fetch(todo, id), api.preload(todo, id); api.accept(result) in an action's caller.
        const name = (callee as Ast.PropertyAccessExpression).name.text;
        if ((name === 'fetch' || name === 'preload') && call.arguments.length && call.arguments[0]!.kind === k.Identifier) found.add('server-components');
      }
      if (callee.kind === k.PropertyAccessExpression && (callee as Ast.PropertyAccessExpression).name.text === 'accept' && call.arguments.length === 1) {
        if (host.serverComponents) found.add('server-components');
      }
    }
    if ((node.kind === k.JsxElement) && tagName((node as Ast.JsxElement).openingElement) === 'Suspense' && !found.has('later-parts')) {
      if (defersQuery(node)) found.add('later-parts');
    }
    // <Later> of the generated module: one response in parts.
    if (node.kind === k.JsxElement || node.kind === k.JsxSelfClosingElement) {
      const opening = node.kind === k.JsxElement ? (node as Ast.JsxElement).openingElement : node;
      const name = (opening as Ast.JsxOpeningElement).tagName.kind === k.Identifier ? tagName(opening) : undefined;
      if (name && isOurs(name, 'Later')) found.add('later-parts');
    }
    node.forEachChild(visit);
  };
  sourceFile.forEachChild(visit);
  return found;
}

/** A module's directive: a `'use client'` or `'use server'` string at the top. */
export function directiveOf(k: typeof Ast.SyntaxKind, sourceFile: Ast.SourceFile): 'use client' | 'use server' | undefined {
  for (const statement of sourceFile.statements) {
    const expression = (statement as Ast.ExpressionStatement).expression;
    if (statement.kind !== k.ExpressionStatement || expression.kind !== k.StringLiteral) break;
    const text = (expression as Ast.StringLiteral).text;
    if (text === 'use client' || text === 'use server') return text;
  }
  return undefined;
}

/** The topics of several modules, in the guide's order. */
export function topicsIn(host: TopicHost, files: readonly string[]): Topic[] {
  const found = new Set<Topic>();
  for (const file of files) {
    const sourceFile = host.sourceFileOf(file);
    if (sourceFile) for (const topic of topicsOf(host, sourceFile)) found.add(topic);
    for (const topic of host.compiled?.(file) ?? []) found.add(topic);
  }
  return TOPIC_NAMES.filter((topic) => found.has(topic));
}
