import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  css: { postcss: { plugins: [] } }, // without this, Vite picks up the settings of the other app in this repository
  server: { proxy: { '/api': 'http://localhost:8799' } },
});
