import crypto from 'crypto';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { StreamingZip64Writer } from './serverZip.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const DRIVE_ID_RE = /^[a-zA-Z0-9_-]{10,120}$/;
const RESOURCE_KEY_RE = /^[a-zA-Z0-9_-]{4,120}$/;
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const STALL_TIMEOUT_MS = 35_000;

const EXPORT_MIME_MAP: Record<
  string,
  { kind: 'document' | 'spreadsheets' | 'presentation' | 'drawings'; format: string }[]
> = {
  'application/pdf': [
    { kind: 'document', format: 'pdf' },
    { kind: 'spreadsheets', format: 'pdf' },
    { kind: 'presentation', format: 'pdf' },
    { kind: 'drawings', format: 'pdf' },
  ],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': [
    { kind: 'document', format: 'docx' },
  ],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': [
    { kind: 'spreadsheets', format: 'xlsx' },
  ],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': [
    { kind: 'presentation', format: 'pptx' },
  ],
  'text/csv': [{ kind: 'spreadsheets', format: 'csv' }],
  'text/plain': [
    { kind: 'document', format: 'txt' },
    { kind: 'presentation', format: 'txt' },
  ],
  'image/png': [{ kind: 'drawings', format: 'png' }],
};

const GOOGLE_DOC_KINDS = new Set([
  'document',
  'spreadsheets',
  'presentation',
  'drawings',
]);

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const sec = Number(headerVal);
  if (Number.isFinite(sec) && sec > 0) {
    return Math.min(sec * 1000, 30_000);
  }
  const dateMs = Date.parse(headerVal);
  if (!Number.isNaN(dateMs)) {
    const diff = dateMs - Date.now();
    if (diff > 0) return Math.min(diff, 30_000);
  }
  return null;
}

async function fetchWithRetry(
  url: string,
  init: RequestInit & { signal: AbortSignal },
  maxAttempts = 4
): Promise<globalThis.Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (init.signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      const res = await fetch(url, init);
      if (!RETRYABLE_STATUSES.has(res.status) || attempt === maxAttempts - 1) {
        return res;
      }
      const retryAfter = parseRetryAfterMs(res.headers.get('retry-after'));
      const backoff = retryAfter ?? Math.min(12_000, 800 * Math.pow(2, attempt)) + Math.random() * 350;
      try {
        await res.body?.cancel();
      } catch {
        // Ignore cancel errors
      }
      await sleepWithSignal(backoff, init.signal);
    } catch (err) {
      if (init.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        throw err;
      }
      lastError = err;
      if (attempt === maxAttempts - 1) {
        throw err;
      }
      const backoff = Math.min(12_000, 800 * Math.pow(2, attempt)) + Math.random() * 350;
      await sleepWithSignal(backoff, init.signal);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Upstream request failed.');
}

async function readChunkWithStallTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  stallMs: number,
  signal: AbortSignal
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('Upstream stream stalled.'));
        }, stallMs);
        if (signal.aborted) {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        }
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function inferMimeFromUrl(url: string): string {
  if (/drive\.google\.com\/(?:drive\/(?:u\/\d+\/)?)?folders\//i.test(url)) {
    return FOLDER_MIME;
  }
  if (/docs\.google\.com\/document\//i.test(url)) {
    return 'application/vnd.google-apps.document';
  }
  if (/docs\.google\.com\/spreadsheets\//i.test(url)) {
    return 'application/vnd.google-apps.spreadsheet';
  }
  if (/docs\.google\.com\/presentation\//i.test(url)) {
    return 'application/vnd.google-apps.presentation';
  }
  if (/docs\.google\.com\/drawings\//i.test(url)) {
    return 'application/vnd.google-apps.drawing';
  }
  if (/docs\.google\.com\/forms\//i.test(url)) {
    return 'application/vnd.google-apps.form';
  }
  return 'application/octet-stream';
}

function inferDocKind(mimeType?: string): 'document' | 'spreadsheets' | 'presentation' | 'drawings' | null {
  switch (mimeType) {
    case 'application/vnd.google-apps.document':
      return 'document';
    case 'application/vnd.google-apps.spreadsheet':
      return 'spreadsheets';
    case 'application/vnd.google-apps.presentation':
      return 'presentation';
    case 'application/vnd.google-apps.drawing':
      return 'drawings';
    default:
      return null;
  }
}

interface ParsedPublicItem {
  id: string;
  name: string;
  mimeType: string;
  size?: number;
  webViewLink: string;
  thumbnailLink?: string;
  modifiedTime?: string;
  modifiedDisplay?: string;
}

interface IvdFileMetadata {
  size?: number;
  modifiedTime?: string;
}

