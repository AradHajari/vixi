// The bytes of a file to share, read through the owning gateway's own guarded file route
// (`/api/fs/read-data-url`: sensitive-file denylist, locked files root, size cap). An inline image is
// already its bytes.
import { hermesApi, type OwnerScope, ownerScoped } from '@/api/client'
import { filePathFromMediaPath } from '@/lib/media'

export async function readShareableFile(path: string, owner?: OwnerScope, sessionId?: string): Promise<string> {
  if (path.startsWith('data:')) {
    return path
  }

  const query = new URLSearchParams({ path: filePathFromMediaPath(path) })

  if (sessionId) {
    query.set('session_id', sessionId)
  }

  const result = await hermesApi<string | { dataUrl?: string }>({
    ...ownerScoped(owner),
    path: `/api/fs/read-data-url?${query}`
  })

  const dataUrl = typeof result === 'string' ? result : (result.dataUrl ?? '')

  if (!dataUrl.startsWith('data:')) {
    throw new Error('The file could not be read.')
  }

  return dataUrl
}
