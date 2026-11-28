import React, { useState, useCallback, useEffect } from 'react'
import { Modal } from '../primitives/Modal'
import { FormRow } from '../primitives/FormRow'
import styles from '../../styles/dialogs.module.css'
import { friendlyError } from '../../utils/friendly-error'

/**
 * The port typed in the form. Empty means the default; anything that is not a
 * whole number 1–65535 is null (it used to become 22 without a word).
 */
export function parsePort(text: string, fallback = 22): number | null {
  const trimmed = text.trim()
  if (trimmed === '') return fallback
  if (!/^\d{1,5}$/.test(trimmed)) return null
  const n = Number(trimmed)
  return n >= 1 && n <= 65535 ? n : null
}

const CONNECTION_PATTERNS: Array<[RegExp, string]> = [
  [/authentication (methods )?failed|auth(entication)? fail|LOGON_FAILURE|ACCESS_DENIED|InvalidAccessKeyId|SignatureDoesNotMatch|permission denied|wrong password/i,
    'Sign-in failed — check the user name and password'],
  [/ENOTFOUND|EAI_AGAIN|getaddrinfo|BAD_NETWORK_NAME|NoSuchBucket/i, 'Not found — check the name'],
  [/ECONNREFUSED/i, 'Connection refused — nothing is listening on that address and port'],
  [/ETIMEDOUT|timed out|timeout/i, 'No answer — the connection timed out'],
  [/EHOSTUNREACH|ENETUNREACH|HOST_UNREACHABLE/i, 'The server is not reachable from this network'],
  [/ECONNRESET|socket hang up|closed by remote|Connection lost/i, 'The server closed the connection']
]

/** One plain sentence for a failed connection, naming what was being reached. */
export function connectionError(err: unknown, target: string): string {
  const plain = friendlyError(err)
  const raw = err instanceof Error ? err.message : String(err)
  const known = CONNECTION_PATTERNS.find(([re]) => re.test(raw))?.[1]
  const where = target ? ` (${target})` : ''
  return known ? `Could not connect${where}: ${known}.` : `Could not connect${where}: ${plain}`
}

type ConnectionType = 'sftp' | 's3' | 'smb'

interface ActiveConnection {
  pluginId: string
  connId: string
  label: string
  locationId: string
}

interface SavedSmb {
  host: string
  share: string
  username: string
  password: string
  domain: string
  label: string
  passwordEncrypted?: boolean
}

interface NetworkConnectionsProps {
  onClose: () => void
  onConnected: (pluginId: string, locationId: string) => void
}

