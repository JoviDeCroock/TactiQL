/**
 * A schema of GitHub's size and shape, generated from a seed (GitHub's own is not in the repository):
 * about 300 object types that implement `Node`, an `Actor` interface of five, a timeline union of 40
 * of the Node types, and a mutation per action, each with an input and a keyless payload that
 * returns the `Node` it acted on (GitHub has 1,400 to 1,600 types; this has about 1,700). A
 * `Board` without a key holds a page of the timeline, and `@defer` is declared: a feed read again
 * by its parent's path (a route) and a deferred part at the union, as `<Later>` asks for them.
 */

/** mulberry32: the same seed, the same schema. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PARTS = [
  'Added',
  'Assigned',
  'Base',
  'Blocked',
  'Branch',
  'Check',
  'Closed',
  'Comment',
  'Commit',
  'Connected',
  'Converted',
  'Deployed',
  'Draft',
  'Head',
  'Issue',
  'Label',
  'Locked',
  'Marked',
  'Merged',
  'Milestone',
  'Moved',
  'Pinned',
  'Project',
  'Pull',
  'Ready',
  'Referenced',
  'Removed',
  'Renamed',
  'Reopened',
  'Review',
  'Status',
  'Subscribed',
  'Team',
  'Transferred',
  'Unlabeled',
  'Unlocked',
  'User',
  'Workflow',
];
const ACTIONS = [
  'add',
  'approve',
  'archive',
  'cancel',
  'clone',
  'close',
  'convert',
  'create',
  'delete',
  'dismiss',
  'enable',
  'follow',
  'link',
  'lock',
  'mark',
  'merge',
  'move',
  'pin',
  'publish',
  'remove',
  'rerun',
  'resolve',
  'revert',
  'set',
  'start',
  'submit',
  'transfer',
  'unarchive',
  'unfollow',
  'unlink',
  'unlock',
  'unpin',
  'update',
  'verify',
];

export interface BigSchema {
  sdl: string;
  /** The first mutation field, which returns a payload with the `Node` it acted on. */
  mutation: string;
  /** How many named types the schema has. */
  types: number;
}

export function bigSchema(seed = 1): BigSchema {
  const next = random(seed);
  const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
  const names = new Set<string>();
  const unique = (make: () => string) => {
    for (;;) {
      const name = make();
      if (!names.has(name)) return (names.add(name), name);
    }
  };
  const nodes = Array.from({ length: 300 }, () => unique(() => `${pick(PARTS)}${pick(PARTS)}Event`));
  const actors = ['User', 'Bot', 'Organization', 'Mannequin', 'EnterpriseUserAccount'];
  const timeline = nodes.slice(0, 40);
  const parts: string[] = [
    'directive @defer(if: Boolean! = true, label: String) on FRAGMENT_SPREAD | INLINE_FRAGMENT',
    'interface Node {\n  id: ID!\n}',
    'interface Actor {\n  login: String!\n  url: String!\n}',
    'enum State {\n  OPEN\n  CLOSED\n  MERGED\n}',
    'scalar DateTime',
  ];
  for (const actor of actors)
    parts.push(
      `type ${actor} implements Node & Actor {\n  id: ID!\n  login: String!\n  url: String!\n  name: String\n}`,
    );
  for (const [index, node] of nodes.entries()) {
    const other = nodes[(index * 7 + 3) % nodes.length]!;
    parts.push(
      `type ${node} implements Node {\n  id: ID!\n  title: String\n  createdAt: DateTime!\n  state: State\n  actor: Actor\n  subject: ${other}\n  count: Int!\n}`,
    );
  }
  parts.push(`union TimelineItem = ${timeline.join(' | ')}`);
  parts.push('type PageInfo {\n  endCursor: String\n  hasNextPage: Boolean!\n}');
  parts.push('type TimelineConnection {\n  totalCount: Int!\n  nodes: [TimelineItem]\n  pageInfo: PageInfo!\n}');
  parts.push('type Board {\n  name: String!\n  items(first: Int, after: String): TimelineConnection!\n}');
  parts.push(
    'type Issue implements Node {\n  id: ID!\n  title: String!\n  number: Int!\n  author: Actor\n  timelineItems(first: Int, after: String): TimelineConnection!\n}',
  );
  const mutations: string[] = [];
  for (let index = 0; index < 750; index++) {
    const field = unique(() => `${pick(ACTIONS)}${pick(PARTS)}${pick(PARTS)}`);
    const type = `${field[0]!.toUpperCase()}${field.slice(1)}`;
    parts.push(`input ${type}Input {\n  subjectId: ID!\n  body: String\n  clientMutationId: String\n}`);
    parts.push(`type ${type}Payload {\n  clientMutationId: String\n  subject: Node\n  actor: Actor\n}`);
    mutations.push(`  ${field}(input: ${type}Input!): ${type}Payload`);
  }
  parts.push(
    'type Query {\n  node(id: ID!): Node\n  issue(number: Int!): Issue\n  board(name: String!): Board\n  viewer: User!\n}',
  );
  parts.push(`type Mutation {\n${mutations.join('\n')}\n}`);
  const sdl = `${parts.join('\n\n')}\n`;
  return {
    sdl,
    mutation: mutations[0]!.trim().split('(')[0]!,
    types: (sdl.match(/^(type|interface|union|enum|input|scalar) /gm) ?? []).length,
  };
}
