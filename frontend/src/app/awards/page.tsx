'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useState } from 'react';

import { AddAward, LetterBanner, LetterDialog, type LetterReading } from '@/components/workspace/awards/AddAward';
import { AwardDetail } from '@/components/workspace/awards/AwardDetail';
import { AwardsTable } from '@/components/workspace/awards/AwardsTable';
import { ImportAwards } from '@/components/workspace/awards/ImportAwards';
import { useAiStep } from '@/components/workspace/correspondence/aiSteps';
import { linkVars, useHasApiKey, useKeptText } from '@/components/workspace/correspondence/common';
import { Shell } from '@/components/workspace/Shell';
import { Button, ErrorNote, useLoad } from '@/components/workspace/ui';
import { awards, workspace, type AwardView } from '@/lib/workspaceApi';

type Adding = 'hand' | 'letter' | 'import' | null;
const loadAwards = () => awards.list();
/** Project names only label a filter, so the table still shows when they can't be loaded. */
const loadProjects = () => workspace.projects.list().catch(() => []);

function AddButtons({ onAdd }: { onAdd: (how: Adding) => void }) {
  return (
    <>
      <Button variant="primary" onClick={() => onAdd('hand')}>Add an award</Button>
      <Button onClick={() => onAdd('letter')}>From a letter</Button>
      <Button onClick={() => onAdd('import')}>From a spreadsheet</Button>
    </>
  );
}

function Screen({ adding, setAdding }: { adding: Adding; setAdding: (how: Adding) => void }) {
  const router = useRouter();
  const id = useSearchParams().get('id');
  const { data, error, loading, reload } = useLoad(loadAwards);
  const { data: projects } = useLoad(loadProjects);
  const hasKey = useHasApiKey();
  const [reading, setReading] = useState<LetterReading | null>(null);
  const [, setLetter] = useKeptText('award-letter');
  const refresh = useCallback(() => void reload(), [reload]);
  const ai = useAiStep('award-letter', (result) => {
    setAdding(null);
    setReading(result as LetterReading);
  });
  const open = (award: AwardView) => {
    setAdding(null);
    if (reading) setLetter(null);
    setReading(null);
    refresh();
    router.push(`/awards?id=${encodeURIComponent(award.id)}`);
  };

  return (
    <div className={linkVars}>
      {adding !== 'letter' && <LetterBanner ai={ai} onOpen={() => setAdding('letter')} />}
      {id ? <AwardDetail key={id} id={id} siblings={data ?? []} onListChanged={refresh} /> : (
        <>
          <ErrorNote message={error} onRetry={reload} />
          {data ? <AwardsTable awards={data} projects={projects ?? []} actions={<AddButtons onAdd={setAdding} />} /> : loading && <p role="status" className="text-sm text-[var(--muted)]">Loading your awards...</p>}
        </>
      )}
      {adding === 'hand' && <AddAward onSaved={open} onClose={() => setAdding(null)} />}
      {adding === 'letter' && <LetterDialog ai={ai} hasKey={hasKey} onTypeIt={() => setAdding('hand')} onClose={() => setAdding(null)} />}
      {adding === 'import' && <ImportAwards onImported={refresh} onClose={() => setAdding(null)} />}
      {reading && <AddAward reading={reading} onSaved={open} onClose={() => setReading(null)} />}
    </div>
  );
}

export default function AwardsPage() {
  const [adding, setAdding] = useState<Adding>(null);
  return (
    <Shell title="Awards" intro="Every grant you have won or are waiting on, with its money, reports and conditions." actions={<AddButtons onAdd={setAdding} />}>
      <Suspense fallback={null}><Screen adding={adding} setAdding={setAdding} /></Suspense>
    </Shell>
  );
}
