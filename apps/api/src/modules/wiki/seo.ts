import { createHash } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  escapeXml,
  READER_START,
  richTextToFoundryHtml,
  type WikiEntry,
  type WikiGraph,
  type WikiHome,
  type WikiMaps,
  type WikiMapView,
  type WikiTimeline,
} from '@atlas/shared';
import type { DbOrTx } from '../../db/client';
import { worlds } from '../../db/schema';
import { env } from '../../env';
import { HttpError } from '../../errors';
import { wikiConnections } from './graph';
import { wikiMapView, wikiMaps } from './maps';
import { wikiEntry, wikiHome, wikiTimeline } from './service';

/*
 * The wiki for search engines. When the API serves the built app, the address of a public wiki
 * page answers with the app's own index.html plus the page's real content, so a crawler that does
 * not run scripts still reads it (the app replaces it on load). There is no server-side React: a
 * small plain HTML version of each kind of page is written here.
 *
 * What goes in the page is exactly what a signed-out reader who has chosen no chapter sees. It is
 * got from the wiki's own functions (the ones the wiki API answers with), called for the start of
 * the book and with no passes, so every rule about secret blocks, spoiler and date blocks, GM-only
 * fields, held-back entries and pages with their own password is applied by them; nothing here
 * filters anything a second time. A wiki that is off, not opted in to search engines, has a
 * password, or is gone gets the plain page (marked "noindex") with nothing of the world in it, and
 * answers the same whether or not the address exists.
 */

type WorldRow = typeof worlds.$inferSelect;

/** What the crawler-facing pages are about the reader: nobody, at the very start of the book. */
const CRAWLER = READER_START;

/** The wiki behind an address, if search engines may read it: open, no password, opted in. */
export async function searchableWiki(db: DbOrTx, slug: string): Promise<WorldRow | null> {
  if (!env.publicWikis) return null;
  const [row] = await db
    .select()
    .from(worlds)
    .where(
      and(
        eq(worlds.slug, slug),
        isNull(worlds.deletedAt),
        eq(worlds.wikiEnabled, true),
        eq(worlds.wikiSearchEngines, true),
        isNull(worlds.wikiPasswordHash),
      ),
    );
  return row ?? null;
}

export const siteOrigin = () => env.WEB_ORIGIN.replace(/\/+$/, '');
const wikiPath = (slug: string, rest = '') => `/wiki/${encodeURIComponent(slug)}${rest}`;
const absolute = (path: string) => `${siteOrigin()}${path}`;
const esc = escapeXml;

/** One page ready to go into the app's index.html. */
export interface SeoPage {
  title: string;
  description: string;
  /** Path of the page, without the query. */
  path: string;
  /** Inner HTML of the root element. */
  body: string;
  /** Absolute address of a picture shown on the page, if it has a public one. */
  image?: string | null;
  kind: 'website' | 'article';
  /** False for a page with nothing to read yet (an empty timeline) or a locked page. */
  indexable: boolean;
}

/** A readable one-line summary: whitespace folded, cut at a word near `max` characters. */
export function blurb(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The words of an editor document, for a description. */
function wordsOf(doc: unknown): string {
  const out: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const { text, content } = node as { text?: unknown; content?: unknown };
    if (typeof text === 'string') out.push(text);
    if (Array.isArray(content)) {
      for (const child of content) walk(child);
      out.push(' ');
    }
  };
  walk(doc);
  return out.join('');
}

const link = (slug: string, rest: string, label: string) =>
  `<a href="${esc(wikiPath(slug, rest))}">${esc(label)}</a>`;

function pageNav(slug: string): string {
  return `<nav><ul><li>${link(slug, '', 'All entries')}</li><li>${link(slug, '/maps', 'Maps')}</li><li>${link(slug, '/timeline', 'Timeline')}</li><li>${link(slug, '/connections', 'Connections')}</li></ul></nav>`;
}

/** The pages of a wiki that are lists are cut here so one huge world cannot make a huge page. */
const LIST_LIMIT = 1000;

