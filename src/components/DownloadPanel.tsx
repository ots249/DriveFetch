import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  RotateCcw,
  SkipForward,
  X,
  XCircle,
} from 'lucide-react';
import { DownloadJobState, DriveItem } from '../types/drive';
import { formatBytes, formatSpeed } from '../lib/formatters';

interface DownloadPanelProps {
  job: DownloadJobState;
  onCancel: () => void;
  onDismiss: () => void;
  onRetryFailed: (failedItems: DriveItem[]) => void;
}

export const DownloadPanel: React.FC<DownloadPanelProps> = ({
  job,
  onCancel,
  onDismiss,
  onRetryFailed,
}) => {
  const [expanded, setExpanded] = useState(false);

  const isRunning = job.phase === 'downloading' || job.phase === 'zipping';
  const totalCount = job.tasks.length;
  const skippedCount = job.tasks.filter((t) => t.status === 'skipped').length;
  const failedItems = job.tasks.filter((t) => t.status === 'failed').map((t) => t.item);

  const elapsedSec = Math.max((Date.now() - job.startedAt) / 1000, 0.2);
  const speed = job.phase === 'downloading' ? job.bytesDownloaded / elapsedSec : 0;

  let progressPercent = 0;
  if (job.phase === 'done') {
    progressPercent = 100;
  } else if (job.phase === 'zipping') {
    progressPercent = job.zipPercent;
  } else if (job.totalBytes > 0) {
    progressPercent = Math.min(99, Math.round((job.bytesDownloaded / job.totalBytes) * 100));
  } else if (totalCount > 0) {
    progressPercent = Math.round(((job.completedCount + skippedCount) / totalCount) * 100);
  }

  const getHeadline = () => {
    switch (job.phase) {
      case 'downloading':
        if (job.mode === 'zip') return `Fetching files for ${job.archiveName}.zip`;
        if (job.mode === 'directory') return `Saving files into "${job.archiveName}"`;
        return `Downloading ${totalCount} file${totalCount === 1 ? '' : 's'} individually`;
      case 'zipping':
        return `Packaging ${job.archiveName}.zip`;
      case 'done':
        if (job.mode === 'zip') return `Saved ${job.archiveName}.zip`;
        if (job.mode === 'directory') {
          return `Saved ${job.completedCount} file${job.completedCount === 1 ? '' : 's'} to "${job.archiveName}"`;
        }
        return `Finished downloading ${job.completedCount} file${job.completedCount === 1 ? '' : 's'}`;
      case 'cancelled':
        return 'Download cancelled';
      case 'error':
        return 'Download stopped with errors';
      default:
        return '';
    }
  };

  return (
    <section
      aria-label="Download progress"
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden"
    >
      <div className="px-4 py-3.5 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            {isRunning && (
              <Loader2 className="w-4 h-4 text-blue-600 dark:text-blue-400 animate-spin shrink-0" />
            )}
            {job.phase === 'done' && job.failedCount === 0 && (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            )}
            {job.phase === 'done' && job.failedCount > 0 && (
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            )}
            {job.phase === 'cancelled' && (
              <XCircle className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />
            )}
            {job.phase === 'error' && (
              <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
            )}

            <div className="min-w-0">
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                {getHeadline()}
              </p>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
                <span>
                  {job.completedCount}/{totalCount} files
                </span>
                {job.totalBytes > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {formatBytes(job.bytesDownloaded)} / {formatBytes(job.totalBytes)}
                    </span>
                  </>
                )}
                {job.phase === 'downloading' && speed > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{formatSpeed(speed)}</span>
                  </>
                )}
                {job.failedCount > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-red-600 dark:text-red-400">
                      {job.failedCount} failed
                    </span>
                  </>
                )}
                {skippedCount > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-amber-600 dark:text-amber-400">
                      {skippedCount} skipped
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="text-xs font-mono tabular-nums font-medium text-slate-700 dark:text-slate-300 mr-1">
              {progressPercent}%
            </span>

            {!isRunning && failedItems.length > 0 && (
              <button
                type="button"
                onClick={() => onRetryFailed(failedItems)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Retry failed
              </button>
            )}

            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {expanded ? (
                <>
                  Hide queue
                  <ChevronUp className="w-3.5 h-3.5" />
                </>
              ) : (
                <>
                  Details
                  <ChevronDown className="w-3.5 h-3.5" />
                </>
              )}
            </button>

            {isRunning ? (
              <button
                type="button"
                onClick={onCancel}
                className="px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Cancel
              </button>
            ) : (
              <button
                type="button"
                onClick={onDismiss}
                aria-label="Dismiss download summary"
                className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Progress track */}
        <div className="w-full h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
          <div
            className={`h-full transition-all duration-150 ${
              job.phase === 'error'
                ? 'bg-red-600 dark:bg-red-500'
                : job.phase === 'cancelled'
                  ? 'bg-slate-400 dark:bg-slate-600'
                  : job.phase === 'done'
                    ? 'bg-emerald-600 dark:bg-emerald-500'
                    : 'bg-blue-700 dark:bg-blue-500'
            }`}
            style={{ width: `${progressPercent}%` }}
          />
        </div>

        {isRunning && job.activeFileName && (
          <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
            {job.phase === 'zipping' ? 'Compressing: ' : 'Current: '}
            <span className="text-slate-700 dark:text-slate-300 font-medium">
              {job.activeFileName}
            </span>
          </p>
        )}

        {job.errorMessage && (
          <p className="text-xs text-red-600 dark:text-red-400">{job.errorMessage}</p>
        )}
      </div>

      {expanded && (
        <div className="border-t border-slate-200 dark:border-slate-800 max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
          {job.tasks.map((task) => {
            const taskPct =
              task.status === 'completed'
                ? 100
                : task.totalBytes > 0
                  ? Math.min(99, Math.round((task.loadedBytes / task.totalBytes) * 100))
                  : 0;

            return (
              <div
                key={task.id}
                className="px-4 py-2 flex items-center justify-between gap-4 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-slate-800 dark:text-slate-200 truncate">{task.zipPath}</p>
                  {task.error && (
                    <p className="text-red-600 dark:text-red-400 truncate mt-0.5">{task.error}</p>
                  )}
                </div>
                <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  <span>{task.totalBytes > 0 ? formatBytes(task.totalBytes) : '—'}</span>
                  <span className="w-24 text-right flex items-center justify-end gap-1">
                    {task.status === 'completed' && (
                      <span className="text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Done
                      </span>
                    )}
                    {task.status === 'downloading' && (
                      <span className="text-blue-600 dark:text-blue-400 inline-flex items-center gap-1">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        {taskPct}%
                      </span>
                    )}
                    {task.status === 'queued' && <span>Queued</span>}
                    {task.status === 'skipped' && (
                      <span className="text-amber-600 dark:text-amber-400 inline-flex items-center gap-1">
                        <SkipForward className="w-3 h-3" />
                        Skipped
                      </span>
                    )}
                    {task.status === 'failed' && (
                      <span className="text-red-600 dark:text-red-400 inline-flex items-center gap-1">
                        <AlertCircle className="w-3.5 h-3.5" />
                        Failed
                      </span>
                    )}
                    {task.status === 'cancelled' && <span>Cancelled</span>}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
