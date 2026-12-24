'use client';

import { Moon, Sun } from 'lucide-react';

import { useTheme } from '@/lib/theme';

/** Shows the saved theme on the page it is on, and switches it. */
export function ThemeToggle({ className = 'p-1 text-gray-400 hover:text-[var(--foreground)]' }: { className?: string }) {
  const [theme, toggle] = useTheme();
  const label = theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode';
  const Icon = theme === 'light' ? Moon : Sun;
  return (
    <button type="button" className={className} onClick={toggle} aria-label={label} title={label}>
      <Icon className="w-4 h-4" aria-hidden="true" />
    </button>
  );
}
