'use client';

import { Plus } from 'lucide-react';
import { useState } from 'react';

import { DraftNotice } from '@/components/workspace/extras';
import { useDraft } from '@/components/workspace/hooks';
import { APPLICANT_KINDS, SAM_LABELS, TAX_LABELS } from '@/components/workspace/labels';
import { Button, Chip, Empty, ErrorNote, Modal, Select, TextArea, TextInput, useAction } from '@/components/workspace/ui';
import { workspace, type Applicant, type ApplicantKind, type TaxStatus } from '@/lib/workspaceApi';

const BLANK: Applicant = {
  id: '', schema: 1, version: 0, created_at: '', updated_at: '', history: [],
  name: '', kind: 'school', tax_status: 'unknown', tax_status_basis: null, fiscal_sponsor: null, city: null, state: null, county: null,
  service_counties: [], diocese: null, signer_role: null, sam_registered: 'unknown', notes: null,
};

export function Applicants({ applicants, openId, onSaved, onChanged, onCloseForm }: {
  applicants: Applicant[];
  openId: string;
  onSaved: (applicant: Applicant) => void;
  onChanged: () => Promise<void>;
  onCloseForm: () => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const wanted = picked ?? openId;
  const editing = wanted === 'new' ? BLANK : applicants.find((applicant) => applicant.id === wanted);
  const close = () => {
    setPicked(null);
    onCloseForm();
  };
  const add = <Button onClick={() => setPicked('new')}><Plus className="w-4 h-4" aria-hidden="true" /> Add an applicant</Button>;

  return (
    <section id="applicants" aria-labelledby="applicants-title" className="scroll-mt-4">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-3">
        <div>
          <h2 id="applicants-title" className="text-lg font-bold">Who can apply</h2>
          <p className="text-sm text-[var(--muted)] max-w-2xl">The legal organizations that sign and submit. The eligibility rules read these facts, so an unconfirmed one keeps grants under Verify first.</p>
        </div>
        {applicants.length > 0 && add}
      </div>
      {applicants.length === 0 ? (
        <Empty title="Nobody is set up to apply yet" action={add}>Add your school or parish. Grants can&apos;t be checked against the rules until you do.</Empty>
      ) : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {applicants.map((applicant) => <Card key={applicant.id} applicant={applicant} onEdit={() => setPicked(applicant.id)} />)}
        </ul>
      )}
      <Modal open={Boolean(editing)} onClose={close} title={editing?.id ? `Edit ${editing.name}` : 'Add an applicant'} wide>
        {editing && (
          <ApplicantForm
            key={editing.id}
            applicant={editing}
            onSaved={(saved) => {
              onSaved(saved);
              close();
              // The first save turns every stand-in into a real record, so read the list again.
              void onChanged();
            }}
            onDeleted={() => {
              close();
              void onChanged();
            }}
            onCancel={close}
          />
        )}
      </Modal>
    </section>
  );
}

const Unknown = ({ children = 'Not filled in yet' }: { children?: string }) => <span className="text-[var(--muted)]">{children}</span>;

function Card({ applicant, onEdit }: { applicant: Applicant; onEdit: () => void }) {
  const taxTone = applicant.tax_status === 'unknown' ? 'caution' : applicant.tax_status === 'not_exempt' ? 'bad' : 'good';
  const place = [applicant.city, applicant.state].filter(Boolean).join(', ');
  const facts: Array<[string, React.ReactNode]> = [
    ['Tax status', <Chip key="t" tone={taxTone}>{TAX_LABELS[applicant.tax_status]}</Chip>],
    ['County', applicant.county ? [`${applicant.county}${place ? ` (${place})` : ''}`, ...(applicant.service_counties.length ? [`also serves ${applicant.service_counties.join(', ')}`] : [])].join('; ') : <Unknown key="c">{place ? `Not filled in yet (${place})` : undefined}</Unknown>],
    ['Diocese', applicant.diocese || <Unknown key="d" />],
    ['Signs for it', applicant.signer_role || <Unknown key="s" />],
    ['SAM.gov', applicant.sam_registered === 'unknown' ? <Unknown key="g">{SAM_LABELS.unknown}</Unknown> : SAM_LABELS[applicant.sam_registered]],
  ];
  return (
    <li className="min-w-0 rounded-lg border border-[var(--card-border)] bg-[var(--card-bg)] p-4 text-sm">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="min-w-0">
          <h3 className="font-medium break-words">{applicant.name}</h3>
          <p className="text-[var(--muted)]">{APPLICANT_KINDS[applicant.kind]}{applicant.derived ? ', filled in from your profile. Check it and save.' : ''}</p>
        </div>
        <Button className="!px-3 !py-1.5 shrink-0" aria-label={`${applicant.derived ? 'Check and save' : 'Edit'} ${applicant.name}`} onClick={onEdit}>{applicant.derived ? 'Check' : 'Edit'}</Button>
      </div>
      <dl className="grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-1.5">
        {facts.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-[var(--muted)]">{label}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ))}
      </dl>
    </li>
  );
}

const LABELS: Record<string, string> = {
  name: 'Legal name', kind: 'Kind', tax_status: 'Tax status', tax_status_basis: 'How you know', fiscal_sponsor: 'Fiscal sponsor', city: 'City', state: 'State', county: 'County',
  service_counties: 'Other counties served', diocese: 'Diocese', signer_role: 'Who signs', sam_registered: 'SAM.gov registration', notes: 'Notes',
};
const options = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));
const splitList = (text: string) => [...new Set(text.split(/[,;\n]/).map((part) => part.trim()).filter(Boolean))];

