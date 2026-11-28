/**
 * S3 plugin against an in-memory fake of the S3 client (`send(command)`):
 * truthful capabilities, whole-prefix "folder" delete with pagination, HEAD
 * for sizes, single-object enumerate, and keys built with their `/`.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { Readable } from 'stream'
import { S3Plugin } from '../main/plugins/s3'
import { SftpPlugin } from '../main/plugins/sftp'
import { SmbPlugin } from '../main/plugins/smb'
import type { Entry, PluginOperation, OperationRequest } from '../shared/types'

/** Minimal S3: objects in a Map, list pages of `pageSize`, records every command. */
class FakeS3Client {
  objects = new Map<string, Buffer>()
  calls: Array<{ name: string; input: Record<string, unknown> }> = []
  pageSize = 1000

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async send(command: any): Promise<any> {
    const name: string = command.constructor.name
    const input = command.input as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
    this.calls.push({ name, input })
    switch (name) {
      case 'ListObjectsV2Command': {
        const prefix: string = input.Prefix ?? ''
        const keys = [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort()
        if (input.Delimiter) {
          const contents: Array<{ Key: string; Size: number }> = []
          const prefixes = new Set<string>()
          for (const k of keys) {
            const rest = k.slice(prefix.length)
            const slash = rest.indexOf('/')
            if (slash >= 0) prefixes.add(prefix + rest.slice(0, slash + 1))
            else contents.push({ Key: k, Size: this.objects.get(k)!.length })
          }
          return { Contents: contents, CommonPrefixes: [...prefixes].map((Prefix) => ({ Prefix })) }
        }
        const limit = Math.min(input.MaxKeys ?? this.pageSize, this.pageSize)
        const start = input.ContinuationToken ? Number(input.ContinuationToken) : 0
        const page = keys.slice(start, start + limit)
        const more = start + limit < keys.length
        return {
          Contents: page.map((Key) => ({ Key, Size: this.objects.get(Key)!.length })),
          IsTruncated: more,
          NextContinuationToken: more ? String(start + limit) : undefined
        }
      }
      case 'HeadObjectCommand': {
        const obj = this.objects.get(input.Key)
        if (!obj) throw Object.assign(new Error('NotFound'), { name: 'NotFound' })
        return { ContentLength: obj.length, LastModified: new Date(1_700_000_000_000) }
      }
      case 'GetObjectCommand': {
        const obj = this.objects.get(input.Key)
        if (!obj) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' })
        return { Body: Readable.from([obj]), ContentLength: obj.length }
      }
      case 'PutObjectCommand':
        this.objects.set(input.Key, Buffer.from(input.Body ?? ''))
        return {}
      case 'DeleteObjectCommand':
        this.objects.delete(input.Key)
        return {}
      case 'DeleteObjectsCommand':
        for (const o of input.Delete.Objects as Array<{ Key: string }>) this.objects.delete(o.Key)
        return {}
      default:
        throw new Error(`FakeS3Client: unexpected ${name}`)
    }
  }

  count(name: string): number {
    return this.calls.filter((c) => c.name === name).length
  }
}

const CONN = 's3-bucket'

function entry(id: string, isContainer: boolean): Entry {
  return {
    id,
    name: id.replace(/\/$/, '').split(/::|\//).pop() || '',
    isContainer,
    size: 0,
    modifiedAt: 0,
    mimeType: '',
    iconHint: isContainer ? 'folder' : 'file',
    meta: {},
    attributes: { readonly: false, hidden: false, symlink: false }
  }
}

describe('S3Plugin', () => {
  let plugin: S3Plugin
  let client: FakeS3Client

  beforeEach(() => {
    plugin = new S3Plugin()
    client = new FakeS3Client()
    ;(plugin as unknown as { connections: Map<string, unknown> }).connections.set(CONN, {
      id: CONN,
      client,
      bucket: 'bucket',
      region: 'us-east-1',
      label: 'bucket'
    })
    for (const key of ['pre/dir/', 'pre/dir/a.txt', 'pre/dir/sub/b.txt', 'pre/dir-sibling.txt', 'pre/keep.txt']) {
      client.objects.set(key, Buffer.from(key))
    }
  })

  it('deleting a folder removes every key under the prefix, not just the marker', async () => {
    const res = await plugin.executeOperation({ op: 'delete', entries: [entry(`${CONN}::pre/dir/`, true)] })
    expect(res).toEqual({ success: true })
    expect([...client.objects.keys()].sort()).toEqual(['pre/dir-sibling.txt', 'pre/keep.txt'])
  })

  it('folder delete follows list pagination and batches at most 1000 keys per request', async () => {
    client.objects.clear()
    for (let i = 0; i < 2501; i++) client.objects.set(`big/f${String(i).padStart(5, '0')}`, Buffer.from('x'))
    client.objects.set('bigger/untouched', Buffer.from('y'))
    const res = await plugin.executeOperation({ op: 'delete', entries: [entry(`${CONN}::big/`, true)] })
    expect(res.success).toBe(true)
    expect([...client.objects.keys()]).toEqual(['bigger/untouched'])
    expect(client.count('ListObjectsV2Command')).toBe(3)
    const batches = client.calls
      .filter((c) => c.name === 'DeleteObjectsCommand')
      .map((c) => (c.input.Delete as { Objects: unknown[] }).Objects.length)
    expect(batches).toEqual([1000, 1000, 501])
  })

  it('a folder entry whose id lost its trailing slash is still deleted as a prefix', async () => {
    await plugin.executeOperation({ op: 'delete', entries: [entry(`${CONN}::pre/dir`, true)] })
    expect([...client.objects.keys()].sort()).toEqual(['pre/dir-sibling.txt', 'pre/keep.txt'])
  })

  it('onlyIfEmpty never deletes a prefix that still has content', async () => {
    const req: OperationRequest = {
      op: 'delete',
      onlyIfEmpty: true,
      entries: [entry(`${CONN}::pre/dir/`, true)]
    }
    await plugin.executeOperation(req)
    expect(client.objects.has('pre/dir/a.txt')).toBe(true)
    client.objects.delete('pre/dir/a.txt')
    client.objects.delete('pre/dir/sub/b.txt')
    await plugin.executeOperation(req)
    expect(client.objects.has('pre/dir/')).toBe(false)
  })

  it('refuses to delete the bucket root', async () => {
    const res = await plugin.executeOperation({ op: 'delete', entries: [entry(`${CONN}::`, true)] })
    expect(res.success).toBe(false)
    expect(client.objects.size).toBe(5)
  })

  it('deleting a file deletes exactly that key', async () => {
    await plugin.executeOperation({ op: 'delete', entries: [entry(`${CONN}::pre/keep.txt`, false)] })
    expect(client.objects.has('pre/keep.txt')).toBe(false)
    expect(client.objects.size).toBe(4)
  })

  it('getSize / statEntry use HEAD and never open the object body', async () => {
    expect(await plugin.getSize(`${CONN}::pre/keep.txt`)).toBe('pre/keep.txt'.length)
    expect(await plugin.statEntry(`${CONN}::pre/keep.txt`)).toEqual({
      size: 'pre/keep.txt'.length,
      modifiedAt: 1_700_000_000_000,
      isDirectory: false
    })
    expect(await plugin.exists(`${CONN}::pre/keep.txt`)).toBe(true)
    expect(await plugin.exists(`${CONN}::pre/nope.txt`)).toBe(false)
    expect(client.count('HeadObjectCommand')).toBe(4)
    expect(client.count('GetObjectCommand')).toBe(0)
  })

  it('stat of a prefix reports a directory when something lives under it', async () => {
    expect(await plugin.statEntry(`${CONN}::pre/dir/`)).toEqual({ size: 0, modifiedAt: 0, isDirectory: true })
    expect(await plugin.statEntry(`${CONN}::pre/ghost/`)).toBeNull()
  })

  it('writeFromStream keeps the "/" between prefix and file name', async () => {
    // lib-storage's Upload is not faked; the key maths is what matters here.
    const keyFor = (loc: string, name: string): string => {
      const p = plugin as unknown as {
        parseLocation(id: string): [string, string]
        dirPrefix(raw: string): string
      }
      return `${p.dirPrefix(p.parseLocation(loc)[1])}${name}`
    }
    expect(keyFor(`${CONN}::pre/fix/`, 'a.txt')).toBe('pre/fix/a.txt')
    expect(keyFor(`${CONN}::pre/fix`, 'a.txt')).toBe('pre/fix/a.txt')
    expect(keyFor(`${CONN}::`, 'a.txt')).toBe('a.txt')
  })

  it('createDirectory writes the marker under the parent prefix, with or without its slash', async () => {
    await plugin.executeOperation({ op: 'createDirectory', parentLocationId: `${CONN}::pre`, name: 'new' })
    await plugin.executeOperation({ op: 'createDirectory', parentLocationId: `${CONN}::pre/`, name: 'new2' })
    await plugin.executeOperation({ op: 'createDirectory', parentLocationId: `${CONN}::`, name: 'top' })
    expect(client.objects.has('pre/new/')).toBe(true)
    expect(client.objects.has('pre/new2/')).toBe(true)
    expect(client.objects.has('top/')).toBe(true)
  })

  it('enumerates a single object as exactly that object', async () => {
    client.objects.set('pre/keep.txt.bak', Buffer.from('other'))
    const items = await plugin.enumerateFiles([`${CONN}::pre/keep.txt`], '/dest')
    expect(items).toEqual([
      {
        sourcePath: `${CONN}::pre/keep.txt`,
        destPath: '/dest/keep.txt',
        size: 'pre/keep.txt'.length,
        isDirectory: false,
        relativePath: 'keep.txt'
      }
    ])
  })

  it('enumerates a folder with relative paths that start with the folder name', async () => {
    const items = await plugin.enumerateFiles([`${CONN}::pre/dir/`], 'other::dst/')
    expect(items.map((i) => [i.isDirectory ? 'd' : 'f', i.relativePath, i.sourcePath, i.destPath])).toEqual([
      ['d', 'dir', `${CONN}::pre/dir/`, 'other::dst/dir'],
      ['f', 'dir/a.txt', `${CONN}::pre/dir/a.txt`, 'other::dst/dir/a.txt'],
      ['d', 'dir/sub', `${CONN}::pre/dir/sub/`, 'other::dst/dir/sub'],
      ['f', 'dir/sub/b.txt', `${CONN}::pre/dir/sub/b.txt`, 'other::dst/dir/sub/b.txt']
    ])
  })

  it('enumerate fails loudly for a missing object or a lost connection', async () => {
    await expect(plugin.enumerateFiles([`${CONN}::pre/nope.txt`], '/dest')).rejects.toThrow()
    await expect(plugin.enumerateFiles(['gone::pre/keep.txt'], '/dest')).rejects.toThrow(/not connected/i)
  })
})

describe('getSupportedOperations is truthful', () => {
  const ALL: PluginOperation[] = ['copy', 'move', 'delete', 'rename', 'createDirectory']
  const dummy = entry('x::/y', false)
  const request = (op: PluginOperation): OperationRequest => {
    switch (op) {
      case 'copy':
      case 'move':
        return { op, sourceEntries: [dummy], destinationLocationId: 'x::/z', destinationPluginId: 'other' }
      case 'delete':
        return { op, entries: [dummy] }
      case 'rename':
        return { op, entry: dummy, newName: 'n' }
      case 'createDirectory':
        return { op, parentLocationId: 'x::/', name: 'n' }
    }
  }

  it.each([
    ['sftp', () => new SftpPlugin(), ['delete', 'rename', 'createDirectory']],
    ['s3', () => new S3Plugin(), ['delete', 'createDirectory']],
    ['smb', () => new SmbPlugin(), ['delete', 'rename', 'createDirectory']]
  ] as const)('%s advertises exactly what executeOperation implements', async (_name, make, expected) => {
    const plugin = make()
    expect([...plugin.getSupportedOperations()].sort()).toEqual([...expected].sort())
    // Anything not advertised is rejected as unsupported — not attempted.
    for (const op of ALL.filter((o) => !plugin.getSupportedOperations().includes(o))) {
      const res = await plugin.executeOperation(request(op))
      expect(res.success, op).toBe(false)
      expect(res.errors?.[0]?.message, op).toMatch(/unsupported/i)
    }
  })
})
