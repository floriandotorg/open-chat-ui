import { stripMarkdown } from '#lib/strip-markdown.ts'
import { describe, expect, it } from 'vitest'

describe('stripMarkdown', () => {
  it('processes links before citation references', () => {
    expect(stripMarkdown('[123](http://example.com)')).toBe('123')
  })

  it('strips numeric link preserving text', () => {
    expect(stripMarkdown('[42](https://example.com)')).toBe('42')
  })

  it('strips citation reference alone', () => {
    expect(stripMarkdown('See [1] for details')).toBe('See  for details')
  })

  it('strips multiple citation references', () => {
    expect(stripMarkdown('Text [1] and [2] here')).toBe('Text  and  here')
  })

  it('strips regular link preserving text', () => {
    expect(stripMarkdown('[click here](https://example.com)')).toBe('click here')
  })

  it('handles link with numeric text adjacent to citation', () => {
    expect(stripMarkdown('[5](http://a.com) and [6] ref')).toBe('5 and  ref')
  })
})

describe('stripMarkdown bracket math', () => {
  it('strips \\[ \\] display math delimiters', () => {
    expect(stripMarkdown('\\[F = m \\cdot a\\]')).toBe('F = m \\cdot a')
  })

  it('strips \\( \\) inline math delimiters', () => {
    expect(stripMarkdown('value \\(x^2\\) here')).toBe('value x^2 here')
  })
})