function ApplicantForm({ applicant, onSaved, onDeleted, onCancel }: { applicant: Applicant; onSaved: (saved: Applicant) => void; onDeleted: () => void; onCancel: () => void }) {
  const [counties, setCounties] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const removal = useAction();
  const isNew = applicant.id === '';
  const form = useDraft<Applicant>(
    applicant,
    async (changes) => {
      if (!isNew) return onSaved(await workspace.applicants.update(applicant.id, changes));
      const body = { ...changes };
      delete body.version;
      onSaved(await workspace.applicants.create({ kind: BLANK.kind, ...body }));
    },
    async () => (await workspace.applicants.list()).find((entry) => entry.id === applicant.id) ?? null,
  );
  const { values, set } = form;
  const text = (key: 'tax_status_basis' | 'fiscal_sponsor' | 'city' | 'state' | 'county' | 'diocese' | 'signer_role' | 'notes') => ({
    label: LABELS[key],
    value: values[key] ?? '',
    onChange: (event: { target: { value: string } }) => set(key, event.target.value || null),
  });

  const remove = () => {
    if (!window.confirm(`Delete ${applicant.name}? This can't be undone.`)) return;
    void removal.run('delete', async () => {
      await workspace.applicants.remove(applicant.id);
      onDeleted();
    });
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const wrong = values.name.trim() ? null : 'Enter the legal name.';
        setProblem(wrong);
        if (!wrong) void form.submit();
      }}
    >
      <DraftNotice form={problem ? { ...form, error: problem, conflict: false } : form} labels={LABELS} />
      <ErrorNote message={removal.error} />
      <div className="grid sm:grid-cols-2 gap-4">
        <TextInput label="Legal name" hint="As it appears on the IRS or diocesan letter." required maxLength={200} value={values.name} onChange={(event) => set('name', event.target.value)} />
        <Select label="Kind" hint="Many grants accept schools or parishes, but not both." value={values.kind} onChange={(event) => set('kind', event.target.value as ApplicantKind)} options={options(APPLICANT_KINDS)} />
        <Select label="Tax status" hint="Most foundations pay only 501(c)(3) organizations. Leave it unconfirmed until someone has seen the letter." value={values.tax_status} onChange={(event) => set('tax_status', event.target.value as TaxStatus)} options={options(TAX_LABELS)} />
        {values.tax_status !== 'unknown' && <TextInput hint="Where the proof is kept. Leave out tax ID numbers." placeholder="Letter from the diocese, in the parish office" maxLength={500} {...text('tax_status_basis')} />}
        {values.tax_status === 'fiscal_sponsor' && <TextInput hint="The organization that receives the money for you." maxLength={200} {...text('fiscal_sponsor')} />}
        <TextInput hint="Local funders give only in certain counties." placeholder="Travis" maxLength={100} {...text('county')} />
        <TextInput label="Other counties served" hint="Separate them with commas. A funder may count where your families live." maxLength={1000} value={counties ?? values.service_counties.join(', ')}
          onChange={(event) => {
            setCounties(event.target.value);
            set('service_counties', splitList(event.target.value));
          }} />
        <TextInput maxLength={100} {...text('city')} />
        <TextInput hint="Two letters, like TX." maxLength={2} {...text('state')} onChange={(event) => set('state', event.target.value.toUpperCase() || null)} />
        <TextInput hint="Some grants are only for certain dioceses, or go through the diocese." maxLength={200} {...text('diocese')} />
        <TextInput hint="The role that can legally sign. Find out early, because the signature is often what makes an application late." placeholder="Pastor" maxLength={100} {...text('signer_role')} />
        <Select label="SAM.gov registration" hint="Required for federal grants, and it can take weeks." value={values.sam_registered} onChange={(event) => set('sam_registered', event.target.value as Applicant['sam_registered'])} options={options(SAM_LABELS)} />
      </div>
      <TextArea rows={2} maxLength={5000} {...text('notes')} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" busy={form.busy} disabled={form.conflict}>{isNew ? 'Add applicant' : 'Save'}</Button>
        <Button onClick={onCancel}>Cancel</Button>
        {!isNew && !applicant.derived && <Button variant="danger" className="ml-auto" busy={removal.busy !== null} onClick={remove}>Delete</Button>}
      </div>
    </form>
  );
}
