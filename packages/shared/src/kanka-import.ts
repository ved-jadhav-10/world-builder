/*
 * Reading a Kanka campaign export (Settings > Export > JSON) into Markdown notes the Markdown
 * importer already understands. Everything is read from the files the browser unzipped; nothing
 * here needs a DOM or the server.
 *
 * What Kanka's export is, from its source (https://github.com/owlchester/kanka, read in
 * December 2026) and not from a real export file:
 *   - app/Services/Campaign/ExportService.php builds the zip: `info.json` ({kanka_version,
 *     export_version, started}), `campaign.json` (the campaign: name, entry, ...), `settings/` and
 *     `gallery/` (pictures, left out here), and one folder per module with one file per entity,
 *     named `<slug>_<id>.json`: characters, locations, organisations, families, items, notes,
 *     events, races, creatures, quests, journals, abilities, tags, maps, timelines, calendars,
 *     conversations, dice_rolls, attribute_templates, bookmarks, whiteboards. A premium campaign's
 *     own modules get a folder `<camelCasePlural>_<id>`.
 *   - app/Traits/ExportableTrait.php and app/Models/Entity.php (export()) give a file its shape:
 *     the module's own row (`id`, `name`, `is_private`, plus a few columns such as `title`, `age`,
 *     `sex`, `pronouns`, `price`, `size`, `weight`, `date`, `instigator_id`, `author_id`), and under
 *     `entity` the shared part: `id` (the entity id, which mentions and relations use), `entity_id`
 *     (the module row's id, which the pivot lists below use), `parent_id`, `name`, `type` (the
 *     free-text subtype), `entry` (HTML), `tooltip`, `is_private`, `status_id`, `image_path`,
 *     `header_image`, and the lists `entityTags` [{tag_id}], `relationships` [{owner_id, target_id,
 *     relation}], `posts` [{id, name, entry, position}], `abilities`, `inventories`, `reminders`,
 *     `entityAttributes` [{name, value, type_id}], `assets` [{type_id: 1 file, 2 link, 3 alias}],
 *     `entityLocations` [{location_id}]. Modules add lists of their own: characters have
 *     `characterTraits`, `characterFamilies`, `characterRaces`, `organisationMemberships`;
 *     organisations `members`; families `pivotMembers`; items `itemCreators`; events
 *     `participants`; quests `elements`. Custom modules hold only `{entity: {...}}`.
 *   - app/Traits/MentionTrait.php and app/Services/Campaign/Import/ImportMentions.php: an entry
 *     links to another with `[character:123]` in its HTML, 123 being the entity id, optionally
 *     `[character:123|shown text]` or `[character:123|page:inventory]`; `{attribute:45}` pastes an
 *     attribute's value; `[icon:fa-solid fa-x]` is an icon; the editor's own copy of a mention is
 *     `<a class="mention" data-mention="[character:123]">`.
 *   - The importer (app/Services/Campaign/Import/Mappers/*) still reads older exports, where the
 *     module row also held `entry`, `type`, and a parent in `location_id` (a location's parent, a
 *     character's place); both are read here.
 *   - Docs: https://docs.kanka.io/en/latest/features/campaigns/export.html (JSON is the full
 *     backup; Markdown is "for sharing & reading" and is read as plain Markdown notes instead).
 *
 * It has only been tried on files made to look like that, not on a real campaign export.
 */

export interface KankaFile {
  path: string;
  /** The file's text. Only the .json files of the export are needed. */
  content: string;
}

export interface KankaNote {
  path: string;
  content: string;
}

export interface KankaImport {
  notes: KankaNote[];
  /** What did not come across, in plain words, for the report. */
  warnings: string[];
}

type Obj = Record<string, unknown>;

const asObject = (value: unknown): Obj | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : null;
const asRows = (value: unknown): Obj[] =>
  Array.isArray(value) ? value.map(asObject).filter((row): row is Obj => row !== null) : [];
const asText = (value: unknown): string =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
const asId = (value: unknown): number | null => {
  const number =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value)
        ? +value
        : 0;
  return Number.isInteger(number) && number > 0 ? number : null;
};
const isTrue = (value: unknown) =>
  value === true || value === 1 || value === '1' || value === 'true';

const normal = (path: string) => path.replace(/\\/g, '/');
function split(path: string): { folder: string; file: string } {
  const segments = normal(path).split('/').filter(Boolean);
  const file = segments.pop() ?? '';
  return { folder: segments.pop() ?? '', file };
}
/** `characters/mira-vey_1001.json`: a module's folder and a file ending in an ID. */
const isEntityFile = (path: string) => {
  const { folder, file } = split(path);
  return folder !== '' && !['gallery', 'settings'].includes(folder) && /_\d+\.json$/i.test(file);
};

