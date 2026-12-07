import { addedColumns, changedColumns } from './columns';
import { ownColumns } from './tableErrors';

// Another module adds a column to a registry it imports: what that column reads is not in sight where the registry is read.
addedColumns.push({ title: 'Done', cell: (todo) => String(todo.done) });

// Or changes what an item holds.
changedColumns[0]!.cell = (todo) => todo.author?.name ?? '';

// A module's own registry, added to from here.
ownColumns.unshift({ title: 'Tags', cell: (todo) => todo.tags.join(', ') });