function homePage(home: WikiHome): SeoPage {
  const { slug, name } = home.world;
  const note = home.world.intro || home.world.description;
  const sections = home.types
    .map((type) => {
      const ofType = home.entries.filter((entry) => entry.typeKey === type.key);
      const items = ofType
        .slice(0, LIST_LIMIT)
        .map(
          (entry) =>
            `<li>${link(slug, `/e/${entry.id}`, entry.name)}${
              entry.aliases.length ? ` (${esc(entry.aliases.join(', '))})` : ''
            }${entry.summary ? `: ${esc(entry.summary)}` : ''}</li>`,
        )
        .join('');
      return `<section><h2>${esc(type.name)}</h2><ul>${items}</ul></section>`;
    })
    .join('');
  // Type names are singular words, so the description counts entries rather than each type.
  const total = home.entries.length;
  const kinds = total > 0 ? `${total} ${total === 1 ? 'entry' : 'entries'}` : '';
  return {
    title: `${name}: a reader's wiki`,
    description: blurb(
      note || (kinds ? `${name}, with ${kinds}.` : `The reader's wiki of ${name}.`),
    ),
    path: wikiPath(slug),
    body: `<main><h1>${esc(name)}</h1>${note ? `<p>${esc(note)}</p>` : ''}${pageNav(slug)}${sections}</main>`,
    kind: 'website',
    indexable: home.entries.length > 0,
  };
}

function entryPage(slug: string, worldName: string, entry: WikiEntry): SeoPage {
  const path = wikiPath(slug, `/e/${entry.id}`);
  const title = `${entry.name} | ${worldName}`;
  const head = `<h1>${esc(entry.name)}</h1><p>${esc(entry.type.name)} in ${link(slug, '', worldName)}</p>`;
  if (entry.locked) {
    return {
      title,
      description: blurb(`${entry.type.name} in ${worldName}. This page needs a password.`),
      path,
      body: `<main><article>${head}<p>This page needs a password.</p></article></main>`,
      kind: 'article',
      indexable: false,
    };
  }
  const portrait = entry.images.find((image) => image.isPortrait) ?? entry.images[0];
  const pictureUrl = (id: string) => `/api/wiki/${encodeURIComponent(slug)}/images/${id}/file`;
  const fields = entry.fields.length
    ? `<dl>${entry.fields.map((f) => `<dt>${esc(f.label)}</dt><dd>${esc(f.text)}</dd>`).join('')}</dl>`
    : '';
  const links = entry.links.length
    ? `<h2>Connections</h2><ul>${entry.links
        .map(
          (l) =>
            `<li>${esc(l.label)} ${link(slug, `/e/${l.other.id}`, l.other.name)}${l.notes ? `: ${esc(l.notes)}` : ''}</li>`,
        )
        .join('')}</ul>`
    : '';
  const pictures = entry.images
    .map(
      (image) =>
        `<figure><img src="${esc(pictureUrl(image.id))}" alt="${esc(image.caption || entry.name)}" width="${image.width}" height="${image.height}">${
          image.caption ? `<figcaption>${esc(image.caption)}</figcaption>` : ''
        }</figure>`,
    )
    .join('');
  const article = richTextToFoundryHtml(entry.body as { content?: unknown[] } | null);
  const description =
    entry.summary || blurb(wordsOf(entry.body)) || `${entry.type.name} in ${worldName}.`;
  return {
    title,
    description: blurb(description),
    path,
    body: `<main><article>${head}${
      entry.aliases.length ? `<p>Also known as ${esc(entry.aliases.join(', '))}</p>` : ''
    }${entry.summary ? `<p><strong>${esc(entry.summary)}</strong></p>` : ''}${article}${fields}${links}${pictures}</article></main>`,
    image: portrait ? absolute(pictureUrl(portrait.id)) : null,
    kind: 'article',
    indexable: true,
  };
}

function timelinePage(slug: string, timeline: WikiTimeline): SeoPage {
  const name = timeline.world.name;
  const events = timeline.years.flatMap((year) => year.events).length;
  const years = timeline.years
    .map(
      (year) =>
        `<section><h2>${esc(year.label)}</h2><ul>${year.events
          .map(
            (event) =>
              `<li>${esc(event.when)}: ${link(slug, `/e/${event.id}`, event.name)}${event.summary ? `. ${esc(event.summary)}` : ''}</li>`,
          )
          .join('')}</ul></section>`,
    )
    .join('');
  return {
    title: `The timeline | ${name}`,
    description: blurb(`The timeline of ${name}: ${events} dated events.`),
    path: wikiPath(slug, '/timeline'),
    body: `<main><h1>The timeline of ${esc(name)}</h1>${pageNav(slug)}${years}</main>`,
    kind: 'website',
    indexable: events > 0,
  };
}

function connectionsPage(slug: string, graph: WikiGraph): SeoPage {
  const name = graph.world.name;
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const edges = graph.edges
    .slice(0, LIST_LIMIT)
    .flatMap((edge) => {
      const from = byId.get(edge.sourceId);
      const to = byId.get(edge.targetId);
      if (!from || !to) return [];
      return [
        `<li>${link(slug, `/e/${from.id}`, from.name)} ${esc(edge.label)} ${link(slug, `/e/${to.id}`, to.name)}</li>`,
      ];
    })
    .join('');
  return {
    title: `The connections | ${name}`,
    description: blurb(`How the entries of ${name} are connected: ${graph.edges.length} links.`),
    path: wikiPath(slug, '/connections'),
    body: `<main><h1>The connections of ${esc(name)}</h1>${pageNav(slug)}<ul>${edges}</ul></main>`,
    kind: 'website',
    indexable: graph.edges.length > 0,
  };
}

