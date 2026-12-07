import { createContext } from 'react';
import type { User } from './graphql';

export const Viewer = createContext<User | null>(null);
