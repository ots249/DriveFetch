export interface DriveItem {
  id: string;
  name: string;
  mimeType: string;
  size: number | null;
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
  /** Relative folder path inside the scanned root folder (e.g. "Lectures/Week 1") */
  relativePath: string;
  /** True if this item is a folder (or shortcut to a folder) */
  isFolder: boolean;
  /** True if this is a Google Workspace native document requiring export */
  isGoogleNative: boolean;
  /** Effective file ID (resolved shortcut targetId when applicable) */
  effectiveId: string;
  /** Effective MIME type (resolved shortcut targetMimeType when applicable) */
  effectiveMimeType: string;
}

export interface DriveFolderMeta {
  id: string;
  name: string;
  webViewLink?: string;
  modifiedTime?: string;
  resourceKey?: string;
  source?: 'oauth' | 'public';
}

export interface BreadcrumbNode {
  id: string;
  name: string;
  resourceKey?: string;
}

export interface RecentFolder {
  id: string;
  name: string;
  url: string;
  resourceKey?: string;
  lastOpenedAt: number;
  fileCount?: number;
}

export type ExportFormatPreference = 'office' | 'pdf';

export type FileCategory = 'all' | 'documents' | 'images' | 'media' | 'archives' | 'other';

export type SortField = 'name' | 'size' | 'modifiedTime' | 'type';
export type SortDirection = 'asc' | 'desc';

export type ViewScope = 'current' | 'recursive';

export type DownloadItemStatus =
  | 'queued'
  | 'downloading'
  | 'completed'
  | 'failed'
  | 'skipped'
  | 'cancelled';

export interface DownloadTaskItem {
  id: string;
  name: string;
  zipPath: string;
  totalBytes: number;
  loadedBytes: number;
  status: DownloadItemStatus;
  retries?: number;
  error?: string;
  item: DriveItem;
}

export interface DownloadSpeedPoint {
  elapsedSec: number;
  label: string;
  speedBps: number;
  speedKBps: number;
  bytesDownloaded: number;
}

export interface DownloadJobState {
  mode: 'zip' | 'individual' | 'directory';
  strategy?: 'browser-zip' | 'stream-zip' | 'individual' | 'directory';
  archiveName: string;
  phase: 'idle' | 'downloading' | 'paused' | 'zipping' | 'done' | 'cancelled' | 'error';
  offlinePaused?: boolean;
  tasks: DownloadTaskItem[];
  zipPercent: number;
  startedAt: number;
  bytesDownloaded: number;
  totalBytes: number;
  completedCount: number;
  failedCount: number;
  retryCount?: number;
  activeFileName: string;
  currentSpeedBps: number;
  speedHistory: DownloadSpeedPoint[];
  errorMessage?: string;
}
