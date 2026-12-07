import { refetch, isStale, startQuery } from '../graphql';
import { todoText, viewerName } from './scalar';

function useViewerName() {
  return startQuery(viewerName);
}

/** Through a hook: a string tells nothing of where it came from. */
export function Travelled() {
  const name = useViewerName();
  return <p onClick={() => refetch(name)}>{name}</p>;
}

/** Declared with let, or copied: the helper gets only the value. */
export function Copied({ id }: { id: string }) {
  let text = startQuery(todoText, id);
  const copy = text;
  return <p onClick={() => refetch(copy)}>{text} {String(isStale(text))}</p>;
}