async function fetchDriveIvdMetadata(
  folderId: string,
  resourceKey: string | undefined,
  parentSignal: AbortSignal
): Promise<Map<string, IvdFileMetadata>> {
  const result = new Map<string, IvdFileMetadata>();
  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), 3500);
  const onParentAbort = () => timeoutController.abort();
  parentSignal.addEventListener('abort', onParentAbort, { once: true });

  try {
    const url = new URL(`https://drive.google.com/drive/folders/${encodeURIComponent(folderId)}`);
    if (resourceKey) {
      url.searchParams.set('resourcekey', resourceKey);
    }

    const res = await fetch(url.toString(), {
      redirect: 'follow',
      signal: timeoutController.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
      },
    });

    if (!res.ok || res.url.includes('accounts.google.com')) {
      return result;
    }

    const html = await res.text();
    const match = html.match(/window\['_DRIVE_ivd'\]\s*=\s*(['"])([\s\S]*?)\1\s*;/);
    if (!match?.[2]) {
      return result;
    }

    // Decode JS hex/quote/slash escapes while keeping valid JSON \uXXXX intact
    const decoded = match[2]
      .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16))
      )
      .replace(/\\\//g, '/')
      .replace(/\\"/g, '"')
      .replace(/\\'/g, "'");

    const parsed = JSON.parse(decoded) as unknown;
    if (!Array.isArray(parsed)) return result;

    const visitEntries = (node: unknown) => {
      if (!Array.isArray(node)) return;
      if (
        node.length >= 14 &&
        typeof node[0] === 'string' &&
        DRIVE_ID_RE.test(node[0])
      ) {
        const id = node[0];
        const rawSize = node[13];
        const sizeNum =
          typeof rawSize === 'number'
            ? rawSize
            : typeof rawSize === 'string' && /^\d+$/.test(rawSize)
              ? Number(rawSize)
              : undefined;
        const rawTime = node[9] ?? node[10];
        const timeNum = typeof rawTime === 'number' && rawTime > 1_000_000_000_000 ? rawTime : undefined;

        const meta: IvdFileMetadata = {};
        if (sizeNum !== undefined && Number.isFinite(sizeNum) && sizeNum >= 0) {
          meta.size = sizeNum;
        }
        if (timeNum !== undefined) {
          meta.modifiedTime = new Date(timeNum).toISOString();
        }
        if (meta.size !== undefined || meta.modifiedTime !== undefined) {
          result.set(id, meta);
        }
        return;
      }

      for (const child of node) {
        if (Array.isArray(child)) {
          visitEntries(child);
        }
      }
    };

    visitEntries(parsed);
  } catch {
    // Non-fatal: embeddedfolderview still lists all files cleanly
  } finally {
    clearTimeout(timer);
    parentSignal.removeEventListener('abort', onParentAbort);
  }

  return result;
}

function parseContentRangeTotal(contentRange: string | null): number | null {
  if (!contentRange) return null;
  const match = contentRange.match(/\/(\d+)\s*$/);
  if (!match?.[1]) return null;
  const total = Number(match[1]);
  return Number.isFinite(total) && total >= 0 ? total : null;
}

async function probePublicFileSize(
  fileId: string,
  resourceKey: string | undefined,
  parentSignal: AbortSignal
): Promise<number | null> {
  const probeController = new AbortController();
  const timer = setTimeout(() => probeController.abort(), 8000);
  const onParentAbort = () => probeController.abort();
  parentSignal.addEventListener('abort', onParentAbort, { once: true });

  try {
    const url = buildPublicDownloadUrl(fileId, resourceKey);
    const headRes = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      signal: probeController.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; DriveFetch/1.0)',
      },
    });

    const headCt = headRes.headers.get('content-type') || '';
    const headLen = headRes.headers.get('content-length');
    if (
      headRes.ok &&
      !headCt.includes('text/html') &&
      headLen &&
      /^\d+$/.test(headLen)
    ) {
      return Number(headLen);
    }

    // Fallback for >100 MB virus-scan interstitials or servers rejecting HEAD
    const rangeRes = await fetchPublicFileWithConfirm(
      fileId,
      resourceKey,
      probeController.signal,
      'bytes=0-0'
    );
    try {
      await rangeRes.body?.cancel();
    } catch {
      // Ignore cancel errors
    }

    const totalFromRange = parseContentRangeTotal(rangeRes.headers.get('content-range'));
    if (totalFromRange !== null) {
      return totalFromRange;
    }

    const rangeCt = rangeRes.headers.get('content-type') || '';
    const rangeLen = rangeRes.headers.get('content-length');
    if (
      rangeRes.ok &&
      rangeRes.status !== 206 &&
      !rangeCt.includes('text/html') &&
      rangeLen &&
      /^\d+$/.test(rangeLen)
    ) {
      return Number(rangeLen);
    }
  } catch {
    // Ignore per-file probe errors
  } finally {
    clearTimeout(timer);
    parentSignal.removeEventListener('abort', onParentAbort);
  }

  return null;
}

function parseEmbeddedFolderHtml(html: string, folderId: string) {
  const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
  const rawTitle = titleMatch ? decodeHtmlEntities(titleMatch[1]).trim() : '';
  const folderName =
    rawTitle && rawTitle !== 'Google Drive' && rawTitle !== 'Error'
      ? rawTitle
      : `Folder ${folderId.slice(0, 8)}`;

  const chunks = html.split('<div class="flip-entry"').slice(1);
  const items: ParsedPublicItem[] = [];

  for (const chunk of chunks) {
    const idMatch = chunk.match(/id="entry-([a-zA-Z0-9_-]+)"/);
    if (!idMatch?.[1]) continue;
    const id = idMatch[1];

    const hrefMatch = chunk.match(/<a\s+href="([^"]+)"/i);
    const webViewLink = hrefMatch?.[1]
      ? decodeHtmlEntities(hrefMatch[1])
      : `https://drive.google.com/file/d/${id}/view`;

    const thumbMatch = chunk.match(
      /<div class="flip-entry-thumb">\s*<img[^>]+src="([^"]+)"/i
    );
    const thumbnailLink = thumbMatch?.[1] ? decodeHtmlEntities(thumbMatch[1]) : undefined;

    const iconMimeMatch = chunk.match(
      /drive-thirdparty\.googleusercontent\.com\/\d+\/type\/([^"&?]+)/i
    );
    let mimeType = iconMimeMatch?.[1]
      ? decodeURIComponent(decodeHtmlEntities(iconMimeMatch[1]))
      : '';

    if (!mimeType) {
      mimeType = inferMimeFromUrl(webViewLink);
    }

    if (/\/folders\//i.test(webViewLink)) {
      mimeType = FOLDER_MIME;
    }

    const titleEntryMatch = chunk.match(/<div class="flip-entry-title">([\s\S]*?)<\/div>/i);
    const name = titleEntryMatch?.[1]
      ? decodeHtmlEntities(titleEntryMatch[1].replace(/<[^>]+>/g, '')).trim()
      : id;

    const modMatch = chunk.match(
      /<div class="flip-entry-last-modified">\s*<div>([\s\S]*?)<\/div>/i
    );
    const modifiedDisplay = modMatch?.[1]
      ? decodeHtmlEntities(modMatch[1].replace(/<[^>]+>/g, '')).trim()
      : undefined;

    items.push({
      id,
      name,
      mimeType,
      webViewLink,
      thumbnailLink,
      modifiedDisplay,
    });
  }

  return { folderName, items };
}

