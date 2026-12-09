import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { User } from 'firebase/auth';
import {
  AlertCircle,
  Archive,
  Check,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FolderDown,
  FolderInput,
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
  getFreshAccessToken,
  googleSignIn,
  initAuth,
  logout,
} from './lib/driveAuth';
import {
  buildPublicDirectDownloadUrl,
  downloadDriveFileBlob,
  DriveApiError,
  loadFolderBundle,
  RecursiveScanProgress,
  resolvePublicFileSizes,
  scanFolderRecursively,
} from './lib/driveApi';
import {
  exportManifestCsv,
  runDownloadJob,
  shouldUseStreamZip,
  triggerBrowserDownload,
  triggerUrlDownload,
} from './lib/downloadManager';
import { warmUpAudioContext } from './lib/soundEffects';
import {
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
import { PreviewModal } from './components/PreviewModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';

const RECENT_STORAGE_KEY = 'drivefetch_recent_folders_v1';
const THEME_STORAGE_KEY = 'drivefetch_theme_v1';
const EXPORT_STORAGE_KEY = 'drivefetch_export_pref_v1';
const IS_MOBILE_DEVICE =
  typeof navigator !== 'undefined' && /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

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

  // Auth state (optional for public folders, required for private/shared folders)
  const [user, setUser] = useState<User | null>(null);
  const [hasToken, setHasToken] = useState(false);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Navigation & folder URL input
  const [urlInput, setUrlInput] = useState('');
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
  const [folderRequiresAuth, setFolderRequiresAuth] = useState(false);

  // Filters, sorting & selection (supports selecting both files and subfolders)
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<FileCategory>('all');
  const [sortField, setSortField] = useState<SortField>('name');
  const [sortDirection, setSortDirection] = useState<SortDirection>('asc');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Preview modal state
  const [previewItem, setPreviewItem] = useState<DriveItem | null>(null);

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
  const [isResolvingSizes, setIsResolvingSizes] = useState(false);

  // Transient notice
  const [notice, setNotice] = useState<string | null>(null);

  const loadAbortRef = useRef<AbortController | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);
  const sizeAbortRef = useRef<AbortController | null>(null);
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
        setAuthError(null);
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
    }, 4500);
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

  const handleAuthExpired = useCallback(async (): Promise<string | null> => {
    clearAccessToken();
    setHasToken(false);
    return null;
  }, []);

  const hydratePublicSizes = useCallback(async (itemsToCheck: DriveItem[]) => {
    const unresolved = itemsToCheck.filter(
      (i) => !i.isFolder && !i.isGoogleNative && i.size === null
    );
    if (unresolved.length === 0) return;

    sizeAbortRef.current?.abort();
    const controller = new AbortController();
    sizeAbortRef.current = controller;
    setIsResolvingSizes(true);

    try {
      for (let i = 0; i < unresolved.length; i += 40) {
        if (controller.signal.aborted) break;
        const batch = unresolved.slice(i, i + 40);
        const sizes = await resolvePublicFileSizes(batch, controller.signal);
        if (controller.signal.aborted) break;

        if (Object.keys(sizes).length > 0) {
          const applySizes = (list: DriveItem[]) =>
            list.map((item) => {
              const resolved = sizes[item.effectiveId];
              return resolved !== undefined ? { ...item, size: resolved } : item;
            });

          setCurrentItems((prev) => applySizes(prev));
          setRecursiveFiles((prev) => (prev ? applySizes(prev) : null));
        }
      }
    } finally {
      if (!controller.signal.aborted) {
        setIsResolvingSizes(false);
      }
    }
  }, []);

  const loadFolderById = useCallback(
    async (
      folderId: string,
      options: {
        resourceKey?: string;
        tokenOverride?: string | null;
        breadcrumbTrail?: BreadcrumbNode[];
        recordRecent?: boolean;
      } = {}
    ) => {
      let token =
        options.tokenOverride !== undefined ? options.tokenOverride : await getFreshAccessToken();
      if (token) {
        setHasToken(true);
      }

      loadAbortRef.current?.abort();
      scanAbortRef.current?.abort();
      sizeAbortRef.current?.abort();
      setIsResolvingSizes(false);
      const controller = new AbortController();
      loadAbortRef.current = controller;

      setIsLoadingFolder(true);
      setIsScanningRecursive(false);
      setScanProgress(null);
      setFolderError(null);
      setFolderRequiresAuth(false);
      setUrlError(null);
      setSelectedIds(new Set());
      setRecursiveFiles(null);
      setRecursiveFolderCount(0);
      setViewScope('current');
      setCategoryFilter('all');
      setSearchQuery('');
      setPreviewItem(null);

      try {
        let bundle;
        try {
          bundle = await loadFolderBundle(
            folderId,
            token,
            options.resourceKey,
            controller.signal
          );
        } catch (firstErr: unknown) {
          if (
            controller.signal.aborted ||
            (firstErr instanceof DOMException && firstErr.name === 'AbortError')
          ) {
            return;
          }
          // If OAuth token expired or failed on a public folder, silently refresh or fall back to public proxy
          if (token && firstErr instanceof DriveApiError && firstErr.status === 401) {
            const refreshed = await handleAuthExpired();
            if (refreshed) {
              token = refreshed;
              bundle = await loadFolderBundle(
                folderId,
                token,
                options.resourceKey,
                controller.signal
              );
            } else {
              bundle = await loadFolderBundle(
                folderId,
                null,
                options.resourceKey,
                controller.signal
              );
            }
          } else {
            throw firstErr;
          }
        }

        if (controller.signal.aborted) return;

        setActiveFolder(bundle.folder);
        setCurrentItems(bundle.items);

        if (bundle.folder.source === 'public') {
          void hydratePublicSizes(bundle.items);
        }

        if (options.breadcrumbTrail) {
          setBreadcrumbs(options.breadcrumbTrail);
        } else {
          setBreadcrumbs([
            { id: bundle.folder.id, name: bundle.folder.name, resourceKey: bundle.folder.resourceKey },
          ]);
        }

        if (options.recordRecent !== false) {
          saveRecentFolder(bundle.folder, bundle.items.filter((i) => !i.isFolder).length);
        }
      } catch (err: unknown) {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          return;
        }
        const requiresAuth = err instanceof DriveApiError ? Boolean(err.requiresAuth) : false;
        setFolderRequiresAuth(requiresAuth);
        setFolderError(
          err instanceof Error ? err.message : 'Unable to load this Google Drive folder.'
        );
      } finally {
        if (!controller.signal.aborted) {
          setIsLoadingFolder(false);
        }
      }
    },
    [handleAuthExpired, hydratePublicSizes, saveRecentFolder]
  );

  const handleSignIn = useCallback(
    async (reloadUrl?: string) => {
      setIsLoggingIn(true);
      setAuthError(null);
      try {
        const { user: signedInUser, accessToken } = await googleSignIn();
        setUser(signedInUser);
        setHasToken(true);

        const target = reloadUrl ?? urlInput;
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
    sizeAbortRef.current?.abort();
    downloadAbortRef.current?.abort();
    setIsResolvingSizes(false);
    await logout();
    setUser(null);
    setHasToken(false);
    setDownloadJob(null);
    setFolderError(null);
    // Re-attempt loading current folder in public mode if one is open
    if (activeFolder) {
      void loadFolderById(activeFolder.id, {
        resourceKey: activeFolder.resourceKey,
        tokenOverride: null,
        breadcrumbTrail: breadcrumbs,
        recordRecent: false,
      });
    }
  }, [activeFolder, breadcrumbs, loadFolderById]);

  const handleLoadUrl = useCallback(
    (rawUrl: string) => {
      const parsed = parseDriveFolderUrl(rawUrl);
      if (!parsed) {
        setUrlError('Enter a valid Google Drive folder URL or folder ID.');
        return;
      }
      setUrlError(null);
      setUrlInput(rawUrl.trim());

      void loadFolderById(parsed.folderId, {
        resourceKey: parsed.resourceKey,
        recordRecent: true,
      });
    },
    [loadFolderById]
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

      let token = await getFreshAccessToken();
      if (token) setHasToken(true);

      scanAbortRef.current?.abort();
      const controller = new AbortController();
      scanAbortRef.current = controller;

      setIsScanningRecursive(true);
      setScanProgress({ foldersScanned: 0, filesFound: 0, currentFolder: activeFolder.name });
      setFolderError(null);

      try {
        let result;
        try {
          result = await scanFolderRecursively(activeFolder.id, token, {
            rootResourceKey: activeFolder.resourceKey,
            signal: controller.signal,
            onProgress: (p) => setScanProgress({ ...p }),
          });
        } catch (firstErr: unknown) {
          if (
            controller.signal.aborted ||
            (firstErr instanceof DOMException && firstErr.name === 'AbortError')
          ) {
            setViewScope('current');
            return;
          }
          if (token && firstErr instanceof DriveApiError && firstErr.status === 401) {
            const refreshed = await handleAuthExpired();
            token = refreshed;
            result = await scanFolderRecursively(activeFolder.id, token, {
              rootResourceKey: activeFolder.resourceKey,
              signal: controller.signal,
              onProgress: (p) => setScanProgress({ ...p }),
            });
          } else {
            throw firstErr;
          }
        }

        if (controller.signal.aborted) return;
        setRecursiveFiles(result.files);
        setRecursiveFolderCount(result.folders.length);
        if (!token || activeFolder.source === 'public') {
          void hydratePublicSizes(result.files);
        }
      } catch (err: unknown) {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          setViewScope('current');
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
    [activeFolder, handleAuthExpired, hydratePublicSizes, recursiveFiles]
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

  const visibleFiles = useMemo(
    () => visibleItems.filter((i) => !i.isFolder),
    [visibleItems]
  );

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
    const visibleAllIds = visibleItems.map((i) => i.id);
    if (visibleAllIds.length === 0) return;

    setSelectedIds((prev) => {
      const allSelected = visibleAllIds.every((id) => prev.has(id));
      const next = new Set(prev);
      if (allSelected) {
        for (const id of visibleAllIds) next.delete(id);
      } else {
        for (const id of visibleAllIds) next.add(id);
      }
      return next;
    });
  }, [visibleItems]);

  // Selected files & selected folders
  const selectedFiles = useMemo(
    () => activeScopeFiles.filter((f) => selectedIds.has(f.id)),
    [activeScopeFiles, selectedIds]
  );

  const selectedFolders = useMemo(
    () => activeScopeItems.filter((i) => i.isFolder && selectedIds.has(i.id)),
    [activeScopeItems, selectedIds]
  );

  const totalSelectedCount = selectedFiles.length + selectedFolders.length;

  const totalScopeSize = useMemo(
    () => activeScopeFiles.reduce((acc, f) => acc + (f.size || 0), 0),
    [activeScopeFiles]
  );

  const targetFilesForDirectActions = useMemo(() => {
    if (selectedFiles.length > 0) return selectedFiles;
    return visibleFiles;
  }, [selectedFiles, visibleFiles]);

  const targetDownloadBytes = useMemo(
    () => targetFilesForDirectActions.reduce((acc, f) => acc + (f.size || 0), 0),
    [targetFilesForDirectActions]
  );

  const isJobRunning =
    downloadJob?.phase === 'downloading' ||
    downloadJob?.phase === 'zipping' ||
    downloadJob?.phase === 'paused';

  // Start batch ZIP, individual, or directory save job
  const startBatchDownload = useCallback(
    async (
      files: DriveItem[],
      mode: 'zip' | 'individual' | 'directory',
      archiveName?: string,
      directoryHandle?: FileSystemDirectoryHandle
    ) => {
      const token = await getFreshAccessToken();
      if (token) setHasToken(true);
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
        archiveName:
          archiveName ||
          directoryHandle?.name ||
          activeFolder?.name ||
          'google-drive-folder',
        accessToken: token,
        exportPref,
        directoryHandle,
        isMobileDevice: IS_MOBILE_DEVICE,
        signal: controller.signal,
        onUpdate: (state) => setDownloadJob(state),
        onAuthExpired: token ? () => void handleAuthExpired() : undefined,
      });
    },
    [activeFolder?.name, exportPref, handleAuthExpired, showNotice]
  );

  // Download single file directly (streams natively straight to disk for large 60MB–2+ GB files)
  const handleDownloadSingleFile = useCallback(
    async (file: DriveItem) => {
      let token = await getFreshAccessToken();
      if (token) setHasToken(true);

      const filename = getDownloadFilename(file, exportPref);
      const fileSize = file.size || 0;

      // Stream huge public files directly through the browser download manager (0 MB JS heap)
      if (!token && fileSize >= 60 * 1024 * 1024) {
        triggerUrlDownload(buildPublicDirectDownloadUrl(file, exportPref), filename);
        showNotice(`Streaming "${filename}" (${formatBytes(fileSize)}) directly to your downloads.`);
        return;
      }

      // Route huge 200+ MB OAuth-private single files through the 2+ GB ZIP64 disk streamer
      if (token && fileSize >= 200 * 1024 * 1024) {
        warmUpAudioContext();
        await startBatchDownload([file], 'zip', file.name);
        return;
      }

      setActiveSingleDownloadIds((prev) => new Set(prev).add(file.id));
      try {
        let blob: Blob;
        try {
          blob = await downloadDriveFileBlob(file, token, exportPref);
        } catch (firstErr: unknown) {
          if (token && firstErr instanceof DriveApiError && firstErr.status === 401) {
            token = await handleAuthExpired();
            if (!token && fileSize >= 60 * 1024 * 1024) {
              triggerUrlDownload(buildPublicDirectDownloadUrl(file, exportPref), filename);
              showNotice(`Streaming "${filename}" directly to your downloads.`);
              return;
            }
            blob = await downloadDriveFileBlob(file, token, exportPref);
          } else {
            throw firstErr;
          }
        }
        triggerBrowserDownload(blob, filename);
      } catch (err: unknown) {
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
    [exportPref, handleAuthExpired, showNotice, startBatchDownload]
  );

  // Resolves current selection (including selected subfolders!) or full folder into a flat list of DriveItems with relativePath
  const resolveFilesForBatchAction = useCallback(async (): Promise<{
    files: DriveItem[];
    archiveName: string;
  } | null> => {
    if (!activeFolder) return null;
    let token = await getFreshAccessToken();
    if (token) setHasToken(true);

    // Case 1: User selected specific folders and/or files
    if (totalSelectedCount > 0) {
      if (selectedFolders.length === 0) {
        return {
          files: selectedFiles,
          archiveName: activeFolder.name,
        };
      }

      scanAbortRef.current?.abort();
      const scanController = new AbortController();
      scanAbortRef.current = scanController;
      setIsScanningRecursive(true);

      const collected: DriveItem[] = [...selectedFiles];

      try {
        for (const folder of selectedFolders) {
          if (scanController.signal.aborted) return null;
          setScanProgress({
            foldersScanned: 0,
            filesFound: collected.length,
            currentFolder: folder.name,
          });
          let res;
          try {
            res = await scanFolderRecursively(folder.effectiveId, token, {
              rootResourceKey: folder.resourceKey,
              initialPrefix: folder.name,
              signal: scanController.signal,
              onProgress: (p) =>
                setScanProgress({
                  ...p,
                  filesFound: collected.length + p.filesFound,
                }),
            });
          } catch (firstErr: unknown) {
            if (token && firstErr instanceof DriveApiError && firstErr.status === 401) {
              token = await handleAuthExpired();
              res = await scanFolderRecursively(folder.effectiveId, token, {
                rootResourceKey: folder.resourceKey,
                initialPrefix: folder.name,
                signal: scanController.signal,
                onProgress: (p) =>
                  setScanProgress({
                    ...p,
                    filesFound: collected.length + p.filesFound,
                  }),
              });
            } else {
              throw firstErr;
            }
          }
          collected.push(...res.files);
        }
        setIsScanningRecursive(false);

        const archiveName =
          selectedFolders.length === 1 && selectedFiles.length === 0
            ? selectedFolders[0].name
            : activeFolder.name;

        return { files: collected, archiveName };
      } catch (err: unknown) {
        setIsScanningRecursive(false);
        if (scanController.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          return null;
        }
        showNotice(err instanceof Error ? err.message : 'Could not scan selected folders.');
        return null;
      }
    }

    // Case 2: No explicit selection; if in current level and there are subfolders (and no filter), scan entire folder
    const hasFilters = categoryFilter !== 'all' || searchQuery.trim().length > 0;
    if (viewScope === 'current' && subfolderCount > 0 && !hasFilters) {
      scanAbortRef.current?.abort();
      const scanController = new AbortController();
      scanAbortRef.current = scanController;

      setIsScanningRecursive(true);
      setScanProgress({ foldersScanned: 0, filesFound: 0, currentFolder: activeFolder.name });

      try {
        let result;
        try {
          result = await scanFolderRecursively(activeFolder.id, token, {
            rootResourceKey: activeFolder.resourceKey,
            signal: scanController.signal,
            onProgress: (p) => setScanProgress({ ...p }),
          });
        } catch (firstErr: unknown) {
          if (token && firstErr instanceof DriveApiError && firstErr.status === 401) {
            token = await handleAuthExpired();
            result = await scanFolderRecursively(activeFolder.id, token, {
              rootResourceKey: activeFolder.resourceKey,
              signal: scanController.signal,
              onProgress: (p) => setScanProgress({ ...p }),
            });
          } else {
            throw firstErr;
          }
        }

        if (scanController.signal.aborted) return null;
        setRecursiveFiles(result.files);
        setRecursiveFolderCount(result.folders.length);
        setIsScanningRecursive(false);

        return { files: result.files, archiveName: activeFolder.name };
      } catch (err: unknown) {
        setIsScanningRecursive(false);
        if (scanController.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          return null;
        }
        showNotice(err instanceof Error ? err.message : 'Could not scan subfolders.');
        return null;
      }
    }

    // Case 3: Current visible files (recursive view or filtered view or flat folder)
    return { files: visibleFiles, archiveName: activeFolder.name };
  }, [
    activeFolder,
    categoryFilter,
    handleAuthExpired,
    searchQuery,
    selectedFiles,
    selectedFolders,
    showNotice,
    subfolderCount,
    totalSelectedCount,
    viewScope,
    visibleFiles,
  ]);

  const handlePrimaryDownloadZip = useCallback(async () => {
    warmUpAudioContext();
    const resolved = await resolveFilesForBatchAction();
    if (!resolved) return;
    if (resolved.files.length === 0) {
      showNotice('No downloadable files found in the selected scope.');
      return;
    }
    await startBatchDownload(resolved.files, 'zip', resolved.archiveName);
  }, [resolveFilesForBatchAction, showNotice, startBatchDownload]);

  const handleBatchIndividualDownload = useCallback(async () => {
    const resolved = await resolveFilesForBatchAction();
    if (!resolved) return;
    if (resolved.files.length === 0) {
      showNotice('No downloadable files found in the selected scope.');
      return;
    }
    await startBatchDownload(resolved.files, 'individual', resolved.archiveName);
  }, [resolveFilesForBatchAction, showNotice, startBatchDownload]);

  // Save directly into a user-chosen local folder via File System Access API
  const handleSaveToLocalFolder = useCallback(async () => {
    const picker = (window as unknown as {
      showDirectoryPicker?: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
    }).showDirectoryPicker;

    if (typeof picker !== 'function') {
      showNotice(
        'Direct destination folder selection is only supported in Chromium desktop browsers (Chrome/Edge). Use Download ZIP to preserve folders.'
      );
      return;
    }

    let dirHandle: FileSystemDirectoryHandle;
    try {
      dirHandle = await picker({ mode: 'readwrite' });
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      showNotice(
        'Cannot open local folder picker in this embedded view. Use Download ZIP to save the full folder tree.'
      );
      return;
    }

    const resolved = await resolveFilesForBatchAction();
    if (!resolved) return;
    if (resolved.files.length === 0) {
      showNotice('No downloadable files found in the selected scope.');
      return;
    }

    await startBatchDownload(resolved.files, 'directory', dirHandle.name, dirHandle);
  }, [resolveFilesForBatchAction, showNotice, startBatchDownload]);

  // Download a specific subfolder recursively as ZIP
  const handleDownloadSubfolderZip = useCallback(
    async (folder: DriveItem) => {
      warmUpAudioContext();
      let token = await getFreshAccessToken();
      if (token) setHasToken(true);

      scanAbortRef.current?.abort();
      const scanController = new AbortController();
      scanAbortRef.current = scanController;

      setIsScanningRecursive(true);
      setScanProgress({ foldersScanned: 0, filesFound: 0, currentFolder: folder.name });

      try {
        let result;
        try {
          result = await scanFolderRecursively(folder.effectiveId, token, {
            rootResourceKey: folder.resourceKey,
            signal: scanController.signal,
            onProgress: (p) => setScanProgress({ ...p }),
          });
        } catch (firstErr: unknown) {
          if (token && firstErr instanceof DriveApiError && firstErr.status === 401) {
            token = await handleAuthExpired();
            result = await scanFolderRecursively(folder.effectiveId, token, {
              rootResourceKey: folder.resourceKey,
              signal: scanController.signal,
              onProgress: (p) => setScanProgress({ ...p }),
            });
          } else {
            throw firstErr;
          }
        }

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
        showNotice(
          err instanceof Error ? err.message : `Failed to scan "${folder.name}".`
        );
      }
    },
    [handleAuthExpired, showNotice, startBatchDownload]
  );

  const handleCopyLinks = useCallback(async () => {
    const files = targetFilesForDirectActions;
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
  }, [showNotice, targetFilesForDirectActions]);

  const supportsDirectoryPicker =
    typeof window !== 'undefined' &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';

  const hasActiveFilters = categoryFilter !== 'all' || searchQuery.trim().length > 0;
  const usesSmartStream = useMemo(
    () => shouldUseStreamZip(targetFilesForDirectActions, IS_MOBILE_DEVICE),
    [targetFilesForDirectActions]
  );

  const selectionSummaryText = useMemo(() => {
    if (totalSelectedCount === 0) return '0';
    const parts: string[] = [];
    if (selectedFolders.length > 0) {
      parts.push(`${selectedFolders.length} folder${selectedFolders.length === 1 ? '' : 's'}`);
    }
    if (selectedFiles.length > 0) {
      parts.push(`${selectedFiles.length} file${selectedFiles.length === 1 ? '' : 's'}`);
    }
    return parts.join(', ');
  }, [selectedFiles.length, selectedFolders.length, totalSelectedCount]);

  const primaryZipLabel = useMemo(() => {
    if (totalSelectedCount > 0) {
      return `Download ZIP (${totalSelectedCount})`;
    }
    if (viewScope === 'current' && subfolderCount > 0 && !hasActiveFilters) {
      return 'Download full folder ZIP';
    }
    return `Download ZIP (${visibleFiles.length})`;
  }, [hasActiveFilters, subfolderCount, totalSelectedCount, viewScope, visibleFiles.length]);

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
          void loadFolderById(folder.id, { resourceKey: folder.resourceKey });
        }}
        onRemoveRecent={handleRemoveRecent}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar (56px, sticky on desktop/tablet, static on mobile to keep bottom thumb bar under 15% cap) */}
        <header className="h-14 relative md:sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs border-b border-slate-200 dark:border-slate-800 px-3 sm:px-4 lg:px-6 flex items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden min-h-[44px] min-w-[44px] -ml-1.5 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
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
                          className="text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 truncate max-w-[110px] sm:max-w-[160px] transition-colors whitespace-nowrap cursor-pointer"
                        >
                          {node.name}
                        </button>
                      )}
                    </React.Fragment>
                  );
                })
              ) : (
                <span className="font-display font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                  DriveFetch
                </span>
              )}
            </nav>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            <PWAInstallButton />

            <button
              type="button"
              onClick={() => setDarkMode((prev) => !prev)}
              aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
              title={darkMode ? 'Light mode' : 'Dark mode'}
              className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 flex items-center justify-center p-2 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            {activeFolder && (
              <button
                type="button"
                disabled={
                  isJobRunning ||
                  isLoadingFolder ||
                  isScanningRecursive ||
                  (activeScopeFiles.length === 0 && subfolderCount === 0)
                }
                onClick={() => void handlePrimaryDownloadZip()}
                className="hidden md:inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Archive className="w-3.5 h-3.5" />
                <span>{primaryZipLabel}</span>
              </button>
            )}
          </div>
        </header>

        {/* Main Viewport */}
        <main
          className={`flex-1 px-3 sm:px-4 lg:px-8 py-4 sm:py-6 max-w-[1280px] w-full mx-auto space-y-4 sm:space-y-5 ${
            activeFolder ? 'pb-24 md:pb-6' : ''
          }`}
        >
          {/* Mobile Quick Folder Link Input (< lg) */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleLoadUrl(urlInput);
            }}
            className="lg:hidden bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2.5 space-y-2"
          >
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={urlInput}
                onChange={(e) => {
                  setUrlInput(e.target.value);
                  if (urlError) setUrlError(null);
                }}
                placeholder="Paste Google Drive folder link..."
                aria-label="Google Drive folder link"
                spellCheck={false}
                className="flex-1 min-w-0 min-h-[42px] px-3 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 dark:focus:border-blue-400"
              />
              <button
                type="submit"
                disabled={isLoadingFolder || !urlInput.trim()}
                className="min-h-[42px] px-4 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isLoadingFolder ? 'Loading...' : 'Load'}
              </button>
            </div>
            {urlError && (
              <p className="text-xs text-red-600 dark:text-red-400 px-1">{urlError}</p>
            )}
          </form>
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

          {/* Auth Error Banner */}
          {authError && (
            <div className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs bg-red-50 dark:bg-red-950/40 border border-red-200/70 dark:border-red-900/60 rounded-lg text-red-700 dark:text-red-300">
              <span className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {authError}
              </span>
              <button
                type="button"
                onClick={() => setAuthError(null)}
                aria-label="Dismiss auth error"
                className="p-1 hover:opacity-70 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Folder Header + Flat Summary Strip */}
          {activeFolder && (
            <section className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 space-y-1">
                  <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100 truncate">
                    {activeFolder.name}
                  </h1>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                    <span>
                      {activeFolder.source === 'public' ? 'Public link access' : 'Google account access'}
                    </span>
                    <span aria-hidden="true">·</span>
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
                  <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                    <span>Known size</span>
                    {isResolvingSizes && (
                      <Loader2 className="w-3 h-3 animate-spin text-blue-600 dark:text-blue-400" />
                    )}
                  </p>
                  <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {totalScopeSize > 0
                      ? formatBytes(totalScopeSize)
                      : isResolvingSizes
                        ? 'Calculating...'
                        : '—'}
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
                  <p className="mt-1 text-base font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 truncate">
                    {selectionSummaryText}
                  </p>
                </div>
              </div>
            </section>
          )}

          {/* Folder Error State (including Private Folder Sign-In Prompt) */}
          {folderError && (
            <div className="bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/60 rounded-lg p-5 flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
              <div className="space-y-2.5 min-w-0">
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  {folderRequiresAuth ? 'Sign in required for this folder' : 'Could not load folder'}
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  {folderError}
                </p>
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  {folderRequiresAuth || !hasToken ? (
                    <GoogleSignInButton
                      onClick={() => void handleSignIn(urlInput)}
                      disabled={isLoggingIn}
                      label={
                        isLoggingIn
                          ? 'Connecting...'
                          : user
                            ? 'Reconnect private Drive'
                            : 'Sign in with Google'
                      }
                    />
                  ) : null}
                  <button
                    type="button"
                    onClick={() => handleLoadUrl(urlInput)}
                    className="px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md transition-colors cursor-pointer"
                  >
                    Try again
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Empty State if no folder loaded and not loading */}
          {!activeFolder && !isLoadingFolder && !folderError && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-5 sm:px-6 py-12 sm:py-16 text-center space-y-4">
              <FolderDown className="w-8 h-8 text-blue-700 dark:text-blue-400 mx-auto" />
              <div className="space-y-1.5">
                <p className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                  Paste any Google Drive folder link
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
                  Public folders load immediately without sign-in. Sign in with Google anytime to
                  access private or shared folders.
                </p>
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleLoadUrl(urlInput);
                }}
                className="max-w-lg mx-auto flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1"
              >
                <input
                  type="text"
                  value={urlInput}
                  onChange={(e) => {
                    setUrlInput(e.target.value);
                    if (urlError) setUrlError(null);
                  }}
                  placeholder="https://drive.google.com/drive/folders/..."
                  aria-label="Paste Google Drive folder link"
                  spellCheck={false}
                  className="flex-1 min-w-0 min-h-[44px] sm:min-h-0 px-3.5 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 dark:focus:border-blue-400 focus:ring-2 focus:ring-blue-600/15"
                />
                <button
                  type="submit"
                  disabled={!urlInput.trim()}
                  className="min-h-[44px] sm:min-h-0 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 disabled:opacity-45 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap cursor-pointer"
                >
                  Load folder
                </button>
              </form>
              {!hasToken && (
                <div className="flex justify-center pt-1">
                  <GoogleSignInButton
                    onClick={() => void handleSignIn(urlInput)}
                    disabled={isLoggingIn}
                    label={user ? 'Reconnect private Drive' : 'Sign in with Google'}
                  />
                </div>
              )}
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
                    {scanProgress.foldersScanned} folders scanned · {scanProgress.filesFound} files
                    found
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
                  downloadJob.mode === 'directory' ? 'zip' : downloadJob.mode,
                  `${downloadJob.archiveName}-retry`
                )
              }
            />
          )}

          {/* Toolbar & File Table */}
          {(activeFolder || isLoadingFolder) && (
            <section className="space-y-3">
              {/* Smart 2+ GB Streaming Notice */}
              {usesSmartStream && !isJobRunning && (
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900/50 rounded-lg text-blue-800 dark:text-blue-300">
                  <span className="flex items-center gap-2">
                    <Archive className="w-4 h-4 shrink-0" />
                    <span>
                      Smart Disk Streaming ready
                      {targetDownloadBytes > 0 ? (
                        <>
                          {' '}
                          (
                          <strong className="font-mono tabular-nums">
                            {formatBytes(targetDownloadBytes)}
                          </strong>
                          )
                        </>
                      ) : null}
                      — large 2+ GB archives stream directly to disk with automatic retry and
                      Range resume.
                    </span>
                  </span>
                </div>
              )}

              {/* Toolbar */}
              <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2.5 sm:gap-3">
                <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 flex-1 min-w-0">
                  {/* Search */}
                  <div className="relative flex-1 min-w-[180px] sm:max-w-xs">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Filter by file or folder name..."
                      className="w-full min-h-[40px] sm:min-h-0 pl-8 pr-8 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 dark:focus:border-blue-400 transition-colors"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        aria-label="Clear search"
                        className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {/* Scope Segmented Control */}
                  <div className="inline-flex items-center p-0.5 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-md shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleSwitchScope('current')}
                      className={`min-h-[36px] sm:min-h-0 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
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
                      className={`min-h-[36px] sm:min-h-0 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap disabled:opacity-40 cursor-pointer ${
                        viewScope === 'recursive'
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      All nested
                    </button>
                  </div>

                  {totalSelectedCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedIds(new Set())}
                      className="min-h-[36px] sm:min-h-0 px-2 text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 whitespace-nowrap cursor-pointer"
                    >
                      Clear selection
                    </button>
                  )}
                </div>

                {/* Mobile Horizontal Category Filter Tabs (< lg) */}
                <div className="lg:hidden flex items-center gap-1.5 overflow-x-auto pb-0.5 -mx-0.5 px-0.5">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'documents', label: 'Docs' },
                      { id: 'images', label: 'Images' },
                      { id: 'media', label: 'Media' },
                      { id: 'archives', label: 'Archives' },
                      { id: 'other', label: 'Other' },
                    ] as Array<{ id: FileCategory; label: string }>
                  ).map((cat) => {
                    const active = categoryFilter === cat.id;
                    const count = categoryCounts[cat.id] || 0;
                    if (cat.id !== 'all' && count === 0 && !active) return null;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => setCategoryFilter(cat.id)}
                        className={`min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          active
                            ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                            : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800'
                        }`}
                      >
                        {cat.label} ({count})
                      </button>
                    );
                  })}
                </div>

                {/* Batch utility buttons */}
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {supportsDirectoryPicker && (
                    <button
                      type="button"
                      disabled={
                        (visibleItems.length === 0 && totalSelectedCount === 0) ||
                        isJobRunning ||
                        isScanningRecursive
                      }
                      onClick={() => void handleSaveToLocalFolder()}
                      title="Choose a destination folder on your device and save files directly"
                      className="hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <FolderInput className="w-3.5 h-3.5" />
                      <span>Save to folder</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={
                      (visibleFiles.length === 0 && totalSelectedCount === 0) ||
                      isJobRunning ||
                      isScanningRecursive
                    }
                    onClick={() => void handleBatchIndividualDownload()}
                    title="Download selected files or folders individually"
                    className="hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>
                      Download files
                      {totalSelectedCount > 0 ? ` (${totalSelectedCount})` : ''}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={targetFilesForDirectActions.length === 0}
                    onClick={() => void handleCopyLinks()}
                    className="inline-flex items-center gap-1.5 min-h-[38px] md:min-h-0 px-3 md:px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {copiedLinks ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy links</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={targetFilesForDirectActions.length === 0 || !activeFolder}
                    onClick={() =>
                      activeFolder &&
                      exportManifestCsv(targetFilesForDirectActions, activeFolder.name)
                    }
                    title="Export file list as CSV"
                    className="inline-flex items-center gap-1.5 min-h-[38px] md:min-h-0 px-3 md:px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>CSV</span>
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
                onPreviewFile={(file) => setPreviewItem(file)}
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
        </main>
      </div>

      {/* Mobile Thumb-Zone Bottom Download Bar (< md, compact 56px height) */}
      {activeFolder && !previewItem && (
        <div className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 px-3 py-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] flex items-center justify-between gap-2">
          <div className="min-w-0 flex items-center gap-2">
            {totalSelectedCount > 0 ? (
              <>
                <span className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                  {selectionSummaryText}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="min-h-[40px] px-2 text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  Clear
                </button>
              </>
            ) : (
              <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
                {visibleFiles.length} file{visibleFiles.length === 1 ? '' : 's'}
                {subfolderCount > 0 ? ` · ${subfolderCount} folder${subfolderCount === 1 ? '' : 's'}` : ''}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={
                (visibleFiles.length === 0 && totalSelectedCount === 0) ||
                isJobRunning ||
                isScanningRecursive
              }
              onClick={() => void handleBatchIndividualDownload()}
              className="min-h-[44px] inline-flex items-center gap-1.5 px-3 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 disabled:opacity-40 rounded-lg whitespace-nowrap cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>Files</span>
            </button>

            <button
              type="button"
              disabled={
                isJobRunning ||
                isLoadingFolder ||
                isScanningRecursive ||
                (activeScopeFiles.length === 0 && subfolderCount === 0)
              }
              onClick={() => void handlePrimaryDownloadZip()}
              className="min-h-[44px] inline-flex items-center gap-1.5 px-4 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 disabled:opacity-45 rounded-lg whitespace-nowrap cursor-pointer"
            >
              <Archive className="w-4 h-4" />
              <span>{totalSelectedCount > 0 ? `ZIP (${totalSelectedCount})` : 'Download ZIP'}</span>
            </button>
          </div>
        </div>
      )}

      {/* File Preview Modal */}
      {previewItem && (
        <PreviewModal
          item={previewItem}
          files={visibleFiles}
          accessToken={getAccessToken()}
          exportPref={exportPref}
          isDownloading={activeSingleDownloadIds.has(previewItem.id)}
          onClose={() => setPreviewItem(null)}
          onSelectFile={(nextItem) => setPreviewItem(nextItem)}
          onDownload={(file) => void handleDownloadSingleFile(file)}
        />
      )}

      {/* PWA Offline Connectivity Indicator */}
      <OfflineIndicator />
    </div>
  );
}
