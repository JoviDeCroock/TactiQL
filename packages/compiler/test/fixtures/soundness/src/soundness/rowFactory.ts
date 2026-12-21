import type { Todo } from '../graphql';

export type Row = { id: string };

export class RowFactory {
  private constructor(private row: Row) {}

  static make() {
    return new RowFactory({ id: 'plain' });
  }

  build(): Row {
    return { ...this.row };
  }

  captionFor(item: Todo) {
    return item.text;
  }
}

export function copy(source: object) {
  const result = Object.create(Object.getPrototypeOf(source), Object.getOwnPropertyDescriptors(source));
  return result;
}

export const other = { captionFor: (item: Todo) => item.author?.name ?? '' };
