import { startPages } from '../graphql';

export function CaptureViaArgument(onlyDone: boolean) {
  const feed = startPages((query, offset = 0) => query.todos({ limit: 2, offset }), () => undefined);
  const items = feed.pages.flat();
  return SelectFields({ items, onlyDone });
}

function SelectFields({ items, onlyDone }: { items: readonly import('../graphql').Todo[]; onlyDone: boolean }) {
  return items.map((item) => onlyDone ? item.done : item.text);
}
