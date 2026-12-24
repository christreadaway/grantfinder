'use client';

import { Suspense } from 'react';

import { Shell } from '@/components/workspace/Shell';
import { OpportunitiesScreen } from './OpportunitiesScreen';

export default function OpportunitiesPage() {
  return (
    <Shell title="Opportunities" intro="Grants sorted by whether you can apply. Eligibility comes first, then how well each one lines up with you.">
      <Suspense fallback={<p role="status" className="text-sm text-[var(--muted)]">Loading...</p>}>
        <OpportunitiesScreen />
      </Suspense>
    </Shell>
  );
}
