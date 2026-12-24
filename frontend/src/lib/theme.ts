/** The light or dark choice, saved in this browser. layout.tsx applies it before the first paint. */
import { useLayoutEffect, useSyncExternalStore } from 'react';

/** Also read by the script in layout.tsx. */
const THEME_KEY = 'grantfinder_theme';
const listeners = new Set<() => void>();
const read = () => {
  try {
    return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener('storage', listener); // switched in another tab
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
};
function toggle() {
  try {
    localStorage.setItem(THEME_KEY, read() === 'light' ? 'dark' : 'light');
  } catch {
    // Storage blocked: the theme stays as it is.
  }
  listeners.forEach((listener) => listener());
}

/** Screens and buttons using the theme right now: the last one out puts the page back to dark. */
let inUse = 0;

/** Shows the saved theme while the calling screen is up. */
export function useTheme(): ['light' | 'dark', () => void] {
  const theme = useSyncExternalStore(subscribe, read, () => 'dark' as const);
  useLayoutEffect(() => {
    // The browser's own value, not the server's first guess, so a light page is never painted dark.
    inUse += 1;
    document.documentElement.classList.toggle('light', read() === 'light');
    return () => {
      inUse -= 1;
      if (!inUse) document.documentElement.classList.remove('light');
    };
  }, [theme]);
  return [theme, toggle];
}
