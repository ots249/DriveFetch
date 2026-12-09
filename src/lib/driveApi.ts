import { DriveFolderMeta, DriveItem, ExportFormatPreference } from '../types/drive';
import {
  FOLDER_MIME,
  getDownloadFilename,
  getGoogleExportSpec,
  SHORTCUT_MIME,
} from './formatters';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const RETRYABLE_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

export class DriveApiError extends Error {
  status: number;
  reason?: string;
  requiresAuth?: boolean;

  constructor(message: string, status: number, reason?: string, requiresAuth = false) {
    super(message);
    this.name = 'DriveApiError';
    this.status = status;
    this.reason = reason;
    this.requiresAuth = requiresAuth;
  }
}

export function isRateLimitError(err: unknown): boolean {
  if (!(err instanceof DriveApiError)) return false;
  if (err.status === 429) return true;
  return (
    err.status === 403 &&
    (err.reason === 'rateLimitExceeded' || err.reason === 'userRateLimitExceeded')
  );
}

export function isRetryableDriveError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') return false;
  if (err instanceof DriveApiError) {
    if (RETRYABLE_HTTP_STATUSES.has(err.status)) return true;
    if (isRateLimitError(err)) return true;
    return false;
  }
  // Network / incomplete chunked stream / fetch TypeError
  return err instanceof TypeError || err instanceof Error;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function withSmartRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: {
    maxAttempts?: number;
    baseDelayMs?: number;
    signal?: AbortSignal;
    onRetry?: (attempt: number, err: unknown, delayMs: number) => void;
  } = {}
): Promise<T> {
  const { maxAttempts = 4, baseDelayMs = 750, signal, onRetry } = options;
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      return await fn(attempt);
    } catch (err: unknown) {
      lastError = err;
      if (attempt === maxAttempts - 1 || !isRetryableDriveError(err)) {
        throw err;
      }
      const jitter = Math.round(Math.random() * 350);
      const delayMs = Math.min(12_000, baseDelayMs * Math.pow(2, attempt)) + jitter;
      onRetry?.(attempt + 1, err, delayMs);
      await sleepWithAbort(delayMs, signal);
    }
  }

  throw lastError;
}

interface RawDriveFile {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  modifiedDisplay?: string;
  webViewLink?: string;
  iconLink?: string;
  thumbnailLink?: string;
  resourceKey?: string;
  parents?: string[];
  shortcutDetails?: {
    targetId: string;
    targetMimeType: string;
    targetResourceKey?: string;
  };
}

function buildHeaders(
  accessToken: string,
  resourceKeys?: Array<{ id: string; key?: string }>
): HeadersInit {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
  };
  if (resourceKeys && resourceKeys.length > 0) {
    const pairs = resourceKeys
      .filter((rk) => Boolean(rk.key))
      .map((rk) => `${rk.id}/${rk.key}`);
    if (pairs.length > 0) {
      headers['X-Goog-Drive-Resource-Keys'] = pairs.join(',');
    }
  }
  return headers;
}

async function parseErrorResponse(res: Response): Promise<DriveApiError> {
  let reason: string | undefined;
  let apiMessage = '';
  let requiresAuth = false;

  try {
    const body = await res.json();
    apiMessage = body?.error?.message || body?.error || '';
    reason = body?.error?.errors?.[0]?.reason;
    requiresAuth = Boolean(body?.requiresAuth);
  } catch {
    // Ignore JSON parse failures on non-JSON error responses
  }

  if (res.status === 401) {
    return new DriveApiError(
      'Your Google Drive session expired. Please sign in again to continue.',
      401,
      reason,
      true
    );
  }
  if (res.status === 403) {
    if (reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded') {
      return new DriveApiError(
        'Google Drive rate limit reached. Retrying automatically...',
        403,
        reason,
        requiresAuth
      );
    }
    return new DriveApiError(
      apiMessage ||
        'You do not have permission to access this folder. Make sure the folder is public or sign in with an authorized Google account.',
      403,
      reason,
      requiresAuth
    );
  }
  if (res.status === 404) {
    return new DriveApiError(
      apiMessage ||
        'Folder not found. Check that the link is valid and shared.',
      404,
      reason,
      requiresAuth
    );
  }
  return new DriveApiError(
    apiMessage || `Google Drive request failed (HTTP ${res.status}).`,
    res.status,
    reason,
    requiresAuth
  );
}

