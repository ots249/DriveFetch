import { DriveItem, ExportFormatPreference, FileCategory } from '../types/drive';

export const DEFAULT_FOLDER_URL =
  'https://drive.google.com/drive/u/0/mobile/folders/1adr_dOUaF-YzEqUiuiGUrnNExW3gCTXI';

export const FOLDER_MIME = 'application/vnd.google-apps.folder';
export const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';

export interface ParsedDriveLink {
  folderId: string;
  resourceKey?: string;
}

/**
 * Extracts a Google Drive folder ID (and optional resourcekey) from:
 * - https://drive.google.com/drive/u/0/mobile/folders/<ID>
 * - https://drive.google.com/drive/u/0/folders/<ID>?usp=sharing
 * - https://drive.google.com/drive/folders/<ID>?resourcekey=0-xxx
 * - https://drive.google.com/open?id=<ID>
 * - https://drive.google.com/folderview?id=<ID>
 * - Raw folder ID string
 */
export function parseDriveFolderUrl(input: string): ParsedDriveLink | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  // Raw Drive ID check (typically 19–64 chars of letters, numbers, -, _)
  if (/^[a-zA-Z0-9_-]{10,80}$/.test(trimmed)) {
    return { folderId: trimmed };
  }

  let normalized = trimmed;
  if (!/^https?:\/\//i.test(normalized) && normalized.includes('drive.google.com')) {
    normalized = `https://${normalized}`;
  }

  try {
    const url = new URL(normalized);
    const resourceKey = url.searchParams.get('resourcekey') || undefined;

    // Match /folders/<ID> anywhere in path (handles /drive/folders/, /drive/u/0/folders/, /drive/u/0/mobile/folders/, /drive/mobile/folders/)
    const folderPathMatch = url.pathname.match(/\/folders\/([a-zA-Z0-9_-]{10,80})/);
    if (folderPathMatch?.[1]) {
      return { folderId: folderPathMatch[1], resourceKey };
    }

    // Match ?id=<ID>
    const queryId = url.searchParams.get('id');
    if (queryId && /^[a-zA-Z0-9_-]{10,80}$/.test(queryId)) {
      return { folderId: queryId, resourceKey };
    }
  } catch {
    // Fallback regex for slightly malformed pasted strings
    const fallbackMatch = trimmed.match(/\/folders\/([a-zA-Z0-9_-]{10,80})/);
    if (fallbackMatch?.[1]) {
      const rkMatch = trimmed.match(/[?&]resourcekey=([a-zA-Z0-9_-]+)/i);
      return { folderId: fallbackMatch[1], resourceKey: rkMatch?.[1] };
    }
  }

  return null;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return '—';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, exp);
  return `${val >= 100 || exp === 0 ? Math.round(val) : val.toFixed(1)} ${units[exp]}`;
}

export function formatDate(iso?: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
}

export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '0 B/s';
  return `${formatBytes(bytesPerSecond)}/s`;
}

export interface GoogleExportSpec {
  mimeType: string;
  extension: string;
  label: string;
}

export function getGoogleExportSpec(
  mimeType: string,
  preference: ExportFormatPreference
): GoogleExportSpec | null {
  switch (mimeType) {
    case 'application/vnd.google-apps.document':
      return preference === 'pdf'
        ? { mimeType: 'application/pdf', extension: '.pdf', label: 'PDF' }
        : {
            mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            extension: '.docx',
            label: 'DOCX',
          };
    case 'application/vnd.google-apps.spreadsheet':
      return preference === 'pdf'
        ? { mimeType: 'application/pdf', extension: '.pdf', label: 'PDF' }
        : {
            mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            extension: '.xlsx',
            label: 'XLSX',
          };
    case 'application/vnd.google-apps.presentation':
      return preference === 'pdf'
        ? { mimeType: 'application/pdf', extension: '.pdf', label: 'PDF' }
        : {
            mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            extension: '.pptx',
            label: 'PPTX',
          };
    case 'application/vnd.google-apps.drawing':
      return preference === 'pdf'
        ? { mimeType: 'application/pdf', extension: '.pdf', label: 'PDF' }
        : { mimeType: 'image/png', extension: '.png', label: 'PNG' };
    case 'application/vnd.google-apps.script':
      return {
        mimeType: 'application/vnd.google-apps.script+json',
        extension: '.json',
        label: 'JSON',
      };
    default:
      return null;
  }
}

