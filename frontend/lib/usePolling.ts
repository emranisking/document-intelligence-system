import { useCallback, useEffect, useRef, useState } from 'react';

/** Loads data and refreshes it while `active(data)` is true. */
export function usePolling<T>(load: () => Promise<T>, active: (data: T) => boolean, key: string, interval = 1500) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  const activeRef = useRef(active);
  loadRef.current = load;
  activeRef.current = active;

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const run = async () => {
      try {
        const next = await loadRef.current();
        if (stopped) return;
        setData(next);
        setError('');
        if (activeRef.current(next)) timer = setTimeout(run, interval);
      } catch (e: any) {
        if (!stopped) { setError(e.message); timer = setTimeout(run, interval * 3); }
      }
    };
    run();
    return () => { stopped = true; clearTimeout(timer); };
  }, [key, tick, interval]);

  const refresh = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, refresh };
}
