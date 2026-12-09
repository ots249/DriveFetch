import JSZip from 'jszip';
import {
  DownloadJobState,
  DownloadSpeedPoint,
  DownloadTaskItem,
  DriveItem,
  ExportFormatPreference,
} from '../types/drive';
import {
  buildPublicDirectDownloadUrl,
  downloadDriveFileBlob,
  DriveApiError,
  isRateLimitError,
  isRetryableDriveError,
} from './driveApi';
import {
  isBrowserOffline,
  isLikelyNetworkDisconnect,
  waitForNetworkOnline,
} from './networkWait';
import { playZipCompleteChime } from './soundEffects';
import {
  deduplicateZipPath,
  getDownloadFilename,
  getGoogleExportSpec,
  sanitizeFilename,
} from './formatters';

const ALREADY_COMPRESSED_EXTS = new Set([
  'zip',
  'rar',
  '7z',
  'gz',
  'bz2',
  'xz',
  'zst',
  'tar',
  'mp4',
  'mkv',
  'mov',
  'avi',
  'webm',
  'mp3',
  'aac',
  'm4a',
  'flac',
  'ogg',
  'opus',
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'avif',
  'heic',
  'pdf',
  'docx',
  'xlsx',
  'pptx',
  'apk',
  'iso',
]);

function isAlreadyCompressedFile(filename: string): boolean {
  const dot = filename.lastIndexOf('.');
  if (dot < 0) return false;
  return ALREADY_COMPRESSED_EXTS.has(filename.slice(dot + 1).toLowerCase());
}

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

export function triggerUrlDownload(url: string, filename: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  setTimeout(() => {
    if (anchor.parentNode) {
      document.body.removeChild(anchor);
    }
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
      retries: 0,
      item,
    };
  });
}

