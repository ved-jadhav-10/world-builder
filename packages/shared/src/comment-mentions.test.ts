import { describe, expect, it } from 'vitest';
import {
  commentMentionToken,
  commentPlainText,
  displayToTokens,
  mentionedUserIds,
  mentionName,
  mentionQueryAt,
  normalizeCommentMentions,
  parseCommentMentions,
  splitCommentBody,
  tokensToDisplay,
} from './comment-mentions';

describe('mention tokens', () => {
  it('writes and parses a token', () => {
    const token = commentMentionToken('u1', 'Pippa Lee');
    expect(token).toBe('@[Pippa Lee](user:u1)');
    const [found] = parseCommentMentions(`Hi ${token}, look`);
    expect(found).toMatchObject({ id: 'u1', name: 'Pippa Lee', start: 3 });
  });

  it('keeps brackets and line breaks out of a name', () => {
    expect(mentionName('Ann [admin](x)\nLee')).toBe('Ann admin x Lee');
    expect(mentionName('   ')).toBe('Someone');
    expect(mentionName('x'.repeat(200))).toHaveLength(80);
  });

  it('lists each person once, in order', () => {
    const body = `${commentMentionToken('b', 'B')} ${commentMentionToken('a', 'A')} ${commentMentionToken('b', 'B')}`;
    expect(mentionedUserIds(body)).toEqual(['b', 'a']);
  });

  it('ignores things that only look like a token', () => {
    expect(parseCommentMentions('@[Name](mailto:x@y.z) and @[](user:1) and [a](user:1)')).toEqual(
      [],
    );
  });

  it('splits a body into text and mentions', () => {
    expect(splitCommentBody(`Ask ${commentMentionToken('u1', 'Pippa')} now`)).toEqual([
      { type: 'text', text: 'Ask ' },
      { type: 'mention', id: 'u1', name: 'Pippa' },
      { type: 'text', text: ' now' },
    ]);
    expect(splitCommentBody('plain')).toEqual([{ type: 'text', text: 'plain' }]);
    expect(splitCommentBody('')).toEqual([]);
  });

  it('reads as plain words for excerpts', () => {
    expect(commentPlainText(`${commentMentionToken('u1', 'Pippa')}, see this`)).toBe(
      '@Pippa, see this',
    );
  });
});

describe('normalizeCommentMentions', () => {
  const names = new Map([['u1', 'Pippa Lee']]);

  it('keeps a person who may be mentioned, with the name the server knows', () => {
    const result = normalizeCommentMentions('Hi @[Fake Name](user:u1)', names);
    expect(result).toEqual({ body: 'Hi @[Pippa Lee](user:u1)', ids: ['u1'] });
  });

  it('turns anyone else into plain text and mentions nobody', () => {
    const result = normalizeCommentMentions('Hi @[Bob](user:u2) and @[Pippa Lee](user:u1)', names);
    expect(result.body).toBe('Hi @Bob and @[Pippa Lee](user:u1)');
    expect(result.ids).toEqual(['u1']);
  });

  it('leaves text without tokens alone', () => {
    expect(normalizeCommentMentions('no one here', names)).toEqual({
      body: 'no one here',
      ids: [],
    });
  });
});

describe('typed text and tokens', () => {
  const people = [
    { id: 'u1', name: 'Ann' },
    { id: 'u2', name: 'Ann Lee' },
  ];

  it('turns picked names into tokens, longest name first', () => {
    expect(displayToTokens('@Ann Lee and @Ann', people)).toBe(
      '@[Ann Lee](user:u2) and @[Ann](user:u1)',
    );
  });

  it('does not take part of a longer word', () => {
    expect(displayToTokens('@Anna said', people)).toBe('@Anna said');
    expect(displayToTokens('mail me@Ann.com', people)).toBe('mail me@Ann.com');
  });

  it('only touches people who were picked', () => {
    expect(displayToTokens('@Bob', people)).toBe('@Bob');
    expect(displayToTokens('@Ann', [])).toBe('@Ann');
  });

  it('is case-insensitive and ends at punctuation', () => {
    expect(displayToTokens('Thanks @ann, great', people)).toBe('Thanks @[Ann](user:u1), great');
  });

  it('round-trips through the typed form for editing', () => {
    const body = `Check ${commentMentionToken('u2', 'Ann Lee')}.`;
    const { text, people: picked } = tokensToDisplay(body);
    expect(text).toBe('Check @Ann Lee.');
    expect(picked).toEqual([{ id: 'u2', name: 'Ann Lee' }]);
    expect(displayToTokens(text, picked)).toBe(body);
  });

  it('copes with names that hold regular expression characters', () => {
    const odd = [{ id: 'u3', name: 'J. (Jay) *' }];
    expect(displayToTokens('@J. Jay * hi', odd)).toBe('@[J. Jay *](user:u3) hi');
  });
});

describe('mentionQueryAt', () => {
  it('finds the word being typed after an @', () => {
    expect(mentionQueryAt('Hello @pi', 9)).toEqual({ start: 6, query: 'pi' });
    expect(mentionQueryAt('@', 1)).toEqual({ start: 0, query: '' });
  });

  it('allows one space so a full name can be typed', () => {
    expect(mentionQueryAt('hi @Ann Le', 10)).toEqual({ start: 3, query: 'Ann Le' });
  });

  it('is not fooled by an email address or a finished word', () => {
    expect(mentionQueryAt('mail me@pip', 11)).toBeNull();
    expect(mentionQueryAt('no at here', 10)).toBeNull();
    expect(mentionQueryAt('@a b c', 6)).toBeNull();
  });

  it('only looks left of the caret', () => {
    expect(mentionQueryAt('Hello @pippa there', 9)).toEqual({ start: 6, query: 'pi' });
  });
});
