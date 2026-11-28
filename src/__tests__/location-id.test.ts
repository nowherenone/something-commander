/**
 * Shared id codec: every plugin has its own id grammar and several of them
 * contain `::` — path maths must go by plugin id, not by sniffing for `::`.
 */
import { describe, it, expect } from 'vitest'
import {
  archiveRootIdFor,
  canonicalDirLocation,
  hasArchiveExtension,
  isArchiveEntryId,
  joinDestId,
  joinLocation,
  splitArchiveId,
  splitLocation
} from '../shared/location-id'
import {
  archiveExitTarget,
  parseArchiveLocation,
  parseArchivePath
} from '../renderer/src/utils/archive-path'
import { parseLocation as mainParseLocation } from '../main/plugins/archive/utils'
import { splitDestPathForCopy } from '../renderer/src/services/file-operation-service'

describe('splitLocation (dest dir + file name per plugin)', () => {
  it.each([
    ['local-filesystem', '/home/u/docs/a.txt', '/home/u/docs', 'a.txt'],
    ['local-filesystem', '/a.txt', '/', 'a.txt'],
    ['local-filesystem', 'C:\\docs\\a.txt', 'C:\\docs', 'a.txt'],
    ['local-filesystem', 'C:\\a.txt', 'C:\\', 'a.txt'],
    ['sftp', 'user@host:22::/home/u/docs/a.txt', 'user@host:22::/home/u/docs', 'a.txt'],
    ['sftp', 'user@host:22::/a.txt', 'user@host:22::/', 'a.txt'],
    ['s3', 'conn::pre/fix/a.txt', 'conn::pre/fix/', 'a.txt'],
    ['s3', 'conn::a.txt', 'conn::', 'a.txt'],
    ['s3', 'conn::pre/fix/dir/', 'conn::pre/fix/', 'dir'],
    ['smb', 'user@host/share/dir/a.txt', 'user@host/share/dir', 'a.txt'],
    ['smb', 'user@host/share/a.txt', 'user@host/share', 'a.txt'],
    ['archive', '/t/a.zip::dir/a.txt', '/t/a.zip::dir', 'a.txt'],
    ['archive', '/t/a.zip::a.txt', '/t/a.zip::', 'a.txt'],
    ['archive', 'D:\\t\\a.zip::dir\\sub\\a.txt', 'D:\\t\\a.zip::dir/sub', 'a.txt'],
    ['archive', 'sftp:user@host:22::/r/a.zip::dir/a.txt', 'sftp:user@host:22::/r/a.zip::dir', 'a.txt'],
    ['archive', 's3:conn::pre/a.zip::a.txt', 's3:conn::pre/a.zip::', 'a.txt'],
    ['archive', 'archive:/t/a.zip::in/b.zip::x/a.txt', 'archive:/t/a.zip::in/b.zip::x', 'a.txt']
  ])('%s: %s', (pluginId, id, parent, name) => {
    expect(splitLocation(pluginId, id)).toEqual({ parent, name })
  })

  it('the service splits sftp / s3 destinations as paths of that plugin, not as archives', () => {
    expect(splitDestPathForCopy('user@host:22::/home/u/docs/a.txt', 'a.txt', 'sftp')).toEqual({
      destDir: 'user@host:22::/home/u/docs',
      destFileName: 'a.txt'
    })
    expect(splitDestPathForCopy('conn::pre/fix/a.txt', 'a.txt', 's3')).toEqual({
      destDir: 'conn::pre/fix/',
      destFileName: 'a.txt'
    })
    expect(splitDestPathForCopy('user@host/share/d/a.txt', 'a.txt', 'smb')).toEqual({
      destDir: 'user@host/share/d',
      destFileName: 'a.txt'
    })
  })
})

