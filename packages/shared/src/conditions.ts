/*
 * Conditions for "Show only when…" blocks: a short line written over a world's variables, such as
 * `war_started`, `not war_started`, `year >= 3` or `faction = "Red" and (year > 1 or siege)`.
 *
 * It is parsed by hand into a small tree and evaluated from that tree: nothing here ever runs as
 * code. A variable that does not exist counts as false (a bare name) or as "no value" (in a
 * comparison, which is then false), and the evaluation says which names were unknown so the GM
 * can be told. Names are not case-sensitive.
 */

/** What a variable holds: yes/no, a number or text. */
export type VariableValue = boolean | number | string;
/** The world's variables by lower-case name. */
export type VariableValues = ReadonlyMap<string, VariableValue>;

export const MAX_CONDITION_LENGTH = 300;
const MAX_DEPTH = 20;

export const CONDITION_WORDS = ['and', 'or', 'not', 'true', 'false', 'yes', 'no'] as const;
const RESERVED = new Set<string>(CONDITION_WORDS);
export const isReservedConditionWord = (word: string) => RESERVED.has(word.toLowerCase());

export type CompareOp = '=' | '!=' | '<' | '<=' | '>' | '>=';

export type Operand =
  | { kind: 'variable'; name: string }
  | { kind: 'number'; value: number }
  | { kind: 'text'; value: string }
  | { kind: 'yes_no'; value: boolean };

export type Condition =
  | { kind: 'or' | 'and'; left: Condition; right: Condition }
  | { kind: 'not'; inner: Condition }
  | { kind: 'compare'; op: CompareOp; left: Operand; right: Operand }
  | { kind: 'operand'; operand: Operand };

export type ParsedCondition =
  { ok: true; condition: Condition } | { ok: false; message: string; position: number };

// ---- Reading the text -----------------------------------------------------------------------

type Token =
  | { type: 'word'; text: string; at: number }
  | { type: 'number'; value: number; at: number }
  | { type: 'text'; value: string; at: number }
  | { type: 'op'; text: string; at: number }
  | { type: 'end'; at: number };

class ConditionError extends Error {
  constructor(
    message: string,
    readonly position: number,
  ) {
    super(message);
  }
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      let value = '';
      while (j < input.length && input[j] !== ch) {
        value += input[j];
        j += 1;
      }
      if (j >= input.length) {
        throw new ConditionError(`This text is missing its closing ${ch}`, i);
      }
      tokens.push({ type: 'text', value, at: i });
      i = j + 1;
      continue;
    }
    const numberAt = /^-?\d+(\.\d+)?/.exec(input.slice(i));
    // A minus sign is only part of a number where an operand can start; `a-1` is not a condition.
    if (numberAt && (/\d/.test(ch) || tokens.at(-1)?.type !== 'word')) {
      tokens.push({ type: 'number', value: Number(numberAt[0]), at: i });
      i += numberAt[0].length;
      continue;
    }
    const wordAt = /^[A-Za-z_][A-Za-z0-9_]*/.exec(input.slice(i));
    if (wordAt) {
      tokens.push({ type: 'word', text: wordAt[0], at: i });
      i += wordAt[0].length;
      continue;
    }
    const opAt = /^(==|!=|<>|<=|>=|&&|\|\||[=<>!()])/.exec(input.slice(i));
    if (opAt) {
      tokens.push({ type: 'op', text: opAt[0], at: i });
      i += opAt[0].length;
      continue;
    }
    throw new ConditionError(`I don't understand "${ch}" here`, i);
  }
  tokens.push({ type: 'end', at: input.length });
  return tokens;
}

// ---- Building the tree ----------------------------------------------------------------------

const COMPARE_WORDS: Record<string, CompareOp> = {
  '=': '=',
  '==': '=',
  '!=': '!=',
  '<>': '!=',
  '<': '<',
  '<=': '<=',
  '>': '>',
  '>=': '>=',
};

const describeToken = (token: Token): string => {
  switch (token.type) {
    case 'end':
      return 'the end of the condition';
    case 'word':
      return `"${token.text}"`;
    case 'op':
      return `"${token.text}"`;
    case 'number':
      return `the number ${token.value}`;
    case 'text':
      return `the text "${token.value}"`;
  }
};

