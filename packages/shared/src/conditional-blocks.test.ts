import { describe, expect, it } from 'vitest';
import {
  bodyForAudience,
  conditionsIn,
  hasConditionalBlocks,
  resolveConditionalBlocks,
  stripConditionalBlocks,
} from './conditional-blocks';
import { deriveSearchText } from './search';
import type { VariableValues } from './conditions';

const values: VariableValues = new Map<string, boolean | number | string>([
  ['war', true],
  ['peace', false],
  ['year', 3],
]);

const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const cond = (condition: string, ...content: unknown[]) => ({
  type: 'conditionalBlock',
  attrs: { condition },
  content,
});
const secret = (...content: unknown[]) => ({ type: 'secretBlock', content });
const spoiler = (chapterId: string, ...content: unknown[]) => ({
  type: 'spoilerBlock',
  attrs: { chapterId },
  content,
});
const doc = (...content: unknown[]) => ({ type: 'doc', content });
const texts = (value: unknown): string[] => {
  const found: string[] = [];
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const n = node as { text?: string; content?: unknown[] };
    if (n.text) found.push(n.text);
    n.content?.forEach(visit);
  };
  visit(value);
  return found;
};

describe('conditional blocks', () => {
  it('finds them, however deep, and lists their conditions', () => {
    const body = doc(p('a'), { type: 'blockquote', content: [cond('war', p('b'))] });
    expect(hasConditionalBlocks(body)).toBe(true);
    expect(hasConditionalBlocks(doc(p('a')))).toBe(false);
    expect(hasConditionalBlocks(null)).toBe(false);
    expect(conditionsIn(doc(cond('war', cond('peace', p('x'))), cond('year > 1', p('y'))))).toEqual(
      ['war', 'peace', 'year > 1'],
    );
  });

  it('removes a false block and unwraps a true one, leaving no trace of the node', () => {
    const body = doc(p('before'), cond('war', p('shown')), cond('peace', p('hidden')), p('after'));
    const out = resolveConditionalBlocks(body, values);
    expect(texts(out)).toEqual(['before', 'shown', 'after']);
    expect(JSON.stringify(out)).not.toMatch(/conditionalBlock|condition|war|peace/);
  });

  it('judges nested blocks one by one, and a block inside a false one goes with it', () => {
    const body = doc(
      cond('war', p('outer'), cond('year > 5', p('late')), cond('year = 3', p('now'))),
      cond('peace', cond('war', p('inside hidden'))),
    );
    expect(texts(resolveConditionalBlocks(body, values))).toEqual(['outer', 'now']);
  });

  it('leaves a document with no conditional block as the same object', () => {
    const body = doc(p('plain'));
    expect(resolveConditionalBlocks(body, values)).toBe(body);
    expect(resolveConditionalBlocks(body, null)).toBe(body);
  });

  it('turns an article that was only hidden blocks into null', () => {
    expect(resolveConditionalBlocks(doc(cond('peace', p('x'))), values)).toBeNull();
  });

  it('counts a bad condition, a missing condition and an unknown variable as false', () => {
    const body = doc(
      cond('war and', p('broken')),
      cond('', p('empty')),
      cond('ghost', p('unknown')),
      cond('not ghost', p('not unknown')),
      p('kept'),
    );
    expect(texts(resolveConditionalBlocks(body, values))).toEqual(['not unknown', 'kept']);
  });

  it('removes every block when there are no variables to judge by', () => {
    const body = doc(cond('not peace', p('would show')), p('kept'));
    expect(texts(resolveConditionalBlocks(body, null))).toEqual(['kept']);
    expect(texts(stripConditionalBlocks(body))).toEqual(['kept']);
  });

  it('works inside lists and quotes', () => {
    const body = doc({
      type: 'bulletList',
      content: [{ type: 'listItem', content: [cond('war', p('in list')), cond('peace', p('no'))] }],
    });
    expect(texts(resolveConditionalBlocks(body, values))).toEqual(['in list']);
  });
});

describe('with secret and spoiler blocks', () => {
  it('drops a secret block inside a true conditional block, and a conditional one inside a secret', () => {
    const body = doc(
      cond('war', p('open'), secret(p('secret in cond'))),
      secret(p('secret'), cond('war', p('cond in secret'))),
      p('end'),
    );
    expect(texts(bodyForAudience(body, values, null))).toEqual(['open', 'end']);
    expect(JSON.stringify(bodyForAudience(body, values, null))).not.toMatch(/secret|cond in/);
  });

  it('unwraps spoiler blocks and hides spoiler text inside a false block', () => {
    const body = doc(
      spoiler('chapter-1', p('spoiler')),
      cond('peace', spoiler('c2', p('hidden spoiler'))),
      cond('war', spoiler('c3', p('shown spoiler'))),
    );
    const out = bodyForAudience(body, values, null);
    expect(texts(out)).toEqual(['spoiler', 'shown spoiler']);
    expect(JSON.stringify(out)).not.toMatch(/chapter-1|c2|c3|spoilerBlock/);
  });

  it('fails closed without variables', () => {
    const body = doc(p('a'), cond('not peace', p('b')));
    expect(texts(bodyForAudience(body, null, null))).toEqual(['a']);
  });

  it('keeps the words of a conditional block out of search text', () => {
    const text = deriveSearchText({
      name: 'Gate',
      aliases: [],
      summary: '',
      body: doc(p('open words'), cond('war', p('conditional words'))),
      fields: {},
    });
    expect(text).toContain('open words');
    expect(text).not.toContain('conditional words');
  });
});
