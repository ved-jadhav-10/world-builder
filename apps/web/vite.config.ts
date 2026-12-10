import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { build, defineConfig, type Plugin } from 'vite';

// The API listens on API_PORT (3000 unless set), and the dev proxy follows it.
const apiPort = process.env.API_PORT ?? '3000';

/**
 * The service worker (src/sw/sw.ts) is built on its own, as one plain script served at /sw.js,
 * with the list of this build's files to keep for opening the app offline. It is a small worker
 * of our own rather than vite-plugin-pwa/workbox: the rules that matter here (a cache per signed-in
 * person, never the API) are ours to state, and it adds no dependency. In the dev server it is
 * off unless VITE_ENABLE_SW=true (see lib/register-sw.ts).
 */
/** The files of a build to keep for opening the app offline: scripts, styles and fonts. */
const precacheList = (files: string[]) =>
  files.filter((file) => /.(?:js|css|woff2?)$/.test(file) && file !== 'sw.js');

async function buildWorker(files: string[], outDir: string | false) {
  const precache = precacheList(files);
  const id = createHash('sha1').update(files.join(',')).digest('hex').slice(0, 10);
  const result = await build({
    configFile: false,
    logLevel: 'warn',
    publicDir: false,
    define: {
      BUILD_ID: JSON.stringify(id),
      PRECACHE_JSON: JSON.stringify(JSON.stringify(precache.map((f) => `/${f}`))),
    },
    build: {
      outDir: outDir || 'dist',
      emptyOutDir: false,
      write: outDir !== false,
      minify: true,
      lib: { entry: 'src/sw/sw.ts', formats: ['iife'], name: 'atlasSw', fileName: () => 'sw.js' },
    },
  });
  const output = (Array.isArray(result) ? result[0] : result) as {
    output?: { code?: string }[];
  };
  return output.output?.[0]?.code ?? '';
}

function serviceWorker(): Plugin {
  return {
    name: 'atlas-service-worker',
    async writeBundle(options, bundle) {
      await buildWorker(Object.keys(bundle), options.dir ?? 'dist');
    },
    configureServer(server) {
      if (process.env.VITE_ENABLE_SW !== 'true') return;
      server.middlewares.use('/sw.js', (_request, response) => {
        void buildWorker([], false).then((code) => {
          response.setHeader('content-type', 'text/javascript');
          response.setHeader('cache-control', 'no-cache');
          response.end(code);
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serviceWorker()],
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
