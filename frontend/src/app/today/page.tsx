'use client';

import { Suspense } from 'react';

import { Shell } from '@/components/workspace/Shell';
import { TodayScreen } from './TodayScreen';

export default function TodayPage() {
  return (
    <Shell title="Today" intro="What needs you next, across every grant, message and award.">
      <Suspense fallback={<p role="status" className="text-sm text-[var(--muted)]">Loading your day...</p>}>
        <TodayScreen />
      </Suspense>
    </Shell>
  );
}
