import _ from 'lodash';
import { get as getEs, sortBy as sortByEs, map as mapEs, groupBy as groupByEs } from 'lodash-es';
import Fuse from 'fuse.js';
import { matchSorter, rankings } from 'match-sorter';
import { Bar, BarChart, Line, LineChart, XAxis, YAxis, Tooltip } from 'recharts';
import { startQuery } from '../graphql';
export { __React, __ReactDOM } from './_rt';

// lodash: each call names a field by string; the component reads others itself.
export function LodashGet() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <p>{_.get(todo, 'author.name')} {todo.done ? 'x' : ''}</p>;
}
export function LodashGetArray() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <p>{_.get(todo, ['author', 'name'])}</p>;
}
export function LodashMap() {
  const todos = startQuery().todos({ limit: 2 });
  return <p>{_.map(todos, 'text').join(', ')}</p>;
}
export function LodashSortBy() {
  const todos = startQuery().todos({ limit: 2 });
  return <ul>{_.sortBy(todos, 'text').map((todo) => <li key={todo.id}>{todo.done ? 'x' : ''}</li>)}</ul>;
}
export function LodashSortByMany() {
  const todos = startQuery().todos({ limit: 2 });
  return <ul>{_.sortBy(todos, ['done', 'author.name']).map((todo) => <li key={todo.id}>{todo.tags.length}</li>)}</ul>;
}
export function LodashGroupBy() {
  const todos = startQuery().todos({ limit: 2 });
  const groups = _.groupBy(todos, 'done');
  return <ul>{Object.entries(groups).map(([key, rows]) => <li key={key}>{rows.map((todo) => todo.text).join(', ')}</li>)}</ul>;
}
export function LodashKeyBy() {
  const todos = startQuery().todos({ limit: 2 });
  const byId = _.keyBy(todos, 'id');
  return <p>{Object.values(byId).map((todo) => todo.text).join(', ')}</p>;
}
export function LodashUniqBy() {
  const todos = startQuery().todos({ limit: 2 });
  return <p>{_.uniqBy(todos, 'author.name').map((todo) => todo.id).join(', ')}</p>;
}
export function LodashPick() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const picked = _.pick(todo, ['text', 'done']);
  return <p>{picked.text} {picked.done ? 'x' : ''}</p>;
}
export function LodashOmit() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const rest = _.omit(todo, ['comments']);
  return <p>{rest.text} {rest.author?.name}</p>;
}
export function LodashOrderBy() {
  const todos = startQuery().todos({ limit: 2 });
  return <ul>{_.orderBy(todos, ['done', 'text'], ['asc', 'desc']).map((todo) => <li key={todo.id}>{todo.tags.length}</li>)}</ul>;
}
export function LodashSortByFn() {
  const todos = startQuery().todos({ limit: 2 });
  return <ul>{_.sortBy(todos, (todo) => todo.author?.name).map((todo) => <li key={todo.id}>{todo.done ? 'x' : ''}</li>)}</ul>;
}

// lodash-es, the same by named imports.
export function EsGet() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <p>{getEs(todo, 'author.name')}</p>;
}
export function EsSortBy() {
  const todos = startQuery().todos({ limit: 2 });
  return <ul>{sortByEs(todos, 'text').map((todo) => <li key={todo.id}>{todo.done ? 'x' : ''}</li>)}</ul>;
}
export function EsMap() {
  const todos = startQuery().todos({ limit: 2 });
  return <p>{mapEs(todos, 'text').join(', ')}</p>;
}
export function EsGroupBy() {
  const todos = startQuery().todos({ limit: 2 });
  return <p>{Object.keys(groupByEs(todos, 'author.name')).join(', ')}</p>;
}

