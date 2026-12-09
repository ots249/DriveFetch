export function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export function isLikelyNetworkDisconnect(err: unknown): boolean {
  if (isBrowserOffline()) return true;
  if (err instanceof DOMException && err.name === 'AbortError') return false;
  if (err instanceof TypeError) return true;
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return (
      msg.includes('failed to fetch') ||
      msg.includes('networkerror') ||
      msg.includes('network error') ||
      msg.includes('load failed') ||
      msg.includes('err_internet_disconnected') ||
      msg.includes('err_network_changed') ||
      msg.includes('upstream stream stalled') ||
      msg.includes('network')
    );
  }
  return false;
}

async function probeServerReachable(signal?: AbortSignal): Promise<boolean> {
  if (isBrowserOffline()) return false;
  const probeController = new AbortController();
  const timer = setTimeout(() => probeController.abort(), 2500);
  const onParentAbort = () => probeController.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const res = await fetch('/api/health', {
      method: 'GET',
      cache: 'no-store',
      signal: probeController.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Suspends execution when offline or server is unreachable,
 * then resolves cleanly as soon as network connectivity returns.
 */
export async function waitForNetworkOnline(
  signal?: AbortSignal,
  onWaitingChange?: (waiting: boolean) => void
): Promise<void> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  // Quick check: if online and health probe succeeds immediately, no wait needed
  if (!isBrowserOffline() && (await probeServerReachable(signal))) {
    return;
  }

  onWaitingChange?.(true);

  try {
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }

      let settled = false;
      let checking = false;

      const cleanup = () => {
        if (typeof window !== 'undefined') {
          window.removeEventListener('online', handleOnlineEvent);
        }
        clearInterval(pollTimer);
        signal?.removeEventListener('abort', handleAbort);
      };

      const finish = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };

      const handleAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new DOMException('Aborted', 'AbortError'));
      };

      const verifyAndResolve = async () => {
        if (settled || checking || isBrowserOffline()) return;
        checking = true;
        try {
          const ok = await probeServerReachable(signal);
          if (ok) {
            finish();
          }
        } finally {
          checking = false;
        }
      };

      const handleOnlineEvent = () => {
        void verifyAndResolve();
      };

      if (typeof window !== 'undefined') {
        window.addEventListener('online', handleOnlineEvent);
      }
      signal?.addEventListener('abort', handleAbort, { once: true });

      const pollTimer = setInterval(() => {
        void verifyAndResolve();
      }, 2500);

      // Run an immediate check in case connectivity flipped right before listener attachment
      void verifyAndResolve();
    });

    // Brief settle delay so OS DNS/TCP sockets stabilize after interface reconnect
    await sleepAbortable(450, signal);
  } finally {
    onWaitingChange?.(false);
  }
}
