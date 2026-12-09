import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileWarning,
  Loader2,
  Maximize2,
  Minimize2,
  Share2,
  WrapText,
  X,
} from 'lucide-react';
import { DriveItem, ExportFormatPreference } from '../types/drive';
import { downloadDriveFileBlob, fetchDriveFileContent } from '../lib/driveApi';
import { formatBytes, formatDate, getDownloadFilename, getReadableType } from '../lib/formatters';
import {
  getHighResThumbnailUrl,
  getPreviewKind,
  getSpreadsheetColumnLabel,
  parseDelimitedText,
  parseXlsxBlob,
  SpreadsheetSheet,
} from '../lib/previewUtils';
import { FileTypeIcon } from './FileTypeIcon';

interface PreviewModalProps {
  item: DriveItem;
  files: DriveItem[];
  accessToken: string | null;
  exportPref: ExportFormatPreference;
  isDownloading: boolean;
  onClose: () => void;
  onSelectFile: (item: DriveItem) => void;
  onDownload: (item: DriveItem) => void;
}

const MAX_TEXT_PREVIEW_BYTES = 262_144; // 256 KB
const MAX_CSV_PREVIEW_BYTES = 524_288; // 512 KB
const MAX_BINARY_PREVIEW_BYTES = 15 * 1024 * 1024; // 15 MB