function normalizeDriveFile(raw: RawDriveFile, relativePath: string): DriveItem {
  const isShortcut = raw.mimeType === SHORTCUT_MIME && Boolean(raw.shortcutDetails?.targetId);
  const effectiveId = isShortcut ? raw.shortcutDetails!.targetId : raw.id;
  const effectiveMimeType = isShortcut ? raw.shortcutDetails!.targetMimeType : raw.mimeType;
  const isFolder = effectiveMimeType === FOLDER_MIME;
  const isGoogleNative =
    !isFolder && effectiveMimeType.startsWith('application/vnd.google-apps.');

  return {
    id: raw.id,
    name: raw.name,
    mimeType: raw.mimeType,
    size: raw.size !== undefined ? Number(raw.size) : null,
    modifiedTime: raw.modifiedTime,
    modifiedDisplay: raw.modifiedDisplay,
    webViewLink: raw.webViewLink,
    iconLink: raw.iconLink,
    thumbnailLink: raw.thumbnailLink,
    resourceKey: isShortcut
      ? raw.shortcutDetails?.targetResourceKey || raw.resourceKey
      : raw.resourceKey,
    parents: raw.parents,
    shortcutDetails: raw.shortcutDetails,
    relativePath,
    isFolder,
    isGoogleNative,
    effectiveId,
    effectiveMimeType,
  };
}

export function buildPublicDirectDownloadUrl(
  item: DriveItem,
  exportPref: ExportFormatPreference
): string {
  const params = new URLSearchParams();
  params.set('download', '1');
  params.set('filename', getDownloadFilename(item, exportPref));
  if (item.resourceKey) params.set('resourceKey', item.resourceKey);
  if (item.isGoogleNative) {
    const spec = getGoogleExportSpec(item.effectiveMimeType, exportPref);
    if (spec) {
      params.set('exportMime', spec.mimeType);
      params.set('sourceMime', item.effectiveMimeType);
    }
  }
  return `/api/public/file/${encodeURIComponent(item.effectiveId)}?${params}`;
}

export async function fetchPublicFolderBundle(
  folderId: string,
  resourceKey?: string,
  relativePath = '',
  signal?: AbortSignal
): Promise<{ folder: DriveFolderMeta; items: DriveItem[] }> {
  return withSmartRetry(
    async () => {
      const params = new URLSearchParams();
      if (resourceKey) params.set('resourceKey', resourceKey);
      const qs = params.toString();
      const res = await fetch(
        `/api/public/folder/${encodeURIComponent(folderId)}${qs ? `?${qs}` : ''}`,
        { signal }
      );

      if (!res.ok) {
        throw await parseErrorResponse(res);
      }

      const data = (await res.json()) as {
        folder: DriveFolderMeta;
        items: RawDriveFile[];
      };

      const items = (data.items || [])
        .map((raw) => normalizeDriveFile(raw, relativePath))
        .sort((a, b) => {
          if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
          return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
        });

      return {
        folder: {
          ...data.folder,
          source: 'public',
        },
        items,
      };
    },
    { maxAttempts: 3, signal }
  );
}