interface Module {
  /** The built-in type it becomes, by name. */
  type: string;
  /** The folder of the new notes, in the words Kanka uses. */
  folder: string;
  /** Maps, timelines and calendars: only their description comes across. */
  thin?: string;
  /** What the module's `type` text is called when the type has a field of that name. */
  kind?: string;
}

const MODULES = new Map<string, Module>([
  ['characters', { type: 'Character', folder: 'Characters' }],
  ['locations', { type: 'Location', folder: 'Locations', kind: 'Kind' }],
  ['organisations', { type: 'Faction', folder: 'Organisations', kind: 'Kind' }],
  ['families', { type: 'Faction', folder: 'Families', kind: 'Kind' }],
  ['items', { type: 'Item', folder: 'Items', kind: 'Kind' }],
  ['races', { type: 'Species', folder: 'Races' }],
  ['creatures', { type: 'Species', folder: 'Creatures' }],
  ['notes', { type: 'Lore Article', folder: 'Notes' }],
  ['journals', { type: 'Session', folder: 'Journals' }],
  ['events', { type: 'Event', folder: 'Events' }],
  ['quests', { type: 'Quest', folder: 'Quests' }],
  ['abilities', { type: 'Lore Article', folder: 'Abilities' }],
  ['maps', { type: 'Lore Article', folder: 'Maps', thin: 'maps' }],
  ['timelines', { type: 'Lore Article', folder: 'Timelines', thin: 'timelines' }],
  ['calendars', { type: 'Lore Article', folder: 'Calendars', thin: 'calendars' }],
]);

/** Modules with nothing in this app to receive them. */
const LEFT_OUT = new Map([
  ['conversations', 'conversations'],
  ['dice_rolls', 'dice rolls'],
  ['attribute_templates', 'attribute templates'],
  ['bookmarks', 'bookmarks'],
  ['whiteboards', 'whiteboards'],
]);

/** True when the files hold a Kanka export: its info file, or a module folder of entity files. */
export function looksLikeKanka(files: readonly KankaFile[]): boolean {
  return files.some((file) => {
    const { folder, file: name } = split(file.path);
    if (name.toLowerCase() === 'info.json') return file.content.includes('"kanka_version"');
    return (
      isEntityFile(file.path) && (MODULES.has(folder) || LEFT_OUT.has(folder) || folder === 'tags')
    );
  });
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
};

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    try {
      if (code.startsWith('#x') || code.startsWith('#X')) {
        return String.fromCodePoint(parseInt(code.slice(2), 16));
      }
      if (code.startsWith('#')) return String.fromCodePoint(parseInt(code.slice(1), 10));
    } catch {
      return whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

interface HtmlNode {
  tag: string;
  attrs: string;
  kids: (HtmlNode | string)[];
}

const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'col', 'wbr', 'source']);
const BLOCK = new Set([
  'p',
  'div',
  'ul',
  'ol',
  'table',
  'blockquote',
  'pre',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
]);
const DROPPED = new Set(['script', 'style', 'iframe', 'svg', 'object', 'embed', 'video', 'audio']);
const TOKEN =
  /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|[^<]+|</g;

/** Kanka's entry HTML as a tree. Tags left open are closed where their parent closes. */
function parseHtml(html: string): HtmlNode {
  const root: HtmlNode = { tag: '', attrs: '', kids: [] };
  const stack: HtmlNode[] = [root];
  const top = () => stack[stack.length - 1]!;
  const closeTo = (names: string[], stop: string[]) => {
    for (let i = stack.length - 1; i > 0; i--) {
      const tag = stack[i]!.tag;
      if (names.includes(tag)) {
        stack.length = i;
        return;
      }
      if (stop.includes(tag)) return;
    }
  };
  for (const match of html.matchAll(TOKEN)) {
    const [whole, slash, name, attrs = ''] = match;
    if (name === undefined) {
      if (!whole.startsWith('<!--')) top().kids.push(whole);
      continue;
    }
    const tag = name.toLowerCase();
    if (slash) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i]!.tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    if (tag === 'li') closeTo(['li'], ['ul', 'ol']);
    else if (tag === 'td' || tag === 'th') closeTo(['td', 'th'], ['tr', 'table']);
    else if (tag === 'tr') closeTo(['tr'], ['table']);
    else if (BLOCK.has(tag) && top().tag === 'p') stack.length--;
    const node: HtmlNode = { tag, attrs, kids: [] };
    top().kids.push(node);
    if (!VOID.has(tag) && !/\/\s*$/.test(attrs)) stack.push(node);
  }
  return root;
}

