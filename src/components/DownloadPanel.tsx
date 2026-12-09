import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  RotateCcw,
  SkipForward,
  Volume2,
  VolumeX,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { DownloadJobState, DriveItem } from '../types/drive';
import { formatBytes, formatSpeed } from '../lib/formatters';
import { isChimeEnabled, setChimeEnabled } from '../lib/soundEffects';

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
  const [showChart, setShowChart] = useState(true);
  const [soundOn, setSoundOn] = useState<boolean>(() => isChimeEnabled());

  const isPaused = job.phase === 'paused' || Boolean(job.offlinePaused);
  const isRunning = job.phase === 'downloading' || job.phase === 'zipping' || isPaused;
  const totalCount = job.tasks.length;
  const skippedCount = job.tasks.filter((t) => t.status === 'skipped').length;
  const failedItems = job.tasks.filter((t) => t.status === 'failed').map((t) => t.item);

  const elapsedSec = Math.max((Date.now() - job.startedAt) / 1000, 0.2);
  const averageSpeed = job.phase === 'downloading' ? job.bytesDownloaded / elapsedSec : 0;
  const liveSpeed = job.currentSpeedBps > 0 ? job.currentSpeedBps : averageSpeed;

  const peakSpeedBps = useMemo(() => {
    if (!job.speedHistory || job.speedHistory.length === 0) return liveSpeed;
    return Math.max(liveSpeed, ...job.speedHistory.map((p) => p.speedBps));
  }, [job.speedHistory, liveSpeed]);

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    setChimeEnabled(next);
  };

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
      case 'paused':
        return 'Paused offline — auto-resuming on reconnect';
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
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden transition-colors duration-300"
    >
      <div className="px-4 py-3.5 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="relative flex items-center justify-center shrink-0">
              {isPaused && (
                <>
                  <span
                    aria-hidden="true"
                    className="absolute inset-0 rounded-full bg-amber-500/20 dark:bg-amber-400/20 animate-ping"
                  />
                  <WifiOff className="relative w-4 h-4 text-amber-600 dark:text-amber-400" />
                </>
              )}
              {isRunning && !isPaused && (
                <>
                  <span
                    aria-hidden="true"
                    className="absolute inset-0 rounded-full bg-blue-500/25 dark:bg-blue-400/25 animate-ping"
                  />
                  <Loader2 className="relative w-4 h-4 text-blue-600 dark:text-blue-400 animate-spin" />
                </>
              )}
              {job.phase === 'done' && job.failedCount === 0 && (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 transition-transform duration-300 scale-100" />
              )}
              {job.phase === 'done' && job.failedCount > 0 && (
                <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              )}
              {job.phase === 'cancelled' && (
                <XCircle className="w-4 h-4 text-slate-500 dark:text-slate-400" />
              )}
              {job.phase === 'error' && (
                <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400" />
              )}
            </div>

            <div className="min-w-0">
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                {getHeadline()}
              </p>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
                {job.strategy === 'stream-zip' && (
                  <>
                    <span className="text-blue-700 dark:text-blue-400 font-sans font-medium">
                      Direct disk stream · 2+ GB ready
                    </span>
                    <span aria-hidden="true">·</span>
                  </>
                )}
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
                {job.phase === 'downloading' && liveSpeed > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-blue-700 dark:text-blue-400 font-medium">
                      {formatSpeed(liveSpeed)}
                    </span>
                  </>
                )}
                {(job.retryCount || 0) > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-slate-600 dark:text-slate-300 font-sans">
                      {job.retryCount} auto-retried
                    </span>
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

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <span className="text-xs font-mono tabular-nums font-medium text-slate-700 dark:text-slate-300 mr-1">
              {progressPercent}%
            </span>

            {job.mode === 'zip' && (
              <button
                type="button"
                onClick={toggleSound}
                aria-label={soundOn ? 'Mute completion chime' : 'Unmute completion chime'}
                title={soundOn ? 'Completion chime on' : 'Completion chime muted'}
                className="min-h-[40px] min-w-[40px] sm:min-h-0 sm:min-w-0 flex items-center justify-center p-1.5 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
              >
                {soundOn ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowChart((prev) => !prev)}
              aria-label={showChart ? 'Hide bandwidth graph' : 'Show bandwidth graph'}
              title={showChart ? 'Hide speed graph' : 'Show speed graph'}
              className={`min-h-[40px] min-w-[40px] sm:min-h-0 sm:min-w-0 flex items-center justify-center p-1.5 rounded-md transition-colors cursor-pointer ${
                showChart
                  ? 'text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/40'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Activity className="w-3.5 h-3.5" />
            </button>

            {!isRunning && failedItems.length > 0 && (
              <button
                type="button"
                onClick={() => onRetryFailed(failedItems)}
                className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-0 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Retry failed
              </button>
            )}

            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              className="inline-flex items-center gap-1 min-h-[40px] sm:min-h-0 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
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
                className="min-h-[40px] sm:min-h-0 px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Cancel
              </button>
            ) : (
              <button
                type="button"
                onClick={onDismiss}
                aria-label="Dismiss download summary"
                className="min-h-[40px] min-w-[40px] sm:min-h-0 sm:min-w-0 flex items-center justify-center p-1.5 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Progress track with smooth width transition & active pulse sheen */}
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progressPercent}
          className="relative w-full h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden"
        >
          <div
            className={`relative h-full rounded-full transition-[width,background-color] duration-300 ease-out overflow-hidden ${
              job.phase === 'error'
                ? 'bg-red-600 dark:bg-red-500'
                : job.phase === 'cancelled'
                  ? 'bg-slate-400 dark:bg-slate-600'
                  : job.phase === 'done'
                    ? 'bg-emerald-600 dark:bg-emerald-500'
                    : isPaused
                      ? 'bg-amber-500 dark:bg-amber-400'
                      : 'bg-blue-700 dark:bg-blue-500 shadow-[0_0_8px_rgba(37,99,235,0.45)]'
            }`}
            style={{ width: `${progressPercent}%` }}
          >
            {isRunning && !isPaused && (
              <span
                aria-hidden="true"
                className="absolute inset-y-0 left-0 w-1/2 bg-gradient-to-r from-transparent via-white/35 to-transparent animate-progress-sheen"
              />
            )}
          </div>
        </div>

        {isRunning && (job.activeFileName || isPaused) && (
          <p className="text-xs text-slate-500 dark:text-slate-400 truncate flex items-center gap-2">
            <span
              aria-hidden="true"
              className={`inline-block w-1.5 h-1.5 rounded-full animate-pulse shrink-0 ${
                isPaused ? 'bg-amber-500 dark:bg-amber-400' : 'bg-blue-600 dark:bg-blue-400'
              }`}
            />
            <span className="truncate">
              {isPaused ? (
                <span className="text-amber-700 dark:text-amber-300 font-medium">
                  Waiting for network reconnection (Range resumption ready)
                </span>
              ) : (
                <>
                  {job.phase === 'zipping' ? 'Compressing: ' : 'Current: '}
                  <span className="text-slate-700 dark:text-slate-300 font-medium">
                    {job.activeFileName}
                  </span>
                </>
              )}
            </span>
          </p>
        )}

        {/* Real-time Bandwidth / Speed Chart */}
        {showChart && job.speedHistory && job.speedHistory.length > 0 && (
          <div className="bg-slate-50/80 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 rounded-lg px-3 pt-2.5 pb-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5 text-[11px]">
              <span className="font-medium text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                {job.phase === 'downloading' && (
                  <span
                    aria-hidden="true"
                    className="w-1.5 h-1.5 rounded-full bg-blue-600 dark:bg-blue-400 animate-pulse"
                  />
                )}
                Throughput
              </span>
              <div className="flex items-center gap-3 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                <span>
                  Current:{' '}
                  <strong className="text-slate-800 dark:text-slate-200">
                    {formatSpeed(liveSpeed)}
                  </strong>
                </span>
                <span>
                  Peak:{' '}
                  <strong className="text-slate-800 dark:text-slate-200">
                    {formatSpeed(peakSpeedBps)}
                  </strong>
                </span>
              </div>
            </div>

            <div className="h-[96px] w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={job.speedHistory}
                  margin={{ top: 4, right: 6, left: -12, bottom: 0 }}
                >
                  <defs>
                    <linearGradient id="drivefetchSpeedFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#2563eb" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="#2563eb" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid
                    strokeDasharray="3 3"
                    vertical={false}
                    stroke="rgba(148, 163, 184, 0.22)"
                  />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 10, fill: '#94a3b8' }}
                    axisLine={false}
                    tickLine={false}
                    minTickGap={22}
                  />
                  <YAxis
                    tick={{ fontSize: 10, fill: '#94a3b8' }}
                    axisLine={false}
                    tickLine={false}
                    width={56}
                    tickFormatter={(val: number) =>
                      val >= 1024 ? `${(val / 1024).toFixed(1)} MB/s` : `${Math.round(val)} KB/s`
                    }
                  />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const pt = payload[0].payload as {
                        label: string;
                        speedBps: number;
                        bytesDownloaded: number;
                      };
                      return (
                        <div className="rounded-md bg-slate-900 dark:bg-slate-800 text-white px-2.5 py-1.5 text-[11px] shadow-md border border-slate-700 font-mono tabular-nums space-y-0.5">
                          <div className="text-slate-300">Elapsed: {pt.label}</div>
                          <div className="font-semibold text-blue-300">
                            {formatSpeed(pt.speedBps)}
                          </div>
                          <div className="text-slate-400">
                            Total: {formatBytes(pt.bytesDownloaded)}
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="speedKBps"
                    stroke="#2563eb"
                    strokeWidth={2}
                    fillOpacity={1}
                    fill="url(#drivefetchSpeedFill)"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {job.errorMessage && (
          <p className="text-xs text-red-600 dark:text-red-400">{job.errorMessage}</p>
        )}
      </div>

      {expanded && (
        <div className="border-t border-slate-200 dark:border-slate-800 max-h-60 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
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
                className={`px-4 py-2 flex flex-col gap-1.5 text-xs transition-colors duration-200 ${
                  task.status === 'downloading'
                    ? 'bg-blue-50/45 dark:bg-blue-950/20'
                    : task.status === 'completed'
                      ? 'bg-emerald-50/20 dark:bg-emerald-950/10'
                      : ''
                }`}
              >
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0 flex-1 flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className={`w-2 h-2 rounded-full shrink-0 transition-all duration-200 ${
                        task.status === 'downloading'
                          ? 'bg-blue-600 dark:bg-blue-400 animate-pulse ring-3 ring-blue-600/20'
                          : task.status === 'completed'
                            ? 'bg-emerald-600 dark:bg-emerald-400'
                            : task.status === 'failed'
                              ? 'bg-red-600 dark:bg-red-400'
                              : task.status === 'skipped'
                                ? 'bg-amber-500 dark:bg-amber-400'
                                : 'bg-slate-300 dark:bg-slate-600'
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-slate-800 dark:text-slate-200 truncate">
                        {task.zipPath}
                        {(task.retries || 0) > 0 && (
                          <span className="ml-2 text-[11px] font-mono text-amber-600 dark:text-amber-400">
                            (retried ×{task.retries})
                          </span>
                        )}
                      </p>
                      {task.error && (
                        <p className="text-red-600 dark:text-red-400 truncate mt-0.5">{task.error}</p>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    <span>{task.totalBytes > 0 ? formatBytes(task.totalBytes) : '—'}</span>
                    <span className="w-24 text-right flex items-center justify-end gap-1">
                      {task.status === 'completed' && (
                        <span className="text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1 transition-opacity duration-200">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Done
                        </span>
                      )}
                      {task.status === 'downloading' && (
                        <span className="text-blue-600 dark:text-blue-400 inline-flex items-center gap-1 animate-pulse">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          {taskPct}%
                        </span>
                      )}
                      {task.status === 'queued' && (
                        <span className="text-slate-400 dark:text-slate-500">Queued</span>
                      )}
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

                {task.status === 'downloading' && (
                  <div className="w-full h-1 bg-blue-100 dark:bg-blue-950/60 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-blue-600 dark:bg-blue-400 rounded-full transition-[width] duration-200 ease-out"
                      style={{ width: `${Math.max(4, taskPct)}%` }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
