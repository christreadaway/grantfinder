import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Opportunities | GrantFinder' };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