const attribute = (node: HtmlNode, name: string): string | undefined => {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(
    node.attrs,
  );
  const value = match?.[1] ?? match?.[2] ?? match?.[3];
  return value === undefined ? undefined : decode(value);
};

function textOf(node: HtmlNode | string): string {
  if (typeof node === 'string') return decode(node);
  if (node.tag === 'br') return '\n';
  return node.kids.map(textOf).join('');
}

/** One line: the line breaks of a block folded into spaces. */
const flat = (text: string) =>
  text
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

interface HtmlContext {
  /** Pictures met, which are not brought in. */
  images: number;
}

function renderList(node: HtmlNode, context: HtmlContext, depth: number): string[] {
  const ordered = node.tag === 'ol';
  const lines: string[] = [];
  let count = 0;
  for (const kid of node.kids) {
    if (typeof kid === 'string') continue;
    if (kid.tag === 'ul' || kid.tag === 'ol') {
      lines.push(...renderList(kid, context, depth + 1));
      continue;
    }
    if (kid.tag !== 'li') continue;
    const head: (HtmlNode | string)[] = [];
    const nested: string[] = [];
    for (const part of kid.kids) {
      if (typeof part !== 'string' && (part.tag === 'ul' || part.tag === 'ol')) {
        nested.push(...renderList(part, context, depth + 1));
      } else head.push(part);
    }
    const text = flat(renderKids(head, context));
    if (text) {
      count++;
      lines.push(`${'  '.repeat(depth)}${ordered ? `${count}.` : '-'} ${text}`);
    }
    lines.push(...nested);
  }
  return lines;
}

function rows(node: HtmlNode): HtmlNode[] {
  return node.kids.flatMap((kid) =>
    typeof kid === 'string'
      ? []
      : kid.tag === 'tr'
        ? [kid]
        : kid.tag === 'thead' || kid.tag === 'tbody' || kid.tag === 'tfoot'
          ? rows(kid)
          : [],
  );
}

function renderKids(kids: (HtmlNode | string)[], context: HtmlContext): string {
  return kids.map((kid) => renderNode(kid, context)).join('');
}

/** Emphasis marks go around the words, not the spaces beside them. */
function wrap(inner: string, mark: string): string {
  const [, before = '', words = '', after = ''] = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner) ?? [];
  return !words || words.includes('\n') ? inner : `${before}${mark}${words}${mark}${after}`;
}

function renderNode(node: HtmlNode | string, context: HtmlContext): string {
  if (typeof node === 'string') return decode(node).replace(/\s+/g, ' ');
  const tag = node.tag;
  if (DROPPED.has(tag)) return '';
  const inner = () => renderKids(node.kids, context);
  switch (tag) {
    case 'br':
      return '\n\n';
    case 'hr':
      return '\n\n---\n\n';
    case 'img':
      context.images++;
      return '';
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      const text = flat(inner());
      return text ? `\n\n${'#'.repeat(Number(tag[1]))} ${text}\n\n` : '';
    }
    case 'strong':
    case 'b':
      return wrap(inner(), '**');
    case 'em':
    case 'i':
      return wrap(inner(), '*');
    case 'code': {
      const text = textOf(node).replace(/\n/g, ' ');
      return text.trim() ? `\`${text.replace(/`/g, "'")}\`` : '';
    }
    case 'pre': {
      const text = textOf(node).replace(/\s+$/, '');
      return text.trim() ? `\n\n\`\`\`\n${text.replace(/```/g, "'''")}\n\`\`\`\n\n` : '';
    }
    case 'a': {
      // The editor's own copy of a mention carries the mention itself.
      const mention = attribute(node, 'data-mention');
      if (mention?.startsWith('[')) return mention;
      const href = attribute(node, 'href') ?? '';
      const label = inner();
      if (!/^https?:\/\//i.test(href)) return label;
      const safe = href.replace(/\s/g, '%20').replace(/\)/g, '%29');
      const text = flat(label).replace(/[[\]]/g, '') || href;
      return `[${text}](${safe})`;
    }
    case 'ul':
    case 'ol': {
      const lines = renderList(node, context, 0);
      return lines.length ? `\n\n${lines.join('\n')}\n\n` : '';
    }
    case 'li': {
      const text = flat(inner());
      return text ? `\n\n- ${text}\n\n` : '';
    }
    case 'blockquote': {
      const paragraphs = inner()
        .split(/\n{2,}/)
        .map(flat)
        .filter(Boolean);
      return paragraphs.length ? `\n\n${paragraphs.map((p) => `> ${p}`).join('\n>\n')}\n\n` : '';
    }
    case 'table': {
      // One line per row, the cells side by side.
      const lines = rows(node).map((row) =>
        row.kids
          .map((cell) =>
            typeof cell !== 'string' && (cell.tag === 'td' || cell.tag === 'th')
              ? flat(renderKids(cell.kids, context))
              : '',
          )
          .filter(Boolean)
          .join(' | '),
      );
      const items = lines.filter(Boolean).map((line) => `- ${line}`);
      return items.length ? `\n\n${items.join('\n')}\n\n` : '';
    }
    case 'p':
    case 'div':
    case 'section':
    case 'article':
    case 'aside':
    case 'header':
    case 'footer':
    case 'main':
    case 'figure':
    case 'figcaption':
    case 'center':
    case 'details':
    case 'summary':
    case 'dl':
    case 'dt':
    case 'dd':
    case 'address':
      return `\n\n${inner()}\n\n`;
    default:
      return inner();
  }
}

