import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PortraitResolver } from '../src/main/profiles/portraits'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'obelisk-portraits-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const steamXml = (url: string): string =>
  `<?xml version="1.0"?><profile><avatarFull><![CDATA[${url}]]></avatarFull></profile>`

describe('PortraitResolver', () => {
  it('matches a folder file by alias, case-insensitively', async () => {
    writeFileSync(join(dir, 'BoReAs.png'), 'x')
    const r = new PortraitResolver({ dir })
    expect(await r.resolve('boreas')).toEqual({ kind: 'file', path: join(dir, 'BoReAs.png') })
  })

  it('ignores non-image files and misses cleanly', async () => {
    writeFileSync(join(dir, 'boreas.txt'), 'x')
    const r = new PortraitResolver({ dir })
    expect(await r.resolve('boreas')).toBeNull()
  })

  it('falls back to the Steam avatar when the folder has no match', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response(steamXml('https://avatars.steamstatic.com/abc_full.jpg'), { status: 200 }))
    const r = new PortraitResolver({ dir, fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(await r.resolve('boreas', '76561198000000001')).toEqual({
      kind: 'url',
      url: 'https://avatars.steamstatic.com/abc_full.jpg'
    })
    // Second lookup is served from the cache — no second request.
    await r.resolve('boreas', '76561198000000001')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('prefers the folder over the Steam avatar', async () => {
    writeFileSync(join(dir, 'boreas.jpg'), 'x')
    const fetchImpl = vi.fn()
    const r = new PortraitResolver({ dir, fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(await r.resolve('Boreas', '76561198000000001')).toEqual({ kind: 'file', path: join(dir, 'boreas.jpg') })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('survives Steam failures without throwing and caches the miss', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'))
    const r = new PortraitResolver({ dir, fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(await r.resolve('boreas', '76561198000000001')).toBeNull()
    expect(await r.resolve('boreas', '76561198000000001')).toBeNull()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})
