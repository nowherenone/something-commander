import {
  S3Client,
  ListObjectsV2Command,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  PutObjectCommand
} from '@aws-sdk/client-s3'
import { Upload } from '@aws-sdk/lib-storage'
import { Readable, PassThrough } from 'stream'
import type {
  BrowsePlugin,
  PluginManifest,
  ReadDirectoryResult,
  Entry,
  PluginOperation,
  OperationRequest,
  OperationResult
} from '@shared/types'
import { makeDirectoryEntry, makeFileEntry } from '../base-plugin'
import { joinDestIdOrEmpty } from '@shared/location-id'

interface S3Connection {
  id: string
  client: S3Client
  bucket: string
  region: string
  label: string
}

export class S3Plugin implements BrowsePlugin {
  readonly manifest: PluginManifest = {
    id: 's3',
    displayName: 'AWS S3',
    version: '1.0.0',
    iconHint: 'network',
    schemes: ['s3']
  }

  private connections: Map<string, S3Connection> = new Map()

  async initialize(): Promise<boolean> {
    return true
  }

  async dispose(): Promise<void> {
    this.connections.clear()
  }

  /**
   * locationId format: "connId::/prefix/"
   * e.g. "my-bucket::" for root, "my-bucket::images/" for a prefix
   */
  async readDirectory(locationId: string | null): Promise<ReadDirectoryResult> {
    if (!locationId) {
      // Show list of connected buckets
      const entries: Entry[] = Array.from(this.connections.values()).map((conn) =>
        makeDirectoryEntry(`${conn.id}::`, `${conn.label} (${conn.bucket})`, {
          iconHint: 'drive',
          meta: { bucket: conn.bucket }
        })
      )
      return { entries, location: 'S3 Buckets', parentId: null }
    }

    const [connId, prefix] = this.parseLocation(locationId)
    const conn = this.connections.get(connId)
    if (!conn) throw new Error(`Not connected: ${connId}`)

    const response = await conn.client.send(
      new ListObjectsV2Command({
        Bucket: conn.bucket,
        Prefix: prefix || undefined,
        Delimiter: '/'
      })
    )

    const entries: Entry[] = []

    // Common prefixes = "directories"
    if (response.CommonPrefixes) {
      for (const cp of response.CommonPrefixes) {
        if (!cp.Prefix) continue
        const name = cp.Prefix.slice((prefix || '').length).replace(/\/$/, '')
        if (!name) continue
        entries.push(makeDirectoryEntry(`${connId}::${cp.Prefix}`, name))
      }
    }

    // Objects = "files"
    if (response.Contents) {
      for (const obj of response.Contents) {
        if (!obj.Key) continue
        const name = obj.Key.slice((prefix || '').length)
        if (!name || name.endsWith('/')) continue // skip the prefix itself and "directory markers"
        entries.push(makeFileEntry(
          `${connId}::${obj.Key}`,
          name,
          obj.Size || 0,
          obj.LastModified?.getTime() || 0,
          { iconHint: 'file', meta: { key: obj.Key } }
        ))
      }
    }

    const displayPrefix = prefix || '/'
    const parentPrefix = prefix
      ? prefix.replace(/[^/]+\/$/, '')
      : null
    const parentId = parentPrefix !== null ? `${connId}::${parentPrefix}` : null

    return {
      entries,
      location: `s3://${conn.bucket}/${displayPrefix}`,
      parentId
    }
  }

  async resolveLocation(input: string): Promise<string | null> {
    const match = input.match(/^s3:\/\/([^/]+)(\/.*)?$/)
    if (!match) return null
    const bucket = match[1]
    const prefix = (match[2] || '/').slice(1)
    // Find connection by bucket name
    for (const conn of this.connections.values()) {
      if (conn.bucket === bucket) {
        return `${conn.id}::${prefix}`
      }
    }
    return null
  }

  getSupportedOperations(): PluginOperation[] {
    // Only what executeOperation really implements (S3 has no rename; copy
    // and move in and out go through createReadStream / writeFromStream).
    return ['delete', 'createDirectory']
  }

