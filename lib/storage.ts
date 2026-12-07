import { put, del, head } from '@vercel/blob'

/**
 * File storage, backed by Vercel Blob.
 *
 * Supabase Storage held two public buckets (`fleet-vehicles`, `content-library`).
 * Vercel Blob has no buckets, so each "bucket" is just a path prefix inside
 * one store. Paths are written with `addRandomSuffix: false` so the same
 * logical path always resolves to the same blob (matching the old
 * upsert-by-path behaviour), and `head()` is used to resolve a path to its
 * current URL rather than guessing the store's hostname.
 */

export type StorageError = { message: string } | null

function blobPathname(bucket: string, path: string) {
  return `${bucket}/${path}`
}

export async function uploadToStorage(
  bucket: string,
  path: string,
  buffer: Buffer,
  opts: { contentType?: string; upsert?: boolean } = {},
): Promise<{ data: { path: string; publicUrl: string } | null; error: StorageError }> {
  try {
    const blob = await put(blobPathname(bucket, path), buffer, {
      access: 'public',
      contentType: opts.contentType,
      addRandomSuffix: false,
      allowOverwrite: opts.upsert !== false,
    })
    return { data: { path, publicUrl: blob.url }, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : 'Upload failed' } }
  }
}

export async function downloadFromStorage(
  bucket: string,
  path: string,
): Promise<{ data: { arrayBuffer: () => Promise<ArrayBuffer>; type: string | null } | null; error: StorageError }> {
  try {
    const info = await head(blobPathname(bucket, path))
    const res = await fetch(info.url)
    if (!res.ok) throw new Error(`Blob fetch returned ${res.status}`)
    const buf = await res.arrayBuffer()
    return { data: { arrayBuffer: async () => buf, type: info.contentType || null }, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : 'File not found' } }
  }
}

export async function removeFromStorage(bucket: string, paths: string[]): Promise<{ error: StorageError }> {
  try {
    const urls: string[] = []
    for (const path of paths) {
      try {
        const info = await head(blobPathname(bucket, path))
        urls.push(info.url)
      } catch {
        // Already gone — nothing to delete.
      }
    }
    if (urls.length > 0) await del(urls)
    return { error: null }
  } catch (err) {
    return { error: { message: err instanceof Error ? err.message : 'Remove failed' } }
  }
}

export async function createSignedStorageUrl(
  bucket: string,
  path: string,
): Promise<{ data: { signedUrl: string } | null; error: StorageError }> {
  try {
    const info = await head(blobPathname(bucket, path))
    return { data: { signedUrl: info.url }, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : 'Not found' } }
  }
}
