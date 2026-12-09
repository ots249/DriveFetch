import React, { useState } from 'react';
import { User } from 'firebase/auth';
import {
  Clock,
  FolderDown,
  LogOut,
  Trash2,
  X,
} from 'lucide-react';
import {
  ExportFormatPreference,
  FileCategory,
  RecentFolder,
} from '../types/drive';
import { GoogleSignInButton } from './GoogleSignInButton';

interface SidebarProps {
  urlInput: string;
  onUrlInputChange: (val: string) => void;
  onLoadUrl: (url: string) => void;
  urlError: string | null;
  isLoadingFolder: boolean;
  isAuthenticated: boolean;
  isLoggingIn: boolean;
  user: User | null;
  onSignIn: () => void;
  onSignOut: () => void;
  categoryFilter: FileCategory;
  onCategoryChange: (cat: FileCategory) => void;
  categoryCounts: Record<FileCategory, number>;
  exportPref: ExportFormatPreference;
  onExportPrefChange: (pref: ExportFormatPreference) => void;
  recentFolders: RecentFolder[];
  activeFolderId: string | null;
  onSelectRecent: (folder: RecentFolder) => void;
  onRemoveRecent: (folderId: string) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const CATEGORY_LABELS: Array<{ id: FileCategory; label: string }> = [
  { id: 'all', label: 'All files' },
  { id: 'documents', label: 'Documents' },
  { id: 'images', label: 'Images' },
  { id: 'media', label: 'Video & audio' },
  { id: 'archives', label: 'Archives' },
  { id: 'other', label: 'Other' },
];

export const Sidebar: React.FC<SidebarProps> = ({
  urlInput,
  onUrlInputChange,
  onLoadUrl,
  urlError,
  isLoadingFolder,
  isAuthenticated,
  isLoggingIn,
  user,
  onSignIn,
  onSignOut,
  categoryFilter,
  onCategoryChange,
  categoryCounts,
  exportPref,
  onExportPrefChange,
  recentFolders,
  activeFolderId,
  onSelectRecent,
  onRemoveRecent,
  mobileOpen,
  onCloseMobile,
}) => {
  const [avatarFailed, setAvatarFailed] = useState(false);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onLoadUrl(urlInput);
    onCloseMobile();
  };