  async enumerateFiles(
    entryIds: string[],
    destDir: string
  ): Promise<Array<{ sourcePath: string; destPath: string; size: number; isDirectory: boolean; relativePath: string }>> {
    const result: Array<{ sourcePath: string; destPath: string; size: number; isDirectory: boolean; relativePath: string }> = []

    for (const entryId of entryIds) {
      const [connId, key] = this.parseLocation(entryId)
      const conn = this.connections.get(connId)
      if (!conn) throw new Error(`Not connected: ${connId}`)

      const isPrefix = key === '' || key.endsWith('/')
      const name = key.replace(/\/+$/, '').split('/').pop() || ''

      if (!isPrefix) {
        // A single object. (Listing by prefix here would also match
        // "report.txt.bak" for "report.txt".)
        const head = await conn.client.send(new HeadObjectCommand({ Bucket: conn.bucket, Key: key }))
        result.push({
          sourcePath: entryId,
          destPath: joinDestIdOrEmpty(destDir, name),
          size: head.ContentLength || 0,
          isDirectory: false,
          relativePath: name
        })
        continue
      }

      // A "folder": every key under the prefix. relativePath starts with the
      // folder's own name, like every other plugin's enumerate.
      const seenDirs = new Set<string>()
      const pushDir = (rel: string): void => {
        if (!rel || seenDirs.has(rel)) return
        seenDirs.add(rel)
        const sub = name ? rel.slice(name.length + 1) : rel
        result.push({
          sourcePath: `${connId}::${key}${sub ? sub + '/' : ''}`,
          destPath: joinDestIdOrEmpty(destDir, rel),
          size: 0,
          isDirectory: true,
          relativePath: rel
        })
      }
      pushDir(name)

      for (const obj of await this.listAllKeys(conn, key)) {
        const sub = obj.Key.slice(key.length)
        if (!sub) continue // the folder's own marker object
        const parts = sub.split('/').filter(Boolean)
        const isMarker = sub.endsWith('/')
        const dirParts = isMarker ? parts : parts.slice(0, -1)
        let cur = name
        for (const part of dirParts) {
          cur = cur ? `${cur}/${part}` : part
          pushDir(cur)
        }
        if (isMarker) continue
        const rel = name ? `${name}/${sub}` : sub
        result.push({
          sourcePath: `${connId}::${obj.Key}`,
          destPath: joinDestIdOrEmpty(destDir, rel),
          size: obj.Size || 0,
          isDirectory: false,
          relativePath: rel
        })
      }
    }
    return result
  }

  /** Every key under `prefix` (no delimiter), following pagination. */
  private async listAllKeys(
    conn: S3Connection,
    prefix: string
  ): Promise<Array<{ Key: string; Size?: number }>> {
    const all: Array<{ Key: string; Size?: number }> = []
    let ContinuationToken: string | undefined
    do {
      const resp = await conn.client.send(
        new ListObjectsV2Command({
          Bucket: conn.bucket,
          Prefix: prefix || undefined,
          ContinuationToken
        })
      )
      for (const obj of resp.Contents ?? []) {
        if (obj.Key) all.push({ Key: obj.Key, Size: obj.Size })
      }
      ContinuationToken = resp.IsTruncated ? resp.NextContinuationToken : undefined
    } while (ContinuationToken)
    return all
  }

  /** Prefix form of a directory location: '' for the root, else ends with '/'. */
  private dirPrefix(raw: string): string {
    const trimmed = raw.replace(/^\/+/, '')
    return trimmed && !trimmed.endsWith('/') ? trimmed + '/' : trimmed
  }

