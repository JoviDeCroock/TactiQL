import tactiql from '@tactiql/vite-plugin';
import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [tactiql(), preact()],
});