  const initials = (user?.displayName || user?.email || 'U')
    .split(/[\s@]+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('');

  const content = (
    <div className="flex flex-col h-full bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800">
      {/* Brand Header */}
      <div className="h-14 px-5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 shrink-0">
        <div className="flex items-center gap-2.5">
          <FolderDown className="w-5 h-5 text-blue-700 dark:text-blue-400 shrink-0" strokeWidth={2} />
          <span className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
            DriveFetch
          </span>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden min-w-[44px] min-h-[44px] inline-flex items-center justify-center text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white rounded-md cursor-pointer -mr-2"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-4 py-5 space-y-6">
        {/* Folder URL Input */}
        <form onSubmit={handleSubmit} className="space-y-2.5">
          <label
            htmlFor="drive-folder-url"
            className="block text-xs font-medium text-slate-700 dark:text-slate-300"
          >
            Folder link or ID
          </label>
          <input
            id="drive-folder-url"
            type="text"
            value={urlInput}
            onChange={(e) => onUrlInputChange(e.target.value)}
            placeholder="Paste Google Drive folder URL"
            spellCheck={false}
            className="w-full min-h-[44px] lg:min-h-0 px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-blue-600 dark:focus:border-blue-400 focus:ring-2 focus:ring-blue-600/15 transition-colors"
          />
          {urlError && (
            <p className="text-xs text-red-600 dark:text-red-400 leading-snug">{urlError}</p>
          )}
          <button
            type="submit"
            disabled={isLoadingFolder || !urlInput.trim()}
            className="w-full min-h-[44px] lg:min-h-0 py-2 px-4 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap cursor-pointer"
          >
            {isLoadingFolder ? 'Loading folder...' : 'Load folder'}
          </button>
        </form>

        <div className="border-t border-slate-100 dark:border-slate-800/80" />

        {/* File Type Filter */}
        <div className="space-y-1.5">
          <p className="px-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            Filter by type
          </p>
          <nav aria-label="File categories" className="space-y-0.5">
            {CATEGORY_LABELS.map((cat) => {
              const active = categoryFilter === cat.id;
              const count = categoryCounts[cat.id] || 0;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => {
                    onCategoryChange(cat.id);
                    onCloseMobile();
                  }}
                  className={`w-full min-h-[44px] lg:min-h-0 flex items-center justify-between px-2.5 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-medium'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/50 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  <span className="truncate">{cat.label}</span>
                  <span className="font-mono tabular-nums text-slate-400 dark:text-slate-500 ml-2">
                    {count}
                  </span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="border-t border-slate-100 dark:border-slate-800/80" />

        {/* Google Workspace Export Format */}
        <div className="space-y-2">
          <p className="px-0.5 text-xs font-medium text-slate-500 dark:text-slate-400">
            Google Docs export format
          </p>
          <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-950 rounded-md border border-slate-200/70 dark:border-slate-800">
            <button
              type="button"
              onClick={() => onExportPrefChange('office')}
              className={`min-h-[40px] lg:min-h-0 py-1.5 px-2 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                exportPref === 'office'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Office
            </button>
            <button
              type="button"
              onClick={() => onExportPrefChange('pdf')}
              className={`min-h-[40px] lg:min-h-0 py-1.5 px-2 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                exportPref === 'pdf'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              PDF
            </button>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
            {exportPref === 'office'
              ? 'Exports Docs to .docx, Sheets to .xlsx, and Slides to .pptx.'
              : 'Exports all Google Docs, Sheets, Slides, and Drawings as .pdf.'}
          </p>
        </div>

        {/* Recent Folders */}
        {recentFolders.length > 0 && (
          <>
            <div className="border-t border-slate-100 dark:border-slate-800/80" />
            <div className="space-y-1.5">
              <div className="px-2 flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                <Clock className="w-3.5 h-3.5" />
                <span>Recent folders</span>
              </div>
              <ul className="space-y-0.5">
                {recentFolders.map((folder) => {
                  const isActive = folder.id === activeFolderId;
                  return (
                    <li key={folder.id} className="group flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          onSelectRecent(folder);
                          onCloseMobile();
                        }}
                        className={`flex-1 min-w-0 min-h-[44px] lg:min-h-0 text-left px-2.5 py-1.5 text-xs rounded-md transition-colors truncate cursor-pointer ${
                          isActive
                            ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 font-medium'
                            : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/50 hover:text-slate-900 dark:hover:text-slate-200'
                        }`}
                        title={folder.name}
                      >
                        {folder.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveRecent(folder.id)}
                        aria-label={`Remove ${folder.name} from recent folders`}
                        className="opacity-100 lg:opacity-0 lg:group-hover:opacity-100 focus:opacity-100 min-w-[40px] min-h-[40px] lg:min-w-0 lg:min-h-0 inline-flex items-center justify-center p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400 rounded transition-opacity cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5 lg:w-3 lg:h-3" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          </>
        )}
      </div>

      {/* Account Footer */}
      <div className="p-4 border-t border-slate-200 dark:border-slate-800 shrink-0 space-y-2.5">
        {user ? (
          <>
            <div className="flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                {user.photoURL && !avatarFailed ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'Google account avatar'}
                    referrerPolicy="no-referrer"
                    onError={() => setAvatarFailed(true)}
                    className="w-8 h-8 rounded-full object-cover shrink-0 border border-slate-200 dark:border-slate-700"
                  />
                ) : (
                  <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center text-xs font-medium shrink-0">
                    {initials}
                  </div>
                )}
                <div className="min-w-0">
                  <p className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                    {user.displayName || 'Connected account'}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {user.email}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onSignOut}
                title="Sign out"
                aria-label="Sign out"
                className="min-w-[44px] min-h-[44px] lg:min-w-0 lg:min-h-0 inline-flex items-center justify-center p-1.5 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors shrink-0 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>

            {!isAuthenticated && (
              <button
                type="button"
                onClick={onSignIn}
                disabled={isLoggingIn}
                className="w-full min-h-[44px] lg:min-h-0 py-1.5 px-3 text-xs font-medium text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/40 hover:bg-blue-100 dark:hover:bg-blue-950/70 rounded-md transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
              >
                {isLoggingIn ? 'Reconnecting...' : 'Reconnect private Drive'}
              </button>
            )}
          </>
        ) : (
          <GoogleSignInButton
            onClick={onSignIn}
            disabled={isLoggingIn}
            label={isLoggingIn ? 'Signing in...' : 'Sign in with Google'}
            className="w-full"
          />
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop persistent sidebar */}
      <aside className="hidden lg:block w-[268px] shrink-0 h-screen sticky top-0">
        {content}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative w-[280px] max-w-[85vw] h-full z-10 shadow-xl">
            {content}
          </aside>
        </div>
      )}
    </>
  );
};
