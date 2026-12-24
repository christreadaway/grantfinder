'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';

import { AddAward, LetterBanner, LetterDialog, type LetterReading } from '@/components/workspace/awards/AddAward';
import { AwardDetail } from '@/components/workspace/awards/AwardDetail';
import { AwardsTable } from '@/components/workspace/awards/AwardsTable';
import { ImportAwards } from '@/components/workspace/awards/ImportAwards';
import { useAiStep } from '@/components/workspace/correspondence/aiSteps';
import { linkVars, useHasApiKey, useKeptText } from '@/components/workspace/correspondence/common';
import { Shell } from '@/components/workspace/Shell';
import { Button, ErrorNote, useLoad } from '@/components/workspace/ui';
import { awards, workspace, type Award, type AwardView } from '@/lib/workspaceApi';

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

/** "Record the award" on a pursuit: the award form with what the pursuit already knows, or the award if it was recorded before. */
function FromPursuit({ id, onSaved, onClose }: { id: string; onSaved: (award: AwardView) => void; onClose: () => void }) {
  const router = useRouter();
  const load = useCallback(async () => (await workspace.pursuits.list()).find((item) => item.id === id) ?? null, [id]);
  const { data: pursuit, error, loading, reload } = useLoad(load);
  const recorded = pursuit?.award_id;
  useEffect(() => {
    if (recorded) router.replace(`/awards?id=${encodeURIComponent(recorded)}`);
  }, [recorded, router]);
  if (error) return <ErrorNote message={error} onRetry={reload} />;
  if (loading || recorded) return null;
  if (!pursuit) return <ErrorNote message="That pursuit is no longer in your records. You can still add the award by hand." />;
  const prefill: Partial<Award> = {
    title: pursuit.grant_name, funder: pursuit.funder, requested_cents: pursuit.requested_cents, decision_on: pursuit.decision_on, owner_role: pursuit.owner_role,
    project_id: pursuit.project_id, applicant_id: pursuit.applicant_id, pursuit_id: pursuit.id, application_id: pursuit.application_id,
  };
  return <AddAward prefill={prefill} onSaved={onSaved} onClose={onClose} />;
}

function Screen({ adding, setAdding }: { adding: Adding; setAdding: (how: Adding) => void }) {
  const router = useRouter();
  const params = useSearchParams();
  const id = params.get('id');
  const pursuitId = id ? null : params.get('pursuit');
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
      {pursuitId && !adding && !reading && <FromPursuit key={pursuitId} id={pursuitId} onSaved={open} onClose={() => router.replace('/awards')} />}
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
