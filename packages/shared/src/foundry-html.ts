import { conditionOf } from './conditional-blocks';
import { parseDice } from './dice';
import { escapeXml } from './manuscript-html';
import type { MentionMatcher } from './mentions';
import { rowRanges } from './tables';

/*
 * The text side of the Foundry VTT export: the editor's document as the HTML a Foundry journal
 * page holds, and a table row as the text of a RollTable result. Pure, so it is tested without a
 * server. Links between documents are Foundry content links, `@UUID[...]{label}`.
 */

/** What a link points at: the document's Foundry UUID and the name to show. */
export interface FoundryLinkTarget {
  uuid: string;
  name: string;
}

export interface FoundryHtmlOptions {
  /** Where an entry lives in the module, or null when it is not in this copy. */
  entry?: (entityId: string) => FoundryLinkTarget | null;
  map?: (mapId: string) => FoundryLinkTarget | null;
  table?: (tableId: string) => FoundryLinkTarget | null;
  /** Entry names found in the words become links; the first of each per page. */
  mentions?: MentionMatcher;
  /** The entry this page belongs to, so it never links to itself. */
  selfId?: string;
}

interface Mark {
  type: string;
  attrs?: Record<string, unknown>;
}
interface Node {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Mark[];
  content?: Node[];
}

/**
 * A content link, as HTML. The label may not hold `}` or `]`, which would end the link early, and
 * is escaped because the link sits inside an HTML page.
 */
export function contentLink(target: FoundryLinkTarget, label = target.name): string {
  const clean = label.replace(/[{}[\]\s]+/g, ' ').trim() || 'Link';
  return `@UUID[${target.uuid}]{${escapeXml(clean)}}`;
}

/** Links with these beginnings are kept; anything else (javascript:, data:) loses its link. */
const SAFE_HREF = /^(https?:\/\/|mailto:)/i;

interface State {
  options: FoundryHtmlOptions;
  /** Entries already linked by a mention in this page. */
  mentioned: Set<string>;
}

function wrapMarks(html: string, marks: Mark[] = []): string {
  const has = (type: string) => marks.some((m) => m.type === type);
  let out = html;
  if (has('code')) out = `<code>${out}</code>`;
  if (has('bold')) out = `<strong>${out}</strong>`;
  if (has('italic')) out = `<em>${out}</em>`;
  if (has('underline')) out = `<u>${out}</u>`;
  if (has('strike')) out = `<s>${out}</s>`;
  const link = marks.find((m) => m.type === 'link');
  const href = typeof link?.attrs?.href === 'string' ? link.attrs.href.trim() : '';
  if (href && SAFE_HREF.test(href)) out = `<a href="${escapeXml(href)}">${out}</a>`;
  return out;
}

/** Text with the names of exported entries turned into content links (first mention only). */
function textWithMentions(text: string, marks: Mark[] | undefined, state: State): string {
  const { mentions, entry, selfId } = state.options;
  const skip = !mentions || !entry || marks?.some((m) => m.type === 'code' || m.type === 'link');
  if (skip) return wrapMarks(escapeXml(text), marks);
  let html = '';
  let at = 0;
  for (const match of mentions.find(text)) {
    if (match.entityId === selfId || state.mentioned.has(match.entityId)) continue;
    const target = entry(match.entityId);
    if (!target) continue;
    state.mentioned.add(match.entityId);
    if (match.start > at) html += wrapMarks(escapeXml(text.slice(at, match.start)), marks);
    html += wrapMarks(contentLink(target, text.slice(match.start, match.end)), marks);
    at = match.end;
  }
  if (at < text.length) html += wrapMarks(escapeXml(text.slice(at)), marks);
  return html;
}

function inline(nodes: Node[] = [], state: State): string {
  return nodes
    .map((node) => {
      if (node.type === 'text') return textWithMentions(node.text ?? '', node.marks, state);
      if (node.type === 'hardBreak') return '<br>';
      return inline(node.content, state); // Unknown inline content: keep its words.
    })
    .join('');
}

function blocks(nodes: Node[] = [], state: State): string {
  return nodes.map((node) => block(node, state)).join('');
}

function embed(target: FoundryLinkTarget | null | undefined): string {
  return target ? `<p>${contentLink(target)}</p>` : '';
}

