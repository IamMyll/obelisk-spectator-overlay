import { describe, expect, it } from 'vitest'
import { corsOrigin } from '../src/main/server/httpServer'

describe('corsOrigin', () => {
  it('echoes loopback origins on any port', () => {
    // The Vite dev server: the page origin an OBS source lands on when
    // /overlay redirects in development.
    expect(corsOrigin('http://localhost:5173')).toBe('http://localhost:5173')
    expect(corsOrigin('http://127.0.0.1:37401')).toBe('http://127.0.0.1:37401')
    expect(corsOrigin('http://LOCALHOST:8080')).toBe('http://LOCALHOST:8080')
    expect(corsOrigin('https://localhost')).toBe('https://localhost')
  })

  it('refuses everything else', () => {
    expect(corsOrigin('http://example.com')).toBeNull()
    expect(corsOrigin('http://localhost.evil.com')).toBeNull()
    expect(corsOrigin('http://192.168.1.10:5173')).toBeNull()
    expect(corsOrigin('file://')).toBeNull()
    expect(corsOrigin('null')).toBeNull()
    expect(corsOrigin('not a url')).toBeNull()
    expect(corsOrigin(undefined)).toBeNull()
  })
})