describe('joinLocation / canonicalDirLocation', () => {
  it.each([
    ['local-filesystem', '/home/u', 'a/b.txt', false, '/home/u/a/b.txt'],
    ['local-filesystem', '/', 'a.txt', false, '/a.txt'],
    ['local-filesystem', 'C:\\docs', 'a/b.txt', false, 'C:\\docs\\a\\b.txt'],
    ['local-filesystem', 'C:', 'a.txt', false, 'C:\\a.txt'],
    ['sftp', 'c@h:22::/home/u', 'a/b.txt', false, 'c@h:22::/home/u/a/b.txt'],
    ['sftp', 'c@h:22::/', 'a.txt', false, 'c@h:22::/a.txt'],
    ['sftp', 'c@h:22::', 'a.txt', false, 'c@h:22::/a.txt'],
    ['sftp', 'c@h:22::/home/u/', 'd', true, 'c@h:22::/home/u/d'],
    ['s3', 'conn::pre/fix/', 'a.txt', false, 'conn::pre/fix/a.txt'],
    ['s3', 'conn::pre/fix', 'a.txt', false, 'conn::pre/fix/a.txt'],
    ['s3', 'conn::', 'a.txt', false, 'conn::a.txt'],
    // a backslash is a legal character of an S3 key / POSIX name, not a separator
    ['s3', 'conn::pre', 'd\\e', true, 'conn::pre/d\\e/'],
    ['sftp', 'c@h:22::/home/u', 'a\\b.txt', false, 'c@h:22::/home/u/a\\b.txt'],
    ['local-filesystem', '/home/u', 'a\\b.txt', false, '/home/u/a\\b.txt'],
    ['smb', 'u@h/share', 'a/b.txt', false, 'u@h/share/a/b.txt'],
    ['smb', 'u@h/share/dir/', 'a.txt', false, 'u@h/share/dir/a.txt'],
    ['archive', '/t/a.zip::dir', 'b.txt', false, '/t/a.zip::dir/b.txt'],
    ['archive', 'sftp:c@h:22::/r/a.zip::', 'd', true, 'sftp:c@h:22::/r/a.zip::d/']
  ])('%s: %s + %s', (pluginId, dir, rel, isDir, expected) => {
    expect(joinLocation(pluginId, dir, rel, isDir)).toBe(expected)
  })

  it('rejects relative paths that would escape or restructure the destination', () => {
    expect(() => joinLocation('local-filesystem', '/dst', 'n/../../etc/x')).toThrow(/not allowed/)
    expect(() => joinLocation('sftp', 'c@h:22::/dst', '../x')).toThrow(/not allowed/)
    expect(() => joinLocation('s3', 'conn::dst/', 'a/./b')).toThrow(/not allowed/)
    expect(() => joinLocation('smb', 'u@h/share', 'a//b')).toThrow(/not allowed/)
    expect(() => joinLocation('third-party', '/dst', 'a/../b')).toThrow(/not allowed/)
    expect(() => joinDestId('/dst', 'n/../../etc/x')).toThrow(/not allowed/)
    expect(() => joinDestId('conn::dst/', '..')).toThrow(/not allowed/)
    // an empty relative path is still "the directory itself"
    expect(joinLocation('local-filesystem', '/dst', '')).toBe('/dst')
  })

  it('fails a backslash name on destinations that cannot represent it', () => {
    expect(() => joinLocation('local-filesystem', 'C:\\docs', 'a\\b.txt')).toThrow(/backslash/)
    expect(() => joinLocation('smb', 'u@h/share', 'a\\b.txt')).toThrow(/backslash/)
    expect(() => joinLocation('archive', '/t/a.zip::', 'a\\b.txt')).toThrow(/backslash/)
    expect(() => joinDestId('C:\\out', 'a\\b.txt')).toThrow(/backslash/)
    // POSIX-style destinations keep it as one name, and split it back as one
    expect(joinDestId('/dst', 'a\\b.txt')).toBe('/dst/a\\b.txt')
    expect(splitLocation('local-filesystem', '/dst/a\\b.txt')).toEqual({ parent: '/dst', name: 'a\\b.txt' })
    expect(splitLocation('sftp', 'c@h:22::/dst/a\\b.txt')).toEqual({
      parent: 'c@h:22::/dst',
      name: 'a\\b.txt'
    })
    expect(splitLocation('s3', 'conn::dst/a\\b.txt')).toEqual({ parent: 'conn::dst/', name: 'a\\b.txt' })
  })

  it('isArchiveEntryId uses the archive boundary, not a bare "::"', () => {
    expect(isArchiveEntryId('/t/a.zip::dir/x.txt')).toBe(true)
    expect(isArchiveEntryId('sftp:c@h:22::/r/a.zip::x.txt')).toBe(true)
    expect(isArchiveEntryId('/t/odd::name.txt')).toBe(false)
    expect(isArchiveEntryId('c@h:22::/home/u/a.txt')).toBe(false)
    expect(isArchiveEntryId('/t/a.zip')).toBe(false)
  })

  it('canonical directory ids', () => {
    expect(canonicalDirLocation('sftp', 'c@h:22::')).toBe('c@h:22::/')
    expect(canonicalDirLocation('sftp', 'c@h:22::/a/b/')).toBe('c@h:22::/a/b')
    expect(canonicalDirLocation('s3', 'conn::a/b')).toBe('conn::a/b/')
    expect(canonicalDirLocation('s3', 'conn::')).toBe('conn::')
    expect(canonicalDirLocation('archive', '/t/a.zip::dir')).toBe('/t/a.zip::dir/')
    expect(canonicalDirLocation('local-filesystem', '/home/u')).toBe('/home/u')
    expect(canonicalDirLocation('local-filesystem', 'D:')).toBe('D:\\')
    expect(canonicalDirLocation('some-third-party', 'x::y')).toBe('x::y')
  })

  it('split is the inverse of join', () => {
    const cases: Array<[string, string]> = [
      ['local-filesystem', '/home/u'],
      ['local-filesystem', 'C:\\docs'],
      ['sftp', 'c@h:22::/home/u'],
      ['sftp', 'c@h:22::/'],
      ['s3', 'conn::pre/'],
      ['s3', 'conn::'],
      ['smb', 'u@h/share/d'],
      ['archive', '/t/a.zip::'],
      ['archive', 'archive:s3:conn::k/a.zip::b.zip::']
    ]
    for (const [pluginId, dir] of cases) {
      const id = joinLocation(pluginId, dir, 'ünï #1 50%.txt')
      const { parent, name } = splitLocation(pluginId, id)
      expect(name).toBe('ünï #1 50%.txt')
      expect(joinLocation(pluginId, parent, name), `${pluginId} ${dir}`).toBe(id)
    }
  })
})

