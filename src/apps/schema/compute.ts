/**
 * The formula language behind a view's computed columns and its `keep`
 * test. Copied from betalaunch (shared/schema/compute.ts), where it is the
 * language behind `{ kind: 'compute', expr }` bindings; kept the same so an
 * app can move between the two. Enio's additions are at the end of the
 * function list: `days`, `latest`, `earliest`, which are what "who have I
 * not spoken to in a month" needs and what the model must never work out.
 *
 * Deliberately spreadsheet-sized, not a scripting language: arithmetic,
 * comparison, boolean logic, a ternary, and a fixed set of pure functions
 * over values read from the same scope other bindings read (stores, the
 * record in scope, route params, the user). No assignment, no loops, no
 * member calls, no I/O — parsing produces a small AST and evaluation walks
 * it, so nothing here ever reaches eval() or new Function().
 *
 * Coercion is spreadsheet-friendly on purpose: TextInput stores strings, so
 * `subtotal * pct / 100` must work when subtotal is "42.50" — arithmetic
 * coerces with num(), where '' and junk become 0 rather than NaN poisoning
 * the whole expression.
 */

export type Expr =
  | { kind: 'num'; value: number }
  | { kind: 'str'; value: string }
  | { kind: 'bool'; value: boolean }
  | { kind: 'null' }
  | { kind: 'ref'; path: string[] }
  | { kind: 'unary'; op: '-' | '!'; operand: Expr }
  | { kind: 'binary'; op: BinaryOp; left: Expr; right: Expr }
  | { kind: 'ternary'; test: Expr; then: Expr; otherwise: Expr }
  | { kind: 'call'; name: FunctionName; args: Expr[] }

type BinaryOp =
  | '+' | '-' | '*' | '/' | '%'
  | '<' | '<=' | '>' | '>='
  | '==' | '!='
  | '&&' | '||'

const FUNCTIONS = [
  'round', 'floor', 'ceil', 'abs', 'min', 'max',
  /** fixed(x, n) → string with n decimals; the money formatter. */
  'fixed',
  /** len(list or string). */
  'len',
  /** sum(list) of numbers, or sum(list, 'field') over objects. */
  'sum',
  /** concat(a, b, …) → the pieces as text, joined; how a readout is built up. */
  'concat',
  /** text(x) → x as text ('' for null). */
  'text',
  /**
   * calc(text) → the value of an arithmetic expression typed as text
   * ("12*3+4"): numbers, + - * / %, parentheses. Anything else → null. This
   * is how a calculator's display becomes its result.
   */
  'calc',
  /** at(list, i) → the i-th item (0-based; negative from the end); at(text, i) → the character. */
  'at',
  /** first(list) / last(list). */
  'first',
  'last',
  /** contains(list or text, x) → true if x is in it. */
  'contains',
  /** count(list, x) → how many items equal x; count(list) → its length. */
  'count',
  /** indexOf(list or text, x) → position or -1. */
  'indexOf',
  /** upper(text) / lower(text) / trim(text). */
  'upper',
  'lower',
  'trim',
  /** slice(list or text, start, end?) — like JavaScript's. */
  'slice',
  /** replace(text, from, to) — every occurrence. */
  'replace',
  /** join(list, sep) → text; split(text, sep) → list. */
  'join',
  'split',
  /** pad(x, n, ch?) → x as text, left-padded to n characters ("07"). */
  'pad',
  /** range(n) → [0 … n-1]; range(a, b) → [a … b-1]. */
  'range',
  /** clock(seconds) → "m:ss" (or "h:mm:ss" past an hour): a timer's readout. */
  'clock',
  /** get(obj, 'field') → a field of an object (a record picked into a store). */
  'get',
  /** append(list, x) → a new list with x at the end; without(list, x) → without every x. */
  'append',
  'without',
  /** filter(records, 'field', value[, 'startsWith']) → the records whose field equals value, or starts with it (a month key against dates). */
  'filter',
  /** avg(list) / avg(records, 'field') → the mean (0 when empty). */
  'avg',
  /** sortBy(records, 'field', 'asc' | 'desc') → sorted copy; pluck(records, 'field') → the values. */
  'sortBy',
  'pluck',
  /** days(a, b) → whole days from date a to date b (null when either is not a date). */
  'days',
  /** latest(records, 'field') / earliest(records, 'field') → the greatest / least value of a date field, or null when there is none. */
  'latest',
  'earliest',
] as const