  async executeOperation(op: OperationRequest): Promise<OperationResult> {
    try {
      switch (op.op) {
        case 'delete': {
          for (const entry of op.entries) {
            const [connId, key] = this.parseLocation(entry.id)
            const conn = this.connections.get(connId)
            if (!conn) throw new Error('Not connected')
            if (!entry.isContainer && !key.endsWith('/')) {
              await conn.client.send(new DeleteObjectCommand({ Bucket: conn.bucket, Key: key }))
              continue
            }
            // A "folder" is every key sharing the prefix — deleting only the
            // marker object left all of its content behind.
            const prefix = this.dirPrefix(key)
            if (!prefix) throw new Error('Cannot delete the bucket root')
            const keys = (await this.listAllKeys(conn, prefix)).map((o) => o.Key)
            if (op.onlyIfEmpty) {
              // Post-move cleanup: never recursive. Remove just the marker,
              // and only when nothing else lives under the prefix.
              if (keys.some((k) => k !== prefix)) continue
              await conn.client.send(new DeleteObjectCommand({ Bucket: conn.bucket, Key: prefix }))
              continue
            }
            for (let i = 0; i < keys.length; i += 1000) {
              const resp = await conn.client.send(
                new DeleteObjectsCommand({
                  Bucket: conn.bucket,
                  Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true }
                })
              )
              const failed = resp.Errors?.[0]
              if (failed) throw new Error(`Failed to delete ${failed.Key}: ${failed.Message || failed.Code}`)
            }
          }
          return { success: true }
        }
        case 'createDirectory': {
          const [connId, parentPrefix] = this.parseLocation(op.parentLocationId)
          const conn = this.connections.get(connId)
          if (!conn) throw new Error('Not connected')
          // S3 "directories" are just prefixes; create a zero-byte marker
          const key = `${this.dirPrefix(parentPrefix)}${op.name}/`
          await conn.client.send(new PutObjectCommand({ Bucket: conn.bucket, Key: key, Body: '' }))
          return { success: true }
        }
        default:
          return { success: false, errors: [{ entryId: '', message: `Unsupported: ${op.op}` }] }
      }
    } catch (err) {
      return { success: false, errors: [{ entryId: '', message: String(err) }] }
    }
  }

  async readAt(entryId: string, offset: number, length: number): Promise<Buffer> {
    const [connId, key] = this.parseLocation(entryId)
    const conn = this.connections.get(connId)
    if (!conn || !key) throw new Error('Not connected')

    const response = await conn.client.send(
      new GetObjectCommand({
        Bucket: conn.bucket,
        Key: key,
        Range: `bytes=${offset}-${offset + length - 1}`
      })
    )
    if (!response.Body) throw new Error('Empty response')
    const chunks: Buffer[] = []
    for await (const chunk of response.Body as AsyncIterable<Uint8Array>) {
      chunks.push(Buffer.from(chunk))
    }
    return Buffer.concat(chunks)
  }

  async getSize(entryId: string): Promise<number> {
    const [connId, key] = this.parseLocation(entryId)
    const conn = this.connections.get(connId)
    if (!conn || !key) throw new Error('Not connected')
    // HEAD, not GET: a GET opens the object body just to read its length.
    const response = await conn.client.send(
      new HeadObjectCommand({ Bucket: conn.bucket, Key: key })
    )
    return response.ContentLength || 0
  }

  async createReadStream(entryId: string): Promise<NodeJS.ReadableStream | null> {
    const [connId, key] = this.parseLocation(entryId)
    const conn = this.connections.get(connId)
    if (!conn || !key) return null

    try {
      const response = await conn.client.send(
        new GetObjectCommand({ Bucket: conn.bucket, Key: key })
      )
      if (response.Body instanceof Readable) {
        return response.Body
      }
      // response.Body might be a web ReadableStream in some environments
      // Convert it
      if (response.Body) {
        const passThrough = new PassThrough()
        const webStream = response.Body as AsyncIterable<Uint8Array>
        ;(async () => {
          for await (const chunk of webStream) {
            passThrough.write(chunk)
          }
          passThrough.end()
        })()
        return passThrough
      }
      return null
    } catch {
      return null
    }
  }

  async writeFromStream(
    destLocationId: string,
    fileName: string,
    stream: NodeJS.ReadableStream
  ): Promise<{ success: boolean; bytesWritten: number; error?: string }> {
    const [connId, prefix] = this.parseLocation(destLocationId)
    const conn = this.connections.get(connId)
    if (!conn) return { success: false, bytesWritten: 0, error: 'Not connected' }

    const key = `${this.dirPrefix(prefix)}${fileName}`

    try {
      // Use multipart upload for large files
      const upload = new Upload({
        client: conn.client,
        params: {
          Bucket: conn.bucket,
          Key: key,
          Body: stream as Readable
        },
        queueSize: 4,
        partSize: 5 * 1024 * 1024 // 5MB parts
      })

      let bytesWritten = 0
      upload.on('httpUploadProgress', (progress) => {
        if (progress.loaded) bytesWritten = progress.loaded
      })

      await upload.done()
      return { success: true, bytesWritten }
    } catch (err) {
      return { success: false, bytesWritten: 0, error: String(err) }
    }
  }

  // Public API for connection management
  async connect(
    bucket: string,
    region: string,
    accessKeyId: string,
    secretAccessKey: string,
    label?: string
  ): Promise<string> {
    const connId = `s3-${bucket}`
    const client = new S3Client({
      region,
      credentials: { accessKeyId, secretAccessKey }
    })

    // Verify connection by listing (will throw if invalid)
    await client.send(new ListObjectsV2Command({ Bucket: bucket, MaxKeys: 1 }))

    this.connections.set(connId, {
      id: connId,
      client,
      bucket,
      region,
      label: label || bucket
    })
    return connId
  }

  disconnect(connId: string): void {
    this.connections.delete(connId)
  }

  getConnections(): string[] {
    return Array.from(this.connections.keys())
  }

  async statEntry(entryId: string): Promise<{ size: number; modifiedAt: number; isDirectory?: boolean } | null> {
    try {
      const [connId, key] = this.parseLocation(entryId)
      const conn = this.connections.get(connId)
      if (!conn) return null
      if (key && !key.endsWith('/')) {
        const head = await conn.client.send(new HeadObjectCommand({ Bucket: conn.bucket, Key: key }))
        return {
          size: head.ContentLength || 0,
          modifiedAt: head.LastModified?.getTime() || 0,
          isDirectory: false
        }
      }
      // A prefix "exists" when at least one key lives under it.
      const resp = await conn.client.send(
        new ListObjectsV2Command({ Bucket: conn.bucket, Prefix: key || undefined, MaxKeys: 1 })
      )
      if (key && !resp.Contents?.length) return null
      return { size: 0, modifiedAt: 0, isDirectory: true }
    } catch {
      return null
    }
  }

  async exists(entryId: string): Promise<boolean> {
    try {
      const s = await this.statEntry(entryId)
      return !!s
    } catch {
      return false
    }
  }

  private parseLocation(locationId: string): [string, string] {
    const sepIdx = locationId.indexOf('::')
    if (sepIdx < 0) return [locationId, '']
    return [locationId.slice(0, sepIdx), locationId.slice(sepIdx + 2)]
  }
}
