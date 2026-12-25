/**
 * St. Theresa Catholic Church and School, built in at the owner's request. Public facts only, read on
 * the pages in SOURCES on CHECKED. No people, phones, emails, finances or tax IDs belong in this file,
 * and nothing here says what St. Theresa needs: that comes from its own projects.
 *
 * st_theresa_grants.json holds one judgment per starter grant (see lifecycle/stTheresa.ts).
 */
import type { OrganizationProfile } from '../types';

export const CHECKED = '2026-12-24';
export const SOURCES = [
  'https://www.catholicconnect.io/parish/st-theresa-austin-tx',
  'https://www.privateschoolreview.com/st-theresas-catholic-school-profile',
  'https://ethics.nd.edu/news-and-events/news/institute-for-ethics-and-the-common-good-awards-faith-and-ai-rapid-response-grants-2/',
];

export const PROFILE: Partial<OrganizationProfile> = {
  organization_name: 'St. Theresa Catholic Church and School',
  organization_type: 'both',
  diocese: 'Diocese of Austin',
  city: 'Austin',
  state: 'TX',
  zip_code: '78731',
  website_url: 'https://st-theresa.org',
  student_count: 351,
  parish_size: 'About 1,600 families',
  has_school: true,
  has_outreach_programs: true,
  // The pantry the parish supports belongs to a partner parish.
  has_food_pantry: false,
  current_initiatives: [
    'Meals for people who are homeless (food trucks and weekly breakfast tacos to two shelters)',
    'St. Vincent de Paul home visits with help for food, rent and utilities',
    'Learning support, counseling and no-cut athletics at the school',
  ],
  // Notre Dame announced it on July 29, 2026; the owner confirmed it is this parish and school.
  previous_grants: [
    'Faith and AI Rapid Response Grant (DELTA Partner Program), University of Notre Dame Institute for Ethics and the Common Good, 2026: a Catholic student formation model for the AI age, with a research report, teacher playbook, parent guide and professional development framework',
  ],
};

export const PLACE = { city: 'Austin', state: 'TX', county: 'Travis', diocese: 'Diocese of Austin' };
export const APPLICANTS = [
  { kind: 'parish' as const, name: 'St. Theresa Catholic Church' },
  { kind: 'school' as const, name: 'St. Theresa Catholic School' },
];