export type FunctionName = (typeof FUNCTIONS)[number]

const isFunctionName = (name: string): name is FunctionName =>
  (FUNCTIONS as readonly string[]).includes(name)

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

type Token =
  | { type: 'num'; value: number }
  | { type: 'str'; value: string }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: string }

const OPERATORS = ['<=', '>=', '==', '!=', '&&', '||', '+', '-', '*', '/', '%', '<', '>', '!', '?', ':', '(', ')', ','] as const

function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < source.length) {
    const ch = source[i]!
    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(source[i + 1] ?? ''))) {
      const match = /^[0-9]*\.?[0-9]+/.exec(source.slice(i))!
      tokens.push({ type: 'num', value: Number(match[0]) })
      i += match[0].length
      continue
    }
    if (ch === "'" || ch === '"') {
      const end = source.indexOf(ch, i + 1)
      if (end === -1) throw new Error('Unterminated string.')
      tokens.push({ type: 'str', value: source.slice(i + 1, end) })
      i = end + 1
      continue
    }
    if (/[a-zA-Z_]/.test(ch)) {
      const match = /^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)*/.exec(source.slice(i))!
      tokens.push({ type: 'ident', value: match[0] })
      i += match[0].length
      continue
    }
    const op = OPERATORS.find((entry) => source.startsWith(entry, i))
    if (!op) throw new Error(`Unexpected character "${ch}".`)
    tokens.push({ type: 'op', value: op })
    i += op.length
  }
  return tokens
}

// ---------------------------------------------------------------------------
// Parser — recursive descent, lowest precedence first
// ---------------------------------------------------------------------------

/** Parse a formula. Throws with a plain message on any syntax error. */
export function parseExpr(source: string): Expr {
  if (source.length > 300) throw new Error('Formula too long (300 characters max).')
  const tokens = tokenize(source)
  let pos = 0

  const peek = (): Token | undefined => tokens[pos]
  const takeOp = (value: string): boolean => {
    const token = tokens[pos]
    if (token?.type === 'op' && token.value === value) {
      pos += 1
      return true
    }
    return false
  }
  const expectOp = (value: string): void => {
    if (!takeOp(value)) throw new Error(`Expected "${value}".`)
  }

  const ternary = (): Expr => {
    const test = or()
    if (!takeOp('?')) return test
    const then = ternary()
    expectOp(':')
    return { kind: 'ternary', test, then, otherwise: ternary() }
  }

  const binary = (ops: string[], next: () => Expr): (() => Expr) => {
    return () => {
      let left = next()
      for (;;) {
        const token = peek()
        if (token?.type === 'op' && ops.includes(token.value)) {
          pos += 1
          left = { kind: 'binary', op: token.value as BinaryOp, left, right: next() }
        } else {
          return left
        }
      }
    }
  }

  const unary = (): Expr => {
    if (takeOp('-')) return { kind: 'unary', op: '-', operand: unary() }
    if (takeOp('!')) return { kind: 'unary', op: '!', operand: unary() }
    return primary()
  }

  const multiplicative = binary(['*', '/', '%'], unary)
  const additive = binary(['+', '-'], multiplicative)
  const relational = binary(['<', '<=', '>', '>='], additive)
  const equality = binary(['==', '!='], relational)
  const and = binary(['&&'], equality)
  const or = binary(['||'], and)

  const primary = (): Expr => {
    const token = peek()
    if (!token) throw new Error('Unexpected end of formula.')
    if (token.type === 'num') {
      pos += 1
      return { kind: 'num', value: token.value }
    }
    if (token.type === 'str') {
      pos += 1
      return { kind: 'str', value: token.value }
    }
    if (token.type === 'ident') {
      pos += 1
      if (token.value === 'true') return { kind: 'bool', value: true }
      if (token.value === 'false') return { kind: 'bool', value: false }
      if (token.value === 'null') return { kind: 'null' }
      if (takeOp('(')) {
        if (!isFunctionName(token.value)) {
          throw new Error(
            `Unknown function "${token.value}". Available: ${FUNCTIONS.join(', ')}.`,
          )
        }
        const args: Expr[] = []
        if (!takeOp(')')) {
          do {
            args.push(ternary())
          } while (takeOp(','))
          expectOp(')')
        }
        return { kind: 'call', name: token.value, args }
      }
      return { kind: 'ref', path: token.value.split('.') }
    }
    if (takeOp('(')) {
      const inner = ternary()
      expectOp(')')
      return inner
    }
    throw new Error(`Unexpected "${token.value}".`)
  }

  const result = ternary()
  if (pos < tokens.length) {
    const token = tokens[pos]!
    throw new Error(`Unexpected "${token.type === 'op' ? token.value : String((token as { value: unknown }).value)}" after end of formula.`)
  }
  return result
}

