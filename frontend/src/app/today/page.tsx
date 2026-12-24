'use client';

import { Shell } from '@/components/workspace/Shell';
import { TodayScreen } from './TodayScreen';

export default function TodayPage() {
  return (
    <Shell title="Today" intro="What needs you next, across every grant, message and award.">
      <TodayScreen />
    </Shell>
  );
}
