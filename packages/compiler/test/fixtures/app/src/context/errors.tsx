import { startQuery, type Todo, type User } from '../graphql';
import { ViewerContext } from './viewer';

const Session = createContext<{ viewer: User | null } | null>(null);

// A provider whose value comes from state: not query data the compiler can follow.
export function FromState() {
  const [viewer] = useState<User | null>(null);
  return <Session.Provider value={{ viewer }}>{null}</Session.Provider>;
}

// The contexts passed on as values: they may be provided out of sight.
export const contexts = [ViewerContext, Session];

// A default holding schema data, which no query selects for.
declare const placeholder: Todo;
export const Defaulted = createContext<{ todo: Todo | null }>({ todo: placeholder });

// A reader's arguments are added to its providers' queries: they must be constants.
export function Avatar({ size }: { size: number }) {
  return <img src={useContext(Session)?.viewer?.avatar({ size }) ?? ''} />;
}

// A context made in a component is not followed.
export function Local() {
  const Made = createContext<Todo | null>(null);
  const todo = useContext(Made);
  return <p>{todo?.text}</p>;
}

export function Viewer() {
  const viewer = startQuery().viewer;
  return <Session value={{ viewer }}>{null}</Session>;
}
