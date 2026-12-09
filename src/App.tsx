import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { User } from 'firebase/auth';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  Check,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FolderDown,
  Loader2,
  Menu,
  Moon,
  RefreshCw,
  Search,
  Sun,
  X,
} from 'lucide-react';
import {
  BreadcrumbNode,
  DownloadJobState,
  DriveFolderMeta,
  DriveItem,
  ExportFormatPreference,
  FileCategory,
  RecentFolder,
  SortDirection,
  SortField,
  ViewScope,
} from './types/drive';
import {
  clearAccessToken,
  getAccessToken,
  googleSignIn,
  initAuth,
  logout,
} from './lib/driveAuth';
import {
  downloadDriveFileBlob,
  DriveApiError,
  fetchFolderMetadata,
  listFolderChildren,
  RecursiveScanProgress,
  scanFolderRecursively,
} from './lib/driveApi';
import {
  exportManifestCsv,
  runDownloadJob,
  triggerBrowserDownload,
} from './lib/downloadManager';
import {
  DEFAULT_FOLDER_URL,
  formatBytes,
  getDownloadFilename,
  getFileCategory,
  getReadableType,
  parseDriveFolderUrl,
} from './lib/formatters';
import { Sidebar } from './components/Sidebar';
import { FileTable } from './components/FileTable';
import { DownloadPanel } from './components/DownloadPanel';
import { GoogleSignInButton } from './components/GoogleSignInButton';

const RECENT_STORAGE_KEY = 'drivefetch_recent_folders_v1';
const THEME_STORAGE_KEY = 'drivefetch_theme_v1';
const EXPORT_STORAGE_KEY = 'drivefetch_export_pref_v1';
const LARGE_ZIP_WARNING_BYTES = 500 * 1024 * 1024; // 500 MB

function loadRecentFolders(): RecentFolder[] {
  try {
    const raw = localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 8) : [];
  } catch {
    return [];
  }
}

