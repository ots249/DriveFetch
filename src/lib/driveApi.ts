import { DriveFolderMeta, DriveItem, ExportFormatPreference } from '../types/drive';
import { FOLDER_MIME, getGoogleExportSpec, SHORTCUT_MIME } from './formatters';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';

export class DriveApiError extends Error {
  status: number;
  reason?: string;

  constructor(message: string, status: number, reason?: string) {
    super(message);
    this.name = 'DriveApiError';
    this.status = status;
    this.reason = reason;
  }
}

interface RawDriveFile {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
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

  try {
    const body = await res.json();
    apiMessage = body?.error?.message || '';
    reason = body?.error?.errors?.[0]?.reason;
  } catch {
    // Ignore JSON parse failures on non-JSON error responses
  }

  if (res.status === 401) {
    return new DriveApiError(
      'Your Google Drive session expired. Please sign in again to continue.',
      401,
      reason
    );
  }
  if (res.status === 403) {
    if (reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded') {
      return new DriveApiError(
        'Google Drive rate limit reached. Wait a moment and try again.',
        403,
        reason
      );
    }
    return new DriveApiError(
      apiMessage ||
        'You do not have permission to access this folder. Make sure you signed in with the right Google account or that the folder is shared with you.',
      403,
      reason
    );
  }
  if (res.status === 404) {
    return new DriveApiError(
      'Folder not found. Check that the link is valid and that your Google account has access to it.',
      404,
      reason
    );
  }
  return new DriveApiError(
    apiMessage || `Google Drive request failed (HTTP ${res.status}).`,
    res.status,
    reason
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
  };
}

export async function listFolderChildren(
  folderId: string,
  accessToken: string,
  relativePath = '',
  resourceKey?: string,
  signal?: AbortSignal
): Promise<DriveItem[]> {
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

export interface RecursiveScanProgress {
  foldersScanned: number;
  filesFound: number;
  currentFolder: string;
}

export async function scanFolderRecursively(
  rootFolderId: string,
  accessToken: string,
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

export async function downloadDriveFileBlob(
  item: DriveItem,
  accessToken: string,
  exportPref: ExportFormatPreference,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal
): Promise<Blob> {
  let url: string;
  let fallbackMime = item.effectiveMimeType;

  if (item.isGoogleNative) {
    const spec = getGoogleExportSpec(item.effectiveMimeType, exportPref);
    if (!spec) {
      throw new DriveApiError(
        `This Google Workspace file type (${item.effectiveMimeType.replace('application/vnd.google-apps.', '')}) cannot be exported directly.`,
        415,
        'unsupportedExport'
      );
    }
    const params = new URLSearchParams({ mimeType: spec.mimeType });
    url = `${DRIVE_API_BASE}/files/${encodeURIComponent(item.effectiveId)}/export?${params}`;
    fallbackMime = spec.mimeType;
  } else {
    const params = new URLSearchParams({
      alt: 'media',
      supportsAllDrives: 'true',
      acknowledgeAbuse: 'true',
    });
    url = `${DRIVE_API_BASE}/files/${encodeURIComponent(item.effectiveId)}?${params}`;
  }

  const res = await fetch(url, {
    headers: buildHeaders(accessToken, [{ id: item.effectiveId, key: item.resourceKey }]),
    signal,
  });

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  const contentLengthHeader = res.headers.get('content-length');
  const totalBytes = contentLengthHeader
    ? Number(contentLengthHeader)
    : item.size || 0;

  if (!res.body) {
    const blob = await res.blob();
    onProgress?.(blob.size, blob.size);
    return blob;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      const copy = new Uint8Array(value.byteLength);
      copy.set(value);
      chunks.push(copy);
      loaded += value.byteLength;
      onProgress?.(loaded, totalBytes > 0 ? totalBytes : loaded);
    }
  }

  const contentType = res.headers.get('content-type') || fallbackMime || 'application/octet-stream';
  return new Blob(chunks, { type: contentType });
}
