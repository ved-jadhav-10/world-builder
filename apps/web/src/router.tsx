import { createBrowserRouter } from 'react-router';
import { HomeGate, RedirectIfSignedIn, RequireAuth } from '@/components/require-auth';
import { NotFoundScreen, RouteError } from '@/components/route-error';
import { AtlasIndexPage } from '@/routes/atlas-pages';
import {
  CheckEmailPage,
  ForgotPasswordPage,
  ResetPasswordPage,
  SignInPage,
  SignUpPage,
} from '@/routes/auth-pages';
import { CodexHome, EntityListPage } from '@/routes/codex-pages';
import { JoinPage } from '@/routes/join-page';
import { TrashPage } from '@/routes/trash-page';
import { WorldLayout } from '@/routes/world-layout';
import { WorldSettingsPage } from '@/routes/world-settings-page';

export const router = createBrowserRouter([
  {
    errorElement: <RouteError />,
    children: [
      {
        element: <RedirectIfSignedIn />,
        children: [
          { path: '/sign-in', element: <SignInPage /> },
          { path: '/sign-up', element: <SignUpPage /> },
        ],
      },
      // Reached from an email link, so they work whether or not someone is signed in.
      { path: '/check-email', element: <CheckEmailPage /> },
      { path: '/forgot-password', element: <ForgotPasswordPage /> },
      { path: '/reset-password', element: <ResetPasswordPage /> },
      // An invite link works for visitors too: it asks them to sign in or up, then brings them back.
      { path: '/join/:token', element: <JoinPage /> },
      // The list of worlds whose owners chose to be found, and the link in the daily summary email.
      { path: '/discover', lazy: () => import('@/routes/discover-page') },
      { path: '/unsubscribe/:token', lazy: () => import('@/routes/unsubscribe-page') },
      // A world's public reader wiki: no account needed.
      {
        path: '/wiki/:slug',
        lazy: async () => ({ Component: (await import('@/routes/wiki-pages')).WikiLayout }),
        children: [
          {
            index: true,
            lazy: async () => ({ Component: (await import('@/routes/wiki-pages')).WikiHomePage }),
          },
          {
            path: 'e/:entryId',
            lazy: async () => ({ Component: (await import('@/routes/wiki-pages')).WikiEntryPage }),
          },
          {
            path: 'maps',
            lazy: async () => ({ Component: (await import('@/routes/wiki-pages')).WikiMapsPage }),
          },
          {
            path: 'maps/:mapId',
            lazy: async () => ({ Component: (await import('@/routes/wiki-pages')).WikiMapPage }),
          },
          {
            path: 'timeline',
            lazy: async () => ({
              Component: (await import('@/routes/wiki-pages')).WikiTimelinePage,
            }),
          },
          {
            path: 'connections',
            lazy: async () => ({
              Component: (await import('@/routes/wiki-pages')).WikiConnectionsPage,
            }),
          },
        ],
      },
      // The front door: your worlds when signed in, the public front page when not.
      { path: '/', element: <HomeGate /> },
      {
        element: <RequireAuth />,
        children: [
          { path: '/account', lazy: () => import('@/routes/account-page') },
          // Where the installed phone app starts: the world used last (see lib/companion.ts).
          {
            path: '/companion',
            lazy: async () => ({
              Component: (await import('@/routes/companion-page')).CompanionStart,
            }),
          },
          { path: '/following', lazy: () => import('@/routes/following-page') },
          {
            path: '/w/:slug',
            element: <WorldLayout />,
            children: [
              { index: true, element: <CodexHome /> },
              { path: 'codex/:typeKey', element: <EntityListPage /> },
              // The editor-heavy pages load on demand to keep the first load small.
              { path: 'e/:entityId', lazy: () => import('@/routes/entity-page') },
              { path: 'search', lazy: () => import('@/routes/search-page') },
              { path: 'timeline', lazy: () => import('@/routes/timeline-page') },
              { path: 'quests', lazy: () => import('@/routes/quests-page') },
              {
                path: 'plot',
                lazy: async () => ({
                  Component: (await import('@/routes/plot-pages')).PlotIndexPage,
                }),
              },
              {
                path: 'plot/:boardId',
                lazy: async () => ({
                  Component: (await import('@/routes/plot-pages')).PlotBoardPage,
                }),
              },
              { path: 'continuity', lazy: () => import('@/routes/continuity-page') },
              { path: 'diplomacy', lazy: () => import('@/routes/diplomacy-page') },
              { path: 'tree', lazy: () => import('@/routes/content-tree-page') },
              // The same entry page, shown alone in a small window (see lib/popout.ts).
              { path: 'popout/e/:entityId', lazy: () => import('@/routes/entity-page') },
              { path: 'tokens', lazy: () => import('@/routes/tokens-page') },
              { path: 'arcs', lazy: () => import('@/routes/arc-page') },
              { path: 'word-check', lazy: () => import('@/routes/word-check-page') },
              { path: 'writing', lazy: () => import('@/routes/writing-page') },
              { path: 'activity', lazy: () => import('@/routes/activity-page') },
              { path: 'comments', lazy: () => import('@/routes/comments-page') },
              { path: 'todos', lazy: () => import('@/routes/todos-page') },
              { path: 'boards', lazy: () => import('@/routes/boards-page') },
              { path: 'boards/:boardId', lazy: () => import('@/routes/board-page') },
              { path: 'handouts', lazy: () => import('@/routes/handouts-page') },
              // The phone-sized "At the table" view, with no sidebar.
              { path: 'companion', lazy: () => import('@/routes/companion-page') },
              // One handout alone and large, for a screen the table can see (GM only).
              {
                path: 'handouts/:handoutId/table',
                lazy: () => import('@/routes/handout-table-page'),
              },
              { path: 'graph', lazy: () => import('@/routes/graph-page') },
              { path: 'family/:entityId', lazy: () => import('@/routes/family-page') },
              { path: 'screen', lazy: () => import('@/routes/screen-page') },
              { path: 'sessions', lazy: () => import('@/routes/sessions-page') },
              { path: 'tables', lazy: () => import('@/routes/tables-page') },
              { path: 'tables/:tableId', lazy: () => import('@/routes/tables-page') },
              { path: 'gallery', lazy: () => import('@/routes/gallery-page') },
              { path: 'atlas', element: <AtlasIndexPage /> },
              { path: 'atlas/:mapId', lazy: () => import('@/routes/map-page') },
              { path: 'trash', element: <TrashPage /> },
              { path: 'settings', element: <WorldSettingsPage /> },
              { path: 'settings/types', lazy: () => import('@/routes/types-settings-page') },
              { path: 'settings/calendar', lazy: () => import('@/routes/calendar-settings-page') },
              {
                path: 'settings/calendar/:calendarId',
                lazy: async () => ({
                  Component: (await import('@/routes/calendar-settings-page')).ExtraCalendarPage,
                }),
              },
              { path: 'settings/currencies', lazy: () => import('@/routes/currencies-page') },
              { path: 'settings/people', lazy: () => import('@/routes/people-page') },
              { path: 'settings/variables', lazy: () => import('@/routes/variables-page') },
              { path: 'settings/book', lazy: () => import('@/routes/book-page') },
              {
                path: 'manuscript',
                lazy: () => import('@/routes/manuscript-layout'),
                children: [
                  {
                    index: true,
                    lazy: async () => ({
                      Component: (await import('@/routes/manuscript-layout')).ManuscriptHome,
                    }),
                  },
                  { path: 's/:sceneId', lazy: () => import('@/routes/scene-page') },
                ],
              },
              { path: 'board', lazy: () => import('@/routes/party-board-page') },
              {
                path: 'board/:threadId',
                lazy: async () => ({
                  Component: (await import('@/routes/party-board-page')).PartyThreadPage,
                }),
              },
            ],
          },
          // The content library lives outside every world (M111).
          { path: '/library', lazy: () => import('@/routes/library-page') },
        ],
      },
      // Writing prompts and challenges: readable by anyone, answering needs an account (M110).
      { path: '/prompts', lazy: () => import('@/routes/prompts-page') },
      { path: '/challenges', lazy: () => import('@/routes/challenges-page') },
      { path: '/challenges/:id', lazy: () => import('@/routes/challenge-page') },
      { path: '*', element: <NotFoundScreen /> },
    ],
  },
]);