export function shouldUseStreamZip(files: DriveItem[], isMobileDevice: boolean): boolean {
  let totalBytes = 0;
  let maxSingleBytes = 0;
  for (const f of files) {
    const sz = f.size || 0;
    totalBytes += sz;
    if (sz > maxSingleBytes) maxSingleBytes = sz;
  }

  const totalThreshold = isMobileDevice ? 120 * 1024 * 1024 : 350 * 1024 * 1024;
  const singleThreshold = isMobileDevice ? 80 * 1024 * 1024 : 180 * 1024 * 1024;
  return totalBytes >= totalThreshold || maxSingleBytes >= singleThreshold || files.length >= 250;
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

interface ServerZipStatusResponse {
  id: string;
  archiveName: string;
  phase: 'pending' | 'downloading' | 'finalizing' | 'done' | 'cancelled' | 'error';
  startedAt: number;
  bytesDownloaded: number;
  totalBytes: number;
  completedCount: number;
  failedCount: number;
  activeFileName: string;
  currentSpeedBps: number;
  speedHistory: DownloadSpeedPoint[];
  tasks: Array<{
    id: string;
    zipPath: string;
    totalBytes: number;
    loadedBytes: number;
    status: DownloadTaskItem['status'];
    error?: string;
    retries: number;
  }>;
  errorMessage?: string;
}

async function runServerStreamZipJob(params: {
  files: DriveItem[];
  archiveName: string;
  accessToken: string | null;
  exportPref: ExportFormatPreference;
  signal: AbortSignal;
  onUpdate: (state: DownloadJobState) => void;
  partNumber?: number;
}): Promise<void> {
  const {
    files,
    archiveName,
    accessToken,
    exportPref,
    signal,
    onUpdate,
    partNumber = 1,
  } = params;
  const allTasks = buildInitialTasks(files, exportPref);
  const startedAt = Date.now();
  const baseArchiveName = archiveName.replace(/-part\d+$/, '');
  const effectiveArchiveName =
    partNumber > 1 ? `${baseArchiveName}-part${partNumber}` : archiveName;

  const skippedTasks: DownloadTaskItem[] = [];
  const streamableTasks: DownloadTaskItem[] = [];

  for (const t of allTasks) {
    if (t.item.isGoogleNative && !getGoogleExportSpec(t.item.effectiveMimeType, exportPref)) {
      t.status = 'skipped';
      t.error = 'Google Forms, Sites, and Maps cannot be exported directly.';
      skippedTasks.push(t);
    } else {
      streamableTasks.push(t);
    }
  }

  if (streamableTasks.length === 0) {
    onUpdate({
      mode: 'zip',
      strategy: 'stream-zip',
      archiveName: effectiveArchiveName,
      phase: 'error',
      tasks: allTasks,
      zipPercent: 0,
      startedAt,
      bytesDownloaded: 0,
      totalBytes: 0,
      completedCount: 0,
      failedCount: 0,
      retryCount: 0,
      activeFileName: '',
      currentSpeedBps: 0,
      speedHistory: [],
      errorMessage: 'No exportable files in selection.',
    });
    return;
  }

  onUpdate({
    mode: 'zip',
    strategy: 'stream-zip',
    archiveName: effectiveArchiveName,
    phase: 'downloading',
    offlinePaused: false,
    tasks: allTasks,
    zipPercent: 0,
    startedAt,
    bytesDownloaded: 0,
    totalBytes: streamableTasks.reduce((acc, t) => acc + t.totalBytes, 0),
    completedCount: 0,
    failedCount: 0,
    retryCount: 0,
    activeFileName:
      partNumber > 1
        ? `Resuming remaining files (${streamableTasks.length})...`
        : 'Preparing direct 2+ GB ZIP64 stream...',
    currentSpeedBps: 0,
    speedHistory: [
      { elapsedSec: 0, label: '0s', speedBps: 0, speedKBps: 0, bytesDownloaded: 0 },
    ],
  });

  if (isBrowserOffline()) {
    onUpdate({
      mode: 'zip',
      strategy: 'stream-zip',
      archiveName: effectiveArchiveName,
      phase: 'paused',
      offlinePaused: true,
      tasks: allTasks,
      zipPercent: 0,
      startedAt,
      bytesDownloaded: 0,
      totalBytes: streamableTasks.reduce((acc, t) => acc + t.totalBytes, 0),
      completedCount: 0,
      failedCount: 0,
      retryCount: 0,
      activeFileName: 'Paused — waiting for network connection',
      currentSpeedBps: 0,
      speedHistory: [
        { elapsedSec: 0, label: '0s', speedBps: 0, speedKBps: 0, bytesDownloaded: 0 },
      ],
    });
    await waitForNetworkOnline(signal);
  }

  const manifestPayload = {
    archiveName: effectiveArchiveName,
    files: streamableTasks.map((t) => {
      const spec = t.item.isGoogleNative
        ? getGoogleExportSpec(t.item.effectiveMimeType, exportPref)
        : null;
      return {
        id: t.item.effectiveId,
        zipPath: t.zipPath,
        resourceKey: t.item.resourceKey,
        exportMime: spec?.mimeType,
        sourceMime: t.item.effectiveMimeType,
        size: t.item.size,
      };
    }),
  };

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (accessToken) {
    headers['Authorization'] = `Bearer ${accessToken}`;
  }

  const createRes = await fetch('/api/download/zip-session', {
    method: 'POST',
    headers,
    body: JSON.stringify(manifestPayload),
    signal,
  });

  if (!createRes.ok) {
    let errText = 'Could not start streaming ZIP session.';
    try {
      const body = await createRes.json();
      if (body?.error) errText = body.error;
    } catch {
      // Ignore parse error
    }
    throw new Error(errText);
  }

  const { sessionId } = (await createRes.json()) as { sessionId: string };
  const safeArchiveName = `${sanitizeFilename(effectiveArchiveName)}.zip`;

  const onAbort = () => {
    void fetch(`/api/download/zip-session/${encodeURIComponent(sessionId)}/cancel`, {
      method: 'POST',
    }).catch(() => {});
  };
  signal.addEventListener('abort', onAbort, { once: true });

  // Hand off archive download directly to browser's native disk writer (0 MB JS heap)
  triggerUrlDownload(`/api/download/zip/${encodeURIComponent(sessionId)}`, safeArchiveName);

  const taskItemMap = new Map(streamableTasks.map((t) => [t.id, t.item]));
  let latestSnapshot: ServerZipStatusResponse | null = null;
  let lastTasksSnapshot: DownloadTaskItem[] = allTasks;

  const emitPausedFromSnapshot = () => {
    onUpdate({
      mode: 'zip',
      strategy: 'stream-zip',
      archiveName: effectiveArchiveName,
      phase: 'paused',
      offlinePaused: true,
      tasks: lastTasksSnapshot,
      zipPercent: 0,
      startedAt: latestSnapshot?.startedAt ?? startedAt,
      bytesDownloaded: latestSnapshot?.bytesDownloaded ?? 0,
      totalBytes:
        latestSnapshot?.totalBytes ?? streamableTasks.reduce((acc, t) => acc + t.totalBytes, 0),
      completedCount: latestSnapshot?.completedCount ?? 0,
      failedCount: latestSnapshot?.failedCount ?? 0,
      retryCount: lastTasksSnapshot.reduce((acc, t) => acc + (t.retries || 0), 0),
      activeFileName: 'Paused — waiting for network connection to resume ZIP64 stream',
      currentSpeedBps: 0,
      speedHistory: latestSnapshot?.speedHistory ?? [
        { elapsedSec: 0, label: '0s', speedBps: 0, speedKBps: 0, bytesDownloaded: 0 },
      ],
    });
  };

  try {
    while (true) {
      if (signal.aborted) {
        onUpdate({
          mode: 'zip',
          strategy: 'stream-zip',
          archiveName: effectiveArchiveName,
          phase: 'cancelled',
          offlinePaused: false,
          tasks: lastTasksSnapshot.map((t) =>
            t.status === 'queued' || t.status === 'downloading' ? { ...t, status: 'cancelled' } : t
          ),
          zipPercent: 0,
          startedAt,
          bytesDownloaded: latestSnapshot?.bytesDownloaded ?? 0,
          totalBytes: latestSnapshot?.totalBytes ?? 0,
          completedCount: latestSnapshot?.completedCount ?? 0,
          failedCount: latestSnapshot?.failedCount ?? 0,
          retryCount: 0,
          activeFileName: '',
          currentSpeedBps: 0,
          speedHistory: latestSnapshot?.speedHistory ?? [],
        });
        return;
      }

      if (isBrowserOffline()) {
        emitPausedFromSnapshot();
        await waitForNetworkOnline(signal);
        if (signal.aborted) continue;
      }

      await new Promise((r) => setTimeout(r, 450));
      if (signal.aborted) continue;

      let statusRes: Response;
      try {
        statusRes = await fetch(
          `/api/download/zip-session/${encodeURIComponent(sessionId)}/status`,
          { signal, cache: 'no-store' }
        );
      } catch (pollErr: unknown) {
        if (signal.aborted || (pollErr instanceof DOMException && pollErr.name === 'AbortError')) {
          continue;
        }
        if (isLikelyNetworkDisconnect(pollErr)) {
          emitPausedFromSnapshot();
          await waitForNetworkOnline(signal);
          continue;
        }
        throw pollErr;
      }

      if (!statusRes.ok) {
        break;
      }

      const snap = (await statusRes.json()) as ServerZipStatusResponse;
      latestSnapshot = snap;

      const mergedTasks: DownloadTaskItem[] = [
        ...snap.tasks.map((st) => ({
          id: st.id,
          name: st.zipPath.split('/').pop() || st.zipPath,
          zipPath: st.zipPath,
          totalBytes: st.totalBytes,
          loadedBytes: st.loadedBytes,
          status: st.status,
          retries: st.retries,
          error: st.error,
          item: taskItemMap.get(st.id) || streamableTasks[0].item,
        })),
        ...skippedTasks,
      ];
      lastTasksSnapshot = mergedTasks;

      // If browser dropped the native download connection during a network interruption, resume remaining files automatically
      if (snap.phase === 'cancelled' && !signal.aborted) {
        const remainingItems = snap.tasks
          .filter((st) => st.status !== 'completed' && st.status !== 'skipped')
          .map((st) => taskItemMap.get(st.id))
          .filter((item): item is DriveItem => Boolean(item));

        if (remainingItems.length > 0 && partNumber < 4) {
          emitPausedFromSnapshot();
          await waitForNetworkOnline(signal);
          if (signal.aborted) continue;
          signal.removeEventListener('abort', onAbort);
          await runServerStreamZipJob({
            files: remainingItems,
            archiveName: baseArchiveName,
            accessToken,
            exportPref,
            signal,
            onUpdate,
            partNumber: partNumber + 1,
          });
          return;
        }
      }

      const totalRetries = snap.tasks.reduce((acc, t) => acc + (t.retries || 0), 0);
      const mappedPhase: DownloadJobState['phase'] =
        snap.phase === 'pending'
          ? 'downloading'
          : snap.phase === 'finalizing'
            ? 'zipping'
            : snap.phase;

      onUpdate({
        mode: 'zip',
        strategy: 'stream-zip',
        archiveName: effectiveArchiveName,
        phase: mappedPhase,
        offlinePaused: false,
        tasks: mergedTasks,
        zipPercent: snap.phase === 'finalizing' ? 96 : snap.phase === 'done' ? 100 : 0,
        startedAt: snap.startedAt,
        bytesDownloaded: snap.bytesDownloaded,
        totalBytes: snap.totalBytes,
        completedCount: snap.completedCount,
        failedCount: snap.failedCount,
        retryCount: totalRetries,
        activeFileName: snap.activeFileName,
        currentSpeedBps: snap.currentSpeedBps,
        speedHistory: snap.speedHistory,
        errorMessage: snap.errorMessage,
      });

      if (snap.phase === 'done') {
        if (
          snap.failedCount === 0 &&
          (snap.bytesDownloaded >= 512 * 1024 || snap.completedCount >= 2)
        ) {
          playZipCompleteChime();
        }
        return;
      }

      if (snap.phase === 'cancelled' || snap.phase === 'error') {
        return;
      }
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export async function runDownloadJob(params: {
  files: DriveItem[];
  mode: 'zip' | 'individual' | 'directory';
  archiveName: string;
  accessToken: string | null;
  exportPref: ExportFormatPreference;
  directoryHandle?: FileSystemDirectoryHandle;
  isMobileDevice?: boolean;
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
    isMobileDevice = false,
    signal,
    onUpdate,
    onAuthExpired,
  } = params;

  // Automatically route large 2+ GB archives through the server's zero-RAM ZIP64 streaming engine
  if (mode === 'zip' && shouldUseStreamZip(files, isMobileDevice)) {
    try {
      await runServerStreamZipJob({
        files,
        archiveName,
        accessToken,
        exportPref,
        signal,
        onUpdate,
      });
      return;
    } catch (err) {
      if (signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        return;
      }
      onUpdate({
        mode: 'zip',
        strategy: 'stream-zip',
        archiveName,
        phase: 'error',
        tasks: buildInitialTasks(files, exportPref),
        zipPercent: 0,
        startedAt: Date.now(),
        bytesDownloaded: 0,
        totalBytes: 0,
        completedCount: 0,
        failedCount: files.length,
        retryCount: 0,
        activeFileName: '',
        currentSpeedBps: 0,
        speedHistory: [],
        errorMessage:
          err instanceof Error
            ? err.message
            : 'Could not start 2+ GB streaming ZIP download.',
      });
      return;
    }
  }

  const tasks = buildInitialTasks(files, exportPref);
  const startedAt = Date.now();
  const zip = mode === 'zip' ? new JSZip() : null;
  const strategy: DownloadJobState['strategy'] =
    mode === 'zip' ? 'browser-zip' : mode === 'directory' ? 'directory' : 'individual';

  let currentPhase: DownloadJobState['phase'] = 'downloading';
  let currentActiveFile = tasks[0]?.name || '';
  let lastResumedFile = tasks[0]?.name || '';
  let currentZipPercent = 0;
  let offlinePauseRefCount = 0;

  const byteWindow: Array<{ ts: number; bytes: number }> = [{ ts: startedAt, bytes: 0 }];
  const speedHistory: DownloadSpeedPoint[] = [
    {
      elapsedSec: 0,
      label: '0s',
      speedBps: 0,
      speedKBps: 0,
      bytesDownloaded: 0,
    },
  ];
  let currentSpeedBps = 0;
  let lastSpeedSampleAt = startedAt;
  let lastEmit = 0;
  let rateCooldownUntil = 0;

  const computeTotals = () => {
    let bytesDownloaded = 0;
    let totalBytes = 0;
    let completedCount = 0;
    let failedCount = 0;
    let retryCount = 0;

    for (const t of tasks) {
      bytesDownloaded += t.loadedBytes;
      totalBytes += Math.max(t.totalBytes, t.loadedBytes);
      if (t.status === 'completed') completedCount++;
      if (t.status === 'failed') failedCount++;
      retryCount += t.retries || 0;
    }

    return { bytesDownloaded, totalBytes, completedCount, failedCount, retryCount };
  };

  const recordSpeedSample = (now: number, bytesDownloaded: number) => {
    byteWindow.push({ ts: now, bytes: bytesDownloaded });
    while (byteWindow.length > 2 && now - byteWindow[0].ts > 1600) {
      byteWindow.shift();
    }
    const anchor = byteWindow[0];
    const dtSec = (now - anchor.ts) / 1000;
    if (dtSec >= 0.15) {
      currentSpeedBps = Math.max(0, (bytesDownloaded - anchor.bytes) / dtSec);
    }

    if (now - lastSpeedSampleAt >= 450) {
      lastSpeedSampleAt = now;
      const elapsedSec = Math.max(0.5, Number(((now - startedAt) / 1000).toFixed(1)));
      const pointSpeed = currentPhase === 'downloading' ? currentSpeedBps : 0;
      speedHistory.push({
        elapsedSec,
        label: `${Math.round(elapsedSec)}s`,
        speedBps: Math.round(pointSpeed),
        speedKBps: Number((pointSpeed / 1024).toFixed(1)),
        bytesDownloaded,
      });
      if (speedHistory.length > 45) {
        speedHistory.shift();
      }
    }
  };

  const emit = (patch: Partial<DownloadJobState>, force = false) => {
    if (patch.phase) currentPhase = patch.phase;
    if (patch.activeFileName !== undefined) currentActiveFile = patch.activeFileName;
    if (patch.zipPercent !== undefined) currentZipPercent = patch.zipPercent;

    const now = Date.now();
    if (!force && now - lastEmit < 120) return;
    lastEmit = now;

    const { bytesDownloaded, totalBytes, completedCount, failedCount, retryCount } =
      computeTotals();
    if (currentPhase === 'downloading') {
      recordSpeedSample(now, bytesDownloaded);
    } else if (currentPhase === 'done' || currentPhase === 'zipping' || currentPhase === 'paused') {
      currentSpeedBps = 0;
    }

    onUpdate({
      mode,
      strategy,
      archiveName,
      phase: currentPhase,
      offlinePaused: offlinePauseRefCount > 0 || currentPhase === 'paused',
      tasks: [...tasks],
      zipPercent: currentZipPercent,
      startedAt,
      bytesDownloaded,
      totalBytes,
      completedCount,
      failedCount,
      retryCount,
      activeFileName: currentActiveFile,
      currentSpeedBps: currentPhase === 'downloading' ? currentSpeedBps : 0,
      speedHistory: [...speedHistory],
      ...patch,
    });
  };

  const handleNetworkPauseChange = (paused: boolean) => {
    if (paused) {
      offlinePauseRefCount++;
      if (offlinePauseRefCount === 1 && currentPhase !== 'cancelled' && currentPhase !== 'error') {
        emit(
          {
            phase: 'paused',
            offlinePaused: true,
            activeFileName: 'Paused — waiting for network connection',
          },
          true
        );
      }
    } else {
      offlinePauseRefCount = Math.max(0, offlinePauseRefCount - 1);
      if (offlinePauseRefCount === 0 && currentPhase === 'paused' && !signal.aborted) {
        emit(
          {
            phase: 'downloading',
            offlinePaused: false,
            activeFileName: lastResumedFile,
          },
          true
        );
      }
    }
  };

  const samplerTimer = setInterval(() => {
    if (currentPhase !== 'downloading' || offlinePauseRefCount > 0 || signal.aborted) return;
    emit({ phase: 'downloading' }, true);
  }, 500);

  emit({ phase: 'downloading', activeFileName: tasks[0]?.name || '' }, true);

  const concurrency = mode === 'individual' ? 1 : 3;
  let nextIndex = 0;
  let abortedForAuth = false;
  const retryableFailedTasks: DownloadTaskItem[] = [];

  const processTask = async (task: DownloadTaskItem, isRecoveryPass = false) => {
    if (
      task.item.isGoogleNative &&
      !getGoogleExportSpec(task.item.effectiveMimeType, exportPref)
    ) {
      task.status = 'skipped';
      task.error = 'Google Forms, Sites, and Maps cannot be exported directly.';
      emit({ activeFileName: task.name }, true);
      return;
    }

    if (isBrowserOffline()) {
      await waitForNetworkOnline(signal, handleNetworkPauseChange);
    }

    // Adaptive rate-limit cooldown shared across workers
    if (Date.now() < rateCooldownUntil) {
      await new Promise((r) => setTimeout(r, Math.max(0, rateCooldownUntil - Date.now())));
    }

    lastResumedFile = task.name;
    task.status = 'downloading';
    task.error = undefined;
    if (offlinePauseRefCount === 0) {
      emit({ activeFileName: task.name }, true);
    }

    try {
      // For huge individual public files (>= 60 MB), stream natively to disk without JS memory buffering
      if (mode === 'individual' && !accessToken && (task.item.size || 0) >= 60 * 1024 * 1024) {
        triggerUrlDownload(buildPublicDirectDownloadUrl(task.item, exportPref), task.name);
        task.loadedBytes = task.item.size || 0;
        task.status = 'completed';
        emit({ activeFileName: task.name }, true);
        await new Promise((resolve) => setTimeout(resolve, 450));
        return;
      }

      const blob = await downloadDriveFileBlob(
        task.item,
        accessToken,
        exportPref,
        (loaded, total) => {
          task.loadedBytes = loaded;
          if (total > task.totalBytes) {
            task.totalBytes = total;
          }
          lastResumedFile = task.name;
          if (offlinePauseRefCount === 0) {
            emit({ phase: 'downloading', activeFileName: task.name });
          }
        },
        signal,
        undefined,
        () => {
          task.retries = (task.retries || 0) + 1;
          emit({ activeFileName: task.name }, true);
        },
        handleNetworkPauseChange
      );

      task.loadedBytes = blob.size;
      task.totalBytes = Math.max(task.totalBytes, blob.size);

      if (mode === 'zip' && zip) {
        const storeOnly = isAlreadyCompressedFile(task.name);
        zip.file(task.zipPath, blob, {
          compression: storeOnly ? 'STORE' : 'DEFLATE',
          compressionOptions: storeOnly ? undefined : { level: 3 },
        });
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
      if (isRateLimitError(err)) {
        rateCooldownUntil = Date.now() + 5000;
      }
      task.status = 'failed';
      task.error = err instanceof Error ? err.message : 'Download failed.';
      if (!isRecoveryPass && isRetryableDriveError(err)) {
        retryableFailedTasks.push(task);
      }
      emit({ activeFileName: task.name }, true);
    }
  };

  const worker = async (workerIdx: number) => {
    while (true) {
      if (signal.aborted || abortedForAuth) return;
      // If under rate-limit cooldown, only worker 0 proceeds gently
      if (workerIdx > 0 && Date.now() < rateCooldownUntil) {
        await new Promise((r) => setTimeout(r, 800));
        continue;
      }
      const idx = nextIndex++;
      if (idx >= tasks.length) return;
      await processTask(tasks[idx], false);
    }
  };

  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, (_, i) =>
    worker(i)
  );

  try {
    await Promise.all(workers);

    // Automatic low-concurrency recovery pass for any transient failures
    if (!abortedForAuth && !signal.aborted && retryableFailedTasks.length > 0) {
      for (const task of retryableFailedTasks) {
        if (signal.aborted || abortedForAuth) break;
        task.retries = (task.retries || 0) + 1;
        await new Promise((r) => setTimeout(r, 1100));
        await processTask(task, true);
      }
    }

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

        const totals = computeTotals();
        if (totals.failedCount === 0 && (zipBlob.size >= 512 * 1024 || succeeded >= 2)) {
          playZipCompleteChime();
        }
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
  } finally {
    clearInterval(samplerTimer);
  }
}