// ---------------------------------------------------------------------------
// Evaluator
// ---------------------------------------------------------------------------

/** Resolve the first path segment to a value; the evaluator walks the rest. */
export type RefLookup = (path: string[]) => unknown

/** Spreadsheet coercion: strings parse, blanks are 0, nothing is ever NaN. */
const num = (value: unknown): number => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'string') {
    const parsed = parseFloat(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

const truthy = (value: unknown): boolean => {
  if (typeof value === 'string') return value.length > 0
  if (Array.isArray(value)) return value.length > 0
  return Boolean(value)
}

/**
 * Text for the purposes of `+`: a string that is not a number. Inputs
 * arrive as strings — a TextInput bound to a store, a spreadsheet cell — so
 * "25" + "15" must be 40, the way it is in a spreadsheet, not "2515". A
 * blank is not text either (it is 0), so "" + 5 is 5. Only a string that
 * cannot be a number, like "abc", makes `+` concatenate.
 */
const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '' && !Number.isFinite(Number(value))

/** Something arithmetic can honestly treat as a number: 3, "3", true — not "", null or "X". */
const numeric = (value: unknown): boolean =>
  typeof value === 'number' ||
  typeof value === 'boolean' ||
  (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)))

/**
 * Equality the way a spreadsheet user expects: numbers (and numeric text)
 * compare as numbers; anything else compares as text, with blank and null
 * the same. So "3" == 3, "" != "X", null == "" — and a board slot that is
 * empty is never equal to a player's mark.
 */
const same = (left: unknown, right: unknown): boolean => {
  if (numeric(left) && numeric(right)) return num(left) === num(right)
  const l = left === null || left === undefined ? '' : String(left)
  const r = right === null || right === undefined ? '' : String(right)
  return l === r
}

