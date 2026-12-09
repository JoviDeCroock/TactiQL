import { staticAdapter } from '@pracht/adapter-static';
import { pracht } from '@pracht/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({ plugins: [pracht({ adapter: staticAdapter() })] });
