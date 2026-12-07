import { computed } from '@preact/signals';
import { todo } from './queries';

// The data itself, through a computed of another module: its readers' reads are in todoQuery's operation.
export const shown = computed(() => todo.data.value);
