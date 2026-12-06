import { describe, expect, it } from 'vitest'
import { parseOrigins, pickOrigin } from './origins.js'

describe('parseOrigins', () => {
  it('splits a comma-separated list and trims each entry', () => {
    expect(parseOrigins('https://a.example , http://localhost:3000', 'x')).toEqual([
      'https://a.example',
      'http://localhost:3000',
    ])
  })

  it('drops a trailing slash, so an origin compares equal however it was typed', () => {
    expect(parseOrigins('https://a.example/', 'x')).toEqual(['https://a.example'])
  })

  it('falls back when unset or empty', () => {
    expect(parseOrigins(undefined, 'http://localhost:3001')).toEqual(['http://localhost:3001'])
    expect(parseOrigins('  , ', 'http://localhost:3001')).toEqual(['http://localhost:3001'])
  })
})

describe('pickOrigin', () => {
  const list = ['https://blv.bobbyugbebor.store', 'http://localhost:3000']

  it('takes the public origin in production', () => {
    expect(pickOrigin(list, 'production')).toBe('https://blv.bobbyugbebor.store')
  })

  it('takes the localhost origin in development and in test', () => {
    expect(pickOrigin(list, 'development')).toBe('http://localhost:3000')
    expect(pickOrigin(list, 'test')).toBe('http://localhost:3000')
  })

  it('ignores the order the list was written in', () => {
    const reversed = [...list].reverse()
    expect(pickOrigin(reversed, 'production')).toBe('https://blv.bobbyugbebor.store')
    expect(pickOrigin(reversed, 'development')).toBe('http://localhost:3000')
  })

  it('falls back to the first entry when no origin is of the wanted kind', () => {
    expect(pickOrigin(['https://only.example'], 'development')).toBe('https://only.example')
    expect(pickOrigin(['http://localhost:3000'], 'production')).toBe('http://localhost:3000')
  })

  it('treats 127.0.0.1 as local', () => {
    expect(pickOrigin(['https://a.example', 'http://127.0.0.1:3000'], 'development')).toBe(
      'http://127.0.0.1:3000',
    )
  })
})
