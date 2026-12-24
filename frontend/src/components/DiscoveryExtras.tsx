'use client';

/** Small parts of the dashboard's grant step: how fresh the starter database is, adding a grant from a link, and re-checking urgent grants. */
import { useState, type FormEvent } from 'react';
import { AlertTriangle, Link2, Loader2, RefreshCw } from 'lucide-react';

import api, { errorDetail } from '@/lib/api';

export interface StarterFreshness {
  researched_on?: string | null;
  days_old?: number | null;
  stale?: boolean;
}

/** Notes as sentences, so several read well in a row. */
export function sentences(notes: unknown): string {
  return (Array.isArray(notes) ? notes : []).map((note) => (/[.!?]$/.test(String(note)) ? String(note) : `${note}.`)).join(' ');
}

const longDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

export function StarterFreshnessLine({ freshness }: { freshness: StarterFreshness | null }) {
  if (!freshness?.researched_on) return null;
  const days = freshness.days_old ?? 0;
  const ago = days === 0 ? 'today' : `${days} day${days === 1 ? '' : 's'} ago`;
  const line = `The starter database was last researched on ${longDate(freshness.researched_on)} (${ago}).`;
  if (!freshness.stale) return <p className="text-sm text-gray-400 mb-6" data-starter-freshness>{line}</p>;
  return (
    <div role="status" data-starter-freshness className="mb-6 p-3 rounded text-sm flex items-start gap-2 bg-amber-950/60 border border-amber-800 text-amber-200">
      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
      <p className="min-w-0 break-words">
        {line} Deadlines may have moved since, and a grant marked open may have closed. Check the funder&apos;s own page before you start an application.
      </p>
    </div>
  );
}

interface ImportResult {
  added: number;
  total_grants: number;
  notes?: string[];
  grant?: { grant_name: string; funder: string } | null;
}

interface CheckResults {
  results: Array<{ grant_id: string; grant_name: string; outcome: string; note: string }>;
  refreshed: number;
  unchanged: number;
  failed: number;
  no_source: number;
}

const OUTCOMES: Record<string, string> = { refreshed: 'Updated', unchanged: 'No change', failed: "Couldn't check", no_source: 'No link' };

export function GrantPageTools({ disabled, hasGrants, onTotal }: { disabled: boolean; hasGrants: boolean; onTotal: (total: number) => void }) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState<'link' | 'check' | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [checked, setChecked] = useState<CheckResults | null>(null);

  const run = async (what: 'link' | 'check', work: () => Promise<string>) => {
    setBusy(what);
    setMessage(null);
    if (what === 'check') setChecked(null);
    try {
      setMessage({ ok: true, text: await work() });
    } catch (error) {
      setMessage({ ok: false, text: errorDetail(error, 'That did not work. Try again in a moment.') });
    } finally {
      setBusy(null);
    }
  };

  const addLink = (event: FormEvent) => {
    event.preventDefault();
    void run('link', async () => {
      const result = await api.request<ImportResult>('POST', '/api/discovery/import-url', { url: url.trim() });
      onTotal(result.total_grants);
      if (result.grant) setUrl('');
      const name = result.grant ? `${result.grant.grant_name} (${result.grant.funder})` : '';
      return [result.added && name ? `Added ${name}.` : name ? `${name}.` : '', sentences(result.notes)].filter(Boolean).join(' ');
    });
  };

  const checkUrgent = () =>
    void run('check', async () => {
      const result = await api.request<CheckResults>('POST', '/api/grants/refresh-top');
      setChecked(result);
      if (!result.results.length) return 'There is nothing left to check right now: every open grant was checked today.';
      return `Checked ${result.results.length} of your most urgent grants: ${result.refreshed} updated, ${result.unchanged} with no change, ${result.failed + result.no_source} that couldn't be checked.`;
    });

  const off = disabled || busy !== null;
  return (
    <div className="mb-6 flex flex-col items-start gap-3 [&>*]:max-w-full">
      <form onSubmit={addLink} className="flex flex-wrap gap-2 w-full">
        <input
          type="text"
          inputMode="url"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="Paste a link to a funder's grant page"
          aria-label="Link to a funder's grant page"
          className="input text-sm flex-1 min-w-[14rem]"
        />
        <button type="submit" className="btn btn-secondary text-sm" disabled={off || !url.trim()}>
          {busy === 'link' ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Link2 className="w-4 h-4" aria-hidden="true" />}
          Add from link
        </button>
      </form>
      {hasGrants && (
        <button type="button" className="btn btn-secondary text-sm" onClick={checkUrgent} disabled={off}>
          {busy === 'check' ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="w-4 h-4" aria-hidden="true" />}
          Check my 10 most urgent grants on their funders&apos; pages
        </button>
      )}
      {message && (
        <div role="status" className={`w-full p-3 rounded text-sm break-words ${message.ok ? 'bg-green-900/30 text-green-300' : 'bg-red-900/30 text-red-300'}`}>
          <p>{message.text}</p>
          {checked && checked.results.length > 0 && (
            <ul className="mt-2 space-y-1">
              {checked.results.map((item) => (
                <li key={item.grant_id}>
                  <span className="font-semibold">{item.grant_name}:</span> {OUTCOMES[item.outcome] ?? item.outcome}. {item.note}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