describe('joinDestId (source plugins building destination ids blind)', () => {
  it('never mangles ids of another plugin', () => {
    expect(joinDestId('/home/u', 'a.txt')).toBe('/home/u/a.txt')
    expect(joinDestId('C:\\out', 'd/a.txt')).toBe('C:\\out\\d\\a.txt')
    expect(joinDestId('//wsl.localhost/Ubuntu/home', 'a.txt')).toBe('//wsl.localhost/Ubuntu/home/a.txt')
    expect(joinDestId('c@h:22::/home/u', 'a.txt')).toBe('c@h:22::/home/u/a.txt')
    expect(joinDestId('c@h:22::/', 'a.txt')).toBe('c@h:22::/a.txt')
    expect(joinDestId('conn::pre/', 'a.txt')).toBe('conn::pre/a.txt')
    expect(joinDestId('conn::', 'a.txt')).toBe('conn::a.txt')
    expect(joinDestId('u@h/share/dir', 'a.txt')).toBe('u@h/share/dir/a.txt')
    expect(joinDestId('/t/a.zip::', 'd/a.txt')).toBe('/t/a.zip::d/a.txt')
  })
})

describe('archive ids: remote and nested', () => {
  it.each([
    ['/t/a.zip::', '/t/a.zip', ''],
    ['/t/a.zip::dir/f.txt', '/t/a.zip', 'dir/f.txt'],
    ['/t/a.zip::dir.zip/f.txt', '/t/a.zip', 'dir.zip/f.txt'],
    ['/t/a.tar.gz::f.txt', '/t/a.tar.gz', 'f.txt'],
    ['sftp:u@h:22::/r/a.zip::src/', 'sftp:u@h:22::/r/a.zip', 'src/'],
    ['sftp:u@h:22::/r/a.zip::', 'sftp:u@h:22::/r/a.zip', ''],
    ['s3:store.zip::k/a.zip::f', 's3:store.zip::k/a.zip', 'f'],
    ['smb:u@h/share/a.7z::f', 'smb:u@h/share/a.7z', 'f'],
    ['archive:/t/a.zip::in/b.zip::', 'archive:/t/a.zip::in/b.zip', ''],
    ['archive:/t/a.zip::in/b.zip::x/y.txt', 'archive:/t/a.zip::in/b.zip', 'x/y.txt'],
    ['archive:sftp:u@h:22::/r/a.zip::b.zip::y.txt', 'archive:sftp:u@h:22::/r/a.zip::b.zip', 'y.txt'],
    ['archive:archive:/t/a.zip::b.zip::c.zip::y.txt', 'archive:archive:/t/a.zip::b.zip::c.zip', 'y.txt']
  ])('%s', (id, archive, internal) => {
    expect(splitArchiveId(id)).toEqual([archive, internal])
    // main-process and renderer parsers are the same function underneath
    expect(mainParseLocation(id)).toEqual([archive, internal])
    expect(parseArchiveLocation(id)).toEqual({ archive, internal })
    expect(parseArchivePath(id)).toEqual({ archive, internal })
  })

  it('an archive member that is itself an archive is still a member of the outer one', () => {
    // No `archive:` prefix → one level only: b.zip is a file inside a.zip.
    expect(splitArchiveId('/t/a.zip::in/b.zip')).toEqual(['/t/a.zip', 'in/b.zip'])
  })

  it('archive root ids carry the owning plugin', () => {
    expect(archiveRootIdFor('local-filesystem', '/t/a.zip')).toBe('/t/a.zip::')
    expect(archiveRootIdFor('sftp', 'u@h:22::/r/a.zip')).toBe('sftp:u@h:22::/r/a.zip::')
    expect(archiveRootIdFor('archive', '/t/a.zip::in/b.zip')).toBe('archive:/t/a.zip::in/b.zip::')
  })

  it('recognises archive file names', () => {
    for (const n of ['a.zip', 'A.ZIP', 'x.tar.gz', 'x.tgz', 'x.7z', 'lib.jar', '/d.zip/x.tar']) {
      expect(hasArchiveExtension(n), n).toBe(true)
    }
    for (const n of ['a.txt', 'zip', '.zip', 'a.zip/readme', 'u@h:22']) {
      expect(hasArchiveExtension(n), n).toBe(false)
    }
  })
})

