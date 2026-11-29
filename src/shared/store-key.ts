/**
 * Keys of the JSON key/value store map 1:1 to `<userData>/<key>.json`, so a
 * key is a file name and must never be able to leave that directory.
 * Allowed: letters, digits, `.`, `_`, `-`; must start with a letter or digit;
 * no `..`; at most 64 characters.
 */
const SAFE_STORE_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export function isSafeStoreKey(key: unknown): key is string {
  return typeof key === 'string' && SAFE_STORE_KEY.test(key) && !key.includes('..')
}