/** Kanka's entry HTML as Markdown: headings, paragraphs, lists, quotes, links, bold and italic. */
function htmlToMarkdown(html: string, context: HtmlContext): string {
  return renderKids(parseHtml(html).kids, context)
    .replace(/\*\*(\s*)\*\*/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Words for a note's name or a link to it: nothing the wikilink syntax would trip on. */
const safeTitle = (title: string) =>
  title
    .replace(/[\\/]+/g, '-')
    .replace(/[[\]|#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);

/** A name or value that goes inside `[a, b]` or after `key:` on one line. */
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
const inList = (text: string) =>
  oneLine(text)
    .replace(/[,[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Front-matter names that mean something to the Markdown importer: not usable as properties. */
const RESERVED =
  /^(type|category|title|name|aliases?|tags?|summary|description|cssclass(es)?|publish|permalink|created|modified|updated)$/i;
const MAX_EXTRAS = 30;
const MAX_EXTRA_CHARS = 1500;

interface Rec {
  /** The module's folder in the zip. */
  module: string;
  info: Module;
  /** A tag is kept as a tag, not as an entry. */
  isTag: boolean;
  data: Obj;
  entity: Obj;
  /** The module row's id, which pivot lists point at. */
  modelId: number | null;
  /** The entity's id, which mentions and relations point at. */
  entityId: number | null;
  name: string;
  title: string;
}

/** A custom module's folder, `bestiaryEntries_12`, as words. */
function folderWords(folder: string): string {
  const words = folder
    .replace(/_\d+$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .trim()
    .toLowerCase();
  return words ? words[0]!.toUpperCase() + words.slice(1) : 'Custom';
}

/**
 * Every entity in a Kanka export, as a note. `files` is everything in the export; the pictures,
 * gallery and settings are not needed and may be left out.
 */
export function kankaToNotes(files: readonly KankaFile[]): KankaImport {
  const warnings: string[] = [];
  const unreadable: string[] = [];
  const leftOut = new Map<string, number>();
  const custom = new Set<string>();
  const found: Rec[] = [];
  let campaign: Obj | null = null;

  for (const file of files) {
    const path = normal(file.path);
    const { folder, file: name } = split(path);
    const isCampaign = name.toLowerCase() === 'campaign.json';
    if (!isCampaign && !isEntityFile(path)) continue;
    if (LEFT_OUT.has(folder)) {
      leftOut.set(folder, (leftOut.get(folder) ?? 0) + 1);
      continue;
    }
    let data: Obj | null;
    try {
      data = asObject(
        JSON.parse(file.content.charCodeAt(0) === 0xfeff ? file.content.slice(1) : file.content),
      );
    } catch {
      data = null;
    }
    if (!data) {
      unreadable.push(path);
      continue;
    }
    if (isCampaign) {
      campaign = data;
      continue;
    }
    const known = MODULES.get(folder);
    if (!known && folder !== 'tags') custom.add(folderWords(folder));
    // Older exports keep everything on the module's row, with no `entity` inside.
    const entity = asObject(data.entity) ?? data;
    found.push({
      module: folder,
      info: known ?? { type: 'Lore Article', folder: folderWords(folder) },
      isTag: folder === 'tags',
      data,
      entity,
      modelId: asId(data.id),
      entityId: asId(entity.id),
      name: oneLine(decode(asText(entity.name) || asText(data.name))),
      title: '',
    });
  }

  // A steady order: by module, then by name.
  const order = [...MODULES.keys()];
  const rank = (rec: Rec) =>
    order.includes(rec.module) ? order.indexOf(rec.module) : order.length;
  found.sort(
    (a, b) => rank(a) - rank(b) || a.module.localeCompare(b.module) || a.name.localeCompare(b.name),
  );

  // Names: unique across the whole world, because the importer skips a name it has seen.
  const taken = new Set<string>();
  const renamed: string[] = [];
  for (const rec of found) {
    const base = safeTitle(rec.name) || 'Untitled';
    if (rec.isTag) {
      rec.title = base;
      continue;
    }
    let title = base;
    if (taken.has(title.toLowerCase())) title = `${base} (${rec.info.type})`;
    for (let n = 2; taken.has(title.toLowerCase()); n++) title = `${base} (${rec.info.type} ${n})`;
    if (title !== base) renamed.push(`${base} as ${title}`);
    taken.add(title.toLowerCase());
    rec.title = title;
  }

  const byEntity = new Map<number, Rec>();
  const byModel = new Map<string, Rec>();
  const posts = new Map<number, string>();
  const attributes = new Map<number, { name: string; value: string }>();
  const aliases = new Map<number, string>();
  for (const rec of found) {
    if (rec.entityId) byEntity.set(rec.entityId, rec);
    if (rec.modelId && MODULES.has(rec.module)) byModel.set(`${rec.module}:${rec.modelId}`, rec);
    if (rec.modelId && rec.isTag) byModel.set(`tags:${rec.modelId}`, rec);
    for (const post of asRows(rec.entity.posts)) {
      const id = asId(post.id);
      if (id) posts.set(id, oneLine(decode(asText(post.name))));
    }
    for (const attr of asRows(rec.entity.entityAttributes)) {
      const id = asId(attr.id);
      if (id) {
        attributes.set(id, {
          name: oneLine(decode(asText(attr.name))),
          value: oneLine(decode(asText(attr.value))),
        });
      }
    }
    for (const asset of asRows(rec.entity.assets)) {
      const id = asId(asset.id);
      if (id && asText(asset.type_id) === '3') aliases.set(id, oneLine(decode(asText(asset.name))));
    }
  }

  const count = {
    unresolved: 0,
    images: 0,
    pictured: 0,
    reminders: 0,
    statuses: 0,
    privates: 0,
    hiddenParts: 0,
    tagTexts: 0,
  };

  /** `[character:12]` and `{attribute:3}` in a text, as links by name. */
  const mentions = (text: string, links: boolean): string =>
    text
      .replace(/\{attribute:\s*(\d+)[^}]*\}/gi, (_, id: string) => {
        const attr = attributes.get(Number(id));
        return attr ? attr.value || attr.name : '';
      })
      .replace(/\[([0-9_-]*[a-z][a-z0-9_-]*):(.*?)\]/gi, (whole, kind: string, rest: string) => {
        if (kind.toLowerCase() === 'icon') return '';
        const [first = '', ...options] = rest.split('|');
        const id = /^\s*(\d+)\s*$/.exec(first)?.[1];
        // Not a mention: ordinary words in brackets.
        if (!id) return whole;
        let shown = '';
        for (const option of options) {
          const known = /^(page|field|transclude|anchor|params|tooltip|alias):(.*)$/.exec(option);
          if (!known) shown = option;
          else if (known[1] === 'alias') shown ||= aliases.get(Number(known[2])) ?? '';
        }
        shown = oneLine(shown).replace(/[\]|]/g, ' ');
        if (kind.toLowerCase() === 'post') return shown || posts.get(Number(id)) || '';
        const target = byEntity.get(Number(id));
        if (!target) {
          count.unresolved++;
          return shown;
        }
        if (target.isTag || !links) return shown || target.title;
        return shown && shown !== target.title
          ? `[[${target.title}|${shown}]]`
          : `[[${target.title}]]`;
      });

  const convert = (html: string, links = true): string => {
    if (!html.trim()) return '';
    const context: HtmlContext = { images: 0 };
    const markdown = htmlToMarkdown(html, context);
    count.images += context.images;
    return mentions(markdown, links)
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  };
  const linkTo = (rec: Rec | undefined | null): string => {
    if (!rec || rec.isTag) return '';
    return `[[${rec.title}]]`;
  };
  const entityRef = (id: unknown): string => {
    const rec = byEntity.get(asId(id) ?? 0);
    if (!rec && asId(id)) count.unresolved++;
    return linkTo(rec);
  };
  const modelRef = (module: string, id: unknown): string => {
    const rec = byModel.get(`${module}:${asId(id) ?? 0}`);
    if (!rec && asId(id)) count.unresolved++;
    return linkTo(rec);
  };

  const notes: KankaNote[] = [];
  for (const rec of found) {
    if (rec.isTag) {
      // A tag is attached to the entries that have it. Its description has nowhere to go.
      if (convert(asText(rec.entity.entry) || asText(rec.data.entry)).trim()) count.tagTexts++;
      continue;
    }
    notes.push(buildNote(rec));
  }

  function buildNote(rec: Rec): KankaNote {
    const { entity, data, info } = rec;
    const extras: string[] = [];
    const others: string[] = [];
    const used = new Set(['type', 'aliases', 'tags', 'summary']);
    /** A plain value may be a field of the type; one with links in it is written into the article. */
    const prop = (label: string, raw: string) => {
      const value = oneLine(raw);
      if (!value) return;
      const plain =
        /^[A-Za-z0-9_ -]+$/.test(label) &&
        !RESERVED.test(label) &&
        !used.has(label.toLowerCase()) &&
        !value.includes('[[') &&
        !value.startsWith('[') &&
        value.length <= MAX_EXTRA_CHARS &&
        extras.length < MAX_EXTRAS;
      if (plain) {
        used.add(label.toLowerCase());
        extras.push(`${label}: ${value}`);
      } else others.push(`- **${label}:** ${value}`);
    };
    const list = (label: string, items: string[]) =>
      prop(label, [...new Set(items.filter(Boolean))].join(', '));

    const isPrivate = isTrue(entity.is_private) || isTrue(data.is_private);
    if (isPrivate) {
      count.privates++;
      prop('Private in Kanka', 'Yes');
    }

    // The subtype Kanka lets you type in ("NPC", "Town", "Guild").
    const subtype = oneLine(decode(asText(entity.type) || asText(data.type)));
    if (info.kind) prop(info.kind, subtype || (rec.module === 'families' ? 'Family' : ''));
    else prop('Type', subtype);

    // The module's own columns.
    for (const [key, label] of [
      ['title', 'Title'],
      ['age', 'Age'],
      ['sex', 'Sex'],
      ['pronouns', 'Pronouns'],
      ['price', 'Price'],
      ['size', 'Size'],
      ['weight', 'Weight'],
      ['date', 'Date'],
      ['charges', 'Charges'],
    ] as const) {
      prop(label, decode(asText(data[key])));
    }
    if (isTrue(data.is_dead)) prop('Life status', 'Dead');
    if (asId(entity.status_id)) count.statuses++;

    // Where it sits: its parent, and the places it is in.
    const singular = rec.module.endsWith('ies')
      ? `${rec.module.slice(0, -3)}y`
      : rec.module.slice(0, -1);
    const parentLabel = rec.module === 'locations' ? 'Parent location' : 'Parent';
    // Newer exports keep the parent on the entity; older ones on the row (`location_id`...).
    if (asId(entity.parent_id)) list(parentLabel, [entityRef(entity.parent_id)]);
    else if (asId(data[`${singular}_id`])) {
      list(parentLabel, [modelRef(rec.module, data[`${singular}_id`])]);
    }
    list('Locations', [
      ...(rec.module !== 'locations' && asId(data.location_id)
        ? [modelRef('locations', data.location_id)]
        : []),
      ...asRows(entity.entityLocations).map((row) => modelRef('locations', row.location_id)),
    ]);
    if (asId(data.instigator_id)) list('Instigator', [entityRef(data.instigator_id)]);
    if (asId(data.author_id)) list('Author', [entityRef(data.author_id)]);

    // Who and what it belongs with.
    const member = (module: string, key: string, row: Obj) => {
      const role = oneLine(decode(asText(row.role)));
      const link = modelRef(module, row[key]);
      return link && role ? `${link} (${role})` : link;
    };
    list('Families', [
      ...asRows(data.characterFamilies).map((row) => modelRef('families', row.family_id)),
      ...(asId(data.family_id) ? [modelRef('families', data.family_id)] : []),
    ]);
    list('Races', [
      ...asRows(data.characterRaces).map((row) => modelRef('races', row.race_id)),
      ...(asId(data.race_id) ? [modelRef('races', data.race_id)] : []),
    ]);
    list(
      'Organisations',
      asRows(data.organisationMemberships).map((row) =>
        member('organisations', 'organisation_id', row),
      ),
    );
    list(
      'Members',
      [...asRows(data.members), ...asRows(data.pivotMembers)].map((row) =>
        member('characters', 'character_id', row),
      ),
    );
    list(
      'Creators',
      asRows(data.itemCreators).map((row) => entityRef(row.creator_id)),
    );
    const withRole = (row: Obj, link: string) => {
      const role = oneLine(decode(asText(row.role)));
      return link && role ? `${link} (${role})` : link;
    };
    list(
      'Participants',
      asRows(data.participants).map((row) => withRole(row, entityRef(row.entity_id))),
    );
    list(
      'Elements',
      asRows(data.elements).map((row) =>
        withRole(row, entityRef(row.entity_id) || oneLine(decode(asText(row.name)))),
      ),
    );
    list(
      'Abilities',
      asRows(entity.abilities).map((row) => modelRef('abilities', row.ability_id)),
    );
    list(
      'Inventory',
      asRows(entity.inventories).map((row) => {
        const item = asId(row.item_id) ? modelRef('items', row.item_id) : '';
        const name = item || oneLine(decode(asText(row.name)));
        const amount = Number(row.amount);
        return name && amount > 1 ? `${name} ×${amount}` : name;
      }),
    );

    // Relations, grouped by what they are called.
    const relations = new Map<string, string[]>();
    for (const row of asRows(entity.relationships)) {
      const link = entityRef(row.target_id);
      if (!link) continue;
      const label = oneLine(decode(asText(row.relation))) || 'Related to';
      relations.set(label, [...(relations.get(label) ?? []), link]);
    }
    for (const [label, links] of relations) list(label, links);

    // Links and aliases kept on the entity.
    const aliasNames: string[] = [];
    const linkItems: string[] = [];
    let hasPicture = false;
    for (const asset of asRows(entity.assets)) {
      const kind = asText(asset.type_id);
      const name = oneLine(decode(asText(asset.name)));
      if (kind === '3' && name) aliasNames.push(inList(name));
      else if (kind === '2') {
        const url = asText(asObject(asset.metadata)?.url);
        if (/^https?:\/\//i.test(url)) {
          linkItems.push(`[${(name || url).replace(/[[\]]/g, '')}](${url.replace(/\s/g, '%20')})`);
        }
      } else if (kind === '1') hasPicture = true;
    }
    if (linkItems.length) others.push(`- **Links:** ${linkItems.join(', ')}`);
    if (entity.image_path || entity.header_image || hasPicture) count.pictured++;
    count.reminders += asRows(entity.reminders).length;

    // Attributes: plain values may fill a field; long ones go in the article.
    const sections: string[] = [];
    const attrs = asRows(entity.entityAttributes).sort(
      (a, b) => Number(a.default_order ?? 0) - Number(b.default_order ?? 0),
    );
    for (const attr of attrs) {
      const label = oneLine(decode(asText(attr.name)));
      const kind = Number(attr.type_id);
      if (!label || kind === 4) continue;
      const value = asText(attr.value);
      if (kind === 3) prop(label, isTrue(value) ? 'Yes' : 'No');
      else if (kind === 2) {
        const text = convert(value);
        if (text) sections.push(`## ${label}\n\n${text}`);
      } else prop(label, flat(convert(value)));
    }

    // Traits of a character, then the entry, then the extra posts.
    const traits = asRows(data.characterTraits);
    for (const [section, heading] of [
      [1, 'Appearance'],
      [2, 'Personality'],
    ] as const) {
      const lines = traits
        .filter((trait) => Number(trait.section_id) === section)
        .map((trait) => {
          const name = oneLine(decode(asText(trait.name)));
          const text = flat(convert(asText(trait.entry)));
          return name || text ? `- ${name && text ? `**${name}:** ${text}` : name || text}` : '';
        })
        .filter(Boolean);
      if (lines.length) sections.push(`## ${heading}\n\n${lines.join('\n')}`);
    }
    for (const post of asRows(entity.posts).sort(
      (a, b) => Number(a.position ?? 0) - Number(b.position ?? 0),
    )) {
      const text = convert(asText(post.entry));
      const name = oneLine(decode(asText(post.name)));
      if (post.visibility_id !== undefined && Number(post.visibility_id) !== 1) count.hiddenParts++;
      if (text || name) sections.push(`${name ? `## ${name}\n\n` : ''}${text}`.trim());
    }

    const tags = asRows(entity.entityTags)
      .map((row) => byModel.get(`tags:${asId(row.tag_id) ?? 0}`)?.title ?? '')
      .map(inList)
      .filter(Boolean);
    // The summary is one line of plain words.
    const summary = flat(convert(asText(entity.tooltip) || asText(data.tooltip), false))
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*`]/g, '')
      .slice(0, 2000);

    const front = [`type: ${info.type}`];
    if (aliasNames.length) front.push(`aliases: [${[...new Set(aliasNames)].join(', ')}]`);
    if (tags.length) front.push(`tags: [${[...new Set(tags)].join(', ')}]`);
    if (summary) front.push(`summary: ${summary}`);
    front.push(...extras);

    const entry = convert(asText(entity.entry) || asText(data.entry));
    const body = [entry, ...sections].filter(Boolean).join('\n\n');
    const text = [
      `---\n${front.join('\n')}\n---\n`,
      `# ${rec.title}`,
      others.length ? `\n${others.join('\n')}` : '',
      body ? `\n${body}` : '',
    ].join('\n');
    return { path: `${info.folder}/${rec.title}.md`, content: text };
  }

  // The campaign's own description, when it has one, is a lore article named for it.
  const campaignText = campaign ? convert(asText(campaign.entry)) : '';
  const campaignName = campaign ? safeTitle(oneLine(decode(asText(campaign.name)))) : '';
  if (campaignText && campaignName && !taken.has(campaignName.toLowerCase())) {
    notes.push({
      path: `Campaign/${campaignName}.md`,
      content: `---\ntype: Lore Article\n---\n\n# ${campaignName}\n\n${campaignText}`,
    });
  }

  // What did not come across.
  const thin = new Map<string, number>();
  for (const rec of found) {
    if (rec.info.thin) thin.set(rec.info.thin, (thin.get(rec.info.thin) ?? 0) + 1);
  }
  if (unreadable.length) {
    warnings.push(
      `${unreadable.length} ${unreadable.length === 1 ? 'file' : 'files'} in the export could not be read and ${unreadable.length === 1 ? 'was' : 'were'} skipped (${unreadable.slice(0, 3).join(', ')}${unreadable.length > 3 ? ', …' : ''}).`,
    );
  }
  if (thin.size) {
    warnings.push(
      `Came in as entries holding their description only, with no pins, layers, eras, months or dates: ${[...thin].map(([name, n]) => `${name} (${n})`).join(', ')}.`,
    );
  }
  if (leftOut.size) {
    warnings.push(
      `Left out, because this app has nothing like them: ${[...leftOut].map(([folder, n]) => `${LEFT_OUT.get(folder)} (${n})`).join(', ')}.`,
    );
  }
  if (custom.size) {
    warnings.push(`Modules of your own (${[...custom].join(', ')}) came in as lore articles.`);
  }
  if (renamed.length) {
    warnings.push(
      `${renamed.length} ${renamed.length === 1 ? 'name was' : 'names were'} used twice, so the later ${renamed.length === 1 ? 'one was' : 'ones were'} renamed: ${renamed.slice(0, 3).join('; ')}${renamed.length > 3 ? '; …' : ''}.`,
    );
  }
  if (count.pictured || count.images) {
    warnings.push(
      `Pictures are not brought in (${count.pictured} ${count.pictured === 1 ? 'entry' : 'entries'} had a portrait, header or file${count.images ? `, and ${count.images} sat inside text` : ''}).`,
    );
  }
  if (count.reminders) {
    warnings.push(`Calendar dates (reminders) were left out: ${count.reminders}.`);
  }
  if (count.statuses) {
    warnings.push(
      `${count.statuses} ${count.statuses === 1 ? 'entry has' : 'entries have'} a Kanka status (alive, dead...) that is not carried over.`,
    );
  }
  if (count.tagTexts) {
    warnings.push(
      `Tags came in as tags; the description of ${count.tagTexts} of them was left out.`,
    );
  }
  if (count.privates || count.hiddenParts) {
    warnings.push(
      `${count.privates} private ${count.privates === 1 ? 'entry' : 'entries'}${count.hiddenParts ? ` and ${count.hiddenParts} limited ${count.hiddenParts === 1 ? 'post' : 'posts'}` : ''} in Kanka: everything arrives GM-only, and private entries say so in their list.`,
    );
  }
  if (count.unresolved) {
    warnings.push(
      `${count.unresolved} ${count.unresolved === 1 ? 'link points' : 'links point'} at something that is not in this export (a deleted or hidden entry, or a kind left out above); the words Kanka showed are kept where it gave any.`,
    );
  }
  return { notes, warnings };
}