export function evaluate(expr: Expr, lookup: RefLookup): unknown {
  switch (expr.kind) {
    case 'num':
    case 'str':
    case 'bool':
      return expr.value
    case 'null':
      return null
    case 'ref':
      return lookup(expr.path)
    case 'unary': {
      const value = evaluate(expr.operand, lookup)
      return expr.op === '-' ? -num(value) : !truthy(value)
    }
    case 'ternary':
      return truthy(evaluate(expr.test, lookup))
        ? evaluate(expr.then, lookup)
        : evaluate(expr.otherwise, lookup)
    case 'binary': {
      // Short-circuit before evaluating the right side.
      if (expr.op === '&&') {
        const left = evaluate(expr.left, lookup)
        return truthy(left) ? evaluate(expr.right, lookup) : left
      }
      if (expr.op === '||') {
        const left = evaluate(expr.left, lookup)
        return truthy(left) ? left : evaluate(expr.right, lookup)
      }

      const left = evaluate(expr.left, lookup)
      const right = evaluate(expr.right, lookup)
      switch (expr.op) {
        case '+':
          // Text on either side means concatenation, spreadsheet-style.
          return isText(left) || isText(right)
            ? `${left ?? ''}${right ?? ''}`
            : num(left) + num(right)
        case '-':
          return num(left) - num(right)
        case '*':
          return num(left) * num(right)
        case '/': {
          const divisor = num(right)
          return divisor === 0 ? null : num(left) / divisor
        }
        case '%': {
          const divisor = num(right)
          return divisor === 0 ? null : num(left) % divisor
        }
        case '<':
          return num(left) < num(right)
        case '<=':
          return num(left) <= num(right)
        case '>':
          return num(left) > num(right)
        case '>=':
          return num(left) >= num(right)
        case '==':
          return same(left, right)
        case '!=':
          return !same(left, right)
      }
      // Exhaustive; unreachable.
      return null
    }
    case 'call': {
      const args = expr.args.map((arg) => evaluate(arg, lookup))
      switch (expr.name) {
        case 'round': {
          const places = num(args[1])
          const factor = 10 ** places
          return Math.round(num(args[0]) * factor) / factor
        }
        case 'floor':
          return Math.floor(num(args[0]))
        case 'ceil':
          return Math.ceil(num(args[0]))
        case 'abs':
          return Math.abs(num(args[0]))
        case 'min':
          return Math.min(...args.map(num))
        case 'max':
          return Math.max(...args.map(num))
        case 'fixed':
          return num(args[0]).toFixed(Math.max(0, Math.min(6, num(args[1]))))
        case 'len': {
          const value = args[0]
          if (typeof value === 'string' || Array.isArray(value)) return value.length
          return 0
        }
        case 'concat':
          return args.map((arg) => (arg === null || arg === undefined ? '' : String(arg))).join('')
        case 'text':
          return args[0] === null || args[0] === undefined ? '' : String(args[0])
        case 'calc': {
          const source = String(args[0] ?? '').trim()
          // Only what a keypad can type: digits, a decimal point, the four
          // operators, %, parentheses and spaces. Names would be lookups
          // into app state, which a typed string must never reach.
          if (!source || !/^[\d.\s()+\-*/%×÷−]+$/.test(source)) return null
          try {
            const value = evaluate(
              parseExpr(source.replaceAll('×', '*').replaceAll('÷', '/').replaceAll('−', '-')),
              () => null,
            )
            return typeof value === 'number' && Number.isFinite(value) ? value : null
          } catch {
            return null
          }
        }
        case 'at': {
          const source = args[0]
          const i = Math.trunc(num(args[1]))
          if (typeof source === 'string') return source.at(i) ?? null
          if (Array.isArray(source)) return source.at(i) ?? null
          return null
        }
        case 'first':
          return Array.isArray(args[0]) ? (args[0][0] ?? null) : null
        case 'last':
          return Array.isArray(args[0]) ? (args[0].at(-1) ?? null) : null
        case 'contains': {
          const source = args[0]
          if (typeof source === 'string') return source.includes(String(args[1] ?? ''))
          if (Array.isArray(source)) return source.some((item) => sameValue(item, args[1]))
          return false
        }
        case 'count': {
          const list = Array.isArray(args[0]) ? args[0] : []
          if (args.length < 2) return list.length
          return list.filter((item) => sameValue(item, args[1])).length
        }
        case 'indexOf': {
          const source = args[0]
          if (typeof source === 'string') return source.indexOf(String(args[1] ?? ''))
          if (Array.isArray(source)) return source.findIndex((item) => sameValue(item, args[1]))
          return -1
        }
        case 'upper':
          return String(args[0] ?? '').toUpperCase()
        case 'lower':
          return String(args[0] ?? '').toLowerCase()
        case 'trim':
          return String(args[0] ?? '').trim()
        case 'slice': {
          const source = args[0]
          const start = Math.trunc(num(args[1]))
          const end = args.length > 2 && args[2] !== null ? Math.trunc(num(args[2])) : undefined
          if (typeof source === 'string') return source.slice(start, end)
          if (Array.isArray(source)) return source.slice(start, end)
          return null
        }
        case 'replace':
          return String(args[0] ?? '').replaceAll(String(args[1] ?? ''), String(args[2] ?? ''))
        case 'join':
          return (Array.isArray(args[0]) ? args[0] : [])
            .map((item) => (item === null || item === undefined ? '' : String(item)))
            .join(String(args[1] ?? ''))
        case 'split': {
          const source = String(args[0] ?? '')
          if (!source) return []
          const sep = String(args[1] ?? '\n')
          return source.split(sep).map((piece) => piece.trim()).filter(Boolean)
        }
        case 'pad': {
          const width = Math.max(0, Math.min(40, Math.trunc(num(args[1]))))
          const ch = String(args[2] ?? '0').charAt(0) || '0'
          return String(args[0] ?? '').padStart(width, ch)
        }
        case 'range': {
          const a = Math.trunc(num(args[0]))
          const b = args.length > 1 ? Math.trunc(num(args[1])) : null
          const [from, to] = b === null ? [0, a] : [a, b]
          const size = Math.max(0, Math.min(1000, to - from))
          return Array.from({ length: size }, (_, i) => from + i)
        }
        case 'clock': {
          const total = Math.max(0, Math.round(num(args[0])))
          const h = Math.floor(total / 3600)
          const m = Math.floor((total % 3600) / 60)
          const sec = total % 60
          const mm = String(m).padStart(h > 0 ? 2 : 1, '0')
          const ss = String(sec).padStart(2, '0')
          return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
        }
        case 'get': {
          const source = args[0]
          if (source && typeof source === 'object' && !Array.isArray(source)) {
            return (source as Record<string, unknown>)[String(args[1] ?? '')] ?? null
          }
          return null
        }
        case 'append':
          return [...(Array.isArray(args[0]) ? args[0] : []), args[1]]
        case 'without':
          return (Array.isArray(args[0]) ? args[0] : []).filter((item) => !sameValue(item, args[1]))
        case 'filter': {
          // filter(records, 'field', value) — equal; a 4th arg 'startsWith'
          // matches a prefix ("2026-03" against ISO dates).
          const list = Array.isArray(args[0]) ? args[0] : []
          const field = String(args[1] ?? '')
          const prefix = String(args[3] ?? '') === 'startsWith'
          return list.filter((item) => {
            if (!item || typeof item !== 'object') return false
            const v = (item as Record<string, unknown>)[field]
            return prefix ? String(v ?? '').startsWith(String(args[2] ?? '')) : sameValue(v, args[2])
          })
        }
        case 'avg': {
          const list = Array.isArray(args[0]) ? args[0] : []
          if (list.length === 0) return 0
          const field = typeof args[1] === 'string' ? args[1] : null
          const total = list.reduce<number>(
            (t, entry) =>
              t + num(field && entry && typeof entry === 'object' ? (entry as Record<string, unknown>)[field] : entry),
            0,
          )
          return Math.round((total / list.length) * 100) / 100
        }
        case 'sortBy': {
          const list = Array.isArray(args[0]) ? [...args[0]] : []
          const field = String(args[1] ?? '')
          const dir = String(args[2] ?? 'asc') === 'desc' ? -1 : 1
          const of = (item: unknown) => (item && typeof item === 'object' ? (item as Record<string, unknown>)[field] : item)
          return list.sort((a, b) => {
            const x = of(a)
            const y = of(b)
            if (numeric(x) && numeric(y)) return (num(x) - num(y)) * dir
            return String(x ?? '').localeCompare(String(y ?? '')) * dir
          })
        }
        case 'pluck': {
          const list = Array.isArray(args[0]) ? args[0] : []
          const field = String(args[1] ?? '')
          return list.map((item) => (item && typeof item === 'object' ? (item as Record<string, unknown>)[field] : null))
        }
        case 'days': {
          const from = dayNumber(args[0])
          const to = dayNumber(args[1])
          return from === null || to === null ? null : to - from
        }
        case 'latest':
        case 'earliest': {
          const list = Array.isArray(args[0]) ? args[0] : []
          const field = String(args[1] ?? '')
          const values = list
            .map((item) => (item && typeof item === 'object' ? (item as Record<string, unknown>)[field] : item))
            .filter((v): v is string => typeof v === 'string' && dayNumber(v) !== null)
            .sort()
          return (expr.name === 'latest' ? values.at(-1) : values[0]) ?? null
        }
        case 'sum': {
          const list = Array.isArray(args[0]) ? args[0] : []
          const field = typeof args[1] === 'string' ? args[1] : null
          return list.reduce<number>(
            (total, entry) =>
              total +
              num(field && entry && typeof entry === 'object'
                ? (entry as Record<string, unknown>)[field]
                : entry),
            0,
          )
        }
      }
      return null
    }
  }
}

/**
 * A date as a count of days, read from its first ten characters as written
 * (YYYY-MM-DD) and never through a time zone: a day stored as a day must
 * not become the day before on a clock west of Greenwich.
 */
const dayNumber = (value: unknown): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(typeof value === 'string' ? value : '')
  if (!m) return null
  const at = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isNaN(at) ? null : Math.round(at / 86_400_000)
}

/** Item equality for list functions: "3" and 3 are the same answer. */
const sameValue = (a: unknown, b: unknown): boolean =>
  a === b || (a !== null && b !== null && a !== undefined && b !== undefined && String(a) === String(b))

/**
 * Parse-and-evaluate with a per-source cache. Invalid formulas evaluate to
 * null — a broken expression must degrade to an em-dash, never crash an app.
 */
const cache = new Map<string, Expr | Error>()

export function computeValue(source: string, lookup: RefLookup): unknown {
  let parsed = cache.get(source)
  if (!parsed) {
    try {
      parsed = parseExpr(source)
    } catch (error) {
      parsed = error as Error
    }
    cache.set(source, parsed)
  }
  if (parsed instanceof Error) return null
  try {
    return evaluate(parsed, lookup)
  } catch {
    return null
  }
}
