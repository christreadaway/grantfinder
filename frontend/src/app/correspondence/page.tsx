'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useState } from 'react';

import { linkVars } from '@/components/workspace/correspondence/common';
import { Inbox } from '@/components/workspace/correspondence/Inbox';
import { MessageDetail } from '@/components/workspace/correspondence/MessageDetail';
import { LogMessage } from '@/components/workspace/correspondence/MessageForm';
import { Shell } from '@/components/workspace/Shell';
import { Button, ErrorNote, useLoad } from '@/components/workspace/ui';
import { correspondence } from '@/lib/workspaceApi';

const loadMessages = () => correspondence.list();

function Screen({ logging, setLogging }: { logging: boolean; setLogging: (open: boolean) => void }) {
  const router = useRouter();
  const params = useSearchParams();
  const id = params.get('id');
  // "Log a message" on an award links here with the award already chosen.
  const forAward = params.get('log') ? params.get('award') : null;
  const closeLog = () => {
    setLogging(false);
    if (params.get('log')) router.replace('/correspondence');
  };
  const { data, error, loading, reload } = useLoad(loadMessages);
  const [notice, setNotice] = useState<{ id: string; text: string } | null>(null);
  const refresh = useCallback(() => void reload(), [reload]);

  return (
    <div className={linkVars}>
      {id ? (
        <MessageDetail key={id} id={id} notice={notice?.id === id ? notice.text : null} onListChanged={refresh} />
      ) : (
        <>
          <ErrorNote message={error} onRetry={reload} />
          {data ? <Inbox messages={data} onLog={() => setLogging(true)} /> : loading && <p role="status" className="text-sm text-[var(--muted)]">Loading your messages...</p>}
        </>
      )}
      {(logging || params.get('log')) && (
        <LogMessage initial={forAward ? { award_id: forAward } : undefined} onClose={closeLog}
          onSaved={(message, text) => {
            setLogging(false);
            setNotice(text ? { id: message.id, text } : null);
            refresh();
            router.push(`/correspondence?id=${encodeURIComponent(message.id)}`);
          }} />
      )}
    </div>
  );
}

export default function CorrespondencePage() {
  const [logging, setLogging] = useState(false);
  return (
    <Shell title="Correspondence" intro="Every message with a funder, who owns the reply and when it is due."
      actions={<Button variant="primary" onClick={() => setLogging(true)}>Log a message</Button>}>
      <Suspense fallback={null}><Screen logging={logging} setLogging={setLogging} /></Suspense>
    </Shell>
  );
}
