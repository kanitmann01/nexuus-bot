/**
 * Minimal-path diff between two canonical JSON documents.
 *
 * The goldens and the runner's output are both canonical JSON text, so the
 * diff parses each text into a tree that keeps every scalar's raw text. That
 * matters for big integers: parsing `9007199254740993` with `JSON.parse` would
 * round it to a double and invent a difference at the wrong path.
 */

export interface CanonicalDiff {
  /** JSON path of the smallest differing value, e.g. `$.value.meta.score`. */
  readonly path: string
  readonly expected: string
  readonly actual: string
}

type Node =
  | { readonly kind: 'scalar'; readonly text: string }
  | { readonly kind: 'array'; readonly items: readonly Node[] }
  | { readonly kind: 'object'; readonly entries: ReadonlyMap<string, Node> }

class CanonicalParser {
  private index = 0
  private readonly text: string

  constructor(text: string) {
    this.text = text
  }

  parse(): Node {
    const node = this.value()
    this.skipSpace()
    if (this.index !== this.text.length) {
      throw new Error(`unexpected trailing text at offset ${this.index}`)
    }
    return node
  }

  private peek(): string | undefined {
    return this.text[this.index]
  }

  private skipSpace(): void {
    while (this.peek() !== undefined && /\s/.test(this.peek() ?? '')) {
      this.index += 1
    }
  }

  private expect(character: string): void {
    if (this.peek() !== character) {
      throw new Error(`expected "${character}" at offset ${this.index}`)
    }
    this.index += 1
  }

  private value(): Node {
    this.skipSpace()
    const character = this.peek()
    if (character === '{') {
      return this.object()
    }
    if (character === '[') {
      return this.array()
    }
    if (character === '"') {
      return { kind: 'scalar', text: this.string() }
    }
    return { kind: 'scalar', text: this.token() }
  }

  private object(): Node {
    this.expect('{')
    const entries = new Map<string, Node>()
    this.skipSpace()
    if (this.peek() === '}') {
      this.index += 1
      return { kind: 'object', entries }
    }
    for (;;) {
      this.skipSpace()
      const key = JSON.parse(this.string()) as string
      this.skipSpace()
      this.expect(':')
      entries.set(key, this.value())
      this.skipSpace()
      const separator = this.peek()
      this.index += 1
      if (separator === '}') {
        return { kind: 'object', entries }
      }
      if (separator !== ',') {
        throw new Error(`expected "," or "}" at offset ${this.index - 1}`)
      }
    }
  }

  private array(): Node {
    this.expect('[')
    const items: Node[] = []
    this.skipSpace()
    if (this.peek() === ']') {
      this.index += 1
      return { kind: 'array', items }
    }
    for (;;) {
      items.push(this.value())
      this.skipSpace()
      const separator = this.peek()
      this.index += 1
      if (separator === ']') {
        return { kind: 'array', items }
      }
      if (separator !== ',') {
        throw new Error(`expected "," or "]" at offset ${this.index - 1}`)
      }
    }
  }

  private string(): string {
    const start = this.index
    this.expect('"')
    while (this.index < this.text.length) {
      const character = this.text[this.index]
      this.index += 1
      if (character === '\\') {
        this.index += 1
      } else if (character === '"') {
        return this.text.slice(start, this.index)
      }
    }
    throw new Error('unterminated string')
  }

  private token(): string {
    const start = this.index
    while (this.index < this.text.length) {
      const character = this.text[this.index]
      if (character === undefined || /[\s,\]}]/.test(character)) {
        break
      }
      this.index += 1
    }
    if (start === this.index) {
      throw new Error(`expected a value at offset ${this.index}`)
    }
    return this.text.slice(start, this.index)
  }
}

const parseCanonical = (text: string): Node => new CanonicalParser(text).parse()

const MAX_SUMMARY = 60

const summarize = (node: Node): string => {
  if (node.kind === 'scalar') {
    return node.text.length <= MAX_SUMMARY ? node.text : `${node.text.slice(0, MAX_SUMMARY)}...`
  }
  if (node.kind === 'array') {
    return `array[${node.items.length}]`
  }
  return `object{${[...node.entries.keys()].join(',')}}`
}

const childPath = (path: string, key: string): string => `${path}.${key}`

const collect = (expected: Node, actual: Node, path: string, out: CanonicalDiff[]): void => {
  if (expected.kind !== actual.kind) {
    out.push({ path, expected: summarize(expected), actual: summarize(actual) })
    return
  }

  if (expected.kind === 'scalar' && actual.kind === 'scalar') {
    if (expected.text !== actual.text) {
      out.push({ path, expected: summarize(expected), actual: summarize(actual) })
    }
    return
  }

  if (expected.kind === 'array' && actual.kind === 'array') {
    const shared = Math.min(expected.items.length, actual.items.length)
    for (let index = 0; index < shared; index += 1) {
      const expectedItem = expected.items[index]
      const actualItem = actual.items[index]
      if (expectedItem !== undefined && actualItem !== undefined) {
        collect(expectedItem, actualItem, `${path}[${index}]`, out)
      }
    }
    for (let index = shared; index < expected.items.length; index += 1) {
      const item = expected.items[index]
      if (item !== undefined) {
        out.push({ path: `${path}[${index}]`, expected: summarize(item), actual: 'missing' })
      }
    }
    for (let index = shared; index < actual.items.length; index += 1) {
      const item = actual.items[index]
      if (item !== undefined) {
        out.push({ path: `${path}[${index}]`, expected: 'missing', actual: summarize(item) })
      }
    }
    return
  }

  if (expected.kind === 'object' && actual.kind === 'object') {
    const keys = new Set([...expected.entries.keys(), ...actual.entries.keys()])
    for (const key of [...keys].sort()) {
      const expectedEntry = expected.entries.get(key)
      const actualEntry = actual.entries.get(key)
      if (expectedEntry === undefined) {
        out.push({
          path: childPath(path, key),
          expected: 'missing',
          actual: actualEntry === undefined ? 'missing' : summarize(actualEntry),
        })
      } else if (actualEntry === undefined) {
        out.push({
          path: childPath(path, key),
          expected: summarize(expectedEntry),
          actual: 'missing',
        })
      } else {
        collect(expectedEntry, actualEntry, childPath(path, key), out)
      }
    }
  }
}

/** Every smallest differing path between two canonical JSON texts. */
export const diffCanonical = (expectedText: string, actualText: string): CanonicalDiff[] => {
  const out: CanonicalDiff[] = []
  collect(parseCanonical(expectedText), parseCanonical(actualText), '$', out)
  return out
}