export async function fetchFolderMetadata(
  folderId: string,
  accessToken: string,
  resourceKey?: string,
  signal?: AbortSignal
): Promise<DriveFolderMeta> {
  return withSmartRetry(
    async () => {
      const params = new URLSearchParams({
        fields: 'id,name,mimeType,webViewLink,modifiedTime,resourceKey',
        supportsAllDrives: 'true',
      });

      const res = await fetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(folderId)}?${params}`, {
        headers: buildHeaders(accessToken, [{ id: folderId, key: resourceKey }]),
        signal,
      });

      if (!res.ok) {
        throw await parseErrorResponse(res);
      }

      const data = (await res.json()) as RawDriveFile;
      if (data.mimeType !== FOLDER_MIME && data.mimeType !== SHORTCUT_MIME) {
        throw new DriveApiError(
          `"${data.name}" is a file, not a Google Drive folder. Please paste a folder link.`,
          400,
          'notAFolder'
        );
      }

      return {
        id: data.id,
        name: data.name,
        webViewLink: data.webViewLink,
        modifiedTime: data.modifiedTime,
        resourceKey: data.resourceKey || resourceKey,
        source: 'oauth',
      };
    },
    { maxAttempts: 3, signal }
  );
}

export async function listFolderChildren(
  folderId: string,
  accessToken: string | null,
  relativePath = '',
  resourceKey?: string,
  signal?: AbortSignal
): Promise<DriveItem[]> {
  if (!accessToken) {
    const publicBundle = await fetchPublicFolderBundle(
      folderId,
      resourceKey,
      relativePath,
      signal
    );
    return publicBundle.items;
  }

  const items: DriveItem[] = [];
  let pageToken: string | undefined;

  const escapedId = folderId.replace(/'/g, "\\'");
  const query = `'${escapedId}' in parents and trashed = false`;

  do {
    const currentPageToken = pageToken;
    const data = await withSmartRetry(
      async () => {
        const params = new URLSearchParams({
          q: query,
          pageSize: '200',
          fields:
            'nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink,iconLink,thumbnailLink,resourceKey,parents,shortcutDetails)',
          orderBy: 'folder,name_natural',
          supportsAllDrives: 'true',
          includeItemsFromAllDrives: 'true',
        });
        if (currentPageToken) {
          params.set('pageToken', currentPageToken);
        }

        const res = await fetch(`${DRIVE_API_BASE}/files?${params}`, {
          headers: buildHeaders(accessToken, [{ id: folderId, key: resourceKey }]),
          signal,
        });

        if (!res.ok) {
          throw await parseErrorResponse(res);
        }

        return (await res.json()) as { nextPageToken?: string; files?: RawDriveFile[] };
      },
      { maxAttempts: 3, signal }
    );

    for (const raw of data.files || []) {
      items.push(normalizeDriveFile(raw, relativePath));
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  return items;
}

export async function loadFolderBundle(
  folderId: string,
  accessToken: string | null,
  resourceKey?: string,
  signal?: AbortSignal
): Promise<{ folder: DriveFolderMeta; items: DriveItem[] }> {
  if (!accessToken) {
    return fetchPublicFolderBundle(folderId, resourceKey, '', signal);
  }

  const [folder, items] = await Promise.all([
    fetchFolderMetadata(folderId, accessToken, resourceKey, signal),
    listFolderChildren(folderId, accessToken, '', resourceKey, signal),
  ]);
  return { folder, items };
}

export interface RecursiveScanProgress {
  foldersScanned: number;
  filesFound: number;
  currentFolder: string;
}

export async function scanFolderRecursively(
  rootFolderId: string,
  accessToken: string | null,
  options: {
    rootResourceKey?: string;
    initialPrefix?: string;
    signal?: AbortSignal;
    onProgress?: (progress: RecursiveScanProgress) => void;
    maxDepth?: number;
  } = {}
): Promise<{ files: DriveItem[]; folders: DriveItem[] }> {
  const {
    rootResourceKey,
    initialPrefix = '',
    signal,
    onProgress,
    maxDepth = 15,
  } = options;

  const visited = new Set<string>();
  const allFiles: DriveItem[] = [];
  const allFolders: DriveItem[] = [];
  let foldersScanned = 0;

  const queue: Array<{
    id: string;
    name: string;
    path: string;
    resourceKey?: string;
    depth: number;
  }> = [
    {
      id: rootFolderId,
      name: initialPrefix || 'Root',
      path: initialPrefix,
      resourceKey: rootResourceKey,
      depth: 0,
    },
  ];

  while (queue.length > 0) {
    if (signal?.aborted) {
      throw new DOMException('Scan cancelled', 'AbortError');
    }

    const current = queue.shift()!;
    if (visited.has(current.id) || current.depth > maxDepth) {
      continue;
    }
    visited.add(current.id);

    onProgress?.({
      foldersScanned,
      filesFound: allFiles.length,
      currentFolder: current.path || current.name,
    });

    const children = await listFolderChildren(
      current.id,
      accessToken,
      current.path,
      current.resourceKey,
      signal
    );

    foldersScanned++;

    for (const child of children) {
      if (child.isFolder) {
        allFolders.push(child);
        const childPath = current.path ? `${current.path}/${child.name}` : child.name;
        queue.push({
          id: child.effectiveId,
          name: child.name,
          path: childPath,
          resourceKey: child.resourceKey,
          depth: current.depth + 1,
        });
      } else {
        allFiles.push(child);
      }
    }

    onProgress?.({
      foldersScanned,
      filesFound: allFiles.length,
      currentFolder: current.path || current.name,
    });
  }

  return { files: allFiles, folders: allFolders };
}

async function readStreamedBlobWithResume(params: {
  initialRes: Response;
  resumeFetcher?: (byteOffset: number) => Promise<Response>;
  fallbackMime: string;
  expectedBytes: number;
  onProgress?: (loaded: number, total: number) => void;
  maxBytes?: number;
  signal?: AbortSignal;
}): Promise<{ blob: Blob; truncated: boolean }> {
  const { initialRes, resumeFetcher, fallbackMime, expectedBytes, onProgress, maxBytes, signal } =
    params;

  const contentLengthHeader = initialRes.headers.get('content-length');
  const totalBytes = contentLengthHeader ? Number(contentLengthHeader) : expectedBytes;

  if (!initialRes.body) {
    const blob = await initialRes.blob();
    const sliced = maxBytes && blob.size > maxBytes ? blob.slice(0, maxBytes) : blob;
    onProgress?.(sliced.size, sliced.size);
    return {
      blob: sliced,
      truncated:
        (Boolean(maxBytes) && blob.size > maxBytes!) ||
        initialRes.headers.get('x-preview-truncated') === 'true',
    };
  }

  let reader: ReadableStreamDefaultReader<Uint8Array> | null = initialRes.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let loaded = 0;
  let resumeAttempts = 0;
  let truncated = initialRes.headers.get('x-preview-truncated') === 'true';

  while (reader) {
    try {
      const { done, value } = await reader.read();
      if (done) {
        reader = null;
        // Auto-resume if connection closed cleanly before Content-Length
        if (
          !maxBytes &&
          resumeFetcher &&
          totalBytes > 0 &&
          loaded < totalBytes &&
          resumeAttempts < 3 &&
          !signal?.aborted
        ) {
          resumeAttempts++;
          await sleepWithAbort(750 * resumeAttempts, signal);
          const resumed = await resumeFetcher(loaded);
          if (resumed.status === 206 && resumed.body) {
            reader = resumed.body.getReader();
            continue;
          }
        }
        break;
      }
      if (!value) continue;

      if (maxBytes && loaded + value.byteLength >= maxBytes) {
        const remaining = maxBytes - loaded;
        if (remaining > 0) {
          const copy = new Uint8Array(remaining);
          copy.set(value.subarray(0, remaining));
          chunks.push(copy);
          loaded += remaining;
        }
        truncated = true;
        await reader.cancel();
        reader = null;
        break;
      }

      const copy = new Uint8Array(value.byteLength);
      copy.set(value);
      chunks.push(copy);
      loaded += value.byteLength;
      onProgress?.(loaded, totalBytes > 0 ? totalBytes : loaded);
    } catch (streamErr) {
      try {
        await reader?.cancel();
      } catch {
        // Ignore cancel errors
      }
      reader = null;
      if (signal?.aborted || maxBytes || !resumeFetcher || loaded <= 0 || resumeAttempts >= 3) {
        throw streamErr;
      }
      resumeAttempts++;
      await sleepWithAbort(900 * resumeAttempts, signal);
      const resumed = await resumeFetcher(loaded);
      if (resumed.status === 206 && resumed.body) {
        reader = resumed.body.getReader();
      } else {
        throw streamErr;
      }
    }
  }

  const contentType =
    initialRes.headers.get('content-type') || fallbackMime || 'application/octet-stream';
  return { blob: new Blob(chunks, { type: contentType }), truncated };
}

export async function downloadDriveFileBlob(
  item: DriveItem,
  accessToken: string | null,
  exportPref: ExportFormatPreference,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal,
  overrideExportMime?: string,
  onRetry?: (attempt: number) => void
): Promise<Blob> {
  const { blob } = await fetchDriveFileContent(
    item,
    accessToken,
    exportPref,
    {
      onProgress,
      signal,
      overrideExportMime,
      onRetry,
    }
  );
  return blob;
}

export async function fetchDriveFileContent(
  item: DriveItem,
  accessToken: string | null,
  exportPref: ExportFormatPreference,
  options: {
    onProgress?: (loaded: number, total: number) => void;
    signal?: AbortSignal;
    overrideExportMime?: string;
    maxBytes?: number;
    onRetry?: (attempt: number) => void;
  } = {}
): Promise<{ blob: Blob; truncated: boolean }> {
  const { onProgress, signal, overrideExportMime, maxBytes, onRetry } = options;

  let targetExportMime = overrideExportMime;
  if (item.isGoogleNative && !targetExportMime) {
    const spec = getGoogleExportSpec(item.effectiveMimeType, exportPref);
    if (!spec) {
      throw new DriveApiError(
        `This Google Workspace file type (${item.effectiveMimeType.replace('application/vnd.google-apps.', '')}) cannot be exported directly.`,
        415,
        'unsupportedExport'
      );
    }
    targetExportMime = spec.mimeType;
  }

  // Public proxy path (no OAuth token)
  if (!accessToken) {
    const params = new URLSearchParams();
    if (item.resourceKey) params.set('resourceKey', item.resourceKey);
    if (targetExportMime) {
      params.set('exportMime', targetExportMime);
      params.set('sourceMime', item.effectiveMimeType);
    }
    if (maxBytes) {
      params.set('maxBytes', String(maxBytes));
    }

    const endpoint = `/api/public/file/${encodeURIComponent(item.effectiveId)}?${params}`;
    return withSmartRetry(
      async () => {
        const res = await fetch(endpoint, { signal });
        if (!res.ok) {
          throw await parseErrorResponse(res);
        }

        const resumeFetcher =
          !maxBytes && !targetExportMime
            ? async (byteOffset: number) =>
                fetch(endpoint, {
                  signal,
                  headers: { Range: `bytes=${byteOffset}-` },
                })
            : undefined;

        return readStreamedBlobWithResume({
          initialRes: res,
          resumeFetcher,
          fallbackMime: targetExportMime || item.effectiveMimeType,
          expectedBytes: item.size || 0,
          onProgress,
          maxBytes,
          signal,
        });
      },
      {
        maxAttempts: 4,
        signal,
        onRetry: (attempt) => onRetry?.(attempt),
      }
    );
  }

  // OAuth Drive API v3 path
  let url: string;
  let fallbackMime = item.effectiveMimeType;

  if (item.isGoogleNative && targetExportMime) {
    const params = new URLSearchParams({ mimeType: targetExportMime });
    url = `${DRIVE_API_BASE}/files/${encodeURIComponent(item.effectiveId)}/export?${params}`;
    fallbackMime = targetExportMime;
  } else {
    const params = new URLSearchParams({
      alt: 'media',
      supportsAllDrives: 'true',
      acknowledgeAbuse: 'true',
    });
    url = `${DRIVE_API_BASE}/files/${encodeURIComponent(item.effectiveId)}?${params}`;
  }

  return withSmartRetry(
    async () => {
      const headers = buildHeaders(accessToken, [{ id: item.effectiveId, key: item.resourceKey }]);
      if (maxBytes && !item.isGoogleNative) {
        (headers as Record<string, string>)['Range'] = `bytes=0-${maxBytes - 1}`;
      }

      const res = await fetch(url, {
        headers,
        signal,
      });

      if (!res.ok) {
        throw await parseErrorResponse(res);
      }

      const resumeFetcher =
        !maxBytes && !item.isGoogleNative
          ? async (byteOffset: number) =>
              fetch(url, {
                signal,
                headers: {
                  ...buildHeaders(accessToken, [{ id: item.effectiveId, key: item.resourceKey }]),
                  Range: `bytes=${byteOffset}-`,
                },
              })
          : undefined;

      return readStreamedBlobWithResume({
        initialRes: res,
        resumeFetcher,
        fallbackMime,
        expectedBytes: item.size || 0,
        onProgress,
        maxBytes,
        signal,
      });
    },
    {
      maxAttempts: 4,
      signal,
      onRetry: (attempt) => onRetry?.(attempt),
    }
  );
}