describe('archiveExitTarget (go up out of an archive)', () => {
  it.each([
    ['/home/u/a.zip::', 'local-filesystem', '/home/u'],
    ['/a.zip::', 'local-filesystem', '/'],
    ['C:\\docs\\a.zip::', 'local-filesystem', 'C:\\docs'],
    ['C:\\a.zip::', 'local-filesystem', 'C:\\'],
    // sftp / s3 ids contain `::` themselves — split('::')[0] used to return "sftp:user@host:22"
    ['sftp:user@host:22::/home/u/a.zip::', 'sftp', 'user@host:22::/home/u'],
    ['sftp:user@host:22::/a.zip::', 'sftp', 'user@host:22::/'],
    ['s3:conn::pre/fix/a.zip::', 's3', 'conn::pre/fix/'],
    ['s3:conn::a.zip::', 's3', 'conn::'],
    ['smb:user@host/share/dir/a.zip::', 'smb', 'user@host/share/dir'],
    ['archive:/t/outer.zip::in/b.zip::', 'archive', '/t/outer.zip::in/'],
    ['archive:/t/outer.zip::b.zip::', 'archive', '/t/outer.zip::'],
    ['archive:sftp:u@h:22::/r/o.zip::b.zip::', 'archive', 'sftp:u@h:22::/r/o.zip::']
  ])('%s → %s %s', (locationId, pluginId, parent) => {
    expect(archiveExitTarget(locationId)).toEqual({ pluginId, locationId: parent })
  })
})