function mapsPage(slug: string, maps: WikiMaps): SeoPage {
  const name = maps.world.name;
  const items = maps.maps
    .map(
      (map) =>
        `<li>${link(slug, `/maps/${map.id}`, map.name)}${map.description ? `: ${esc(map.description)}` : ''}</li>`,
    )
    .join('');
  return {
    title: `The maps | ${name}`,
    description: blurb(`The maps of ${name}: ${maps.maps.map((m) => m.name).join(', ')}.`),
    path: wikiPath(slug, '/maps'),
    body: `<main><h1>The maps of ${esc(name)}</h1>${pageNav(slug)}<ul>${items}</ul></main>`,
    kind: 'website',
    indexable: maps.maps.length > 0,
  };
}

function mapPage(slug: string, view: WikiMapView): SeoPage {
  const { map } = view;
  const name = view.world.name;
  const places = view.items
    .filter((item) => item.label)
    .slice(0, LIST_LIMIT)
    .map(
      (item) =>
        `<li>${
          item.entry ? link(slug, `/e/${item.entry.id}`, item.label) : esc(item.label)
        }${item.notes ? `: ${esc(item.notes)}` : ''}</li>`,
    )
    .join('');
  return {
    title: `${map.name} | ${name}`,
    description: blurb(map.description || `A map in ${name}.`),
    path: wikiPath(slug, `/maps/${map.id}`),
    body: `<main><h1>${esc(map.name)}</h1><p>A map in ${link(slug, '', name)}</p>${
      map.description ? `<p>${esc(map.description)}</p>` : ''
    }${map.entry ? `<p>About ${link(slug, `/e/${map.entry.id}`, map.entry.name)}</p>` : ''}${
      places ? `<h2>Places on this map</h2><ul>${places}</ul>` : ''
    }${pageNav(slug)}</main>`,
    kind: 'website',
    indexable: true,
  };
}

/**
 * The page for a wiki address, worked out as the signed-out reader at the start of the book would
 * be shown it. Returns "missing" for an entry or map that reader cannot see, and null when the
 * address is not one of the wiki's pages.
 */
export async function seoPageFor(
  db: DbOrTx,
  world: WorldRow,
  rest: string,
): Promise<SeoPage | 'missing' | null> {
  const parts = rest.split('/').filter(Boolean);
  try {
    if (parts.length === 0) return homePage(await wikiHome(db, world, CRAWLER));
    const [kind, id, extra] = parts;
    if (kind === 'e' && id && !extra) {
      return entryPage(world.slug, world.name, await wikiEntry(db, world, id, CRAWLER));
    }
    if (kind === 'timeline' && !id) {
      return timelinePage(world.slug, await wikiTimeline(db, world, CRAWLER));
    }
    if (kind === 'connections' && !id) {
      return connectionsPage(world.slug, await wikiConnections(db, world, CRAWLER));
    }
    if (kind === 'maps' && !id) return mapsPage(world.slug, await wikiMaps(db, world, CRAWLER));
    if (kind === 'maps' && id && !extra) {
      return mapPage(world.slug, await wikiMapView(db, world, id, CRAWLER));
    }
  } catch (error) {
    // An entry or map the reader cannot see, or an id that is not one.
    if (error instanceof HttpError && error.statusCode === 404) return 'missing';
    throw error;
  }
  return null;
}

/* Putting a page into the built index.html. */

/** Inside a JSON-LD script: no `<` (so nothing can close the script) and no line separators. */
const jsonLd = (value: unknown) =>
  JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

const ROBOTS_INDEX = 'index, follow, noai, noimageai';
const ROBOTS_NO = 'noindex, nofollow, noai, noimageai';