function block(node: Node, state: State): string {
  const { options } = state;
  switch (node.type) {
    case 'paragraph':
      return `<p>${inline(node.content, state)}</p>`;
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 2));
      return `<h${level}>${inline(node.content, state)}</h${level}>`;
    }
    case 'bulletList':
      return `<ul>${blocks(node.content, state)}</ul>`;
    case 'orderedList': {
      const start = Number(node.attrs?.start);
      const attr = Number.isInteger(start) && start > 1 ? ` start="${start}"` : '';
      return `<ol${attr}>${blocks(node.content, state)}</ol>`;
    }
    case 'listItem':
      return `<li>${blocks(node.content, state)}</li>`;
    case 'blockquote':
      return `<blockquote>${blocks(node.content, state)}</blockquote>`;
    case 'codeBlock': {
      const code = (node.content ?? []).map((n) => n.text ?? '').join('');
      return `<pre><code>${escapeXml(code)}</code></pre>`;
    }
    case 'horizontalRule':
      return '<hr>';
    case 'secretBlock':
      // Foundry's own GM-only section: only the owners of the page see what is inside it. An
      // audience copy has these blocks removed already.
      return `<section class="secret">${blocks(node.content, state)}</section>`;
    case 'spoilerBlock':
      // Inside the app and in exports a spoiler block is ordinary content.
      return blocks(node.content, state);
    case 'conditionalBlock': {
      // Only the GM's copy still holds these (the audience copies are judged by the variables), so
      // they are labelled with their condition, as in the other exports.
      const condition = conditionOf(node);
      const label = condition ? `<p><em>Shown only when ${escapeXml(condition)}</em></p>` : '';
      return `${label}${blocks(node.content, state)}`;
    }
    case 'mapEmbed': {
      const id = typeof node.attrs?.mapId === 'string' ? node.attrs.mapId : '';
      return embed(options.map?.(id));
    }
    case 'tableRoll': {
      const id = typeof node.attrs?.tableId === 'string' ? node.attrs.tableId : '';
      return embed(options.table?.(id));
    }
    case 'timelineEmbed':
      return '<p><em>[An embedded timeline]</em></p>';
    case 'doc':
      return blocks(node.content, state);
    default:
      // A node we don't know: keep whatever text it holds.
      if (!node.content) return '';
      return node.content.some((n) => n.type === 'text')
        ? `<p>${inline(node.content, state)}</p>`
        : blocks(node.content, state);
  }
}

/**
 * The editor's document as the HTML of a Foundry journal page. Marks become strong, em, u, s, code
 * and links (only web and mail addresses). A secret block becomes a Foundry secret section; a
 * map or table embedded in the text becomes a content link when that document is in the module;
 * and the names of other exported entries found in the words become content links.
 */
export function richTextToFoundryHtml(
  doc: { content?: unknown[] } | null | undefined,
  options: FoundryHtmlOptions = {},
): string {
  if (!doc) return '';
  return blocks((doc.content ?? []) as Node[], { options, mentioned: new Set() });
}

/** Plain text as HTML paragraphs: blank lines separate paragraphs, single ones become breaks. */
export function plainTextToHtml(text: string): string {
  return text
    .split(/\r?\n\s*\r?\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => `<p>${escapeXml(paragraph).replace(/\r?\n/g, '<br>')}</p>`)
    .join('');
}

// ---- Rollable tables --------------------------------------------------------------------------

/**
 * A dice expression in Foundry's own roll syntax, or null when it would not roll the same. What
 * is the same: dice with a count and sides, `d%` as 1d100, keep highest and lowest, constants and
 * signs. Exploding dice stay as text because the limits on extra rolls differ.
 */
export function foundryFormula(source: string): string | null {
  const parsed = parseDice(source);
  if (!parsed.ok) return null;
  let formula = '';
  for (const term of parsed.terms) {
    if (term.kind === 'dice' && term.explode) return null;
    const sign = term.sign === -1 ? '-' : formula ? '+' : '';
    if (term.kind === 'constant') {
      formula += `${sign}${term.value}`;
    } else {
      const keep = term.keep
        ? `${term.keep.mode === 'highest' ? 'kh' : 'kl'}${term.keep.count}`
        : '';
      formula += `${sign}${term.count}d${term.sides}${keep}`;
    }
  }
  return formula;
}

const INLINE = /\[\[([^\]]*)\]\]|\{\{([^}]*)\}\}/g;

/**
 * The text of a table row for a Foundry result. `[[2d6]]` becomes Foundry's inline roll
 * `[[/r 2d6]]`; `{{Other table}}` becomes a content link to that table when it is in the module
 * (Foundry cannot roll a table from inside a result). When it is not, the plain name stays, or, for
 * a copy that must not name tables its audience cannot see, "(another table)".
 */
export function tableRowToFoundryText(
  text: string,
  findTable: (name: string) => FoundryLinkTarget | undefined,
  unresolved: 'name' | 'hide' = 'name',
): string {
  let html = '';
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    html += escapeXml(text.slice(at, match.index));
    at = match.index + match[0].length;
    const [, dice, name] = match;
    if (dice !== undefined) {
      const formula = foundryFormula(dice);
      html += formula ? `[[/r ${formula}]]` : escapeXml(dice.trim());
    } else {
      const label = (name ?? '').trim();
      const target = findTable(label);
      html += target
        ? contentLink(target, label)
        : unresolved === 'hide'
          ? '(another table)'
          : escapeXml(label);
    }
  }
  return html + escapeXml(text.slice(at));
}

/** Weights as Foundry wants them: a formula over the total and a `[from, to]` for each row. */
export function foundryTableRanges(rows: { weight: number }[]): {
  formula: string;
  ranges: [number, number][];
} {
  const ranges = rowRanges(rows).map((range): [number, number] => [range.from, range.to]);
  const total = ranges.length ? ranges[ranges.length - 1]![1] : 0;
  return { formula: `1d${total}`, ranges };
}
