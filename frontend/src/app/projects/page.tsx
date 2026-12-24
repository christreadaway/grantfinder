'use client';

import { Suspense } from 'react';

import { Shell } from '@/components/workspace/Shell';
import { ProjectsScreen } from './ProjectsScreen';

export default function ProjectsPage() {
  return (
    <Shell title="Projects" intro="What the money is for, what is still unfunded, and who can apply for it.">
      <Suspense fallback={<p role="status" className="text-sm text-[var(--muted)]">Loading...</p>}>
        <ProjectsScreen />
      </Suspense>
    </Shell>
  );
}
