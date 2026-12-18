import {
  MutationCache,
  onlineManager,
  QueryCache,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router/dom';
import { ApiError } from '@/api/client';
import { AppToaster } from '@/components/app-toaster';
import { OfflineOwner } from '@/components/offline-watcher';
import { persistQueries, restoreQueries } from '@/lib/query-persist';
import { registerServiceWorker } from '@/lib/register-sw';
import { watchSystemTheme } from '@/lib/theme';
import { mountPoint } from '@/lib/wiki-handoff';
import { router } from '@/router';
import './index.css';

/** A lapsed session anywhere sends the user back to sign in. */
function onApiError(error: unknown) {
  if (
    error instanceof ApiError &&
    error.status === 401 &&
    !location.pathname.startsWith('/sign-')
  ) {
    void router.navigate(`/sign-in?next=${encodeURIComponent(location.pathname)}`);
  }
}

watchSystemTheme();
// A page opened with no network gets no 'offline' event, so the queries are told now: they then
// wait for the network (showing what was kept) instead of failing.
onlineManager.setOnline(navigator.onLine);

const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: onApiError }),
  mutationCache: new MutationCache({ onError: onApiError }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // Client errors (404, 403…) won't fix themselves; only retry server/network trouble.
      retry: (failureCount, error) =>
        !(error instanceof ApiError && error.status < 500) && failureCount < 2,
    },
  },
});

// What was last seen is put back first (briefly: a slow device must not hold the page up), so a
// page opened with no network has something to show.
async function start() {
  await Promise.race([
    restoreQueries(queryClient),
    new Promise((resolve) => setTimeout(resolve, 1500)),
  ]).catch(() => undefined);
  persistQueries(queryClient);
  registerServiceWorker();
  render();
}

function render() {
  // A public wiki page arrives with its text already in #root; it stays on screen until the app's
  // first wiki page is ready (see lib/wiki-handoff.ts). Every other page mounts in #root as usual.
  const container = mountPoint({
    root: document.getElementById('root')!,
    makeStage: (root) => {
      const stage = document.createElement('div');
      root.after(stage);
      return stage;
    },
    later: (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  });
  createRoot(container).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <OfflineOwner />
        <RouterProvider router={router} />
        <AppToaster />
      </QueryClientProvider>
    </StrictMode>,
  );
}

void start();
