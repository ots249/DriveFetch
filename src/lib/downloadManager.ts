import JSZip from 'jszip';
import {
  DownloadJobState,
  DownloadTaskItem,
  DriveItem,
  ExportFormatPreference,
} from '../types/drive';
import { downloadDriveFileBlob, DriveApiError } from './driveApi';
import {
  deduplicateZipPath,
  getDownloadFilename,
  getGoogleExportSpec,
  sanitizeFilename,
} from './formatters';

export function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  setTimeout(() => {
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
  }, 1500);
}

export function exportManifestCsv(items: DriveItem[], folderName: string): void {
  const headers = ['Name', 'Folder Path', 'Type', 'Size (Bytes)', 'Modified', 'Google Drive Link'];
  const escapeCell = (value: string) => `"${value.replace(/"/g, '""')}"`;

  const rows = items.map((item) => [
    escapeCell(item.name),
    escapeCell(item.relativePath || '/'),
    escapeCell(item.effectiveMimeType),
    String(item.size ?? ''),
    escapeCell(item.modifiedTime || item.modifiedDisplay || ''),
    escapeCell(item.webViewLink || `https://drive.google.com/file/d/${item.effectiveId}/view`),
  ]);

  const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  triggerBrowserDownload(blob, `${sanitizeFilename(folderName)}-manifest.csv`);
}

export function buildInitialTasks(
  files: DriveItem[],
  exportPref: ExportFormatPreference
): DownloadTaskItem[] {
  const usedPaths = new Set<string>();

  return files.map((item) => {
    const filename = getDownloadFilename(item, exportPref);
    const cleanRelPath = item.relativePath
      ? item.relativePath
          .split('/')
          .filter(Boolean)
          .map((seg) => sanitizeFilename(seg))
          .join('/')
      : '';
    const rawZipPath = cleanRelPath ? `${cleanRelPath}/${filename}` : filename;
    const zipPath = deduplicateZipPath(rawZipPath, usedPaths);

    return {
      id: `${item.id}:${zipPath}`,
      name: filename,
      zipPath,
      totalBytes: item.size || 0,
      loadedBytes: 0,
      status: 'queued',
      item,
    };
  });
}

async function writeBlobToDirectory(
  rootHandle: FileSystemDirectoryHandle,
  relativePath: string,
  blob: Blob
): Promise<void> {
  const segments = relativePath.split('/').filter(Boolean);
  if (segments.length === 0) return;

  let currentDir = rootHandle;
  for (let i = 0; i < segments.length - 1; i++) {
    currentDir = await currentDir.getDirectoryHandle(segments[i], { create: true });
  }

  const fileHandle = await currentDir.getFileHandle(segments[segments.length - 1], {
    create: true,
  });
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(blob);
  } finally {
    await writable.close();
  }
}

