import React, { useEffect, useRef } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  FolderArchive,
  FolderOpen,
  Loader2,
  SearchX,
} from 'lucide-react';
import {
  DriveItem,
  ExportFormatPreference,
  SortDirection,
  SortField,
  ViewScope,
} from '../types/drive';
import {
  formatBytes,
  formatDate,
  getGoogleExportSpec,
  getReadableType,
} from '../lib/formatters';
import { FileTypeIcon } from './FileTypeIcon';

interface FileTableProps {
  items: DriveItem[];
  isLoading: boolean;
  viewScope: ViewScope;
  exportPref: ExportFormatPreference;
  selectedIds: Set<string>;
  onToggleSelect: (id: string) => void;
  onToggleSelectAllVisible: () => void;
  sortField: SortField;
  sortDirection: SortDirection;
  onSort: (field: SortField) => void;
  onOpenFolder: (folder: DriveItem) => void;
  onPreviewFile: (file: DriveItem) => void;
  onDownloadSingleFile: (file: DriveItem) => void;
  onDownloadSubfolderZip: (folder: DriveItem) => void;
  activeSingleDownloadIds: Set<string>;
  isJobRunning: boolean;
  hasActiveFilters: boolean;
  onClearFilters: () => void;
}

export const FileTable: React.FC<FileTableProps> = ({
  items,
  isLoading,
  viewScope,
  exportPref,
  selectedIds,
  onToggleSelect,
  onToggleSelectAllVisible,
  sortField,
  sortDirection,
  onSort,
  onOpenFolder,
  onPreviewFile,
  onDownloadSingleFile,
  onDownloadSubfolderZip,
  activeSingleDownloadIds,
  isJobRunning,
  hasActiveFilters,
  onClearFilters,
}) => {
  const selectAllDesktopRef = useRef<HTMLInputElement>(null);
  const selectAllMobileRef = useRef<HTMLInputElement>(null);

  const selectedVisibleCount = items.filter((i) => selectedIds.has(i.id)).length;
  const allVisibleSelected = items.length > 0 && selectedVisibleCount === items.length;
  const someVisibleSelected = selectedVisibleCount > 0 && selectedVisibleCount < items.length;

  useEffect(() => {
    if (selectAllDesktopRef.current) {
      selectAllDesktopRef.current.indeterminate = someVisibleSelected;
    }
    if (selectAllMobileRef.current) {
      selectAllMobileRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  const renderSortIcon = (field: SortField) => {
    if (sortField !== field) return null;
    return sortDirection === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-slate-700 dark:text-slate-200 shrink-0" />
    ) : (
      <ArrowDown className="w-3 h-3 text-slate-700 dark:text-slate-200 shrink-0" />
    );
  };

  const emptyStateBlock = (
    <div className="px-6 py-14 text-center">
      <div className="max-w-sm mx-auto flex flex-col items-center gap-2.5">
        {hasActiveFilters ? (
          <>
            <SearchX className="w-6 h-6 text-slate-400 dark:text-slate-500" />
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
              No matching files
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No items match your current search or category filter.
            </p>
            <button
              type="button"
              onClick={onClearFilters}
              className="mt-1 min-h-[44px] px-4 py-2 text-xs font-medium text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 rounded-md transition-colors cursor-pointer"
            >
              Clear filters
            </button>
          </>
        ) : (
          <>
            <FolderOpen className="w-6 h-6 text-slate-400 dark:text-slate-500" />
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
              This folder is empty
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              There are no accessible files or subfolders in this directory.
            </p>
          </>
        )}
      </div>
    </div>
  );

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
      {/* Mobile Touch List View (< md) */}
      <div className="md:hidden">
        {/* Mobile Header: Select All + Sort Control */}
        <div className="min-h-[48px] px-2 pr-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 flex items-center justify-between gap-2">
          <label className="min-h-[44px] px-2 inline-flex items-center gap-2.5 text-xs font-medium text-slate-600 dark:text-slate-300 cursor-pointer">
            <input
              ref={selectAllMobileRef}
              type="checkbox"
              checked={allVisibleSelected}
              disabled={items.length === 0 || isLoading}
              onChange={onToggleSelectAllVisible}
              aria-label="Select all visible items"
              className="w-4 h-4 rounded border-slate-300 dark:border-slate-700 text-blue-700 focus:ring-blue-600/30 cursor-pointer disabled:opacity-40"
            />
            <span>
              {selectedVisibleCount > 0 ? `${selectedVisibleCount} selected` : `Select all (${items.length})`}
            </span>
          </label>

          <div className="flex items-center gap-1">
            <select
              aria-label="Sort items by"
              value={sortField}
              onChange={(e) => onSort(e.target.value as SortField)}
              className="h-9 px-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md text-slate-700 dark:text-slate-200 focus:outline-none focus:border-blue-600"
            >
              <option value="name">Sort: Name</option>
              <option value="type">Sort: Type</option>
              <option value="size">Sort: Size</option>
              <option value="modifiedTime">Sort: Date</option>
            </select>
            <button
              type="button"
              onClick={() => onSort(sortField)}
              aria-label={sortDirection === 'asc' ? 'Sort descending' : 'Sort ascending'}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
            >
              {sortDirection === 'asc' ? (
                <ArrowUp className="w-3.5 h-3.5" />
              ) : (
                <ArrowDown className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Mobile List Rows */}
        {isLoading ? (
          <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="min-h-[62px] px-3 py-2.5 flex items-center gap-3">
                <div className="w-5 h-5 rounded bg-slate-100 dark:bg-slate-800 animate-pulse shrink-0" />
                <div className="flex-1 space-y-2">
                  <div
                    className="h-3.5 rounded bg-slate-100 dark:bg-slate-800 animate-pulse"
                    style={{ width: `${50 + ((idx * 13) % 35)}%` }}
                  />
                  <div className="h-2.5 w-28 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
                </div>
                <div className="w-9 h-9 rounded bg-slate-100 dark:bg-slate-800 animate-pulse shrink-0" />
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          emptyStateBlock
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {items.map((item) => {
              const isSelected = selectedIds.has(item.id);
              const isDownloadingSingle = activeSingleDownloadIds.has(item.id);
              const exportSpec = item.isGoogleNative
                ? getGoogleExportSpec(item.effectiveMimeType, exportPref)
                : null;
              const isUnsupportedNative = item.isGoogleNative && !exportSpec;
              const typeLabel = getReadableType(item);
              const modifiedText = item.modifiedTime
                ? formatDate(item.modifiedTime)
                : item.modifiedDisplay || '';
              const sizeText = item.isFolder
                ? 'Folder'
                : item.isGoogleNative
                  ? exportSpec?.label || 'Export'
                  : formatBytes(item.size);

              return (
                <li
                  key={item.id}
                  onClick={() => {
                    if (item.isFolder) {
                      onOpenFolder(item);
                    } else {
                      onPreviewFile(item);
                    }
                  }}
                  className={`min-h-[62px] px-1.5 py-2 flex items-center gap-1 transition-colors cursor-pointer active:bg-slate-100 dark:active:bg-slate-800/70 ${
                    isSelected ? 'bg-blue-50/70 dark:bg-blue-950/30' : ''
                  }`}
                >
                  {/* 44x44px Checkbox Touch Target */}
                  <div
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleSelect(item.id);
                    }}
                    className="min-h-[44px] min-w-[44px] flex items-center justify-center shrink-0"
                  >
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => {}}
                      aria-label={`Select ${item.name}`}
                      className="w-4 h-4 rounded border-slate-300 dark:border-slate-700 text-blue-700 focus:ring-blue-600/30 pointer-events-none"
                    />
                  </div>

                  {/* Main Row Tap Target */}
                  <div className="flex-1 min-w-0 flex items-center gap-2.5 py-1">
                    <FileTypeIcon item={item} className="w-5 h-5 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] font-medium text-slate-900 dark:text-slate-100 truncate">
                        {item.name}
                      </p>
                      <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
                        <span className="font-sans">{typeLabel}</span>
                        {!item.isFolder && sizeText !== '—' && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{sizeText}</span>
                          </>
                        )}
                        {modifiedText && modifiedText !== '—' && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{modifiedText}</span>
                          </>
                        )}
                      </div>
                      {viewScope === 'recursive' && item.relativePath && (
                        <p className="text-[11px] text-slate-400 dark:text-slate-500 truncate mt-0.5">
                          {item.relativePath}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* 44x44px Action Touch Target */}
                  <div
                    className="shrink-0 flex items-center"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {item.isFolder ? (
                      <button
                        type="button"
                        disabled={isJobRunning}
                        onClick={() => onDownloadSubfolderZip(item)}
                        aria-label={`Download folder ${item.name} as ZIP`}
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-500 dark:text-slate-400 hover:text-blue-700 dark:hover:text-blue-400 rounded-md disabled:opacity-40 cursor-pointer"
                      >
                        <FolderArchive className="w-4 h-4" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isDownloadingSingle || isUnsupportedNative}
                        onClick={() => onDownloadSingleFile(item)}
                        aria-label={`Download ${item.name}`}
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-500 dark:text-slate-400 hover:text-blue-700 dark:hover:text-blue-400 rounded-md disabled:opacity-35 cursor-pointer"
                      >
                        {isDownloadingSingle ? (
                          <Loader2 className="w-4 h-4 animate-spin text-blue-600 dark:text-blue-400" />
                        ) : (
                          <Download className="w-4 h-4" />
                        )}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Desktop High-Density Data Table (>= md) */}
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="h-10 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-xs font-medium text-slate-500 dark:text-slate-400">
              <th className="w-11 pl-4 pr-2">
                <input
                  ref={selectAllDesktopRef}
                  type="checkbox"
                  checked={allVisibleSelected}
                  disabled={items.length === 0 || isLoading}
                  onChange={onToggleSelectAllVisible}
                  aria-label="Select all visible items"
                  className="w-4 h-4 rounded border-slate-300 dark:border-slate-700 text-blue-700 focus:ring-blue-600/30 cursor-pointer disabled:opacity-40"
                />
              </th>
              <th className="px-3">
                <button
                  type="button"
                  onClick={() => onSort('name')}
                  className="inline-flex items-center gap-1.5 hover:text-slate-900 dark:hover:text-slate-100 transition-colors cursor-pointer"
                >
                  <span>Name</span>
                  {renderSortIcon('name')}
                </button>
              </th>
              <th className="w-36 px-3">
                <button
                  type="button"
                  onClick={() => onSort('type')}
                  className="inline-flex items-center gap-1.5 hover:text-slate-900 dark:hover:text-slate-100 transition-colors cursor-pointer"
                >
                  <span>Type</span>
                  {renderSortIcon('type')}
                </button>
              </th>
              <th className="w-28 px-3 text-right">
                <button
                  type="button"
                  onClick={() => onSort('size')}
                  className="inline-flex items-center justify-end gap-1.5 ml-auto hover:text-slate-900 dark:hover:text-slate-100 transition-colors cursor-pointer"
                >
                  <span>Size</span>
                  {renderSortIcon('size')}
                </button>
              </th>
              <th className="w-32 px-3 text-right">
                <button
                  type="button"
                  onClick={() => onSort('modifiedTime')}
                  className="inline-flex items-center justify-end gap-1.5 ml-auto hover:text-slate-900 dark:hover:text-slate-100 transition-colors cursor-pointer"
                >
                  <span>Modified</span>
                  {renderSortIcon('modifiedTime')}
                </button>
              </th>
              <th className="w-28 pl-2 pr-4 text-right">Actions</th>
            </tr>
          </thead>

          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-[13px]">
            {isLoading ? (
              Array.from({ length: 8 }).map((_, idx) => (
                <tr key={idx} className="h-[44px]">
                  <td className="pl-4 pr-2">
                    <div className="w-4 h-4 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
                  </td>
                  <td className="px-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-4 h-4 rounded bg-slate-100 dark:bg-slate-800 animate-pulse shrink-0" />
                      <div
                        className="h-3.5 rounded bg-slate-100 dark:bg-slate-800 animate-pulse"
                        style={{ width: `${38 + ((idx * 17) % 38)}%` }}
                      />
                    </div>
                  </td>
                  <td className="px-3">
                    <div className="h-3 w-16 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
                  </td>
                  <td className="px-3">
                    <div className="h-3 w-14 rounded bg-slate-100 dark:bg-slate-800 animate-pulse ml-auto" />
                  </td>
                  <td className="px-3">
                    <div className="h-3 w-20 rounded bg-slate-100 dark:bg-slate-800 animate-pulse ml-auto" />
                  </td>
                  <td className="pl-2 pr-4">
                    <div className="h-3 w-12 rounded bg-slate-100 dark:bg-slate-800 animate-pulse ml-auto" />
                  </td>
                </tr>
              ))
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={6}>{emptyStateBlock}</td>
              </tr>
            ) : (
              items.map((item) => {
                const isSelected = selectedIds.has(item.id);
                const isDownloadingSingle = activeSingleDownloadIds.has(item.id);
                const exportSpec = item.isGoogleNative
                  ? getGoogleExportSpec(item.effectiveMimeType, exportPref)
                  : null;
                const isUnsupportedNative = item.isGoogleNative && !exportSpec;
                const typeLabel = getReadableType(item);
                const modifiedText = item.modifiedTime
                  ? formatDate(item.modifiedTime)
                  : item.modifiedDisplay || '—';

                return (
                  <tr
                    key={item.id}
                    onClick={() => {
                      if (item.isFolder) {
                        onOpenFolder(item);
                      } else {
                        onPreviewFile(item);
                      }
                    }}
                    className={`h-[44px] transition-colors cursor-pointer group ${
                      isSelected
                        ? 'bg-blue-50/60 dark:bg-blue-950/25'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <td
                      className="pl-4 pr-2"
                      onClick={(e) => {
                        e.stopPropagation();
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => onToggleSelect(item.id)}
                        aria-label={`Select ${item.name}`}
                        className="w-4 h-4 rounded border-slate-300 dark:border-slate-700 text-blue-700 focus:ring-blue-600/30 cursor-pointer"
                      />
                    </td>

                    <td className="px-3 max-w-[380px]">
                      {item.isFolder ? (
                        <div className="flex items-center gap-2.5 text-left w-full py-1">
                          <FileTypeIcon item={item} />
                          <span className="font-medium text-slate-900 dark:text-slate-100 group-hover:text-blue-700 dark:group-hover:text-blue-400 truncate transition-colors">
                            {item.name}
                          </span>
                          <ChevronRight className="w-3.5 h-3.5 text-slate-400 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                        </div>
                      ) : (
                        <div className="flex items-center gap-2.5 min-w-0 py-1">
                          <FileTypeIcon item={item} />
                          <div className="min-w-0">
                            <p
                              className="text-slate-800 dark:text-slate-100 group-hover:text-blue-700 dark:group-hover:text-blue-400 truncate transition-colors"
                              title={item.name}
                            >
                              {item.name}
                            </p>
                            {viewScope === 'recursive' && item.relativePath && (
                              <p
                                className="text-[11px] text-slate-400 dark:text-slate-500 truncate"
                                title={item.relativePath}
                              >
                                {item.relativePath}
                              </p>
                            )}
                          </div>
                        </div>
                      )}
                    </td>

                    <td className="px-3 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      <span>{typeLabel}</span>
                      {exportSpec && (
                        <>
                          <span
                            className="mx-1.5 text-slate-300 dark:text-slate-700"
                            aria-hidden="true"
                          >
                            ·
                          </span>
                          <span className="font-mono text-[11px] text-slate-400 dark:text-slate-500">
                            {exportSpec.label}
                          </span>
                        </>
                      )}
                    </td>

                    <td className="px-3 text-right font-mono tabular-nums text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {item.isFolder ? '—' : item.isGoogleNative ? 'Export' : formatBytes(item.size)}
                    </td>

                    <td className="px-3 text-right font-mono tabular-nums text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {modifiedText}
                    </td>

                    <td
                      className="pl-2 pr-4"
                      onClick={(e) => {
                        e.stopPropagation();
                      }}
                    >
                      <div className="flex items-center justify-end gap-1">
                        {!item.isFolder && (
                          <button
                            type="button"
                            onClick={() => onPreviewFile(item)}
                            title={`Preview ${item.name}`}
                            aria-label={`Preview ${item.name}`}
                            className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {item.isFolder ? (
                          <button
                            type="button"
                            disabled={isJobRunning}
                            onClick={() => onDownloadSubfolderZip(item)}
                            title={`Download "${item.name}" as ZIP`}
                            aria-label={`Download folder ${item.name} as ZIP`}
                            className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-blue-700 dark:hover:text-blue-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors disabled:opacity-40 cursor-pointer"
                          >
                            <FolderArchive className="w-4 h-4" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isDownloadingSingle || isUnsupportedNative}
                            onClick={() => onDownloadSingleFile(item)}
                            title={
                              isUnsupportedNative
                                ? 'Cannot export this Google Workspace type directly'
                                : `Download ${item.name}`
                            }
                            aria-label={`Download ${item.name}`}
                            className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-blue-700 dark:hover:text-blue-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                          >
                            {isDownloadingSingle ? (
                              <Loader2 className="w-4 h-4 animate-spin text-blue-600 dark:text-blue-400" />
                            ) : (
                              <Download className="w-4 h-4" />
                            )}
                          </button>
                        )}

                        {item.webViewLink && (
                          <a
                            href={item.webViewLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Open in Google Drive"
                            aria-label={`Open ${item.name} in Google Drive`}
                            className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