class Parser {
  private at = 0;
  private depth = 0;
  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.at]!;
  }

  private next(): Token {
    const token = this.tokens[this.at]!;
    if (token.type !== 'end') this.at += 1;
    return token;
  }

  private isWord(word: string, token = this.peek()): boolean {
    return token.type === 'word' && token.text.toLowerCase() === word;
  }

  private isOp(text: string): boolean {
    const token = this.peek();
    return token.type === 'op' && token.text === text;
  }

  parse(): Condition {
    const condition = this.parseOr();
    const rest = this.peek();
    if (rest.type !== 'end') {
      if (rest.type === 'op' && rest.text === ')') {
        throw new ConditionError('There is a closing bracket with no opening one', rest.at);
      }
      throw new ConditionError(
        `Unexpected ${describeToken(rest)}. Join two conditions with "and" or "or"`,
        rest.at,
      );
    }
    return condition;
  }

  private parseOr(): Condition {
    let left = this.parseAnd();
    while (this.isWord('or') || this.isOp('||')) {
      this.next();
      left = { kind: 'or', left, right: this.parseAnd() };
    }
    return left;
  }

  private parseAnd(): Condition {
    let left = this.parseNot();
    while (this.isWord('and') || this.isOp('&&')) {
      this.next();
      left = { kind: 'and', left, right: this.parseNot() };
    }
    return left;
  }

  private parseNot(): Condition {
    if (this.isWord('not') || this.isOp('!')) {
      const token = this.next();
      if (++this.depth > MAX_DEPTH) throw new ConditionError('This is nested too deeply', token.at);
      const inner = this.parseNot();
      this.depth -= 1;
      return { kind: 'not', inner };
    }
    return this.parseComparison();
  }

  private parseComparison(): Condition {
    if (this.isOp('(')) {
      const open = this.next();
      if (++this.depth > MAX_DEPTH) throw new ConditionError('This is nested too deeply', open.at);
      const inner = this.parseOr();
      this.depth -= 1;
      if (!this.isOp(')')) {
        throw new ConditionError('A bracket is not closed: add a ")"', open.at);
      }
      this.next();
      return inner;
    }
    const left = this.parseOperand();
    const token = this.peek();
    if (token.type === 'op' && token.text in COMPARE_WORDS) {
      this.next();
      const right = this.parseOperand();
      return { kind: 'compare', op: COMPARE_WORDS[token.text]!, left, right };
    }
    return { kind: 'operand', operand: left };
  }

  private parseOperand(): Operand {
    const token = this.next();
    switch (token.type) {
      case 'number':
        return { kind: 'number', value: token.value };
      case 'text':
        return { kind: 'text', value: token.value };
      case 'word': {
        const lower = token.text.toLowerCase();
        if (lower === 'true' || lower === 'yes') return { kind: 'yes_no', value: true };
        if (lower === 'false' || lower === 'no') return { kind: 'yes_no', value: false };
        if (lower === 'and' || lower === 'or' || lower === 'not') {
          throw new ConditionError(
            `Expected a variable name, a number or "text" before "${token.text}"`,
            token.at,
          );
        }
        return { kind: 'variable', name: lower };
      }
      case 'op':
        if (token.text === ')') {
          throw new ConditionError('There is a closing bracket with nothing before it', token.at);
        }
        throw new ConditionError(
          `Expected a variable name, a number or "text", not ${describeToken(token)}`,
          token.at,
        );
      case 'end':
        throw new ConditionError(
          'The condition ends too soon: it needs a variable name, a number or "text" here',
          token.at,
        );
    }
  }
}

/** Reads a condition. Never throws: a mistake comes back with a message and where it was. */
export function parseCondition(text: string): ParsedCondition {
  const source = text ?? '';
  if (source.trim() === '') {
    return {
      ok: false,
      message: 'Write a condition, such as war_started or year >= 3',
      position: 0,
    };
  }
  if (source.length > MAX_CONDITION_LENGTH) {
    return {
      ok: false,
      message: `A condition can be at most ${MAX_CONDITION_LENGTH} characters long`,
      position: MAX_CONDITION_LENGTH,
    };
  }
  try {
    return { ok: true, condition: new Parser(tokenize(source)).parse() };
  } catch (error) {
    if (error instanceof ConditionError) {
      return { ok: false, message: error.message, position: error.position };
    }
    throw error;
  }
}

// ---- Working it out -------------------------------------------------------------------------

export interface ConditionResult {
  /** Whether the text shows. */
  value: boolean;
  /** Variables the condition names that the world does not have, in order, lower case. */
  unknown: string[];
}