// fuse.js, the docs' first example: keys by name, a nested one among them.
export function FuseKeys() {
  const todos = startQuery().todos({ limit: 2 });
  const fuse = new Fuse(todos, { keys: ['text', 'author.name'] });
  return <ul>{fuse.search('text').map((result) => <li key={result.refIndex}>{result.item.done ? 'x' : ''}</li>)}</ul>;
}
export function FuseWeighted() {
  const todos = startQuery().todos({ limit: 2 });
  const fuse = new Fuse(todos, { keys: [{ name: 'text', weight: 2 }, { name: 'tags', weight: 1 }] });
  return <ul>{fuse.search('tags').map((result) => <li key={result.refIndex}>{result.item.id}</li>)}</ul>;
}
// fuse.js: a key's path written as a list, alone and as an object's name, through objects the code made around the rows.
export function FuseKeyPathHeld() {
  const rows = startQuery().todos({ limit: 2 }).map((todo) => ({ row: todo }));
  const fuse = new Fuse(rows, { keys: [{ name: ['row', 'author', 'name'], weight: 1 }] });
  return <ul>{fuse.search('a').map((result) => <li key={result.refIndex}>{result.item.row.id}</li>)}</ul>;
}
export function FuseKeyListHeld() {
  const rows = startQuery().todos({ limit: 2 }).map((todo) => ({ row: todo }));
  const fuse = new Fuse(rows, { keys: [['row', 'author', 'name']] });
  return <ul>{fuse.search('a').map((result) => <li key={result.refIndex}>{result.item.row.id}</li>)}</ul>;
}

// lodash-es: a path through what Object.groupBy makes, and through a const that holds the rows two deep.
export function LodashGroupedGet() {
  const groups = Object.groupBy(startQuery().todos({ limit: 2 }), () => 'all');
  return <p>{String(getEs(groups, 'all[0].author.name'))}</p>;
}
export function LodashNestedGet() {
  const state = { ui: { open: true }, data: { list: startQuery().todos({ limit: 2 }) } };
  return <p>{String(getEs(state, 'data.list[0].text'))}</p>;
}

// match-sorter: keys by name and by function.
export function MatchSorterKeys() {
  const todos = startQuery().todos({ limit: 2 });
  return <ul>{matchSorter(todos, 'text', { keys: ['text', 'author.name'] }).map((todo) => <li key={todo.id}>{todo.done ? 'x' : ''}</li>)}</ul>;
}
export function MatchSorterFn() {
  const todos = startQuery().todos({ limit: 2 });
  return <ul>{matchSorter(todos, 'a', { keys: [(todo) => todo.tags.join(' ')] }).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}

// match-sorter: keys written as objects, with a threshold or ranking bounds, and a list of them in a module const.
const keyObjects = [{ key: 'text', threshold: rankings.CONTAINS }];
export function MatchSorterKeyObjects() {
  const todos = startQuery().todos({ limit: 2 });
  return <ul>{matchSorter(todos, 'a', { keys: [{ key: 'author.name', threshold: rankings.CONTAINS }, { key: 'tags', minRanking: rankings.CONTAINS, maxRanking: rankings.EQUAL }] })
    .map((todo) => <li key={todo.id}>{todo.done ? 'x' : ''}</li>)}</ul>;
}
export function MatchSorterKeyConst() {
  const todos = startQuery().todos({ limit: 2 });
  return <ul>{matchSorter(todos, 't', { keys: keyObjects }).map((todo) => <li key={todo.id}>{todo.done ? 'x' : ''}</li>)}</ul>;
}

// recharts: dataKey by name and as a function.
export function RechartsKeys() {
  const samples = startQuery().samples;
  return <LineChart width={400} height={300} data={samples}><XAxis dataKey="label" /><YAxis /><Line dataKey="y" /><Tooltip /></LineChart>;
}
export function RechartsNested() {
  const todos = startQuery().todos({ limit: 2 });
  return <BarChart width={400} height={300} data={todos}><XAxis dataKey="author.name" /><Bar dataKey="tags.length" /></BarChart>;
}
export function RechartsFn() {
  const samples = startQuery().samples;
  return <LineChart width={400} height={300} data={samples}><XAxis dataKey={(sample) => sample.x} /><Line dataKey={(sample) => sample.y * 2} /></LineChart>;
}
