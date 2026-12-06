'use client'
import { startQuery } from '../graphql';

export const viewerName = () => startQuery().viewer?.name;