export const PreviewModal: React.FC<PreviewModalProps> = ({
  item,
  files,
  accessToken,
  exportPref,
  isDownloading,
  onClose,
  onSelectFile,
  onDownload,
}) => {
  const kind = getPreviewKind(item);
  const currentIndex = files.findIndex((f) => f.id === item.id);
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex >= 0 && currentIndex < files.length - 1;

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);

  // Content states
  const [imageSrc, setImageSrc] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [wordWrap, setWordWrap] = useState(true);
  const [copiedText, setCopiedText] = useState(false);

  const [sheets, setSheets] = useState<SpreadsheetSheet[]>([]);
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);

  // Keyboard navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowLeft' && hasPrev) {
        e.preventDefault();
        onSelectFile(files[currentIndex - 1]);
      } else if (e.key === 'ArrowRight' && hasNext) {
        e.preventDefault();
        onSelectFile(files[currentIndex + 1]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentIndex, files, hasNext, hasPrev, onClose, onSelectFile]);

  // Load preview content on item change
  useEffect(() => {
    const controller = new AbortController();
    const createdUrls: string[] = [];

    setLoading(false);
    setError(null);
    setTruncated(false);
    setImageSrc(null);
    setZoomed(false);
    setTextContent(null);
    setSheets([]);
    setActiveSheetIdx(0);
    setPdfUrl(null);
    setCopiedText(false);

    const loadPreview = async () => {
      if (kind === 'unsupported') return;

      if (kind === 'image') {
        const hiRes = getHighResThumbnailUrl(item.thumbnailLink);
        if (hiRes) {
          setImageSrc(hiRes);
          return;
        }
        // Fallback: fetch raw image blob if no thumbnailLink is present
        if (item.size && item.size > MAX_BINARY_PREVIEW_BYTES) {
          setError('Image is larger than 15 MB and has no thumbnail preview. Download to inspect.');
          return;
        }
        setLoading(true);
        try {
          const { blob } = await fetchDriveFileContent(item, accessToken, exportPref, {
            signal: controller.signal,
          });
          if (controller.signal.aborted) return;
          const url = URL.createObjectURL(blob);
          createdUrls.push(url);
          setImageSrc(url);
        } catch (err: unknown) {
          if (controller.signal.aborted) return;
          setError(err instanceof Error ? err.message : 'Unable to load image preview.');
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
        return;
      }

      if (kind === 'text') {
        setLoading(true);
        try {
          const { blob, truncated: isTrunc } = await fetchDriveFileContent(
            item,
            accessToken,
            exportPref,
            {
              signal: controller.signal,
              overrideExportMime: item.isGoogleNative ? 'text/plain' : undefined,
              maxBytes: item.isGoogleNative ? undefined : MAX_TEXT_PREVIEW_BYTES,
            }
          );
          if (controller.signal.aborted) return;
          const text = await blob.text();
          if (controller.signal.aborted) return;
          setTextContent(text);
          setTruncated(isTrunc);
        } catch (err: unknown) {
          if (controller.signal.aborted) return;
          setError(err instanceof Error ? err.message : 'Unable to load text preview.');
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
        return;
      }

      if (kind === 'spreadsheet') {
        const ext = item.name.toLowerCase().split('.').pop();
        const isXlsx =
          !item.isGoogleNative &&
          (item.effectiveMimeType ===
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
            ext === 'xlsx');

        if (isXlsx && item.size && item.size > MAX_BINARY_PREVIEW_BYTES) {
          setError('Spreadsheet is larger than 15 MB. Download the file to open it locally.');
          return;
        }

        setLoading(true);
        try {
          if (isXlsx) {
            const { blob } = await fetchDriveFileContent(item, accessToken, exportPref, {
              signal: controller.signal,
            });
            if (controller.signal.aborted) return;
            const parsedSheets = await parseXlsxBlob(blob);
            if (controller.signal.aborted) return;
            if (parsedSheets.length === 0) {
              setError('No worksheet data found inside this spreadsheet.');
            } else {
              setSheets(parsedSheets);
            }
          } else {
            const { blob, truncated: isTrunc } = await fetchDriveFileContent(
              item,
              accessToken,
              exportPref,
              {
                signal: controller.signal,
                overrideExportMime: item.isGoogleNative ? 'text/csv' : undefined,
                maxBytes: item.isGoogleNative ? undefined : MAX_CSV_PREVIEW_BYTES,
              }
            );
            if (controller.signal.aborted) return;
            const text = await blob.text();
            if (controller.signal.aborted) return;
            const preferredDelim = ext === 'tsv' ? '\t' : undefined;
            const sheet = parseDelimitedText(text, preferredDelim);
            setSheets([sheet]);
            setTruncated(isTrunc || sheet.truncatedRows);
          }
        } catch (err: unknown) {
          if (controller.signal.aborted) return;
          setError(err instanceof Error ? err.message : 'Unable to preview this spreadsheet.');
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
        return;
      }

      if (kind === 'pdf') {
        if (item.size && item.size > MAX_BINARY_PREVIEW_BYTES) {
          const thumb = getHighResThumbnailUrl(item.thumbnailLink);
          if (thumb) {
            setImageSrc(thumb);
          } else {
            setError('PDF exceeds 15 MB preview limit. Download the file to read it.');
          }
          return;
        }

        setLoading(true);
        try {
          const { blob } = await fetchDriveFileContent(item, accessToken, exportPref, {
            signal: controller.signal,
          });
          if (controller.signal.aborted) return;
          const pdfBlob = new Blob([blob], { type: 'application/pdf' });
          const url = URL.createObjectURL(pdfBlob);
          createdUrls.push(url);
          setPdfUrl(url);
        } catch (err: unknown) {
          if (controller.signal.aborted) return;
          const thumb = getHighResThumbnailUrl(item.thumbnailLink);
          if (thumb) {
            setImageSrc(thumb);
          } else {
            setError(err instanceof Error ? err.message : 'Unable to load PDF preview.');
          }
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
      }
    };

    void loadPreview();

    return () => {
      controller.abort();
      for (const u of createdUrls) {
        URL.revokeObjectURL(u);
      }
    };
  }, [accessToken, exportPref, item, kind]);

  const handleImageError = async () => {
    // If thumbnail URL failed (e.g. expired or non-lh3), fall back to fetching the image blob
    if (imageSrc && item.thumbnailLink && imageSrc.startsWith('http')) {
      if (item.size && item.size > MAX_BINARY_PREVIEW_BYTES) {
        setImageSrc(null);
        setError('Thumbnail unavailable. Click Download to view the full image.');
        return;
      }
      setImageSrc(null);
      setLoading(true);
      try {
        const { blob } = await fetchDriveFileContent(item, accessToken, exportPref);
        if (blob.type.startsWith('image/')) {
          setImageSrc(URL.createObjectURL(blob));
        } else {
          setError('Preview thumbnail could not be rendered for this file format.');
        }
      } catch {
        setError('Preview thumbnail could not be loaded.');
      } finally {
        setLoading(false);
      }
    } else {
      setImageSrc(null);
      setError('Image preview could not be rendered in this browser.');
    }
  };

  const handleCopyText = async () => {
    if (!textContent) return;
    try {
      await navigator.clipboard.writeText(textContent);
      setCopiedText(true);
      setTimeout(() => setCopiedText(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const [isSharing, setIsSharing] = useState(false);

  const canWebShare =
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function';

  const handleShareFile = async () => {
    if (!canWebShare || isSharing) return;
    setIsSharing(true);
    try {
      const blob = await downloadDriveFileBlob(item, accessToken, exportPref);
      const filename = getDownloadFilename(item, exportPref);
      const file = new File([blob], filename, {
        type: blob.type || 'application/octet-stream',
      });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: filename,
        });
      } else {
        onDownload(item);
      }
    } catch (err: unknown) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        onDownload(item);
      }
    } finally {
      setIsSharing(false);
    }
  };

  const activeSheet = sheets[activeSheetIdx] || null;
  const maxColCount = activeSheet
    ? activeSheet.rows.reduce((max, r) => Math.max(max, r.length), 0)
    : 0;
  const modifiedLabel = item.modifiedTime
    ? formatDate(item.modifiedTime)
    : item.modifiedDisplay || '—';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-0 sm:p-6 bg-slate-950/60 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="preview-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-5xl h-[100dvh] sm:h-[86vh] sm:max-h-[820px] bg-white dark:bg-slate-900 border-0 sm:border border-slate-200 dark:border-slate-800 rounded-none sm:rounded-lg shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <header className="px-3 sm:px-5 py-2.5 sm:py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 sm:gap-3 shrink-0">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <FileTypeIcon item={item} className="w-5 h-5 shrink-0" />
            <div className="min-w-0">
              <h2
                id="preview-modal-title"
                className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate"
                title={item.name}
              >
                {item.name}
              </h2>
              <div className="flex flex-wrap items-center gap-x-1.5 sm:gap-x-2 text-[11px] sm:text-xs text-slate-500 dark:text-slate-400">
                <span>{getReadableType(item)}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {item.isGoogleNative ? 'Google Workspace' : formatBytes(item.size)}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{modifiedLabel}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            {files.length > 1 && currentIndex >= 0 && (
              <div className="hidden sm:flex items-center gap-1 mr-1.5 border-r border-slate-200 dark:border-slate-800 pr-2.5">
                <button
                  type="button"
                  disabled={!hasPrev}
                  onClick={() => hasPrev && onSelectFile(files[currentIndex - 1])}
                  title="Previous file (Left arrow)"
                  aria-label="Previous file"
                  className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 rounded-md transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 px-1">
                  {currentIndex + 1}/{files.length}
                </span>
                <button
                  type="button"
                  disabled={!hasNext}
                  onClick={() => hasNext && onSelectFile(files[currentIndex + 1])}
                  title="Next file (Right arrow)"
                  aria-label="Next file"
                  className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 rounded-md transition-colors cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}

            <button
              type="button"
              disabled={isDownloading}
              onClick={() => onDownload(item)}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap cursor-pointer"
            >
              {isDownloading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              <span>Download</span>
            </button>

            {item.webViewLink && (
              <a
                href={item.webViewLink}
                target="_blank"
                rel="noopener noreferrer"
                title="Open in Google Drive"
                aria-label="Open in Google Drive"
                className="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 flex items-center justify-center p-1.5 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors"
              >
                <ExternalLink className="w-4 h-4" />
              </a>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="Close preview"
              className="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 flex items-center justify-center p-1.5 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
            >
              <X className="w-5 h-5 sm:w-4 sm:h-4" />
            </button>
          </div>
        </header>

        {/* Modal Body */}
        <div className="flex-1 min-h-0 flex flex-col bg-slate-50 dark:bg-slate-950 overflow-hidden">
          {loading ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8 text-xs text-slate-500 dark:text-slate-400">
              <Loader2 className="w-6 h-6 text-blue-600 dark:text-blue-400 animate-spin" />
              <span>Loading preview...</span>
            </div>
          ) : error ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8 text-center max-w-md mx-auto">
              <AlertCircle className="w-7 h-7 text-amber-600 dark:text-amber-400" />
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                Preview unavailable
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">{error}</p>
              <button
                type="button"
                disabled={isDownloading}
                onClick={() => onDownload(item)}
                className="mt-1 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Download file instead
              </button>
            </div>
          ) : imageSrc ? (
            <div className="flex-1 min-h-0 flex flex-col">
              <div className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 shrink-0">
                <span>
                  {item.effectiveMimeType.startsWith('image/')
                    ? 'Image thumbnail preview'
                    : 'Document thumbnail preview'}
                </span>
                <button
                  type="button"
                  onClick={() => setZoomed((z) => !z)}
                  className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded transition-colors cursor-pointer"
                >
                  {zoomed ? (
                    <>
                      <Minimize2 className="w-3.5 h-3.5" />
                      Fit to window
                    </>
                  ) : (
                    <>
                      <Maximize2 className="w-3.5 h-3.5" />
                      Zoom in
                    </>
                  )}
                </button>
              </div>
              <div className="flex-1 overflow-auto p-4 sm:p-6 flex items-center justify-center">
                <img
                  src={imageSrc}
                  alt={item.name}
                  referrerPolicy="no-referrer"
                  onError={() => void handleImageError()}
                  className={
                    zoomed
                      ? 'max-w-none rounded shadow-sm'
                      : 'max-w-full max-h-full object-contain rounded shadow-sm'
                  }
                />
              </div>
            </div>
          ) : textContent !== null ? (
            <div className="flex-1 min-h-0 flex flex-col">
              <div className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
                <span className="text-slate-500 dark:text-slate-400">
                  {truncated
                    ? 'Showing first 256 KB · Download full file for complete contents'
                    : `${textContent.split('\n').length} lines`}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setWordWrap((w) => !w)}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded transition-colors cursor-pointer ${
                      wordWrap
                        ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-medium'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <WrapText className="w-3.5 h-3.5" />
                    Wrap
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopyText()}
                    className="inline-flex items-center gap-1 px-2 py-1 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded transition-colors cursor-pointer"
                  >
                    {copiedText ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Copy text
                      </>
                    )}
                  </button>
                </div>
              </div>
              <div className="flex-1 overflow-auto p-4 sm:p-5 bg-white dark:bg-slate-950">
                <pre
                  className={`font-mono text-xs leading-relaxed text-slate-800 dark:text-slate-200 ${
                    wordWrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                  }`}
                >
                  {textContent || '(Empty file)'}
                </pre>
              </div>
            </div>
          ) : activeSheet ? (
            <div className="flex-1 min-h-0 flex flex-col">
              <div className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
                <div className="flex items-center gap-1 overflow-x-auto">
                  {sheets.map((sheet, idx) => (
                    <button
                      key={`${sheet.name}-${idx}`}
                      type="button"
                      onClick={() => setActiveSheetIdx(idx)}
                      className={`px-2.5 py-1 rounded text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                        idx === activeSheetIdx
                          ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                          : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {sheet.name}
                    </button>
                  ))}
                </div>
                <span className="text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                  {activeSheet.rows.length} rows
                  {(truncated || activeSheet.truncatedRows) && ' (preview capped at 250 rows)'}
                </span>
              </div>
              <div className="flex-1 overflow-auto bg-white dark:bg-slate-950">
                {activeSheet.rows.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                    This worksheet is empty.
                  </div>
                ) : (
                  <table className="border-collapse text-xs min-w-full">
                    <thead className="sticky top-0 z-10 bg-slate-100 dark:bg-slate-900 text-slate-500 dark:text-slate-400">
                      <tr>
                        <th className="w-12 px-2.5 py-1.5 border-b border-r border-slate-200 dark:border-slate-800 text-right font-mono font-normal">
                          #
                        </th>
                        {Array.from({ length: Math.min(maxColCount, 40) }).map((_, colIdx) => (
                          <th
                            key={colIdx}
                            className="px-3 py-1.5 border-b border-r border-slate-200 dark:border-slate-800 text-left font-mono font-medium min-w-[110px]"
                          >
                            {getSpreadsheetColumnLabel(colIdx)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {activeSheet.rows.map((row, rIdx) => (
                        <tr
                          key={rIdx}
                          className={
                            rIdx === 0
                              ? 'bg-slate-50/70 dark:bg-slate-900/40 font-medium'
                              : 'hover:bg-slate-50/60 dark:hover:bg-slate-900/30'
                          }
                        >
                          <td className="px-2.5 py-1.5 border-r border-slate-200 dark:border-slate-800 text-right font-mono tabular-nums text-slate-400 dark:text-slate-500 select-none">
                            {rIdx + 1}
                          </td>
                          {Array.from({ length: Math.min(maxColCount, 40) }).map((_, cIdx) => (
                            <td
                              key={cIdx}
                              className="px-3 py-1.5 border-r border-slate-100 dark:border-slate-800/70 text-slate-800 dark:text-slate-200 max-w-[260px] truncate tabular-nums"
                              title={row[cIdx] || ''}
                            >
                              {row[cIdx] ?? ''}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          ) : pdfUrl ? (
            <iframe
              src={pdfUrl}
              title={`PDF preview of ${item.name}`}
              className="w-full h-full border-0 bg-white"
            />
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8 text-center max-w-md mx-auto">
              <FileWarning className="w-7 h-7 text-slate-400 dark:text-slate-500" />
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                No inline preview for this file type
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                {getReadableType(item)} files can be downloaded directly to open on your device.
              </p>
              <button
                type="button"
                disabled={isDownloading}
                onClick={() => onDownload(item)}
                className="mt-1 inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Download file
              </button>
            </div>
          )}
        </div>

        {/* Mobile Bottom Thumb Navigation & Download Bar (< sm) */}
        <footer className="sm:hidden px-3 py-2 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-2 shrink-0 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          {files.length > 1 && currentIndex >= 0 ? (
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={!hasPrev}
                onClick={() => hasPrev && onSelectFile(files[currentIndex - 1])}
                aria-label="Previous file"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 disabled:opacity-35 rounded-lg cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 px-1.5">
                {currentIndex + 1}/{files.length}
              </span>
              <button
                type="button"
                disabled={!hasNext}
                onClick={() => hasNext && onSelectFile(files[currentIndex + 1])}
                aria-label="Next file"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 disabled:opacity-35 rounded-lg cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div />
          )}

          <div className="flex items-center gap-2">
            {canWebShare && (
              <button
                type="button"
                disabled={isSharing || isDownloading}
                onClick={() => void handleShareFile()}
                className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 rounded-lg disabled:opacity-50 cursor-pointer"
              >
                {isSharing ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Share2 className="w-4 h-4" />
                )}
                <span>Share</span>
              </button>
            )}

            <button
              type="button"
              disabled={isDownloading}
              onClick={() => onDownload(item)}
              className="min-h-[44px] inline-flex items-center gap-1.5 px-4 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 rounded-lg disabled:opacity-50 cursor-pointer"
            >
              {isDownloading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              <span>Download</span>
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
};