export function getReadableType(item: DriveItem): string {
  if (item.isFolder) return 'Folder';
  const mime = item.effectiveMimeType;
  if (mime === 'application/vnd.google-apps.document') return 'Google Doc';
  if (mime === 'application/vnd.google-apps.spreadsheet') return 'Google Sheet';
  if (mime === 'application/vnd.google-apps.presentation') return 'Google Slides';
  if (mime === 'application/vnd.google-apps.drawing') return 'Google Drawing';
  if (mime === 'application/vnd.google-apps.form') return 'Google Form';
  if (mime === 'application/vnd.google-apps.site') return 'Google Site';
  if (mime === 'application/pdf') return 'PDF';
  if (mime.startsWith('image/')) return mime.split('/')[1]?.toUpperCase().replace('JPEG', 'JPG') || 'Image';
  if (mime.startsWith('video/')) return 'Video';
  if (mime.startsWith('audio/')) return 'Audio';
  if (mime.includes('zip') || mime.includes('rar') || mime.includes('7z') || mime.includes('tar') || mime.includes('gzip')) {
    return 'Archive';
  }
  if (mime.includes('wordprocessingml') || mime === 'application/msword') return 'Word';
  if (mime.includes('spreadsheetml') || mime === 'application/vnd.ms-excel' || mime === 'text/csv') return 'Spreadsheet';
  if (mime.includes('presentationml') || mime === 'application/vnd.ms-powerpoint') return 'Presentation';
  if (mime.startsWith('text/') || mime.includes('json') || mime.includes('xml') || mime.includes('javascript')) {
    const ext = item.name.split('.').pop();
    if (ext && ext.length <= 5 && ext !== item.name) return ext.toUpperCase();
    return 'Text';
  }
  const ext = item.name.split('.').pop();
  if (ext && ext.length <= 6 && ext !== item.name) return ext.toUpperCase();
  return 'File';
}

export function getFileCategory(item: DriveItem): Exclude<FileCategory, 'all'> {
  const mime = item.effectiveMimeType;
  if (mime.startsWith('image/')) return 'images';
  if (mime.startsWith('video/') || mime.startsWith('audio/')) return 'media';
  if (
    mime.includes('zip') ||
    mime.includes('rar') ||
    mime.includes('7z') ||
    mime.includes('tar') ||
    mime.includes('gzip') ||
    mime.includes('compressed')
  ) {
    return 'archives';
  }
  if (
    mime === 'application/pdf' ||
    mime.startsWith('text/') ||
    mime.includes('document') ||
    mime.includes('spreadsheet') ||
    mime.includes('presentation') ||
    mime.includes('msword') ||
    mime.includes('ms-excel') ||
    mime.includes('ms-powerpoint') ||
    mime === 'application/rtf' ||
    mime === 'application/vnd.google-apps.drawing'
  ) {
    return 'documents';
  }
  return 'other';
}

export function sanitizeFilename(name: string): string {
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'untitled';
}

export function getDownloadFilename(
  item: DriveItem,
  exportPref: ExportFormatPreference
): string {
  const cleanName = sanitizeFilename(item.name);
  if (!item.isGoogleNative) return cleanName;
  const spec = getGoogleExportSpec(item.effectiveMimeType, exportPref);
  if (!spec) return cleanName;
  if (cleanName.toLowerCase().endsWith(spec.extension.toLowerCase())) {
    return cleanName;
  }
  return `${cleanName}${spec.extension}`;
}

export function deduplicateZipPath(rawPath: string, usedPaths: Set<string>): string {
  const lower = rawPath.toLowerCase();
  if (!usedPaths.has(lower)) {
    usedPaths.add(lower);
    return rawPath;
  }

  const lastSlash = rawPath.lastIndexOf('/');
  const dir = lastSlash >= 0 ? rawPath.slice(0, lastSlash + 1) : '';
  const file = lastSlash >= 0 ? rawPath.slice(lastSlash + 1) : rawPath;
  const dotIdx = file.lastIndexOf('.');
  const base = dotIdx > 0 ? file.slice(0, dotIdx) : file;
  const ext = dotIdx > 0 ? file.slice(dotIdx) : '';

  let counter = 1;
  while (counter < 10000) {
    const candidate = `${dir}${base} (${counter})${ext}`;
    if (!usedPaths.has(candidate.toLowerCase())) {
      usedPaths.add(candidate.toLowerCase());
      return candidate;
    }
    counter++;
  }
  return `${dir}${base}_${Date.now()}${ext}`;
}
