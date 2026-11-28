/**
 * Whether deleting from this plugin can go to the OS trash. Only the local
 * filesystem has one; everywhere else (archives, SFTP, SMB, S3) a delete is
 * permanent, and the UI must say so.
 */
export function supportsTrash(pluginId: string): boolean {
  return pluginId === 'local-filesystem'
}
