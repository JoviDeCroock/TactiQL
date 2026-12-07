import { useContext } from 'react';
import { Viewer } from './context';
import { field } from './field';

export function Reader() {
  return <span>{useContext(Viewer)?.[field]}</span>;
}
