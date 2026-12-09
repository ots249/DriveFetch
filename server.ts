import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const DRIVE_ID_RE = /^[a-zA-Z0-9_-]{10,120}$/;
const RESOURCE_KEY_RE = /^[a-zA-Z0-9_-]{4,120}$/;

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
  webViewLink: string;
  thumbnailLink?: string;
  modifiedDisplay?: string;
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

    // Normalize folder MIME if href points to a Drive folder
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
    const url = new URL(`https://docs.google.com/drawings/d/${encodeURIComponent(fileId)}/export/${encodeURIComponent(format)}`);
    return url.toString();
  }
  const url = new URL(`https://docs.google.com/${kind}/d/${encodeURIComponent(fileId)}/export`);
  url.searchParams.set('format', format);
  return url.toString();
}

async function fetchPublicFileWithConfirm(
  fileId: string,
  resourceKey: string | undefined,
  signal: AbortSignal
): Promise<globalThis.Response> {
  const primaryUrl = buildPublicDownloadUrl(fileId, resourceKey);
  const res = await fetch(primaryUrl, {
    redirect: 'follow',
    signal,
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; DriveFetch/1.0)',
    },
  });

  const ct = res.headers.get('content-type') || '';
  const contentDisp = res.headers.get('content-disposition') || '';
  if (!ct.includes('text/html') || contentDisp.toLowerCase().includes('attachment')) {
    return res;
  }

  // Handle Google Drive virus-scan warning page for large public files
  const html = await res.text();
  if (
    res.url.includes('accounts.google.com') ||
    html.includes('accounts.google.com/ServiceLogin')
  ) {
    return new globalThis.Response(null, { status: 403, statusText: 'Requires authentication' });
  }

  // Extract confirm/uuid tokens from the download form if present
  const actionMatch = html.match(/action="(https:\/\/drive\.usercontent\.google\.com\/download[^"]*)"/i);
  const uuidMatch = html.match(/name="uuid"\s+value="([a-zA-Z0-9_-]+)"/i);
  const confirmMatch = html.match(/name="confirm"\s+value="([a-zA-Z0-9_-]+)"/i);

  if (uuidMatch?.[1] || confirmMatch?.[1]) {
    const confirmUrl = new URL(actionMatch?.[1] || 'https://drive.usercontent.google.com/download');
    confirmUrl.searchParams.set('id', fileId);
    confirmUrl.searchParams.set('export', 'download');
    confirmUrl.searchParams.set('confirm', confirmMatch?.[1] || 't');
    if (uuidMatch?.[1]) confirmUrl.searchParams.set('uuid', uuidMatch[1]);
    if (resourceKey) confirmUrl.searchParams.set('resourcekey', resourceKey);

    return fetch(confirmUrl.toString(), {
      redirect: 'follow',
      signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; DriveFetch/1.0)',
      },
    });
  }

  const looksLikeDriveInterstitial =
    html.includes('uc-download-link') ||
    html.includes('id="download-form"') ||
    html.includes('Google Drive - Quota exceeded') ||
    html.includes('Virus scan warning');

  if (!looksLikeDriveInterstitial && res.status === 200) {
    // Actual public .html file content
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

async function startServer() {
  const app = express();
  app.disable('x-powered-by');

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
    req.on('close', () => controller.abort());

    try {
      const target = new URL('https://drive.google.com/embeddedfolderview');
      target.searchParams.set('id', folderId);
      if (rawResourceKey) {
        target.searchParams.set('resourcekey', rawResourceKey);
      }

      const upstream = await fetch(target.toString(), {
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; DriveFetch/1.0)',
          Accept: 'text/html,application/xhtml+xml',
        },
      });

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

  // Public Google Drive file download / export / preview proxy endpoint
  app.get('/api/public/file/:fileId', async (req: Request, res: Response) => {
    const fileId = String(req.params.fileId || '');
    const rawResourceKey = typeof req.query.resourceKey === 'string' ? req.query.resourceKey : undefined;
    const exportMime = typeof req.query.exportMime === 'string' ? req.query.exportMime : undefined;
    const sourceMime = typeof req.query.sourceMime === 'string' ? req.query.sourceMime : undefined;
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

    const controller = new AbortController();
    req.on('close', () => controller.abort());

    try {
      let upstream: globalThis.Response;

      if (exportMime) {
        const candidates = EXPORT_MIME_MAP[exportMime];
        if (!candidates || candidates.length === 0) {
          res.status(400).json({ error: 'Unsupported export format requested.' });
          return;
        }
        const preferredKind = inferDocKind(sourceMime);
        const ordered = preferredKind
          ? [
              ...candidates.filter((c) => c.kind === preferredKind),
              ...candidates.filter((c) => c.kind !== preferredKind),
            ]
          : candidates;

        let resolved: globalThis.Response | null = null;
        for (const candidate of ordered) {
          if (!GOOGLE_DOC_KINDS.has(candidate.kind)) continue;
          const url = buildPublicExportUrl(fileId, candidate.kind, candidate.format);
          const attempt = await fetch(url, {
            redirect: 'follow',
            signal: controller.signal,
            headers: {
              'User-Agent': 'Mozilla/5.0 (compatible; DriveFetch/1.0)',
            },
          });
          if (attempt.ok && !attempt.url.includes('accounts.google.com')) {
            resolved = attempt;
            break;
          }
          if (attempt.url.includes('accounts.google.com') || attempt.status === 401 || attempt.status === 403) {
            res.status(403).json({
              requiresAuth: true,
              error: 'This file requires Google sign-in to export.',
            });
            return;
          }
        }

        if (!resolved) {
          res.status(404).json({ error: 'Could not export this public Google Workspace file.' });
          return;
        }
        upstream = resolved;
      } else {
        upstream = await fetchPublicFileWithConfirm(fileId, rawResourceKey, controller.signal);
      }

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

      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'no-store');
      if (contentLength && !maxBytes) {
        res.setHeader('Content-Length', contentLength);
      }
      if (maxBytes && contentLength && Number(contentLength) > maxBytes) {
        res.setHeader('X-Preview-Truncated', 'true');
      }

      if (!upstream.body) {
        const buf = Buffer.from(await upstream.arrayBuffer());
        res.send(maxBytes ? buf.subarray(0, maxBytes) : buf);
        return;
      }

      const reader = upstream.body.getReader();
      let sent = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;

        if (maxBytes && sent + value.byteLength >= maxBytes) {
          const remaining = maxBytes - sent;
          if (remaining > 0) {
            res.write(Buffer.from(value.subarray(0, remaining)));
          }
          await reader.cancel();
          controller.abort();
          break;
        }

        sent += value.byteLength;
        const canContinue = res.write(Buffer.from(value));
        if (!canContinue) {
          await new Promise<void>((resolve) => res.once('drain', resolve));
        }
      }

      res.end();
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

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DriveFetch server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
