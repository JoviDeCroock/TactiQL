import type { Todo } from '../graphql';
import { handed, mapText } from './xmapDefs';

function fill(map: Map<string, (todo: Todo) => string>) {
  map.set('text', mapText);
}
fill(handed);