const NUMERIC = /^\s*-?\d+(\.\d+)?\s*$/;

const toNumber = (value: VariableValue): number | null => {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && NUMERIC.test(value)) return Number(value);
  return null;
};

const truthy = (value: VariableValue): boolean =>
  typeof value === 'boolean'
    ? value
    : typeof value === 'number'
      ? value !== 0
      : value.trim() !== '';

/** Yes/no values and the words people use for them, so `peace = yes` works either way round. */
const asText = (value: VariableValue): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : String(value);

function equal(a: VariableValue, b: VariableValue): boolean {
  const x = toNumber(a);
  const y = toNumber(b);
  if (x !== null && y !== null && typeof a !== 'boolean' && typeof b !== 'boolean') return x === y;
  if (typeof a === 'boolean' || typeof b === 'boolean') {
    const norm = (value: VariableValue): boolean | null => {
      if (typeof value === 'boolean') return value;
      const text = asText(value);
      if (text === 'true' || text === 'yes') return true;
      if (text === 'false' || text === 'no') return false;
      return null;
    };
    const left = norm(a);
    const right = norm(b);
    return left !== null && left === right;
  }
  return asText(a) === asText(b);
}

function order(a: VariableValue, b: VariableValue): number | null {
  if (typeof a === 'boolean' || typeof b === 'boolean') return null;
  const x = toNumber(a);
  const y = toNumber(b);
  if (x !== null && y !== null) return x - y;
  const left = asText(a);
  const right = asText(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Works out whether the condition holds. An unknown variable never makes it true by itself: a
 * bare unknown name is false, and a comparison with one is false (including "not equal").
 */
export function evaluateCondition(condition: Condition, values: VariableValues): ConditionResult {
  const unknown: string[] = [];
  const valueOf = (operand: Operand): VariableValue | undefined => {
    if (operand.kind !== 'variable') return operand.value;
    const found = values.get(operand.name);
    if (found === undefined && !unknown.includes(operand.name)) unknown.push(operand.name);
    return found;
  };
  const run = (node: Condition): boolean => {
    switch (node.kind) {
      case 'or': {
        // Both sides are always looked at, so every unknown name is reported.
        const left = run(node.left);
        const right = run(node.right);
        return left || right;
      }
      case 'and': {
        const left = run(node.left);
        const right = run(node.right);
        return left && right;
      }
      case 'not':
        return !run(node.inner);
      case 'operand': {
        const value = valueOf(node.operand);
        return value === undefined ? false : truthy(value);
      }
      case 'compare': {
        const left = valueOf(node.left);
        const right = valueOf(node.right);
        if (left === undefined || right === undefined) return false;
        if (node.op === '=') return equal(left, right);
        if (node.op === '!=') return !equal(left, right);
        const sign = order(left, right);
        if (sign === null) return false;
        if (node.op === '<') return sign < 0;
        if (node.op === '<=') return sign <= 0;
        if (node.op === '>') return sign > 0;
        return sign >= 0;
      }
    }
  };
  return { value: run(condition), unknown };
}

/** The variable names a condition mentions, lower case, each once. */
export function conditionVariables(condition: Condition): string[] {
  const names = new Set<string>();
  const operand = (o: Operand) => {
    if (o.kind === 'variable') names.add(o.name);
  };
  const visit = (node: Condition) => {
    if (node.kind === 'or' || node.kind === 'and') {
      visit(node.left);
      visit(node.right);
    } else if (node.kind === 'not') visit(node.inner);
    else if (node.kind === 'compare') {
      operand(node.left);
      operand(node.right);
    } else if (node.kind === 'operand') operand(node.operand);
  };
  visit(condition);
  return [...names];
}

/** The outcome for one piece of condition text: what the editor shows next to a block. */
export type ConditionCheck =
  | { ok: true; shows: boolean; unknown: string[] }
  | { ok: false; message: string; position: number };

/**
 * Reads and works out a condition in one go. A condition that cannot be read shows nothing
 * (`resolveConditionalBlocks` treats it as false), and says why.
 */
export function checkCondition(text: string, values: VariableValues): ConditionCheck {
  const parsed = parseCondition(text);
  if (!parsed.ok) return parsed;
  const result = evaluateCondition(parsed.condition, values);
  return { ok: true, shows: result.value, unknown: result.unknown };
}
