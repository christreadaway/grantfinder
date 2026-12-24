'use client';

/**
 * Who the grants are checked for. St. Theresa is built in; anyone else answers a few questions first.
 * It has its own page and also stands in for the Opportunities list until there is something to check.
 */
import Link from 'next/link';
import { useState } from 'react';

import { useUnsaved } from '@/components/workspace/hooks';
import { workspace, type OrganizationView, type TaxStatus } from '@/lib/workspaceApi';
import { linkClass } from './extras';
import { Button, ErrorNote, Select, TextInput, useAction, useLoad } from './ui';

const LABELS: Record<OrganizationView['missing'][number], string> = { name: 'name', city: 'city', state: 'state', county: 'county', diocese: 'diocese' };
export const missingWords = (missing: OrganizationView['missing']) => {
  const words = missing.map((fact) => LABELS[fact]);
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}` : words.join('');
};

type Onward = { onDone: () => void | Promise<void> };

export function OrganizationSetup({ onDone }: Onward) {
  const { data, error, reload } = useLoad(workspace.organization.get);
  const [other, setOther] = useState(false);
  if (!data) return error ? <ErrorNote message={error} onRetry={reload} /> : <p role="status" className="text-sm text-[var(--muted)]">Loading...</p>;

  if (data.st_theresa && other) {
    // Chosen by mistake: ask from the start, with nothing of St. Theresa's filled in.
    return <Questions known={{ ...data, name: '', kind: null, city: '', state: '', county: '', diocese: '', student_count: null, tax_known: false }} onDone={onDone} onBack={() => setOther(false)} />;
  }
  if (data.st_theresa) {
    return (
      <>
        <StTheresa known={data} onDone={onDone} />
        <Button className="mt-4" onClick={() => setOther(true)}>This isn&apos;t us: set up a different parish or school</Button>
      </>
    );
  }
  if (data.name || other) return <Questions known={data} onDone={onDone} onBack={data.name ? undefined : () => setOther(false)} />;
  return (
    <div className="max-w-4xl">
      <h2 className="text-lg font-bold mb-4">Which organization are you working for?</h2>
      <div className="grid md:grid-cols-2 gap-4 items-start">
        <StTheresa known={data} onDone={onDone} />
        <section aria-labelledby="another-org" className="card">
          <h3 id="another-org" className="font-semibold">A different parish or school</h3>
          <p className="mt-2 text-sm text-[var(--muted)]">Answer a few questions about where you are, what you are and how you are tax-exempt. Grants are checked once those are known.</p>
          <Button className="mt-4 w-full" onClick={() => setOther(true)}>Tell us about yours</Button>
        </section>
      </div>
      <p className="mt-6 text-sm text-[var(--muted)]">
        Have a Claude key? <Link href="/dashboard" className={linkClass}>Set up step by step</Link> and GrantFinder can read your website for you.
      </p>
    </div>
  );
}

function StTheresa({ known, onDone }: Onward & { known: OrganizationView }) {
  const [confirmed, setConfirmed] = useState(false);
  const { busy, error, run } = useAction();
  const loaded = known.st_theresa && known.missing.length === 0;
  const askTax = !known.st_theresa || !known.tax_known;
  return (
    <section aria-labelledby="st-theresa" className="card max-w-2xl">
      <h3 id="st-theresa" className="font-semibold">St. Theresa Catholic Church and School</h3>
      <p className="mt-2 text-sm text-[var(--muted)]">
        Austin, Travis County, Diocese of Austin. The parish and the school are both built in, and every grant in the starter list has been read with St. Theresa in mind.
      </p>
      {askTax && (
        <label className="mt-4 flex items-start gap-3 text-sm cursor-pointer">
          <input type="checkbox" className="mt-1 w-4 h-4 shrink-0" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
          <span>
            The parish and school are both 501(c)(3) under the U.S. bishops&apos; group ruling.
            <span className="block text-[var(--muted)]">Leave this off if you haven&apos;t seen the paperwork. Grants that depend on it will wait under Verify first.</span>
          </span>
        </label>
      )}
      <div className="mt-3"><ErrorNote message={error} /></div>
      {loaded && !askTax ? (
        <p className="mt-2 text-sm">Everything is filled in. <Link href="/projects#applicants" className={linkClass}>Change who can apply</Link> or <Link href="/opportunities" className={linkClass}>see the grants</Link>.</p>
      ) : (
        <Button variant="primary" className="mt-1 w-full" busy={busy !== null} disabled={loaded && !confirmed}
          onClick={() => run('setup', async () => { await workspace.organization.stTheresa(confirmed); await onDone(); })}>
          {loaded ? 'Save the tax status' : 'Use St. Theresa'}
        </Button>
      )}
    </section>
  );
}

const NEEDS = [
  'Classroom and teaching materials', 'Teacher training', 'STEM and technology', 'Arts and music', 'Tuition assistance',
  'Building repairs or construction', 'Learning support and counseling', 'Faith formation and worship', 'Food and help for neighbors in need', 'Gardens and outdoor space',
];

const TAX: Array<{ value: TaxStatus; label: string }> = [
  { value: 'unknown', label: 'Not sure yet' },
  { value: '501c3_group_exemption', label: "501(c)(3) under the U.S. bishops' group ruling" },
  { value: '501c3_own', label: '501(c)(3) with its own IRS letter' },
  { value: 'not_exempt', label: 'Not tax-exempt' },
];

function Questions({ known, onDone, onBack }: Onward & { known: OrganizationView; onBack?: () => void }) {
  const start = {
    name: known.name, kind: known.kind ?? '', city: known.city, state: known.state, county: known.county, diocese: known.diocese,
    student_count: known.student_count?.toString() ?? '', tax_status: 'unknown', needs: [] as string[],
  };
  const [form, setForm] = useState(start);
  const { busy, error, setError, run } = useAction();
  useUnsaved(JSON.stringify(form) !== JSON.stringify(start) && busy === null);
  const set = (key: keyof typeof start) => (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value });
  const field = (key: 'name' | 'city' | 'state' | 'county' | 'diocese' | 'student_count') => ({ value: form[key], onChange: set(key) });

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    const students = form.student_count.replace(/[,\s]/g, '');
    if (students && !/^\d+$/.test(students)) {
      setError('Enter the number of students as a whole number, like 220.');
      return;
    }
    const { student_count: _count, tax_status, ...answers } = form;
    void _count;
    void run('save', async () => {
      await workspace.organization.save({
        ...answers,
        student_count: students && form.kind !== 'parish' ? Number(students) : null,
        // Not sure keeps whatever was confirmed before.
        ...(!known.tax_known || tax_status !== 'unknown' ? { tax_status } : {}),
      });
      await onDone();
    });
  };

  return (
    <form onSubmit={save} className="card max-w-2xl space-y-4" aria-label="About your organization">
      <div>
        <h2 className="text-lg font-bold">{known.missing.length && known.name ? `Still needed: ${missingWords(known.missing)}` : 'About your organization'}</h2>
        <p className="mt-1 text-sm text-[var(--muted)]">Many grants are open only to certain counties, dioceses or kinds of organization. These answers decide which ones you see.</p>
      </div>
      <TextInput label="Name of your parish or school" required maxLength={200} {...field('name')} />
      <Select label="What are you looking for grants for?" required value={form.kind} onChange={set('kind')}
        options={[{ value: '', label: 'Choose one' }, { value: 'both', label: 'A parish and its school' }, { value: 'parish', label: 'A parish' }, { value: 'school', label: 'A school' }]} />
      <div className="grid sm:grid-cols-2 gap-4">
        <TextInput label="City" required maxLength={100} {...field('city')} />
        <TextInput label="State" required maxLength={60} placeholder="TX" {...field('state')} />
        <TextInput label="County" required maxLength={100} placeholder="Travis" {...field('county')} />
        <TextInput label="Diocese" required maxLength={200} placeholder="Diocese of Austin" {...field('diocese')} />
        {form.kind !== 'parish' && <TextInput label="Number of students (optional)" inputMode="numeric" {...field('student_count')} />}
      </div>
      <Select label="Tax status" value={form.tax_status} onChange={set('tax_status')} options={known.tax_known ? [{ value: 'unknown', label: 'Keep what is saved' }, ...TAX.slice(1)] : TAX}
        hint="Most Catholic parishes and schools are covered by the bishops' group ruling. Your diocese can confirm it. If you're not sure, grants that depend on it wait under Verify first." />
      <fieldset>
        <legend className="text-sm font-medium mb-2">What do you need money for? (optional)</legend>
        <div className="grid sm:grid-cols-2 gap-x-4 gap-y-2">
          {NEEDS.map((need) => (
            <label key={need} className="flex items-start gap-2 text-sm cursor-pointer">
              <input type="checkbox" className="mt-0.5 w-4 h-4 shrink-0" checked={form.needs.includes(need)}
                onChange={(event) => setForm({ ...form, needs: event.target.checked ? [...form.needs, need] : form.needs.filter((item) => item !== need) })} />
              {need}
            </label>
          ))}
        </div>
      </fieldset>
      <ErrorNote message={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" busy={busy !== null}>Check grants for us</Button>
        {onBack && <Button onClick={onBack}>Back</Button>}
      </div>
    </form>
  );
}
