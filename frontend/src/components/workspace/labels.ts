/** The words the workspace screens use for stored values, in one place so every screen says the same thing. */
import type { Applicant, ApplicantKind, OpportunityRow, Project, ProjectReadiness, PursuitStage, TaxStatus } from '@/lib/workspaceApi';
import type { Tone } from './ui';

export const STAGE_LABELS: Record<PursuitStage, string> = {
  lead: 'Lead',
  qualifying: 'Checking eligibility',
  selected: 'Decided to apply',
  preparing: 'Preparing',
  internal_review: 'Internal review',
  ready: 'Ready to submit',
  submitted: 'Submitted',
  awarded: 'Awarded',
  declined: 'Declined by funder',
  withdrawn: 'Withdrawn',
  lapsed: 'Deadline missed',
  passed: 'Decided not to apply',
};
export const stageLabel = (stage: string): string => STAGE_LABELS[stage as PursuitStage] ?? stage.replace(/_/g, ' ');
export const stageTone = (stage: PursuitStage): Tone =>
  stage === 'awarded' ? 'good' : stage === 'declined' ? 'bad' : ['withdrawn', 'lapsed', 'passed'].includes(stage) ? 'muted' : stage === 'submitted' || stage === 'ready' ? 'caution' : 'muted';
export const isClosedStage = (stage: PursuitStage): boolean => ['awarded', 'declined', 'withdrawn', 'lapsed', 'passed'].includes(stage);

/** Where each stage can go next. The engine has the last word (lifecycle/pursuits.ts); this only keeps impossible choices off the menu. */
export const NEXT_STAGES: Record<PursuitStage, PursuitStage[]> = {
  lead: ['qualifying', 'selected', 'preparing', 'passed', 'lapsed'],
  qualifying: ['lead', 'selected', 'preparing', 'passed', 'lapsed'],
  selected: ['qualifying', 'preparing', 'internal_review', 'ready', 'submitted', 'passed', 'lapsed'],
  preparing: ['selected', 'internal_review', 'ready', 'submitted', 'passed', 'lapsed'],
  internal_review: ['preparing', 'ready', 'submitted', 'passed', 'lapsed'],
  ready: ['preparing', 'internal_review', 'submitted', 'passed', 'lapsed'],
  submitted: ['ready', 'awarded', 'declined', 'withdrawn'],
  awarded: ['submitted', 'withdrawn'],
  declined: ['submitted'],
  withdrawn: ['submitted'],
  lapsed: ['lead', 'qualifying', 'selected', 'preparing', 'submitted', 'passed'],
  passed: ['lead', 'qualifying', 'selected', 'preparing'],
};

export const APPLICANT_KINDS: Record<ApplicantKind, string> = { parish: 'Parish', school: 'School', diocese: 'Diocese', nonprofit: 'Separate nonprofit' };
export const TAX_LABELS: Record<TaxStatus, string> = {
  unknown: 'Not confirmed yet',
  '501c3_own': '501(c)(3) with its own IRS letter',
  '501c3_group_exemption': "501(c)(3) under the diocese's group ruling",
  fiscal_sponsor: 'Applies through a fiscal sponsor',
  not_exempt: 'Not tax-exempt',
};
export const SAM_LABELS: Record<Applicant['sam_registered'], string> = { unknown: 'Not confirmed yet', yes: 'Registered', no: 'Not registered' };

export const READINESS: Record<ProjectReadiness, string> = {
  idea: 'Idea',
  defined: 'Defined: scope and cost written down',
  approved: 'Approved by leadership',
  ready: 'Ready to start when funded',
};
export const READINESS_SHORT: Record<ProjectReadiness, string> = { idea: 'Idea', defined: 'Defined', approved: 'Approved', ready: 'Ready to start' };
export const PURPOSES: Record<Project['purpose'], string> = {
  unknown: 'Not decided yet',
  secular: 'Education or community service, open to everyone',
  religious: 'Worship or religious instruction',
  mixed: 'Some of each',
};
export const PROJECT_STATUS: Record<Project['status'], string> = { active: 'Active', funded: 'Fully funded', on_hold: 'On hold', archived: 'Archived' };

/** Every tag a starter grant can carry, in words. Tags not listed show with their underscores removed. */
export const TAGS = [
  'academics', 'ai', 'arts', 'capital', 'catechesis', 'catholic_schools', 'classroom', 'community', 'education', 'emergency_relief', 'energy',
  'environment', 'evangelization', 'facilities', 'faith_formation', 'gardens', 'health', 'human_services', 'hunger_relief', 'innovation', 'internet',
  'library', 'literacy', 'mental_health', 'ministry', 'nutrition', 'operations', 'playground', 'programs', 'scholarships', 'security',
  'social_justice', 'social_services', 'special_education', 'stem', 'teacher_development', 'technology', 'tuition_assistance', 'youth',
];
export const tagLabel = (tag: string): string => (tag === 'ai' ? 'AI' : tag === 'stem' ? 'STEM' : (tag.charAt(0).toUpperCase() + tag.slice(1)).replace(/_/g, ' '));

export const AWARD_TYPES: Record<OpportunityRow['award_type'], { label: string; short: string; note: string }> = {
  institution: { label: 'Cash to the school or parish', short: 'Cash to you', note: 'The money is paid to the school or parish.' },
  individual: { label: 'Paid to individuals', short: 'To individuals', note: 'Teachers or families apply for themselves and are paid directly. This is not income for the school or parish.' },
  in_kind: { label: 'Goods or services, not cash', short: 'Not cash', note: 'The award is equipment, goods or services. It does not put cash in your budget.' },
  service: { label: 'Service program', short: 'Service program', note: 'Your district or diocese runs this. Contact it to take part instead of applying for cash.' },
};
