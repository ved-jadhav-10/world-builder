import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The API listens on API_PORT (3000 unless set), and the dev proxy follows it.
const apiPort = process.env.API_PORT ?? '3000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  // Pre-bundle what the lazily loaded scene editor and map viewer import, so opening the first
  // scene or map in dev does not trigger a dependency re-optimisation and page reload.
  optimizeDeps: {
    include: [
      '@tiptap/pm/state',
      '@tiptap/pm/view',
      'leaflet',
      'react-dom/server',
      'fflate',
      'three',
      'three/addons/controls/OrbitControls.js',
      'three/addons/lines/Line2.js',
      'three/addons/lines/LineGeometry.js',
      'three/addons/lines/LineMaterial.js',
      'three/addons/renderers/CSS2DRenderer.js',
    ],
  },
  server: {
    port: 5173,
    strictPort: true,
    // Same-origin API calls: session cookies work without CORS.
    // `ws` carries live editing (/api/collab) through the same address.
    proxy: { '/api': { target: `http://localhost:${apiPort}`, ws: true } },
  },
});
