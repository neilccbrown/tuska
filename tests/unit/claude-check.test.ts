import { describe, expect, it } from 'vitest'
import { parseAuthStatus } from '../../electron/agent'

describe('parseAuthStatus', () => {
  it('flags only an explicit loggedIn:false', () => {
    expect(parseAuthStatus('{"loggedIn": false}')).toEqual({ ok: false, problem: 'signed-out' })
    expect(parseAuthStatus('{"loggedIn": true}')).toEqual({ ok: true })
    expect(parseAuthStatus('not json')).toEqual({ ok: true })
    expect(parseAuthStatus('')).toEqual({ ok: true })
  })
})
