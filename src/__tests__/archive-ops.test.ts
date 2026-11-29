/** Pack (Alt+F5) / Unpack (Alt+F9) id construction. */
import { describe, it, expect } from 'vitest'
import { resolvePackTarget, toArchiveRootEntries } from '../renderer/src/utils/archive-ops'

describe('toArchiveRootEntries (unpack)', () => {
  const file = (id: string) => ({ id, name: 'a.zip', isContainer: false })

  it('local archives are addressed by their path', () => {
    expect(toArchiveRootEntries([file('/home/u/a.zip')], 'local-filesystem')[0].id).toBe('/home/u/a.zip::')
    expect(toArchiveRootEntries([file('D:\\x\\a.zip')], 'local-filesystem')[0].id).toBe('D:\\x\\a.zip::')
  })

  it('archives on a remote panel carry that plugin as prefix', () => {
    expect(toArchiveRootEntries([file('user@host:22::/home/u/a.zip')], 'sftp')[0].id).toBe(
      'sftp:user@host:22::/home/u/a.zip::'
    )
    expect(toArchiveRootEntries([file('conn::pre/a.zip')], 's3')[0].id).toBe('s3:conn::pre/a.zip::')
    expect(toArchiveRootEntries([file('user@host/share/a.zip')], 'smb')[0].id).toBe(
      'smb:user@host/share/a.zip::'
    )
  })

  it('an archive inside an archive becomes a nested ref', () => {
    expect(toArchiveRootEntries([file('/t/outer.zip::in/a.zip')], 'archive')[0].id).toBe(
      'archive:/t/outer.zip::in/a.zip::'
    )
  })

  it('keeps every other entry field and does not mutate the input', () => {
    const input = [{ id: '/a.zip', name: 'a.zip', isContainer: false, size: 7 }]
    const out = toArchiveRootEntries(input, 'local-filesystem')
    expect(out[0]).toEqual({ id: '/a.zip::', name: 'a.zip', isContainer: false, size: 7 })
    expect(input[0].id).toBe('/a.zip')
  })
})

describe('resolvePackTarget (pack)', () => {
  it('packs into a local archive file', () => {
    expect(resolvePackTarget('/home/u/out.zip', 'local-filesystem')).toEqual({
      ok: true,
      destinationLocationId: '/home/u/out.zip::'
    })
    expect(resolvePackTarget('  D:\\dest\\archive.zip ', 'local-filesystem')).toEqual({
      ok: true,
      destinationLocationId: 'D:\\dest\\archive.zip::'
    })
  })

  it.each([
    ['sftp', 'user@host:22::/home/u/out.zip', /SFTP/],
    ['s3', 'conn::pre/out.zip', /S3/],
    ['smb', 'user@host/share/out.zip', /SMB/],
    ['archive', '/t/a.zip::dir/out.zip', /another archive/],
    ['my-plugin', 'whatever/out.zip', /"my-plugin"/]
  ])('refuses to build an archive on %s, with a message saying what to do', (pluginId, input, where) => {
    const res = resolvePackTarget(input, pluginId)
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.error).toMatch(where)
      expect(res.error).toMatch(/local folder/)
    }
  })

  it('refuses an empty path', () => {
    expect(resolvePackTarget('   ', 'local-filesystem')).toEqual({ ok: false, error: 'Archive path is empty' })
  })
})
