'use client';

import { useRouter } from 'next/navigation';

import { OrganizationSetup } from '@/components/workspace/OrganizationSetup';
import { Shell } from '@/components/workspace/Shell';

export default function OrganizationPage() {
  const router = useRouter();
  return (
    <Shell title="Your organization" intro="Grants are checked against real facts about who is asking.">
      <OrganizationSetup onDone={() => router.push('/opportunities')} />
    </Shell>
  );
}
