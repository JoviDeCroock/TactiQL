import { useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Virtuoso, VirtuosoGrid, GroupedVirtuoso, TableVirtuoso, VirtuosoMockContext, VirtuosoGridMockContext } from 'react-virtuoso';
import type { ReactNode } from 'react';
import { startQuery, type Todo } from '../graphql';
export { __React, __ReactDOM } from './_rt';

// The package's own test setup: a viewport and item size, so that items render without layout.
export const __Wrap = ({ children }: { children: ReactNode }) => (
  <VirtuosoMockContext.Provider value={{ viewportHeight: 300, itemHeight: 30 }}>
    <VirtuosoGridMockContext.Provider value={{ viewportHeight: 300, viewportWidth: 300, itemHeight: 30, itemWidth: 300 }}>{children}</VirtuosoGridMockContext.Provider>
  </VirtuosoMockContext.Provider>
);

// @tanstack/react-virtual, the docs' first example, with the rows of a query.
export function Virtual() {
  const todos = startQuery().todos({ limit: 2 });
  const parentRef = useRef<HTMLDivElement>(null);
  const rowVirtualizer = useVirtualizer({ count: todos.length, getScrollElement: () => parentRef.current, estimateSize: () => 35 });
  return (
    <div ref={parentRef} style={{ height: 400, overflow: 'auto' }}>
      <div style={{ height: rowVirtualizer.getTotalSize(), position: 'relative' }}>
        {rowVirtualizer.getVirtualItems().map((virtualItem) => (
          <div key={virtualItem.key} style={{ position: 'absolute', top: 0, height: virtualItem.size, transform: `translateY(${virtualItem.start}px)` }}>
            {todos[virtualItem.index]!.text}
          </div>
        ))}
      </div>
    </div>
  );
}

// react-virtual with a key of the row's own (getItemKey).
export function VirtualKey() {
  const todos = startQuery().todos({ limit: 2 });
  const parentRef = useRef<HTMLDivElement>(null);
  const rowVirtualizer = useVirtualizer({ count: todos.length, getScrollElement: () => parentRef.current, estimateSize: () => 35, getItemKey: (index) => todos[index]!.id });
  return <div ref={parentRef}>{rowVirtualizer.getVirtualItems().map((item) => <div key={item.key}>{todos[item.index]!.done ? 'x' : ''}</div>)}</div>;
}

// react-virtuoso, the docs' first example with data and itemContent.
export function VirtuosoData() {
  const todos = startQuery().todos({ limit: 2 });
  return <Virtuoso style={{ height: 400 }} data={todos} itemContent={(_index, todo) => <div>{todo.text} {todo.author?.name}</div>} />;
}

// react-virtuoso by count, reading the rows by index.
export function VirtuosoCount() {
  const todos = startQuery().todos({ limit: 2 });
  return <Virtuoso style={{ height: 400 }} totalCount={todos.length} itemContent={(index) => <div>{todos[index]!.text}</div>} />;
}

// react-virtuoso with computeItemKey reading a field.
export function VirtuosoKey() {
  const todos = startQuery().todos({ limit: 2 });
  return <Virtuoso style={{ height: 400 }} data={todos} computeItemKey={(_index, todo) => todo.id} itemContent={(_index, todo) => <span>{todo.done ? 'x' : ''}</span>} />;
}

// A component of the app given to itemContent.
function Row({ todo }: { todo: Todo }) {
  return <div>{todo.tags.join(', ')}</div>;
}
export function VirtuosoComponent() {
  const todos = startQuery().todos({ limit: 2 });
  return <Virtuoso style={{ height: 400 }} data={todos} itemContent={(_index, todo) => <Row todo={todo} />} />;
}

// TableVirtuoso and VirtuosoGrid.
export function VirtuosoTable() {
  const todos = startQuery().todos({ limit: 2 });
  return <TableVirtuoso style={{ height: 400 }} data={todos} itemContent={(_index, todo) => <><td>{todo.text}</td><td>{todo.author?.name}</td></>} />;
}
export function VirtuosoGridData() {
  const todos = startQuery().todos({ limit: 2 });
  return <VirtuosoGrid style={{ height: 400 }} data={todos} itemContent={(_index, todo) => <div>{todo.text}</div>} />;
}

// GroupedVirtuoso: groups counted from the data, items by index.
export function VirtuosoGrouped() {
  const todos = startQuery().todos({ limit: 2 });
  return <GroupedVirtuoso style={{ height: 400 }} groupCounts={[todos.length]} groupContent={() => <b>All</b>} itemContent={(index) => <div>{todos[index]!.text}</div>} />;
}