function sanitizeAttachmentFilename(name: string): string {
  const cleaned = name
    .replace(/[\r\n"\\]/g, '_')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .trim();
  return cleaned || 'download';
}

function sanitizeZipEntryPath(rawPath: string): string {
  const parts = rawPath
    .split('/')
    .map((seg) => seg.trim())
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .map((seg) => seg.replace(/[<>:"\\|?*\x00-\x1f]/g, '_'));
  return parts.join('/') || 'file';
}

function buildContentDisposition(filename: string): string {
  const safe = sanitizeAttachmentFilename(filename);
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_');
  const encoded = encodeURIComponent(safe);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function buildPublicDownloadUrl(fileId: string, resourceKey?: string): string {
  const url = new URL('https://drive.usercontent.google.com/download');
  url.searchParams.set('id', fileId);
  url.searchParams.set('export', 'download');
  url.searchParams.set('confirm', 't');
  if (resourceKey) {
    url.searchParams.set('resourcekey', resourceKey);
  }
  return url.toString();
}

function buildPublicExportUrl(
  fileId: string,
  kind: 'document' | 'spreadsheets' | 'presentation' | 'drawings',
  format: string
): string {
  if (kind === 'drawings') {
    const url = new URL(
      `https://docs.google.com/drawings/d/${encodeURIComponent(fileId)}/export/${encodeURIComponent(format)}`
    );
    return url.toString();
  }
  const url = new URL(`https://docs.google.com/${kind}/d/${encodeURIComponent(fileId)}/export`);
  url.searchParams.set('format', format);
  return url.toString();
}

function extractCookiesHeader(res: globalThis.Response): string | undefined {
  const headersObj = res.headers as unknown as { getSetCookie?: () => string[] };
  if (typeof headersObj.getSetCookie === 'function') {
    const cookies = headersObj.getSetCookie();
    if (cookies.length > 0) {
      return cookies.map((c) => c.split(';')[0]).join('; ');
    }
  }
  const single = res.headers.get('set-cookie');
  if (single) {
    return single.split(';')[0];
  }
  return undefined;
}

async function fetchPublicFileWithConfirm(
  fileId: string,
  resourceKey: string | undefined,
  signal: AbortSignal,
  rangeHeader?: string
): Promise<globalThis.Response> {
  const primaryUrl = buildPublicDownloadUrl(fileId, resourceKey);
  const headers: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (compatible; DriveFetch/1.0)',
  };
  if (rangeHeader) {
    headers['Range'] = rangeHeader;
  }

  const res = await fetchWithRetry(primaryUrl, {
    redirect: 'follow',
    signal,
    headers,
  });

  const ct = res.headers.get('content-type') || '';
  const contentDisp = res.headers.get('content-disposition') || '';
  if (!ct.includes('text/html') || contentDisp.toLowerCase().includes('attachment')) {
    return res;
  }

  const html = await res.text();
  if (
    res.url.includes('accounts.google.com') ||
    html.includes('accounts.google.com/ServiceLogin')
  ) {
    return new globalThis.Response(null, { status: 403, statusText: 'Requires authentication' });
  }

  const actionMatch = html.match(
    /action="(https:\/\/drive\.usercontent\.google\.com\/download[^"]*)"/i
  );
  const confirmUrl = new URL(
    actionMatch?.[1] || 'https://drive.usercontent.google.com/download'
  );
  confirmUrl.searchParams.set('id', fileId);
  confirmUrl.searchParams.set('export', 'download');

  // Extract all hidden form fields (confirm, uuid, at, etc.)
  const hiddenInputs = html.matchAll(
    /<input[^>]*type=["']hidden["'][^>]*name=["']([^"']+)["'][^>]*value=["']([^"']*)["'][^>]*>/gi
  );
  let hasConfirmToken = false;
  for (const m of hiddenInputs) {
    const name = m[1];
    const value = decodeHtmlEntities(m[2]);
    if (name && value) {
      confirmUrl.searchParams.set(name, value);
      if (name === 'confirm' || name === 'uuid') hasConfirmToken = true;
    }
  }

  const uuidMatch = html.match(/name=["']uuid["']\s+value=["']([a-zA-Z0-9_-]+)["']/i);
  const confirmMatch = html.match(/name=["']confirm["']\s+value=["']([a-zA-Z0-9_-]+)["']/i);
  if (uuidMatch?.[1]) {
    confirmUrl.searchParams.set('uuid', uuidMatch[1]);
    hasConfirmToken = true;
  }
  if (confirmMatch?.[1]) {
    confirmUrl.searchParams.set('confirm', confirmMatch[1]);
    hasConfirmToken = true;
  }

  if (hasConfirmToken) {
    if (!confirmUrl.searchParams.get('confirm')) {
      confirmUrl.searchParams.set('confirm', 't');
    }
    if (resourceKey) {
      confirmUrl.searchParams.set('resourcekey', resourceKey);
    }

    const confirmHeaders: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0 (compatible; DriveFetch/1.0)',
    };
    const cookieHeader = extractCookiesHeader(res);
    if (cookieHeader) {
      confirmHeaders['Cookie'] = cookieHeader;
    }
    if (rangeHeader) {
      confirmHeaders['Range'] = rangeHeader;
    }

    return fetchWithRetry(confirmUrl.toString(), {
      redirect: 'follow',
      signal,
      headers: confirmHeaders,
    });
  }

  const looksLikeDriveInterstitial =
    html.includes('uc-download-link') ||
    html.includes('id="download-form"') ||
    html.includes('Google Drive - Quota exceeded') ||
    html.includes('Virus scan warning');

  if (!looksLikeDriveInterstitial && res.status === 200) {
    return new globalThis.Response(html, {
      status: 200,
      headers: res.headers,
    });
  }

  return new globalThis.Response(html, {
    status: res.status === 200 ? 403 : res.status,
    headers: res.headers,
  });
}

async function openUpstreamFileResponse(params: {
  fileId: string;
  resourceKey?: string;
  exportMime?: string;
  sourceMime?: string;
  authHeader?: string;
  rangeHeader?: string;
  signal: AbortSignal;
}): Promise<globalThis.Response> {
  const { fileId, resourceKey, exportMime, sourceMime, authHeader, rangeHeader, signal } = params;

  if (authHeader) {
    const headers: Record<string, string> = {
      Authorization: authHeader,
    };
    if (resourceKey) {
      headers['X-Goog-Drive-Resource-Keys'] = `${fileId}/${resourceKey}`;
    }
    if (rangeHeader && !exportMime) {
      headers['Range'] = rangeHeader;
    }

    if (exportMime) {
      const qs = new URLSearchParams({ mimeType: exportMime });
      return fetchWithRetry(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?${qs}`,
        { headers, signal }
      );
    }

    const qs = new URLSearchParams({
      alt: 'media',
      supportsAllDrives: 'true',
      acknowledgeAbuse: 'true',
    });
    return fetchWithRetry(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?${qs}`,
      { headers, signal }
    );
  }

  if (exportMime) {
    const candidates = EXPORT_MIME_MAP[exportMime];
    if (!candidates || candidates.length === 0) {
      return new globalThis.Response(JSON.stringify({ error: 'Unsupported export format.' }), {
        status: 400,
      });
    }
    const preferredKind = inferDocKind(sourceMime);
    const ordered = preferredKind
      ? [
          ...candidates.filter((c) => c.kind === preferredKind),
          ...candidates.filter((c) => c.kind !== preferredKind),
        ]
      : candidates;

    for (const candidate of ordered) {
      if (!GOOGLE_DOC_KINDS.has(candidate.kind)) continue;
      const url = buildPublicExportUrl(fileId, candidate.kind, candidate.format);
      const attempt = await fetchWithRetry(url, {
        redirect: 'follow',
        signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; DriveFetch/1.0)',
        },
      });
      if (attempt.ok && !attempt.url.includes('accounts.google.com')) {
        return attempt;
      }
      if (
        attempt.url.includes('accounts.google.com') ||
        attempt.status === 401 ||
        attempt.status === 403
      ) {
        return new globalThis.Response(null, { status: 403 });
      }
    }
    return new globalThis.Response(null, { status: 404 });
  }

  return fetchPublicFileWithConfirm(fileId, resourceKey, signal, rangeHeader);
}

interface ZipSessionFileInput {
  id: string;
  zipPath: string;
  resourceKey?: string;
  exportMime?: string;
  sourceMime?: string;
  size?: number | null;
}

interface ZipSessionTaskStatus {
  id: string;
  zipPath: string;
  totalBytes: number;
  loadedBytes: number;
  status: 'queued' | 'downloading' | 'completed' | 'failed' | 'skipped' | 'cancelled';
  error?: string;
  retries: number;
}

interface ZipSpeedPoint {
  elapsedSec: number;
  label: string;
  speedBps: number;
  speedKBps: number;
  bytesDownloaded: number;
}

interface ZipSession {
  id: string;
  archiveName: string;
  authHeader?: string;
  files: ZipSessionFileInput[];
  phase: 'pending' | 'downloading' | 'finalizing' | 'done' | 'cancelled' | 'error';
  startedAt: number;
  lastUpdatedAt: number;
  bytesDownloaded: number;
  totalBytes: number;
  completedCount: number;
  failedCount: number;
  activeFileName: string;
  currentSpeedBps: number;
  speedHistory: ZipSpeedPoint[];
  tasks: ZipSessionTaskStatus[];
  errorMessage?: string;
  controller: AbortController;
  streamStarted: boolean;
}

const zipSessions = new Map<string, ZipSession>();

// Sweep expired sessions every 2 minutes
setInterval(() => {
  const now = Date.now();
  for (const [id, session] of zipSessions.entries()) {
    const ttl =
      session.phase === 'done' || session.phase === 'cancelled' || session.phase === 'error'
        ? 5 * 60 * 1000
        : 30 * 60 * 1000;
    if (now - session.lastUpdatedAt > ttl) {
      session.controller.abort();
      session.authHeader = undefined;
      zipSessions.delete(id);
    }
  }
}, 2 * 60 * 1000);

async function startServer() {
  const app = express();
  app.disable('x-powered-by');

  // Lightweight network connectivity heartbeat for offline/reconnect detection
  app.get('/api/health', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, ts: Date.now() });
  });

  // Public Google Drive folder listing endpoint
  app.get('/api/public/folder/:folderId', async (req: Request, res: Response) => {
    const folderId = String(req.params.folderId || '');
    const rawResourceKey = typeof req.query.resourceKey === 'string' ? req.query.resourceKey : undefined;

    if (!DRIVE_ID_RE.test(folderId)) {
      res.status(400).json({ error: 'Invalid Google Drive folder ID.' });
      return;
    }
    if (rawResourceKey && !RESOURCE_KEY_RE.test(rawResourceKey)) {
      res.status(400).json({ error: 'Invalid resource key.' });
      return;
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const target = new URL('https://drive.google.com/embeddedfolderview');
      target.searchParams.set('id', folderId);
      if (rawResourceKey) {
        target.searchParams.set('resourcekey', rawResourceKey);
      }

      const [upstream, ivdMap] = await Promise.all([
        fetchWithRetry(target.toString(), {
          redirect: 'follow',
          signal: controller.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; DriveFetch/1.0)',
            Accept: 'text/html,application/xhtml+xml',
          },
        }),
        fetchDriveIvdMetadata(folderId, rawResourceKey, controller.signal),
      ]);

      if (upstream.url.includes('accounts.google.com') || upstream.status === 401 || upstream.status === 403) {
        res.status(403).json({
          requiresAuth: true,
          error:
            'This folder is private or restricted. Sign in with Google to access folders shared with your account.',
        });
        return;
      }

      if (upstream.status === 404) {
        res.status(404).json({
          requiresAuth: false,
          error: 'Folder not found. Check that the link is valid and shared.',
        });
        return;
      }

      if (!upstream.ok) {
        res.status(upstream.status).json({
          requiresAuth: false,
          error: `Google Drive returned HTTP ${upstream.status}.`,
        });
        return;
      }

      const html = await upstream.text();
      if (
        !html.includes('flip-contents') &&
        (html.includes('accounts.google.com') || html.includes('Sign in'))
      ) {
        res.status(403).json({
          requiresAuth: true,
          error:
            'This folder is private or restricted. Sign in with Google to access folders shared with your account.',
        });
        return;
      }

      const { folderName, items } = parseEmbeddedFolderHtml(html, folderId);

      for (const item of items) {
        const meta = ivdMap.get(item.id);
        if (!meta) continue;
        if (
          meta.size !== undefined &&
          item.mimeType !== FOLDER_MIME &&
          !item.mimeType.startsWith('application/vnd.google-apps.')
        ) {
          item.size = meta.size;
        }
        if (meta.modifiedTime && !item.modifiedTime) {
          item.modifiedTime = meta.modifiedTime;
        }
      }

      res.json({
        folder: {
          id: folderId,
          name: folderName,
          webViewLink: `https://drive.google.com/drive/folders/${folderId}`,
          resourceKey: rawResourceKey,
        },
        items,
      });
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      console.error('Public folder fetch error:', err);
      res.status(502).json({
        error: 'Unable to reach Google Drive for this public folder.',
      });
    }
  });

  // Progressive batch size resolver for public binary files (>50th item or nested subfolders)
  app.post(
    '/api/public/sizes',
    express.json({ limit: '512kb' }),
    async (req: Request, res: Response) => {
      const body = req.body as { items?: unknown };
      if (!Array.isArray(body?.items) || body.items.length === 0) {
        res.json({ sizes: {} });
        return;
      }

      const queue: Array<{ id: string; resourceKey?: string }> = [];
      for (const raw of body.items.slice(0, 60)) {
        if (!raw || typeof raw !== 'object') continue;
        const rec = raw as Record<string, unknown>;
        const id = typeof rec.id === 'string' ? rec.id : '';
        const resourceKey = typeof rec.resourceKey === 'string' ? rec.resourceKey : undefined;
        if (!DRIVE_ID_RE.test(id)) continue;
        if (resourceKey && !RESOURCE_KEY_RE.test(resourceKey)) continue;
        queue.push({ id, resourceKey });
      }

      if (queue.length === 0) {
        res.json({ sizes: {} });
        return;
      }

      const controller = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });

      const sizes: Record<string, number> = {};
      let cursor = 0;
      const concurrency = Math.min(12, queue.length);

      const worker = async () => {
        while (!controller.signal.aborted) {
          const idx = cursor++;
          if (idx >= queue.length) return;
          const entry = queue[idx];
          const size = await probePublicFileSize(entry.id, entry.resourceKey, controller.signal);
          if (size !== null) {
            sizes[entry.id] = size;
          }
        }
      };

      try {
        await Promise.all(Array.from({ length: concurrency }, () => worker()));
        if (!res.headersSent && !res.writableEnded) {
          res.json({ sizes });
        }
      } catch {
        if (!res.headersSent && !res.writableEnded) {
          res.json({ sizes });
        }
      }
    }
  );

  // Public Google Drive file download / export / preview / 2+ GB direct stream endpoint
  app.get('/api/public/file/:fileId', async (req: Request, res: Response) => {
    req.setTimeout(0);
    res.setTimeout(0);

    const fileId = String(req.params.fileId || '');
    const rawResourceKey = typeof req.query.resourceKey === 'string' ? req.query.resourceKey : undefined;
    const exportMime = typeof req.query.exportMime === 'string' ? req.query.exportMime : undefined;
    const sourceMime = typeof req.query.sourceMime === 'string' ? req.query.sourceMime : undefined;
    const isAttachment = req.query.download === '1';
    const rawFilename = typeof req.query.filename === 'string' ? req.query.filename : undefined;
    const rawMaxBytes = typeof req.query.maxBytes === 'string' ? Number(req.query.maxBytes) : 0;
    const maxBytes =
      Number.isFinite(rawMaxBytes) && rawMaxBytes > 0 ? Math.min(rawMaxBytes, 2 * 1024 * 1024) : 0;

    if (!DRIVE_ID_RE.test(fileId)) {
      res.status(400).json({ error: 'Invalid Google Drive file ID.' });
      return;
    }
    if (rawResourceKey && !RESOURCE_KEY_RE.test(rawResourceKey)) {
      res.status(400).json({ error: 'Invalid resource key.' });
      return;
    }
    if (exportMime && !EXPORT_MIME_MAP[exportMime]) {
      res.status(400).json({ error: 'Unsupported export format requested.' });
      return;
    }

    const controller = new AbortController();
    req.on('close', () => controller.abort());

    const clientRange = !maxBytes && !exportMime ? req.headers.range : undefined;

    try {
      const upstream = await openUpstreamFileResponse({
        fileId,
        resourceKey: rawResourceKey,
        exportMime,
        sourceMime,
        rangeHeader: clientRange,
        signal: controller.signal,
      });

      if (upstream.url.includes('accounts.google.com') || upstream.status === 401 || upstream.status === 403) {
        res.status(403).json({
          requiresAuth: true,
          error: 'This file is private or rate-limited. Sign in with Google to download it.',
        });
        return;
      }

      if (!upstream.ok) {
        res.status(upstream.status).json({
          error: `Google Drive returned HTTP ${upstream.status} while fetching file.`,
        });
        return;
      }

      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      const contentLength = upstream.headers.get('content-length');
      const contentRange = upstream.headers.get('content-range');
      const expectedTotalBytes = contentLength ? Number(contentLength) : 0;

      res.status(upstream.status === 206 ? 206 : 200);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'no-store');
      if (!exportMime && !maxBytes) {
        res.setHeader('Accept-Ranges', 'bytes');
      }
      if (contentRange) {
        res.setHeader('Content-Range', contentRange);
      }
      if (contentLength && !maxBytes) {
        res.setHeader('Content-Length', contentLength);
      }
      if (isAttachment && rawFilename) {
        res.setHeader('Content-Disposition', buildContentDisposition(rawFilename));
      }
      if (maxBytes && contentLength && Number(contentLength) > maxBytes) {
        res.setHeader('X-Preview-Truncated', 'true');
      }

      if (!upstream.body) {
        const buf = Buffer.from(await upstream.arrayBuffer());
        res.send(maxBytes ? buf.subarray(0, maxBytes) : buf);
        return;
      }

      let currentReader: ReadableStreamDefaultReader<Uint8Array> | null = upstream.body.getReader();
      let sent = 0;
      let resumeAttempts = 0;

      while (currentReader) {
        try {
          const { done, value } = await readChunkWithStallTimeout(
            currentReader,
            STALL_TIMEOUT_MS,
            controller.signal
          );
          if (done) {
            currentReader = null;
            // If upstream closed early before expected Content-Length, resume seamlessly via Range
            if (
              !maxBytes &&
              !exportMime &&
              !clientRange &&
              expectedTotalBytes > 0 &&
              sent < expectedTotalBytes &&
              resumeAttempts < 4 &&
              !controller.signal.aborted
            ) {
              resumeAttempts++;
              await sleepWithSignal(700 * resumeAttempts, controller.signal);
              const resumed = await openUpstreamFileResponse({
                fileId,
                resourceKey: rawResourceKey,
                rangeHeader: `bytes=${sent}-`,
                signal: controller.signal,
              });
              if (resumed.status === 206 && resumed.body) {
                currentReader = resumed.body.getReader();
                continue;
              }
            }
            break;
          }
          if (!value) continue;

          if (maxBytes && sent + value.byteLength >= maxBytes) {
            const remaining = maxBytes - sent;
            if (remaining > 0) {
              res.write(Buffer.from(value.subarray(0, remaining)));
            }
            await currentReader.cancel();
            controller.abort();
            currentReader = null;
            break;
          }

          sent += value.byteLength;
          const canContinue = res.write(Buffer.from(value));
          if (!canContinue) {
            await new Promise<void>((resolve) => res.once('drain', resolve));
          }
        } catch (streamErr) {
          try {
            await currentReader?.cancel();
          } catch {
            // Ignore cancel errors
          }
          currentReader = null;
          if (
            controller.signal.aborted ||
            maxBytes ||
            exportMime ||
            clientRange ||
            sent <= 0 ||
            resumeAttempts >= 4
          ) {
            throw streamErr;
          }
          resumeAttempts++;
          await sleepWithSignal(900 * resumeAttempts, controller.signal);
          const resumed = await openUpstreamFileResponse({
            fileId,
            resourceKey: rawResourceKey,
            rangeHeader: `bytes=${sent}-`,
            signal: controller.signal,
          });
          if (resumed.status === 206 && resumed.body) {
            currentReader = resumed.body.getReader();
          } else {
            throw streamErr;
          }
        }
      }

      if (!res.writableEnded) {
        res.end();
      }
    } catch (err: unknown) {
      if (controller.signal.aborted) {
        if (!res.writableEnded) res.end();
        return;
      }
      console.error('Public file download error:', err);
      if (!res.headersSent) {
        res.status(502).json({ error: 'Failed to stream file from Google Drive.' });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Create a Smart Streaming ZIP64 session for 2+ GB folder/archive downloads
  app.post(
    '/api/download/zip-session',
    express.json({ limit: '4mb' }),
    (req: Request, res: Response) => {
      if (zipSessions.size >= 30) {
        const oldestKey = zipSessions.keys().next().value;
        if (oldestKey) {
          const old = zipSessions.get(oldestKey);
          old?.controller.abort();
          zipSessions.delete(oldestKey);
        }
      }

      const body = req.body as {
        archiveName?: unknown;
        files?: unknown;
      };

      if (!Array.isArray(body?.files) || body.files.length === 0 || body.files.length > 5000) {
        res.status(400).json({ error: 'Invalid file manifest for streaming ZIP.' });
        return;
      }

      const cleanFiles: ZipSessionFileInput[] = [];
      for (const entry of body.files) {
        if (!entry || typeof entry !== 'object') {
          res.status(400).json({ error: 'Malformed file entry.' });
          return;
        }
        const f = entry as Record<string, unknown>;
        const id = typeof f.id === 'string' ? f.id : '';
        const zipPath = typeof f.zipPath === 'string' ? sanitizeZipEntryPath(f.zipPath) : '';
        const resourceKey = typeof f.resourceKey === 'string' ? f.resourceKey : undefined;
        const exportMime = typeof f.exportMime === 'string' ? f.exportMime : undefined;
        const sourceMime = typeof f.sourceMime === 'string' ? f.sourceMime : undefined;
        const size = typeof f.size === 'number' && Number.isFinite(f.size) ? f.size : null;

        if (!DRIVE_ID_RE.test(id) || !zipPath) {
          res.status(400).json({ error: 'Invalid Drive file ID or path.' });
          return;
        }
        if (resourceKey && !RESOURCE_KEY_RE.test(resourceKey)) {
          res.status(400).json({ error: 'Invalid resource key.' });
          return;
        }
        if (exportMime && !EXPORT_MIME_MAP[exportMime]) {
          res.status(400).json({ error: 'Unsupported export format.' });
          return;
        }

        cleanFiles.push({ id, zipPath, resourceKey, exportMime, sourceMime, size });
      }

      const rawAuth = req.headers.authorization;
      const authHeader =
        typeof rawAuth === 'string' && rawAuth.startsWith('Bearer ') ? rawAuth : undefined;
      const archiveName = sanitizeAttachmentFilename(
        typeof body.archiveName === 'string' ? body.archiveName : 'google-drive-folder'
      );

      const sessionId = crypto.randomBytes(24).toString('hex');
      const now = Date.now();
      const totalEstimatedBytes = cleanFiles.reduce((acc, f) => acc + (f.size || 0), 0);

      const session: ZipSession = {
        id: sessionId,
        archiveName,
        authHeader,
        files: cleanFiles,
        phase: 'pending',
        startedAt: now,
        lastUpdatedAt: now,
        bytesDownloaded: 0,
        totalBytes: totalEstimatedBytes,
        completedCount: 0,
        failedCount: 0,
        activeFileName: cleanFiles[0]?.zipPath || '',
        currentSpeedBps: 0,
        speedHistory: [
          {
            elapsedSec: 0,
            label: '0s',
            speedBps: 0,
            speedKBps: 0,
            bytesDownloaded: 0,
          },
        ],
        tasks: cleanFiles.map((f) => ({
          id: `${f.id}:${f.zipPath}`,
          zipPath: f.zipPath,
          totalBytes: f.size || 0,
          loadedBytes: 0,
          status: 'queued',
          retries: 0,
        })),
        controller: new AbortController(),
        streamStarted: false,
      };

      zipSessions.set(sessionId, session);
      res.json({ sessionId });
    }
  );

  // Poll live progress & throughput telemetry for a streaming ZIP64 session
  app.get('/api/download/zip-session/:sessionId/status', (req: Request, res: Response) => {
    const session = zipSessions.get(String(req.params.sessionId || ''));
    if (!session) {
      res.status(404).json({ error: 'Download session not found or expired.' });
      return;
    }

    res.json({
      id: session.id,
      archiveName: session.archiveName,
      phase: session.phase,
      startedAt: session.startedAt,
      bytesDownloaded: session.bytesDownloaded,
      totalBytes: session.totalBytes,
      completedCount: session.completedCount,
      failedCount: session.failedCount,
      activeFileName: session.activeFileName,
      currentSpeedBps: session.currentSpeedBps,
      speedHistory: session.speedHistory,
      tasks: session.tasks,
      errorMessage: session.errorMessage,
    });
  });

  // Cancel an active streaming ZIP64 session
  app.post('/api/download/zip-session/:sessionId/cancel', (req: Request, res: Response) => {
    const session = zipSessions.get(String(req.params.sessionId || ''));
    if (!session) {
      res.status(404).json({ error: 'Download session not found.' });
      return;
    }
    session.phase = 'cancelled';
    session.currentSpeedBps = 0;
    session.authHeader = undefined;
    session.lastUpdatedAt = Date.now();
    session.controller.abort();
    res.json({ ok: true });
  });

  // Stream a 2+ GB ZIP64 archive directly to the browser download manager (0-RAM-spike)
  app.get('/api/download/zip/:sessionId', async (req: Request, res: Response) => {
    req.setTimeout(0);
    res.setTimeout(0);

    const session = zipSessions.get(String(req.params.sessionId || ''));
    if (!session) {
      res.status(404).json({ error: 'Download session not found or expired.' });
      return;
    }

    if (req.method === 'HEAD') {
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', buildContentDisposition(`${session.archiveName}.zip`));
      res.status(200).end();
      return;
    }

    if (session.streamStarted) {
      res.status(409).json({ error: 'This streaming ZIP session has already started.' });
      return;
    }

    session.streamStarted = true;
    session.phase = 'downloading';
    session.startedAt = Date.now();
    session.lastUpdatedAt = session.startedAt;

    res.status(200);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', buildContentDisposition(`${session.archiveName}.zip`));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Accel-Buffering', 'no');

    req.on('close', () => {
      if (session.phase === 'downloading' || session.phase === 'finalizing') {
        session.phase = 'cancelled';
        session.currentSpeedBps = 0;
        session.authHeader = undefined;
        session.controller.abort();
      }
    });

    const writer = new StreamingZip64Writer(res);
    const byteWindow: Array<{ ts: number; bytes: number }> = [
      { ts: session.startedAt, bytes: 0 },
    ];

    const speedSampler = setInterval(() => {
      if (session.phase !== 'downloading' || session.controller.signal.aborted) return;
      const now = Date.now();
      session.lastUpdatedAt = now;
      byteWindow.push({ ts: now, bytes: session.bytesDownloaded });
      while (byteWindow.length > 2 && now - byteWindow[0].ts > 1600) {
        byteWindow.shift();
      }
      const anchor = byteWindow[0];
      const dtSec = (now - anchor.ts) / 1000;
      const speedBps =
        dtSec >= 0.15 ? Math.max(0, (session.bytesDownloaded - anchor.bytes) / dtSec) : 0;
      session.currentSpeedBps = speedBps;

      const elapsedSec = Math.max(0.5, Number(((now - session.startedAt) / 1000).toFixed(1)));
      session.speedHistory.push({
        elapsedSec,
        label: `${Math.round(elapsedSec)}s`,
        speedBps: Math.round(speedBps),
        speedKBps: Number((speedBps / 1024).toFixed(1)),
        bytesDownloaded: session.bytesDownloaded,
      });
      if (session.speedHistory.length > 45) {
        session.speedHistory.shift();
      }
    }, 500);

    const failedLogs: string[] = [];

    try {
      for (let i = 0; i < session.files.length; i++) {
        if (session.controller.signal.aborted) break;

        const fileSpec = session.files[i];
        const task = session.tasks[i];
        task.status = 'downloading';
        session.activeFileName = fileSpec.zipPath;
        session.lastUpdatedAt = Date.now();

        let fileSucceeded = false;
        let lastFileErr = '';

        // Up to 2 outer retries if an entry hasn't begun writing yet
        for (let outerAttempt = 0; outerAttempt < 2 && !fileSucceeded; outerAttempt++) {
          if (session.controller.signal.aborted) break;
          if (outerAttempt > 0) {
            task.retries++;
            await sleepWithSignal(1000 * outerAttempt, session.controller.signal);
          }

          let entryWriter:
            | {
                writeChunk: (chunk: Uint8Array) => Promise<void>;
                endEntry: () => Promise<bigint>;
              }
            | null = null;
          let entryEnded = false;

          try {
            const upstream = await openUpstreamFileResponse({
              fileId: fileSpec.id,
              resourceKey: fileSpec.resourceKey,
              exportMime: fileSpec.exportMime,
              sourceMime: fileSpec.sourceMime,
              authHeader: session.authHeader,
              signal: session.controller.signal,
            });

            if (!upstream.ok || !upstream.body) {
              const errMsg =
                upstream.status === 401 || upstream.status === 403
                  ? 'Access denied or Google session expired.'
                  : `Google Drive returned HTTP ${upstream.status}.`;
              lastFileErr = errMsg;
              if (upstream.status === 401 || upstream.status === 403 || upstream.status === 404) {
                break; // Non-retryable permission/missing error
              }
              continue;
            }

            const headerLen = upstream.headers.get('content-length');
            const expectedLen = headerLen ? Number(headerLen) : fileSpec.size || 0;
            if (expectedLen > task.totalBytes) {
              const delta = expectedLen - task.totalBytes;
              task.totalBytes = expectedLen;
              session.totalBytes += delta;
            }

            entryWriter = await writer.beginEntry(fileSpec.zipPath, expectedLen || null);

            let reader: ReadableStreamDefaultReader<Uint8Array> | null = upstream.body.getReader();
            let fileLoaded = 0;
            let resumeAttempts = 0;

            while (reader) {
              try {
                const { done, value } = await readChunkWithStallTimeout(
                  reader,
                  STALL_TIMEOUT_MS,
                  session.controller.signal
                );
                if (done) {
                  reader = null;
                  if (
                    !fileSpec.exportMime &&
                    expectedLen > 0 &&
                    fileLoaded < expectedLen &&
                    resumeAttempts < 4 &&
                    !session.controller.signal.aborted
                  ) {
                    resumeAttempts++;
                    task.retries++;
                    await sleepWithSignal(800 * resumeAttempts, session.controller.signal);
                    const resumed = await openUpstreamFileResponse({
                      fileId: fileSpec.id,
                      resourceKey: fileSpec.resourceKey,
                      authHeader: session.authHeader,
                      rangeHeader: `bytes=${fileLoaded}-`,
                      signal: session.controller.signal,
                    });
                    if (resumed.status === 206 && resumed.body) {
                      reader = resumed.body.getReader();
                      continue;
                    }
                  }
                  break;
                }
                if (!value) continue;

                await entryWriter.writeChunk(value);
                fileLoaded += value.byteLength;
                task.loadedBytes = fileLoaded;
                session.bytesDownloaded += value.byteLength;
                if (fileLoaded > task.totalBytes) {
                  const extra = fileLoaded - task.totalBytes;
                  task.totalBytes = fileLoaded;
                  session.totalBytes += extra;
                }
                session.lastUpdatedAt = Date.now();
              } catch (chunkErr) {
                try {
                  await reader?.cancel();
                } catch {
                  // Ignore cancel errors
                }
                reader = null;
                if (
                  session.controller.signal.aborted ||
                  fileSpec.exportMime ||
                  fileLoaded <= 0 ||
                  resumeAttempts >= 4
                ) {
                  throw chunkErr;
                }
                resumeAttempts++;
                task.retries++;
                await sleepWithSignal(900 * resumeAttempts, session.controller.signal);
                const resumed = await openUpstreamFileResponse({
                  fileId: fileSpec.id,
                  resourceKey: fileSpec.resourceKey,
                  authHeader: session.authHeader,
                  rangeHeader: `bytes=${fileLoaded}-`,
                  signal: session.controller.signal,
                });
                if (resumed.status === 206 && resumed.body) {
                  reader = resumed.body.getReader();
                } else {
                  throw chunkErr;
                }
              }
            }

            await entryWriter.endEntry();
            entryEnded = true;
            task.status = 'completed';
            session.completedCount++;
            fileSucceeded = true;
          } catch (fileErr) {
            if (entryWriter && !entryEnded) {
              // Close the started entry cleanly so the overall ZIP archive stays valid
              try {
                await entryWriter.endEntry();
                entryEnded = true;
              } catch {
                // Ignore if client socket already disconnected
              }
              lastFileErr =
                fileErr instanceof Error ? fileErr.message : 'Stream interrupted mid-file.';
              break; // Entry already committed in stream; cannot rewrite
            }
            lastFileErr = fileErr instanceof Error ? fileErr.message : 'File fetch failed.';
          }
        }

        if (!fileSucceeded && !session.controller.signal.aborted) {
          task.status = 'failed';
          task.error = lastFileErr || 'Could not download file.';
          session.failedCount++;
          failedLogs.push(`${fileSpec.zipPath}: ${task.error}`);
        }
      }

      if (!session.controller.signal.aborted) {
        session.phase = 'finalizing';
        session.activeFileName = 'Finalizing ZIP64 central directory...';
        session.currentSpeedBps = 0;

        if (failedLogs.length > 0) {
          const reportBuf = Buffer.from(
            `Some files could not be included in this archive:\n\n${failedLogs.join('\n')}\n`,
            'utf8'
          );
          const reportEntry = await writer.beginEntry('_download_errors.txt', reportBuf.length);
          await reportEntry.writeChunk(reportBuf);
          await reportEntry.endEntry();
        }

        await writer.finalize();
        session.phase = 'done';
        session.activeFileName = `${session.archiveName}.zip`;
        session.lastUpdatedAt = Date.now();
        if (!res.writableEnded) {
          res.end();
        }
      }
    } catch (err: unknown) {
      if (!session.controller.signal.aborted) {
        session.phase = 'error';
        session.errorMessage =
          err instanceof Error ? err.message : 'Streaming ZIP archive encountered an error.';
      }
      if (!res.writableEnded) {
        res.end();
      }
    } finally {
      clearInterval(speedSampler);
      session.authHeader = undefined;
      session.currentSpeedBps = 0;
      session.lastUpdatedAt = Date.now();
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    process.env.DISABLE_HMR = 'true';
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.get('/@vite/client', async (_req: Request, res: Response, next) => {
      try {
        const transformed = await vite.transformRequest('/@vite/client');
        if (transformed?.code) {
          const patched = transformed.code.replace(
            /transport\.connect\(createHMRHandler\([^)]*\)\);?/g,
            '/* HMR disabled */'
          );
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
          res.send(patched);
          return;
        }
      } catch {
        // Fall through to default Vite middleware on error
      }
      next();
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`DriveFetch server listening on http://0.0.0.0:${PORT}`);
  });
  // Disable Node's default 5-minute requestTimeout so multi-GB transfers never drop mid-stream
  server.requestTimeout = 0;
}

void startServer();