export default function App() {
  // Theme state (Light / Dark)
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'dark') return true;
      if (saved === 'light') return false;
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, darkMode ? 'dark' : 'light');
    } catch {
      // Ignore storage errors
    }
  }, [darkMode]);

  // Auth state (access token is kept strictly in memory via driveAuth.ts)
  const [user, setUser] = useState<User | null>(null);
  const [hasToken, setHasToken] = useState(false);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Navigation & folder URL input (pre-filled with the user's shared folder link)
  const [urlInput, setUrlInput] = useState(DEFAULT_FOLDER_URL);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Loaded folder state
  const [activeFolder, setActiveFolder] = useState<DriveFolderMeta | null>(null);
  const [breadcrumbs, setBreadcrumbs] = useState<BreadcrumbNode[]>([]);
  const [currentItems, setCurrentItems] = useState<DriveItem[]>([]);
  const [recursiveFiles, setRecursiveFiles] = useState<DriveItem[] | null>(null);
  const [recursiveFolderCount, setRecursiveFolderCount] = useState<number>(0);

  const [viewScope, setViewScope] = useState<ViewScope>('current');
  const [isLoadingFolder, setIsLoadingFolder] = useState(false);
  const [isScanningRecursive, setIsScanningRecursive] = useState(false);
  const [scanProgress, setScanProgress] = useState<RecursiveScanProgress | null>(null);
  const [folderError, setFolderError] = useState<string | null>(null);

  // Filters & sorting
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<FileCategory>('all');
  const [sortField, setSortField] = useState<SortField>('name');
  const [sortDirection, setSortDirection] = useState<SortDirection>('asc');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Preferences & recent history (no tokens stored)
  const [exportPref, setExportPref] = useState<ExportFormatPreference>(() => {
    try {
      return localStorage.getItem(EXPORT_STORAGE_KEY) === 'pdf' ? 'pdf' : 'office';
    } catch {
      return 'office';
    }
  });
  const [recentFolders, setRecentFolders] = useState<RecentFolder[]>(loadRecentFolders);

  // Download state
  const [downloadJob, setDownloadJob] = useState<DownloadJobState | null>(null);
  const [activeSingleDownloadIds, setActiveSingleDownloadIds] = useState<Set<string>>(new Set());
  const [copiedLinks, setCopiedLinks] = useState(false);

  // Toast / transient error notice
  const [notice, setNotice] = useState<string | null>(null);

  const loadAbortRef = useRef<AbortController | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(EXPORT_STORAGE_KEY, exportPref);
    } catch {
      // Ignore storage errors
    }
  }, [exportPref]);

  useEffect(() => {
    const unsubscribe = initAuth(
      (authUser) => {
        setUser(authUser);
        setHasToken(true);
      },
      (authUser) => {
        setUser(authUser);
        setHasToken(false);
      }
    );
    return unsubscribe;
  }, []);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => {
      setNotice((prev) => (prev === msg ? null : prev));
    }, 4000);
  }, []);

  const saveRecentFolder = useCallback((meta: DriveFolderMeta, fileCount?: number) => {
    setRecentFolders((prev) => {
      const next: RecentFolder = {
        id: meta.id,
        name: meta.name,
        url: meta.webViewLink || `https://drive.google.com/drive/folders/${meta.id}`,
        resourceKey: meta.resourceKey,
        lastOpenedAt: Date.now(),
        fileCount,
      };
      const merged = [next, ...prev.filter((f) => f.id !== meta.id)].slice(0, 8);
      try {
        localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(merged));
      } catch {
        // Ignore storage errors
      }
      return merged;
    });
  }, []);

  const handleRemoveRecent = useCallback((folderId: string) => {
    setRecentFolders((prev) => {
      const filtered = prev.filter((f) => f.id !== folderId);
      try {
        localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(filtered));
      } catch {
        // Ignore storage errors
      }
      return filtered;
    });
  }, []);

  const handleAuthExpired = useCallback(() => {
    clearAccessToken();
    setHasToken(false);
    setAuthError('Your Google Drive session expired. Please sign in again.');
  }, []);

  const loadFolderById = useCallback(
    async (
      folderId: string,
      options: {
        resourceKey?: string;
        tokenOverride?: string;
        breadcrumbTrail?: BreadcrumbNode[];
        recordRecent?: boolean;
      } = {}
    ) => {
      const token = options.tokenOverride || getAccessToken();
      if (!token) {
        setHasToken(false);
        return;
      }

      loadAbortRef.current?.abort();
      scanAbortRef.current?.abort();
      const controller = new AbortController();
      loadAbortRef.current = controller;

      setIsLoadingFolder(true);
      setIsScanningRecursive(false);
      setScanProgress(null);
      setFolderError(null);
      setUrlError(null);
      setSelectedIds(new Set());
      setRecursiveFiles(null);
      setRecursiveFolderCount(0);
      setViewScope('current');
      setCategoryFilter('all');
      setSearchQuery('');

      try {
        const [meta, children] = await Promise.all([
          fetchFolderMetadata(folderId, token, options.resourceKey, controller.signal),
          listFolderChildren(folderId, token, '', options.resourceKey, controller.signal),
        ]);

        if (controller.signal.aborted) return;

        setActiveFolder(meta);
        setCurrentItems(children);

        if (options.breadcrumbTrail) {
          setBreadcrumbs(options.breadcrumbTrail);
        } else {
          setBreadcrumbs([{ id: meta.id, name: meta.name, resourceKey: meta.resourceKey }]);
        }

        if (options.recordRecent !== false) {
          saveRecentFolder(meta, children.filter((i) => !i.isFolder).length);
        }
      } catch (err: unknown) {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          return;
        }
        if (err instanceof DriveApiError && err.status === 401) {
          handleAuthExpired();
          return;
        }
        setFolderError(
          err instanceof Error ? err.message : 'Unable to load this Google Drive folder.'
        );
      } finally {
        if (!controller.signal.aborted) {
          setIsLoadingFolder(false);
        }
      }
    },
    [handleAuthExpired, saveRecentFolder]
  );

  const handleSignIn = useCallback(
    async (autoLoadUrl?: string) => {
      setIsLoggingIn(true);
      setAuthError(null);
      try {
        const { user: signedInUser, accessToken } = await googleSignIn();
        setUser(signedInUser);
        setHasToken(true);

        const target = autoLoadUrl ?? urlInput;
        const parsed = parseDriveFolderUrl(target);
        if (parsed) {
          await loadFolderById(parsed.folderId, {
            resourceKey: parsed.resourceKey,
            tokenOverride: accessToken,
          });
        }
      } catch (err: unknown) {
        const code = (err as { code?: string })?.code;
        if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
          setAuthError(null);
        } else if (code === 'auth/popup-blocked') {
          setAuthError('Sign-in popup was blocked by your browser. Please allow popups and try again.');
        } else {
          setAuthError(err instanceof Error ? err.message : 'Google sign-in failed. Please try again.');
        }
      } finally {
        setIsLoggingIn(false);
      }
    },
    [loadFolderById, urlInput]
  );

  const handleSignOut = useCallback(async () => {
    loadAbortRef.current?.abort();
    scanAbortRef.current?.abort();
    downloadAbortRef.current?.abort();
    await logout();
    setUser(null);
    setHasToken(false);
    setActiveFolder(null);
    setCurrentItems([]);
    setRecursiveFiles(null);
    setBreadcrumbs([]);
    setSelectedIds(new Set());
    setDownloadJob(null);
    setFolderError(null);
  }, []);

  const handleLoadUrl = useCallback(
    (rawUrl: string) => {
      const parsed = parseDriveFolderUrl(rawUrl);
      if (!parsed) {
        setUrlError('Enter a valid Google Drive folder URL or folder ID.');
        return;
      }
      setUrlError(null);
      setUrlInput(rawUrl.trim());

      if (!getAccessToken()) {
        void handleSignIn(rawUrl.trim());
        return;
      }

      void loadFolderById(parsed.folderId, {
        resourceKey: parsed.resourceKey,
        recordRecent: true,
      });
    },
    [handleSignIn, loadFolderById]
  );

  const handleOpenSubfolder = useCallback(
    (folder: DriveItem) => {
      const nextTrail: BreadcrumbNode[] = [
        ...breadcrumbs,
        { id: folder.effectiveId, name: folder.name, resourceKey: folder.resourceKey },
      ];
      void loadFolderById(folder.effectiveId, {
        resourceKey: folder.resourceKey,
        breadcrumbTrail: nextTrail,
        recordRecent: false,
      });
    },
    [breadcrumbs, loadFolderById]
  );

  const handleBreadcrumbClick = useCallback(
    (index: number) => {
      const target = breadcrumbs[index];
      if (!target || target.id === activeFolder?.id) return;
      const nextTrail = breadcrumbs.slice(0, index + 1);
      void loadFolderById(target.id, {
        resourceKey: target.resourceKey,
        breadcrumbTrail: nextTrail,
        recordRecent: false,
      });
    },
    [activeFolder?.id, breadcrumbs, loadFolderById]
  );

  const handleSwitchScope = useCallback(
    async (scope: ViewScope) => {
      setViewScope(scope);
      setSelectedIds(new Set());

      if (scope === 'current') {
        scanAbortRef.current?.abort();
        setIsScanningRecursive(false);
        return;
      }

      if (recursiveFiles !== null || !activeFolder) return;

      const token = getAccessToken();
      if (!token) {
        handleAuthExpired();
        return;
      }

      scanAbortRef.current?.abort();
      const controller = new AbortController();
      scanAbortRef.current = controller;

      setIsScanningRecursive(true);
      setScanProgress({ foldersScanned: 0, filesFound: 0, currentFolder: activeFolder.name });
      setFolderError(null);

      try {
        const result = await scanFolderRecursively(activeFolder.id, token, {
          rootResourceKey: activeFolder.resourceKey,
          signal: controller.signal,
          onProgress: (p) => setScanProgress({ ...p }),
        });

        if (controller.signal.aborted) return;
        setRecursiveFiles(result.files);
        setRecursiveFolderCount(result.folders.length);
      } catch (err: unknown) {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          setViewScope('current');
          return;
        }
        if (err instanceof DriveApiError && err.status === 401) {
          handleAuthExpired();
          return;
        }
        setFolderError(
          err instanceof Error ? err.message : 'Failed to scan subfolders recursively.'
        );
        setViewScope('current');
      } finally {
        if (!controller.signal.aborted) {
          setIsScanningRecursive(false);
        }
      }
    },
    [activeFolder, handleAuthExpired, recursiveFiles]
  );

  // Source items for current scope
  const activeScopeItems = useMemo(() => {
    if (viewScope === 'recursive' && recursiveFiles !== null) {
      return recursiveFiles;
    }
    return currentItems;
  }, [currentItems, recursiveFiles, viewScope]);

  const activeScopeFiles = useMemo(
    () => activeScopeItems.filter((i) => !i.isFolder),
    [activeScopeItems]
  );

  const subfolderCount = useMemo(() => {
    if (viewScope === 'recursive' && recursiveFiles !== null) {
      return recursiveFolderCount;
    }
    return currentItems.filter((i) => i.isFolder).length;
  }, [currentItems, recursiveFiles, recursiveFolderCount, viewScope]);

  // Category counts (files only)
  const categoryCounts = useMemo<Record<FileCategory, number>>(() => {
    const counts: Record<FileCategory, number> = {
      all: activeScopeFiles.length,
      documents: 0,
      images: 0,
      media: 0,
      archives: 0,
      other: 0,
    };
    for (const file of activeScopeFiles) {
      counts[getFileCategory(file)]++;
    }
    return counts;
  }, [activeScopeFiles]);

  // Filtered & sorted rows
  const visibleItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    const filtered = activeScopeItems.filter((item) => {
      if (categoryFilter !== 'all') {
        if (item.isFolder) return false;
        if (getFileCategory(item) !== categoryFilter) return false;
      }
      if (q) {
        const hay = `${item.name} ${item.relativePath}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const dir = sortDirection === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      // Always keep folders grouped at top in current view
      if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;

      switch (sortField) {
        case 'size': {
          const sa = a.size ?? -1;
          const sb = b.size ?? -1;
          return (sa - sb) * dir;
        }
        case 'modifiedTime': {
          const ta = a.modifiedTime ? new Date(a.modifiedTime).getTime() : 0;
          const tb = b.modifiedTime ? new Date(b.modifiedTime).getTime() : 0;
          return (ta - tb) * dir;
        }
        case 'type':
          return getReadableType(a).localeCompare(getReadableType(b)) * dir;
        case 'name':
        default:
          return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) * dir;
      }
    });
  }, [activeScopeItems, categoryFilter, searchQuery, sortDirection, sortField]);

  const handleSort = useCallback(
    (field: SortField) => {
      if (sortField === field) {
        setSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'));
      } else {
        setSortField(field);
        setSortDirection(field === 'size' || field === 'modifiedTime' ? 'desc' : 'asc');
      }
    },
    [sortField]
  );

  const handleToggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const handleToggleSelectAllVisible = useCallback(() => {
    const visibleFileIds = visibleItems.filter((i) => !i.isFolder).map((i) => i.id);
    if (visibleFileIds.length === 0) return;

    setSelectedIds((prev) => {
      const allSelected = visibleFileIds.every((id) => prev.has(id));
      const next = new Set(prev);
      if (allSelected) {
        for (const id of visibleFileIds) next.delete(id);
      } else {
        for (const id of visibleFileIds) next.add(id);
      }
      return next;
    });
  }, [visibleItems]);

  // Metrics
  const totalScopeSize = useMemo(
    () => activeScopeFiles.reduce((acc, f) => acc + (f.size || 0), 0),
    [activeScopeFiles]
  );

  const selectedFiles = useMemo(
    () => activeScopeFiles.filter((f) => selectedIds.has(f.id)),
    [activeScopeFiles, selectedIds]
  );

  const targetFilesForDownload = useMemo(() => {
    if (selectedFiles.length > 0) return selectedFiles;
    return visibleItems.filter((i) => !i.isFolder);
  }, [selectedFiles, visibleItems]);

  const targetDownloadBytes = useMemo(
    () => targetFilesForDownload.reduce((acc, f) => acc + (f.size || 0), 0),
    [targetFilesForDownload]
  );

  const isJobRunning =
    downloadJob?.phase === 'downloading' || downloadJob?.phase === 'zipping';

  // Download single file directly
  const handleDownloadSingleFile = useCallback(
    async (file: DriveItem) => {
      const token = getAccessToken();
      if (!token) {
        handleAuthExpired();
        return;
      }

      setActiveSingleDownloadIds((prev) => new Set(prev).add(file.id));
      try {
        const blob = await downloadDriveFileBlob(file, token, exportPref);
        const filename = getDownloadFilename(file, exportPref);
        triggerBrowserDownload(blob, filename);
      } catch (err: unknown) {
        if (err instanceof DriveApiError && err.status === 401) {
          handleAuthExpired();
          return;
        }
        showNotice(
          err instanceof Error ? `Failed to download ${file.name}: ${err.message}` : `Failed to download ${file.name}.`
        );
      } finally {
        setActiveSingleDownloadIds((prev) => {
          const next = new Set(prev);
          next.delete(file.id);
          return next;
        });
      }
    },
    [exportPref, handleAuthExpired, showNotice]
  );

  // Start batch ZIP or individual download
  const startBatchDownload = useCallback(
    async (files: DriveItem[], mode: 'zip' | 'individual', archiveName?: string) => {
      const token = getAccessToken();
      if (!token) {
        handleAuthExpired();
        return;
      }
      if (files.length === 0) {
        showNotice('No downloadable files in the current selection.');
        return;
      }

      downloadAbortRef.current?.abort();
      const controller = new AbortController();
      downloadAbortRef.current = controller;

      await runDownloadJob({
        files,
        mode,
        archiveName: archiveName || activeFolder?.name || 'google-drive-folder',
        accessToken: token,
        exportPref,
        signal: controller.signal,
        onUpdate: (state) => setDownloadJob(state),
        onAuthExpired: handleAuthExpired,
      });
    },
    [activeFolder?.name, exportPref, handleAuthExpired, showNotice]
  );

  // Primary "Download ZIP" — if user has nothing selected in current view and there are subfolders, offer full recursive ZIP!
  const handlePrimaryDownloadZip = useCallback(async () => {
    if (!activeFolder) return;
    const token = getAccessToken();
    if (!token) {
      handleAuthExpired();
      return;
    }

    // If user explicitly selected files, or filtered/searched, or already in recursive mode, download those files directly
    if (
      selectedFiles.length > 0 ||
      viewScope === 'recursive' ||
      categoryFilter !== 'all' ||
      searchQuery.trim().length > 0 ||
      subfolderCount === 0
    ) {
      await startBatchDownload(targetFilesForDownload, 'zip', activeFolder.name);
      return;
    }

    // Otherwise, current folder has subfolders — scan recursively so the entire folder downloads!
    scanAbortRef.current?.abort();
    const scanController = new AbortController();
    scanAbortRef.current = scanController;

    setIsScanningRecursive(true);
    setScanProgress({ foldersScanned: 0, filesFound: 0, currentFolder: activeFolder.name });

    try {
      const result = await scanFolderRecursively(activeFolder.id, token, {
        rootResourceKey: activeFolder.resourceKey,
        signal: scanController.signal,
        onProgress: (p) => setScanProgress({ ...p }),
      });

      if (scanController.signal.aborted) return;
      setRecursiveFiles(result.files);
      setRecursiveFolderCount(result.folders.length);
      setIsScanningRecursive(false);

      if (result.files.length === 0) {
        showNotice('No downloadable files found inside this folder or its subfolders.');
        return;
      }

      await startBatchDownload(result.files, 'zip', activeFolder.name);
    } catch (err: unknown) {
      setIsScanningRecursive(false);
      if (scanController.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        return;
      }
      if (err instanceof DriveApiError && err.status === 401) {
        handleAuthExpired();
        return;
      }
      showNotice(err instanceof Error ? err.message : 'Could not scan subfolders for ZIP.');
    }
  }, [
    activeFolder,
    categoryFilter,
    handleAuthExpired,
    searchQuery,
    selectedFiles.length,
    showNotice,
    startBatchDownload,
    subfolderCount,
    targetFilesForDownload,
    viewScope,
  ]);

  // Download a specific subfolder recursively as ZIP
  const handleDownloadSubfolderZip = useCallback(
    async (folder: DriveItem) => {
      const token = getAccessToken();
      if (!token) {
        handleAuthExpired();
        return;
      }

      scanAbortRef.current?.abort();
      const scanController = new AbortController();
      scanAbortRef.current = scanController;

      setIsScanningRecursive(true);
      setScanProgress({ foldersScanned: 0, filesFound: 0, currentFolder: folder.name });

      try {
        const result = await scanFolderRecursively(folder.effectiveId, token, {
          rootResourceKey: folder.resourceKey,
          signal: scanController.signal,
          onProgress: (p) => setScanProgress({ ...p }),
        });

        if (scanController.signal.aborted) return;
        setIsScanningRecursive(false);

        if (result.files.length === 0) {
          showNotice(`"${folder.name}" contains no downloadable files.`);
          return;
        }

        await startBatchDownload(result.files, 'zip', folder.name);
      } catch (err: unknown) {
        setIsScanningRecursive(false);
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (err instanceof DriveApiError && err.status === 401) {
          handleAuthExpired();
          return;
        }
        showNotice(
          err instanceof Error ? err.message : `Failed to scan "${folder.name}".`
        );
      }
    },
    [handleAuthExpired, showNotice, startBatchDownload]
  );

  const handleCopyLinks = useCallback(async () => {
    const files = targetFilesForDownload;
    if (files.length === 0) return;
    const text = files
      .map(
        (f) =>
          `${f.relativePath ? `${f.relativePath}/` : ''}${f.name}\t${
            f.webViewLink || `https://drive.google.com/file/d/${f.effectiveId}/view`
          }`
      )
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedLinks(true);
      setTimeout(() => setCopiedLinks(false), 2000);
    } catch {
      showNotice('Could not copy to clipboard in this browser context.');
    }
  }, [showNotice, targetFilesForDownload]);

  const parsedPreview = useMemo(() => parseDriveFolderUrl(urlInput), [urlInput]);
  const hasActiveFilters = categoryFilter !== 'all' || searchQuery.trim().length > 0;
  const showLargeZipWarning = targetDownloadBytes > LARGE_ZIP_WARNING_BYTES;

  const primaryZipLabel = useMemo(() => {
    if (selectedFiles.length > 0) {
      return `Download ZIP (${selectedFiles.length})`;
    }
    if (viewScope === 'current' && subfolderCount > 0 && !hasActiveFilters) {
      return 'Download full folder ZIP';
    }
    return `Download ZIP (${targetFilesForDownload.length})`;
  }, [hasActiveFilters, selectedFiles.length, subfolderCount, targetFilesForDownload.length, viewScope]);

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Persistent Sidebar */}
      <Sidebar
        urlInput={urlInput}
        onUrlInputChange={(val) => {
          setUrlInput(val);
          if (urlError) setUrlError(null);
        }}
        onLoadUrl={handleLoadUrl}
        urlError={urlError}
        isLoadingFolder={isLoadingFolder}
        isAuthenticated={hasToken}
        isLoggingIn={isLoggingIn}
        user={user}
        onSignIn={() => void handleSignIn()}
        onSignOut={() => void handleSignOut()}
        categoryFilter={categoryFilter}
        onCategoryChange={setCategoryFilter}
        categoryCounts={categoryCounts}
        exportPref={exportPref}
        onExportPrefChange={setExportPref}
        recentFolders={recentFolders}
        activeFolderId={activeFolder?.id ?? null}
        onSelectRecent={(folder) => {
          setUrlInput(folder.url);
          if (!getAccessToken()) {
            void handleSignIn(folder.url);
          } else {
            void loadFolderById(folder.id, { resourceKey: folder.resourceKey });
          }
        }}
        onRemoveRecent={handleRemoveRecent}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar (56px, clean single-row contract) */}
        <header className="h-14 sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs border-b border-slate-200 dark:border-slate-800 px-4 lg:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-1.5 -ml-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>

            {/* Breadcrumbs */}
            <nav
              aria-label="Folder breadcrumb"
              className="flex items-center gap-1.5 text-sm min-w-0 overflow-hidden"
            >
              {breadcrumbs.length > 0 ? (
                breadcrumbs.map((node, idx) => {
                  const isLast = idx === breadcrumbs.length - 1;
                  return (
                    <React.Fragment key={`${node.id}-${idx}`}>
                      {idx > 0 && (
                        <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      )}
                      {isLast ? (
                        <span className="font-display font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {node.name}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleBreadcrumbClick(idx)}
                          className="text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 truncate max-w-[160px] transition-colors whitespace-nowrap cursor-pointer"
                        >
                          {node.name}
                        </button>
                      )}
                    </React.Fragment>
                  );
                })
              ) : (
                <span className="font-display font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                  Folder workspace
                </span>
              )}
            </nav>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setDarkMode((prev) => !prev)}
              aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
              title={darkMode ? 'Light mode' : 'Dark mode'}
              className="p-2 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            {hasToken && activeFolder && (
              <button
                type="button"
                disabled={
                  isJobRunning ||
                  isLoadingFolder ||
                  isScanningRecursive ||
                  (activeScopeFiles.length === 0 && subfolderCount === 0)
                }
                onClick={() => void handlePrimaryDownloadZip()}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Archive className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{primaryZipLabel}</span>
                <span className="sm:hidden">ZIP</span>
              </button>
            )}
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 px-4 lg:px-8 py-6 max-w-[1280px] w-full mx-auto space-y-5">
          {/* Transient Notice */}
          {notice && (
            <div
              role="status"
              className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-200"
            >
              <span className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                {notice}
              </span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                aria-label="Close message"
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Unauthenticated Onboarding State */}
          {!hasToken ? (
            <div className="py-10 lg:py-16 max-w-2xl mx-auto space-y-8">
              <div className="space-y-3">
                <p className="text-xs font-medium text-blue-700 dark:text-blue-400">
                  Google Drive Folder Downloader
                </p>
                <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-slate-100 [text-wrap:balance]">
                  Download Google Drive folders as clean ZIP archives
                </h1>
                <p className="text-[15px] text-slate-600 dark:text-slate-400 leading-relaxed max-w-xl">
                  Connect your Google account with read-only access to inspect folder trees,
                  filter files, export Google Docs, and download everything directly in your
                  browser.
                </p>
              </div>

              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-5">
                <div className="space-y-2">
                  <label
                    htmlFor="hero-folder-url"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Target folder link
                  </label>
                  <input
                    id="hero-folder-url"
                    type="text"
                    value={urlInput}
                    onChange={(e) => {
                      setUrlInput(e.target.value);
                      if (urlError) setUrlError(null);
                    }}
                    placeholder="https://drive.google.com/drive/folders/..."
                    spellCheck={false}
                    className="w-full px-3.5 py-2.5 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100 font-mono focus:outline-none focus:border-blue-600 dark:focus:border-blue-400 focus:ring-2 focus:ring-blue-600/15 transition-colors"
                  />
                  {parsedPreview ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2">
                      <span>Detected folder ID</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-slate-700 dark:text-slate-300 break-all">
                        {parsedPreview.folderId}
                      </span>
                    </p>
                  ) : (
                    <p className="text-xs text-amber-600 dark:text-amber-400">
                      Paste a valid Google Drive folder URL (desktop or mobile) or folder ID.
                    </p>
                  )}
                </div>

                {authError && (
                  <div className="flex items-start gap-2 text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200/70 dark:border-red-900/60 rounded-md px-3 py-2.5">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{authError}</span>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-4 pt-1">
                  <GoogleSignInButton
                    onClick={() => void handleSignIn(urlInput)}
                    disabled={isLoggingIn}
                    label={
                      isLoggingIn
                        ? 'Connecting to Google Drive...'
                        : 'Sign in with Google to load folder'
                    }
                  />
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    Read-only access · Token stays in memory
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 pt-2 border-t border-slate-200 dark:border-slate-800 text-xs">
                <div className="space-y-1">
                  <p className="font-medium text-slate-900 dark:text-slate-100">
                    Preserves folder structure
                  </p>
                  <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
                    Recursively scans nested subfolders and writes the exact directory tree into
                    your ZIP archive.
                  </p>
                </div>
                <div className="space-y-1">
                  <p className="font-medium text-slate-900 dark:text-slate-100">
                    Auto-exports Google Docs
                  </p>
                  <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
                    Converts Docs, Sheets, and Slides to Office formats or PDF automatically
                    during download.
                  </p>
                </div>
                <div className="space-y-1">
                  <p className="font-medium text-slate-900 dark:text-slate-100">
                    Direct browser transfer
                  </p>
                  <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
                    Files stream directly from Google Drive to your device with live progress and
                    cancel control.
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Folder Header + Flat Summary Strip */}
              {activeFolder && (
                <section className="space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0 space-y-1">
                      <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100 truncate">
                        {activeFolder.name}
                      </h1>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                        <span className="font-mono">{activeFolder.id}</span>
                        {activeFolder.webViewLink && (
                          <>
                            <span aria-hidden="true">·</span>
                            <a
                              href={activeFolder.webViewLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-blue-700 dark:text-blue-400 hover:underline"
                            >
                              Open in Drive
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={isLoadingFolder || isScanningRecursive}
                      onClick={() =>
                        void loadFolderById(activeFolder.id, {
                          resourceKey: activeFolder.resourceKey,
                          breadcrumbTrail: breadcrumbs,
                          recordRecent: false,
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-md transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${isLoadingFolder ? 'animate-spin' : ''}`}
                      />
                      Refresh
                    </button>
                  </div>

                  {/* 4-column hairline KPI strip */}
                  <div className="grid grid-cols-2 md:grid-cols-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800">
                    <div className="px-4 py-3">
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {viewScope === 'recursive' ? 'Total nested files' : 'Files in view'}
                      </p>
                      <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {activeScopeFiles.length}
                      </p>
                    </div>
                    <div className="px-4 py-3">
                      <p className="text-xs text-slate-500 dark:text-slate-400">Known size</p>
                      <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {formatBytes(totalScopeSize)}
                      </p>
                    </div>
                    <div className="px-4 py-3">
                      <p className="text-xs text-slate-500 dark:text-slate-400">Subfolders</p>
                      <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {subfolderCount}
                      </p>
                    </div>
                    <div className="px-4 py-3">
                      <p className="text-xs text-slate-500 dark:text-slate-400">Selected</p>
                      <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {selectedFiles.length}
                        {selectedFiles.length > 0 && (
                          <span className="ml-2 text-xs font-normal text-slate-500 dark:text-slate-400">
                            {formatBytes(
                              selectedFiles.reduce((acc, f) => acc + (f.size || 0), 0)
                            )}
                          </span>
                        )}
                      </p>
                    </div>
                  </div>
                </section>
              )}

              {/* Folder Error State */}
              {folderError && (
                <div className="bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/60 rounded-lg p-5 flex items-start gap-3">
                  <AlertCircle className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                  <div className="space-y-2 min-w-0">
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      Could not load folder
                    </p>
                    <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                      {folderError}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => handleLoadUrl(urlInput)}
                        className="px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors cursor-pointer"
                      >
                        Try again
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSignIn(urlInput)}
                        className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md transition-colors cursor-pointer"
                      >
                        Switch Google account
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Empty Signed-In State (no folder loaded yet) */}
              {!activeFolder && !isLoadingFolder && !folderError && (
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-6 py-16 text-center space-y-3">
                  <FolderDown className="w-7 h-7 text-slate-400 mx-auto" />
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    Ready to load a Google Drive folder
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                    Paste any Google Drive folder link in the sidebar or load the pre-filled link
                    below.
                  </p>
                  <button
                    type="button"
                    onClick={() => handleLoadUrl(urlInput)}
                    className="mt-1 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors cursor-pointer"
                  >
                    Load folder
                  </button>
                </div>
              )}

              {/* Recursive Scan Progress Banner */}
              {isScanningRecursive && scanProgress && (
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Loader2 className="w-4 h-4 text-blue-600 dark:text-blue-400 animate-spin shrink-0" />
                    <div className="min-w-0 text-xs">
                      <p className="font-medium text-slate-900 dark:text-slate-100 truncate">
                        Scanning subfolders: {scanProgress.currentFolder}
                      </p>
                      <p className="text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
                        {scanProgress.foldersScanned} folders scanned · {scanProgress.filesFound}{' '}
                        files found
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => scanAbortRef.current?.abort()}
                    className="px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
                  >
                    Stop scan
                  </button>
                </div>
              )}

              {/* Active Download Job Panel */}
              {downloadJob && (
                <DownloadPanel
                  job={downloadJob}
                  onCancel={() => downloadAbortRef.current?.abort()}
                  onDismiss={() => setDownloadJob(null)}
                  onRetryFailed={(failedItems) =>
                    void startBatchDownload(
                      failedItems,
                      downloadJob.mode,
                      `${downloadJob.archiveName}-retry`
                    )
                  }
                />
              )}

              {/* Toolbar & File Table */}
              {(activeFolder || isLoadingFolder) && (
                <section className="space-y-3">
                  {/* Large ZIP Soft Warning */}
                  {showLargeZipWarning && !isJobRunning && (
                    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 rounded-lg text-amber-800 dark:text-amber-300">
                      <span className="flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>
                          Selected total is{' '}
                          <strong className="font-mono tabular-nums">
                            {formatBytes(targetDownloadBytes)}
                          </strong>
                          . Very large in-browser ZIP archives can hit browser memory limits—consider
                          downloading individually or selecting smaller batches.
                        </span>
                      </span>
                    </div>
                  )}

                  {/* Toolbar */}
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[240px]">
                      {/* Search */}
                      <div className="relative flex-1 min-w-[200px] max-w-xs">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          placeholder="Filter by file name..."
                          className="w-full pl-8 pr-8 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 dark:focus:border-blue-400 transition-colors"
                        />
                        {searchQuery && (
                          <button
                            type="button"
                            onClick={() => setSearchQuery('')}
                            aria-label="Clear search"
                            className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      {/* Scope Segmented Control */}
                      <div className="inline-flex items-center p-0.5 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md">
                        <button
                          type="button"
                          onClick={() => void handleSwitchScope('current')}
                          className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                            viewScope === 'current'
                              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                          }`}
                        >
                          Current level
                        </button>
                        <button
                          type="button"
                          disabled={isLoadingFolder || !activeFolder}
                          onClick={() => void handleSwitchScope('recursive')}
                          className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap disabled:opacity-40 cursor-pointer ${
                            viewScope === 'recursive'
                              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                          }`}
                        >
                          All nested
                        </button>
                      </div>

                      {selectedFiles.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedIds(new Set())}
                          className="text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 whitespace-nowrap cursor-pointer"
                        >
                          Clear selection
                        </button>
                      )}
                    </div>

                    {/* Batch utility buttons */}
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={targetFilesForDownload.length === 0 || isJobRunning}
                        onClick={() =>
                          void startBatchDownload(targetFilesForDownload, 'individual')
                        }
                        title="Download files one-by-one without creating a ZIP archive"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>
                          Download files
                          {selectedFiles.length > 0 ? ` (${selectedFiles.length})` : ''}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={targetFilesForDownload.length === 0}
                        onClick={() => void handleCopyLinks()}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                      >
                        {copiedLinks ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">Copy links</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={targetFilesForDownload.length === 0 || !activeFolder}
                        onClick={() =>
                          activeFolder &&
                          exportManifestCsv(targetFilesForDownload, activeFolder.name)
                        }
                        title="Export file list as CSV"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">CSV</span>
                      </button>
                    </div>
                  </div>

                  {/* Data Grid */}
                  <FileTable
                    items={visibleItems}
                    isLoading={isLoadingFolder}
                    viewScope={viewScope}
                    exportPref={exportPref}
                    selectedIds={selectedIds}
                    onToggleSelect={handleToggleSelect}
                    onToggleSelectAllVisible={handleToggleSelectAllVisible}
                    sortField={sortField}
                    sortDirection={sortDirection}
                    onSort={handleSort}
                    onOpenFolder={handleOpenSubfolder}
                    onDownloadSingleFile={(file) => void handleDownloadSingleFile(file)}
                    onDownloadSubfolderZip={(folder) => void handleDownloadSubfolderZip(folder)}
                    activeSingleDownloadIds={activeSingleDownloadIds}
                    isJobRunning={isJobRunning}
                    hasActiveFilters={hasActiveFilters}
                    onClearFilters={() => {
                      setSearchQuery('');
                      setCategoryFilter('all');
                    }}
                  />
                </section>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