function headTags(page: SeoPage, worldName: string): string {
  const url = absolute(page.path);
  const tags = [
    `<title>${esc(page.title)}</title>`,
    `<meta name="description" content="${esc(page.description)}" />`,
    `<link rel="canonical" href="${esc(url)}" />`,
    `<meta name="robots" content="${page.indexable ? ROBOTS_INDEX : ROBOTS_NO}" />`,
    `<meta property="og:site_name" content="${esc(worldName)}" />`,
    `<meta property="og:type" content="${page.kind}" />`,
    `<meta property="og:title" content="${esc(page.title)}" />`,
    `<meta property="og:description" content="${esc(page.description)}" />`,
    `<meta property="og:url" content="${esc(url)}" />`,
    `<meta name="twitter:card" content="${page.image ? 'summary_large_image' : 'summary'}" />`,
    `<meta name="twitter:title" content="${esc(page.title)}" />`,
    `<meta name="twitter:description" content="${esc(page.description)}" />`,
  ];
  if (page.image) {
    tags.push(
      `<meta property="og:image" content="${esc(page.image)}" />`,
      `<meta name="twitter:image" content="${esc(page.image)}" />`,
    );
  }
  tags.push(
    `<script type="application/ld+json">${jsonLd({
      '@context': 'https://schema.org',
      '@type': page.kind === 'article' ? 'Article' : 'WebPage',
      name: page.title,
      headline: page.title,
      description: page.description,
      url,
      ...(page.image ? { image: page.image } : {}),
      isPartOf: {
        '@type': 'WebSite',
        name: worldName,
        url: absolute(page.path.split('/').slice(0, 3).join('/')),
      },
    })}</script>`,
  );
  return tags.join('\n    ');
}

const ROOT = '<div id="root"></div>';

/** The built index.html with a page's tags and content put in; null if it has no place for them. */
export function withPage(template: string, page: SeoPage, worldName: string): string | null {
  if (!template.includes(ROOT) || !template.includes('</head>')) return null;
  const head = template
    .replace(/<title>[\s\S]*?<\/title>/i, '')
    .replace(/<meta\s+name="description"[\s\S]*?>/i, '');
  return head
    .replace('</head>', () => `  ${headTags(page, worldName)}\n  </head>`)
    .replace(ROOT, () => `<div id="root">${page.body}</div>`);
}

/** The plain page of a wiki that is not for search engines: the app, marked noindex, no world in it. */
export function withNoindex(template: string): string {
  if (!template.includes('</head>')) return template;
  return template.replace(
    '</head>',
    () => `  <meta name="robots" content="${ROBOTS_NO}" />\n  </head>`,
  );
}

export const etagOf = (body: string) => `"${createHash('sha1').update(body).digest('base64url')}"`;

/* Sitemaps. */

const SITEMAP_LIMIT = 50_000;
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n';

/**
 * The addresses of every page a signed-out reader can read in this wiki: the home page, each
 * entry that is not locked behind its own password, and the maps, timeline and connections pages
 * when they have anything on them.
 */
export async function wikiSitemap(db: DbOrTx, world: WorldRow): Promise<string> {
  const slug = world.slug;
  const [home, maps, timeline, graph] = await Promise.all([
    wikiHome(db, world, CRAWLER),
    wikiMaps(db, world, CRAWLER),
    wikiTimeline(db, world, CRAWLER),
    wikiConnections(db, world, CRAWLER),
  ]);
  const paths = [wikiPath(slug)];
  for (const entry of home.entries) if (!entry.locked) paths.push(wikiPath(slug, `/e/${entry.id}`));
  if (maps.maps.length > 0) {
    paths.push(wikiPath(slug, '/maps'));
    for (const map of maps.maps) paths.push(wikiPath(slug, `/maps/${map.id}`));
  }
  if (timeline.years.some((year) => year.events.length > 0))
    paths.push(wikiPath(slug, '/timeline'));
  if (graph.edges.length > 0) paths.push(wikiPath(slug, '/connections'));
  const urls = paths
    .slice(0, SITEMAP_LIMIT)
    .map((path) => `<url><loc>${esc(absolute(path))}</loc></url>`)
    .join('\n');
  return `${XML_HEAD}<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

/** The site's list of wiki sitemaps: the wikis that opted in and have something readable. */
export async function sitemapIndex(db: DbOrTx): Promise<string> {
  const rows = env.publicWikis
    ? ((await db.execute(sql`
        select w.slug from worlds w
        where w.deleted_at is null and w.wiki_enabled and w.wiki_search_engines
          and w.wiki_password_hash is null
          and exists (select 1 from entities e where e.world_id = w.id and e.deleted_at is null
            and e.visibility = 'public' and e.reveal_node_id is null)
        order by w.slug asc
        limit ${SITEMAP_LIMIT}
      `)) as unknown as { slug: string }[])
    : [];
  const entries = rows
    .map(
      (row) => `<sitemap><loc>${esc(absolute(wikiPath(row.slug, '/sitemap.xml')))}</loc></sitemap>`,
    )
    .join('\n');
  return `${XML_HEAD}<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</sitemapindex>\n`;
}