export async function runDownloadJob(params: {
  files: DriveItem[];
  mode: 'zip' | 'individual' | 'directory';
  archiveName: string;
  accessToken: string | null;
  exportPref: ExportFormatPreference;
  directoryHandle?: FileSystemDirectoryHandle;
  signal: AbortSignal;
  onUpdate: (state: DownloadJobState) => void;
  onAuthExpired?: () => void;
}): Promise<void> {
  const {
    files,
    mode,
    archiveName,
    accessToken,
    exportPref,
    directoryHandle,
    signal,
    onUpdate,
    onAuthExpired,
  } = params;

  const tasks = buildInitialTasks(files, exportPref);
  const startedAt = Date.now();
  const zip = mode === 'zip' ? new JSZip() : null;

  let lastEmit = 0;
  const emit = (patch: Partial<DownloadJobState>, force = false) => {
    const now = Date.now();
    if (!force && now - lastEmit < 120) return;
    lastEmit = now;

    let bytesDownloaded = 0;
    let totalBytes = 0;
    let completedCount = 0;
    let failedCount = 0;

    for (const t of tasks) {
      bytesDownloaded += t.loadedBytes;
      totalBytes += Math.max(t.totalBytes, t.loadedBytes);
      if (t.status === 'completed') completedCount++;
      if (t.status === 'failed') failedCount++;
    }

    onUpdate({
      mode,
      archiveName,
      phase: 'downloading',
      tasks: [...tasks],
      zipPercent: 0,
      startedAt,
      bytesDownloaded,
      totalBytes,
      completedCount,
      failedCount,
      activeFileName: '',
      ...patch,
    });
  };

  emit({ phase: 'downloading', activeFileName: tasks[0]?.name || '' }, true);

  // Concurrency of 3 for ZIP/directory mode; sequential (1) for individual downloads
  const concurrency = mode === 'individual' ? 1 : 3;
  let nextIndex = 0;
  let abortedForAuth = false;

  const worker = async () => {
    while (true) {
      if (signal.aborted || abortedForAuth) return;
      const idx = nextIndex++;
      if (idx >= tasks.length) return;

      const task = tasks[idx];

      if (
        task.item.isGoogleNative &&
        !getGoogleExportSpec(task.item.effectiveMimeType, exportPref)
      ) {
        task.status = 'skipped';
        task.error = 'Google Forms, Sites, and Maps cannot be exported directly.';
        emit({ activeFileName: task.name }, true);
        continue;
      }

      task.status = 'downloading';
      emit({ activeFileName: task.name }, true);

      try {
        const blob = await downloadDriveFileBlob(
          task.item,
          accessToken,
          exportPref,
          (loaded, total) => {
            task.loadedBytes = loaded;
            if (total > task.totalBytes) {
              task.totalBytes = total;
            }
            emit({ activeFileName: task.name });
          },
          signal
        );

        task.loadedBytes = blob.size;
        task.totalBytes = Math.max(task.totalBytes, blob.size);

        if (mode === 'zip' && zip) {
          zip.file(task.zipPath, blob);
        } else if (mode === 'directory' && directoryHandle) {
          await writeBlobToDirectory(directoryHandle, task.zipPath, blob);
        } else {
          triggerBrowserDownload(blob, task.name);
          await new Promise((resolve) => setTimeout(resolve, 350));
        }

        task.status = 'completed';
        emit({ activeFileName: task.name }, true);
      } catch (err: unknown) {
        if (signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          task.status = 'cancelled';
          return;
        }
        if (err instanceof DriveApiError && err.status === 401) {
          abortedForAuth = true;
          task.status = 'failed';
          task.error = err.message;
          onAuthExpired?.();
          emit(
            {
              phase: 'error',
              errorMessage: err.message,
              activeFileName: '',
            },
            true
          );
          return;
        }
        task.status = 'failed';
        task.error = err instanceof Error ? err.message : 'Download failed.';
        emit({ activeFileName: task.name }, true);
      }
    }
  };

  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker());
  await Promise.all(workers);

  if (abortedForAuth) return;

  if (signal.aborted) {
    for (const t of tasks) {
      if (t.status === 'queued' || t.status === 'downloading') {
        t.status = 'cancelled';
      }
    }
    emit({ phase: 'cancelled', activeFileName: '' }, true);
    return;
  }

  const succeeded = tasks.filter((t) => t.status === 'completed').length;

  if (mode === 'zip' && zip) {
    if (succeeded === 0) {
      emit(
        {
          phase: 'error',
          errorMessage: 'No files could be downloaded into the ZIP archive.',
          activeFileName: '',
        },
        true
      );
      return;
    }

    emit({ phase: 'zipping', zipPercent: 0, activeFileName: 'Packaging ZIP archive...' }, true);

    try {
      const zipBlob = await zip.generateAsync(
        {
          type: 'blob',
          compression: 'DEFLATE',
          compressionOptions: { level: 3 },
        },
        (metadata) => {
          emit({
            phase: 'zipping',
            zipPercent: Math.round(metadata.percent),
            activeFileName: metadata.currentFile || 'Compressing archive...',
          });
        }
      );

      if (signal.aborted) {
        emit({ phase: 'cancelled', activeFileName: '' }, true);
        return;
      }

      const safeArchiveName = `${sanitizeFilename(archiveName)}.zip`;
      triggerBrowserDownload(zipBlob, safeArchiveName);
      emit({ phase: 'done', zipPercent: 100, activeFileName: safeArchiveName }, true);
    } catch (err: unknown) {
      emit(
        {
          phase: 'error',
          errorMessage:
            err instanceof Error
              ? `ZIP packaging failed: ${err.message}. Try downloading files individually.`
              : 'ZIP packaging failed. Try downloading files individually.',
          activeFileName: '',
        },
        true
      );
    }
  } else {
    emit({ phase: 'done', activeFileName: '' }, true);
  }
}
