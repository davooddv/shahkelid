import { useEffect, useState } from 'react';
import { fmt } from './api';

/** The current time, ticking every second while something is live. */
export function useElapsedClock(live: boolean) {
  const [time, setTime] = useState(Date.now);
  useEffect(() => {
    if (!live) return;
    setTime(Date.now());
    const timer = window.setInterval(() => setTime(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live]);
  return time;
}

export function elapsedLabel(start: string | null, end: string | null, now: number) {
  return start ? fmt.dur(start, end || new Date(now).toISOString()) : '—';
}
