'use client';

/** The workspace frame: navigation, theme switch, session check. Every workspace screen renders inside it. */
import clsx from 'clsx';
import { Bug, CalendarCheck, FolderKanban, LogOut, Mail, Moon, Search, Settings, Sun, Table2, Trophy } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

import { api, errorDetail, isSessionEnded } from '@/lib/api';

const NAV = [
  { href: '/today', label: 'Today', icon: CalendarCheck },
  { href: '/opportunities', label: 'Opportunities', icon: Table2 },
  { href: '/projects', label: 'Projects', icon: FolderKanban },
  { href: '/correspondence', label: 'Correspondence', icon: Mail },
  { href: '/awards', label: 'Awards', icon: Trophy },
  { href: '/dashboard', label: 'Find & set up', icon: Settings },
];

/** The session this tab has already checked, so moving between screens doesn't stop to check it again. */
let checkedToken: string | null = null;

const THEME_KEY = 'grantfinder_theme';
const themeListeners = new Set<() => void>();
const readTheme = () => {
  try {
    return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
};
function useTheme(): ['light' | 'dark', () => void] {
  const theme = useSyncExternalStore(
    (listener) => {
      themeListeners.add(listener);
      return () => themeListeners.delete(listener);
    },
    readTheme,
    () => 'dark' as const,
  );
  const toggle = () => {
    try {
      localStorage.setItem(THEME_KEY, theme === 'light' ? 'dark' : 'light');
    } catch {
      // Storage blocked: the theme stays as it is.
    }
    themeListeners.forEach((listener) => listener());
  };
  return [theme, toggle];
}

export function Shell({ title, intro, actions, children }: { title: string; intro?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [theme, toggleTheme] = useTheme();
  const [state, setState] = useState<'checking' | 'ready' | 'offline'>(() => (checkedToken && api.loadToken() === checkedToken ? 'ready' : 'checking'));
  const [problem, setProblem] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    let live = true;
    const token = api.loadToken();
    if (!token) {
      router.replace('/');
      return;
    }
    if (token === checkedToken) return;
    api.getMe().then(
      () => {
        checkedToken = token;
        if (live) setState('ready');
      },
      (error) => {
        if (!live) return;
        if (isSessionEnded(error)) {
          api.clearToken();
          router.replace('/?expired=1');
          return;
        }
        console.error('[GrantFinder] Session check failed:', error);
        setProblem(errorDetail(error, 'Could not reach GrantFinder.'));
        setState('offline');
      },
    );
    return () => {
      live = false;
    };
  }, [router]);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('light', theme === 'light');
    root.style.colorScheme = theme; // date pickers, select menus and scrollbars
    return () => {
      root.classList.remove('light');
      root.style.colorScheme = '';
    };
  }, [theme]);

  // On a phone the menu scrolls sideways: keep the current screen's link in view.
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const link = nav.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (nav.current && link) nav.current.scrollLeft = link.offsetLeft - (nav.current.clientWidth - link.offsetWidth) / 2;
  }, [path]);

  const copyReport = async () => {
    try {
      await navigator.clipboard.writeText(await api.getDebugReport());
      setNote('Debug report copied. Paste it into Claude Code.');
    } catch (error) {
      setNote(errorDetail(error, 'Could not copy the debug report.'));
    }
  };

  const iconButton = 'p-2 rounded-lg text-[var(--muted)] hover:text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-[var(--primary)]';
  return (
    <div className="min-h-screen lg:flex">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:m-2 btn btn-primary">Skip to content</a>
      <header className="relative border-b lg:border-b-0 lg:border-r border-[var(--card-border)] bg-[var(--card-bg)] lg:w-56 lg:shrink-0 lg:h-screen lg:sticky lg:top-0 lg:flex lg:flex-col">
        <div className="flex items-center justify-between px-4 py-3 lg:py-5">
          <Link href="/today" className="flex items-center gap-2 font-bold">
            <span className="w-7 h-7 rounded-lg bg-[var(--primary)] text-white flex items-center justify-center"><Search className="w-4 h-4" aria-hidden="true" /></span>
            GrantFinder
          </Link>
        </div>
        <nav ref={nav} aria-label="Workspace" className="px-2 pb-2 flex lg:flex-col gap-1 overflow-x-auto">
          {NAV.map(({ href, label, icon: Icon }) => {
            const active = path === href || path.startsWith(`${href}/`);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? 'page' : undefined}
                className={clsx(
                  'flex items-center gap-2 px-3 py-2 rounded-lg text-sm whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[var(--primary)]',
                  active ? 'bg-[var(--primary-hover)] text-white font-semibold' : 'text-[var(--muted)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]',
                )}
              >
                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                {label}
              </Link>
            );
          })}
        </nav>
        <div className="flex gap-1 absolute top-2 right-2 lg:static lg:px-3 lg:mt-auto lg:pb-4">
          <button type="button" className={iconButton} onClick={toggleTheme} aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'} title={theme === 'light' ? 'Dark mode' : 'Light mode'}>
            {theme === 'light' ? <Moon className="w-4 h-4" aria-hidden="true" /> : <Sun className="w-4 h-4" aria-hidden="true" />}
          </button>
          <button type="button" className={iconButton} onClick={copyReport} aria-label="Copy debug report" title="Copy debug report"><Bug className="w-4 h-4" aria-hidden="true" /></button>
          {/* The dashboard's Sign out warns guests that their work lives in this browser, so it stays the one place to do it. */}
          <Link href="/dashboard" className={iconButton} aria-label="Account and sign out" title="Account and sign out"><LogOut className="w-4 h-4" aria-hidden="true" /></Link>
        </div>
      </header>
      <main id="main" className="min-w-0 flex-1 px-4 py-6 lg:px-8 lg:py-8 max-w-[1400px]">
        <div className="flex flex-wrap items-start justify-between gap-3 mb-6">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold">{title}</h1>
            {intro && <p className="mt-1 text-sm text-[var(--muted)] max-w-2xl text-pretty">{intro}</p>}
          </div>
          {state === 'ready' && actions && <div className="flex flex-wrap gap-2">{actions}</div>}
        </div>
        <p role="status" className="text-sm text-[var(--muted)]">{note}</p>
        {state === 'checking' && <p className="text-sm text-[var(--muted)]" role="status">Loading...</p>}
        {state === 'offline' && (
          <div className="card" role="alert">
            <p className="mb-3">{problem}</p>
            <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>Try again</button>
          </div>
        )}
        {state === 'ready' && children}
      </main>
    </div>
  );
}
