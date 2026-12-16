import { fileURLToPath, URL } from 'node:url';
import { cloudflare } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const webModules = (pkg: string) => fileURLToPath(new URL(`./web/node_modules/${pkg}`, import.meta.url));

export default defineConfig({
  publicDir: 'web/public',
  plugins: [
    react(),
    cloudflare({
      inspectorPort: false,
    }),
  ],
  resolve: {
    alias: [
      { find: '@', replacement: fileURLToPath(new URL('./web/src', import.meta.url)) },
      { find: 'react/jsx-dev-runtime', replacement: webModules('react/jsx-dev-runtime') },
      { find: 'react/jsx-runtime', replacement: webModules('react/jsx-runtime') },
      { find: 'react-dom/client', replacement: webModules('react-dom/client') },
      { find: 'react-dom', replacement: webModules('react-dom') },
      { find: 'react-router-dom', replacement: webModules('react-router-dom') },
      { find: 'react', replacement: webModules('react') },
      { find: 'zustand', replacement: webModules('zustand') },
    ],
  },
  build: {
    sourcemap: false,
    target: 'es2022',
  },
});