export function NetworkConnections({ onClose, onConnected }: NetworkConnectionsProps): React.JSX.Element {
  const [activeConns, setActiveConns] = useState<ActiveConnection[]>([])
  const [addingType, setAddingType] = useState<ConnectionType | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [connecting, setConnecting] = useState(false)

  // Form fields (shared across types)
  const [host, setHost] = useState('')
  const [port, setPort] = useState('22')
  const [share, setShare] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [domain, setDomain] = useState('')
  const [label, setLabel] = useState('')
  // S3 fields
  const [bucket, setBucket] = useState('')
  const [region, setRegion] = useState('us-east-1')
  const [accessKeyId, setAccessKeyId] = useState('')
  const [secretAccessKey, setSecretAccessKey] = useState('')
  const [saveConnection, setSaveConnection] = useState(true)

  // Saved SMB connections
  const [savedSmb, setSavedSmb] = useState<SavedSmb[]>([])

  const loadConnections = useCallback(async () => {
    const plugins: ConnectionType[] = ['sftp', 's3', 'smb']
    const results = await Promise.all(
      plugins.map((pluginId) =>
        window.api.plugins.readDirectory(pluginId, null).then((result) =>
          result.entries.map((e) => ({
            pluginId,
            connId: e.id.replace(/[:/]+$/, ''),
            label: e.name,
            locationId: e.id
          }))
        ).catch(() => [] as ActiveConnection[])
      )
    )
    setActiveConns(results.flat())

    const saved = await window.api.store.get('smb-connections')
    if (Array.isArray(saved)) setSavedSmb(saved as SavedSmb[])
  }, [])

  useEffect(() => { loadConnections() }, [loadConnections])

  const resetForm = useCallback(() => {
    setHost(''); setPort('22'); setShare(''); setUsername(''); setPassword('')
    setDomain(''); setLabel(''); setBucket(''); setRegion('us-east-1')
    setAccessKeyId(''); setSecretAccessKey(''); setError(null)
    setSaveConnection(true)
  }, [])

  const handleAdd = useCallback((type: ConnectionType) => {
    resetForm()
    setAddingType(type)
  }, [resetForm])

  const handleConnect = useCallback(async () => {
    const portNumber = parsePort(port)
    if (addingType === 'sftp' && portNumber === null) {
      setError(`"${port.trim()}" is not a port — enter a number from 1 to 65535, or leave it empty for 22.`)
      return
    }
    setConnecting(true)
    setError(null)
    try {
      let connId: string
      let locationId: string
      const pluginId: string = addingType!

      switch (addingType) {
        case 'sftp':
          connId = await window.api.util.sftpConnect(host.trim(), portNumber ?? 22, username, password || undefined)
          locationId = `${connId}::/`
          break
        case 's3':
          connId = await window.api.util.s3Connect(bucket, region, accessKeyId, secretAccessKey, label || undefined)
          locationId = `${connId}::`
          break
        case 'smb': {
          // Save before connecting - store password encrypted when possible
          if (saveConnection) {
            let storedPassword = password
            let encrypted = false
            if (password) {
              try {
                storedPassword = await window.api.util.encryptString(password)
                encrypted = true
              } catch {
                storedPassword = password
              }
            }
            const entry: SavedSmb = { host, share, username, password: storedPassword, domain, label, passwordEncrypted: encrypted }
            const existing = savedSmb.findIndex((c) => c.host === host && c.share === share && c.username === username)
            const updated = existing >= 0
              ? savedSmb.map((c, i) => i === existing ? entry : c)
              : [...savedSmb, entry]
            setSavedSmb(updated)
            await window.api.store.set('smb-connections', updated)
          }
          connId = await window.api.util.smbConnect(host, share || undefined, username, password, domain || undefined, label || undefined)
          locationId = share ? `${connId}/${share}/` : `${connId}/`
          break
        }
        default:
          throw new Error('Unknown connection type')
      }

      setAddingType(null)
      await loadConnections()
      onConnected(pluginId, locationId)
    } catch (err) {
      setError(connectionError(err, addingType === 's3' ? bucket : host))
    }
    setConnecting(false)
  }, [addingType, host, port, share, username, password, domain, label, bucket, region, accessKeyId, secretAccessKey, saveConnection, savedSmb, loadConnections, onConnected])

  const handleDisconnect = useCallback(async (conn: ActiveConnection) => {
    try {
      switch (conn.pluginId) {
        case 'sftp':
          await window.api.util.sftpDisconnect(conn.connId)
          break
        case 's3':
          await window.api.util.s3Disconnect(conn.connId)
          break
        case 'smb':
          await window.api.util.smbDisconnect(conn.connId)
          break
      }
    } catch { /* ignore */ }
    await loadConnections()
  }, [loadConnections])

  const handleRemoveSaved = useCallback(async (index: number) => {
    const updated = savedSmb.filter((_, i) => i !== index)
    setSavedSmb(updated)
    await window.api.store.set('smb-connections', updated)
  }, [savedSmb])

  const handleDirectConnectSaved = useCallback(async (conn: SavedSmb) => {
    setConnecting(true)
    setError(null)
    try {
      let pass = conn.password || ''
      if (conn.passwordEncrypted && pass) {
        try {
          pass = await window.api.util.decryptString(pass)
        } catch {}
      }
      const serverConnId = await window.api.util.smbConnect(conn.host, conn.share || undefined, conn.username, pass, conn.domain || undefined, conn.label || undefined)
      const locationId = conn.share ? `${serverConnId}/${conn.share}/` : `${serverConnId}/`
      await loadConnections()
      onConnected('smb', locationId)
    } catch (err) {
      setError(connectionError(err, conn.host))
    }
    setConnecting(false)
  }, [loadConnections, onConnected])

  const pluginLabel = (id: string): string =>
    id === 'sftp' ? 'SFTP' : id === 's3' ? 'S3' : id === 'smb' ? 'SMB' : id.toUpperCase()

  const canConnect = addingType === 'sftp' ? !!(host && username)
    : addingType === 's3' ? !!(bucket && accessKeyId && secretAccessKey)
    : addingType === 'smb' ? !!(host && username)
    : false

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter' && canConnect && !connecting) handleConnect()
  }

  // Esc is one step back: out of the "new connection" form first, then out of
  // the dialog. It goes through the overlay stack like every other dialog, so
  // it works wherever the focus is (it used to work only inside a text field).
  const escape = useCallback(() => {
    if (addingType) {
      setAddingType(null)
      setError(null)
    } else onClose()
  }, [addingType, onClose])

  return (
    <Modal
      id="network-connections"
      onClose={escape}
      title="Network Connections"
      width={520}
      dialogStyle={{ maxHeight: '80vh', display: 'flex', flexDirection: 'column' }}
      bodyStyle={{ flex: 1, overflowY: 'auto' }}
      footer={<button className={`${styles.btn} ${styles.btnSecondary}`} onClick={onClose}>Close</button>}
    >
      {/* Active connections */}
      {activeConns.length > 0 && (
        <div className={styles.ncSection}>
          <div className={styles.ncHeading}>Active Connections</div>
          {activeConns.map((conn) => (
            <div key={`${conn.pluginId}-${conn.connId}`} className={styles.ncRow}>
              <span className={styles.ncType}>{pluginLabel(conn.pluginId)}</span>
              <span className={styles.ncName}>{conn.label}</span>
              <button
                className={`${styles.btn} ${styles.btnSecondary} ${styles.ncBtn}`}
                onClick={() => { onConnected(conn.pluginId, conn.locationId) }}
              >Open</button>
              <button
                className={`${styles.btn} ${styles.btnSecondary} ${styles.ncBtn} ${styles.ncBtnDanger}`}
                onClick={() => handleDisconnect(conn)}
              >Disconnect</button>
            </div>
          ))}
        </div>
      )}

      {/* Saved SMB connections (not currently active) */}
      {savedSmb.filter((s) => !activeConns.some((a) => a.pluginId === 'smb' && a.connId === (s.share ? `${s.username}@${s.host}/${s.share}` : `${s.username}@${s.host}` ))).length > 0 && (
        <div className={styles.ncSection}>
          <div className={styles.ncHeading}>Saved Connections</div>
          {savedSmb.map((conn, i) => {
            const connId = conn.share ? `${conn.username}@${conn.host}/${conn.share}` : `${conn.username}@${conn.host}`
            const isActive = activeConns.some((a) => a.pluginId === 'smb' && a.connId === connId)
            if (isActive) return null
            return (
              <div key={i} className={styles.ncRow}>
                <span className={`${styles.ncType} ${styles.ncTypeSaved}`}>SMB</span>
                <span className={styles.ncName}>
                  {conn.label || (conn.share ? `\\\\${conn.host}\\${conn.share}` : `\\\\${conn.host}`)}
                </span>
                <button
                  className={`${styles.btn} ${styles.btnSecondary} ${styles.ncBtn}`}
                  onClick={() => handleDirectConnectSaved(conn)}
                >Connect</button>
                <button
                  className={`${styles.btn} ${styles.btnSecondary} ${styles.ncBtn} ${styles.ncBtnDanger}`}
                  onClick={() => handleRemoveSaved(i)}
                >Remove</button>
              </div>
            )
          })}
        </div>
      )}

      {/* No connections at all */}
      {activeConns.length === 0 && savedSmb.length === 0 && !addingType && (
        <div className={styles.ncEmpty}>
          No connections yet. Add one below.
        </div>
      )}

      {/* Add new connection form */}
      {addingType ? (
        <div className={styles.ncForm}>
          <div className={styles.ncHeading}>
            New {pluginLabel(addingType)} Connection
          </div>
          <div className={styles.ncFields} spellCheck={false}>
            {addingType === 'sftp' && (
              <>
                <FormRow label="Host:" value={host} onChange={setHost} onKeyDown={onKeyDown} autoFocus placeholder="hostname or IP" />
                <FormRow label="Port:" value={port} onChange={setPort} onKeyDown={onKeyDown} placeholder="22" inputWidth={80} />
                <FormRow label="Username:" value={username} onChange={setUsername} onKeyDown={onKeyDown} placeholder="user" />
                <FormRow label="Password:" value={password} onChange={setPassword} onKeyDown={onKeyDown} placeholder="password" type="password" />
              </>
            )}
            {addingType === 's3' && (
              <>
                <FormRow label="Bucket:" value={bucket} onChange={setBucket} onKeyDown={onKeyDown} autoFocus placeholder="my-bucket" />
                <FormRow label="Region:" value={region} onChange={setRegion} onKeyDown={onKeyDown} placeholder="us-east-1" />
                <FormRow label="Access Key:" value={accessKeyId} onChange={setAccessKeyId} onKeyDown={onKeyDown} placeholder="AKIA..." />
                <FormRow label="Secret Key:" value={secretAccessKey} onChange={setSecretAccessKey} onKeyDown={onKeyDown} placeholder="secret" type="password" />
                <FormRow label="Label:" value={label} onChange={setLabel} onKeyDown={onKeyDown} placeholder="optional" />
              </>
            )}
            {addingType === 'smb' && (
              <>
                <FormRow label="Host:" value={host} onChange={setHost} onKeyDown={onKeyDown} autoFocus placeholder="192.168.1.100" />
                <FormRow label="Share:" value={share} onChange={setShare} onKeyDown={onKeyDown} placeholder="optional (e.g. public) — leave blank to connect to server" />
                <FormRow label="Username:" value={username} onChange={setUsername} onKeyDown={onKeyDown} placeholder="user" />
                <FormRow label="Password:" value={password} onChange={setPassword} onKeyDown={onKeyDown} placeholder="password" type="password" />
                <FormRow label="Domain:" value={domain} onChange={setDomain} onKeyDown={onKeyDown} placeholder="optional" />
                <FormRow label="Label:" value={label} onChange={setLabel} onKeyDown={onKeyDown} placeholder="optional" />
                <div className={styles.ncCheckRow}>
                  <input type="checkbox" checked={saveConnection} onChange={(e) => setSaveConnection(e.target.checked)} />
                  <span className={styles.ncCheckLabel}>Remember this connection</span>
                </div>
              </>
            )}
            {error && <div className={styles.ncError} role="alert">{error}</div>}
            <div className={styles.ncActions}>
              <button className={`${styles.btn} ${styles.btnSecondary}`} onClick={() => setAddingType(null)}>Back</button>
              <button
                className={`${styles.btn} ${styles.btnPrimary}`}
                onClick={handleConnect}
                disabled={connecting || !canConnect}
              >
                {connecting ? 'Connecting...' : 'Connect'}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className={styles.ncForm}>
          {error && <div className={styles.ncError} role="alert">{error}</div>}
          <div className={styles.ncHeading}>Add Connection</div>
          <div className={styles.ncAddRow}>
            <button className={`${styles.btn} ${styles.btnSecondary}`} onClick={() => handleAdd('smb')}>+ SMB / Samba</button>
            <button className={`${styles.btn} ${styles.btnSecondary}`} onClick={() => handleAdd('sftp')}>+ SFTP</button>
            <button className={`${styles.btn} ${styles.btnSecondary}`} onClick={() => handleAdd('s3')}>+ AWS S3</button>
          </div>
        </div>
      )}
    </Modal>
  )
}
