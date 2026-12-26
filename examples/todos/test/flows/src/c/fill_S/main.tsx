import { startQuery, type User, type Todo } from '../../graphql';
function S() { const q = startQuery(); const list: (Todo | User)[] = []; list.push(q.viewer); q.todos({ limit: 1 }).forEach((t) => list.push(t)); return <i>{list.map((x) => (x.__typename === 'Todo' ? x.text : x.email))}</i>; }

export function App() { return <S />; }
