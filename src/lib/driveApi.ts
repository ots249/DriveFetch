import { DriveFolderMeta, DriveItem, ExportFormatPreference } from '../types/drive';
import { FOLDER_MIME, getGoogleExportSpec, SHORTCUT_MIME } from './formatters';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';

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
        'Google Drive rate limit reached. Wait a moment and try again.',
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

export async function fetchPublicFolderBundle(
  folderId: string,
  resourceKey?: string,
  relativePath = '',
  signal?: AbortSignal
): Promise<{ folder: DriveFolderMeta; items: DriveItem[] }> {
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
}

export async function fetchFolderMetadata(
  folderId: string,
  accessToken: string,
  resourceKey?: string,
  signal?: AbortSignal
): Promise<DriveFolderMeta> {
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
    const params = new URLSearchParams({
      q: query,
      pageSize: '200',
      fields:
        'nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink,iconLink,thumbnailLink,resourceKey,parents,shortcutDetails)',
      orderBy: 'folder,name_natural',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });
    if (pageToken) {
      params.set('pageToken', pageToken);
    }

    const res = await fetch(`${DRIVE_API_BASE}/files?${params}`, {
      headers: buildHeaders(accessToken, [{ id: folderId, key: resourceKey }]),
      signal,
    });

    if (!res.ok) {
      throw await parseErrorResponse(res);
    }

    const data = (await res.json()) as { nextPageToken?: string; files?: RawDriveFile[] };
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

async function readStreamedBlob(
  res: Response,
  fallbackMime: string,
  expectedBytes: number,
  onProgress?: (loaded: number, total: number) => void,
  maxBytes?: number
): Promise<{ blob: Blob; truncated: boolean }> {
  const contentLengthHeader = res.headers.get('content-length');
  const totalBytes = contentLengthHeader ? Number(contentLengthHeader) : expectedBytes;

  if (!res.body) {
    const blob = await res.blob();
    const sliced = maxBytes && blob.size > maxBytes ? blob.slice(0, maxBytes) : blob;
    onProgress?.(sliced.size, sliced.size);
    return {
      blob: sliced,
      truncated:
        (Boolean(maxBytes) && blob.size > maxBytes!) ||
        res.headers.get('x-preview-truncated') === 'true',
    };
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let loaded = 0;
  let truncated = res.headers.get('x-preview-truncated') === 'true';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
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
      break;
    }

    const copy = new Uint8Array(value.byteLength);
    copy.set(value);
    chunks.push(copy);
    loaded += value.byteLength;
    onProgress?.(loaded, totalBytes > 0 ? totalBytes : loaded);
  }

  const contentType = res.headers.get('content-type') || fallbackMime || 'application/octet-stream';
  return { blob: new Blob(chunks, { type: contentType }), truncated };
}

export async function downloadDriveFileBlob(
  item: DriveItem,
  accessToken: string | null,
  exportPref: ExportFormatPreference,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal,
  overrideExportMime?: string
): Promise<Blob> {
  const { blob } = await fetchDriveFileContent(
    item,
    accessToken,
    exportPref,
    {
      onProgress,
      signal,
      overrideExportMime,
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
  } = {}
): Promise<{ blob: Blob; truncated: boolean }> {
  const { onProgress, signal, overrideExportMime, maxBytes } = options;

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

    const res = await fetch(
      `/api/public/file/${encodeURIComponent(item.effectiveId)}?${params}`,
      { signal }
    );

    if (!res.ok) {
      throw await parseErrorResponse(res);
    }

    return readStreamedBlob(
      res,
      targetExportMime || item.effectiveMimeType,
      item.size || 0,
      onProgress,
      maxBytes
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

  return readStreamedBlob(res, fallbackMime, item.size || 0, onProgress, maxBytes);
}
