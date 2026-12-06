/** @jsxImportSource preact */
import { startQuery } from '../graphql';

export const todoCount = () => (startQuery().todos)({ limit: 1 }).length;

export const avatar = () => startQuery().viewer?.['avatar']({ size: 16 });
