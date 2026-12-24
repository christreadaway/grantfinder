/**
 * Starting points for a project (roadmap section 6). Everything is editable, there are no amounts,
 * and nothing here says the school or parish has the need: the prompts ask.
 */
import type { ProjectTemplate } from './views';

const COMMON = ['What would it cost in total, and what is that figure based on?', 'What money is already promised, and by whom?'];

const template = (id: string, name: string, tags: string[], description: string, prompts: string[], purpose: ProjectTemplate['purpose'] = 'unknown'): ProjectTemplate => ({
  id,
  name,
  description,
  tags,
  purpose,
  prompts: [...prompts, ...COMMON],
});

export const seedTemplates: ProjectTemplate[] = [
  template('facilities', 'Building repair or HVAC', ['facilities', 'capital'], 'Repair or replace part of a building or its systems.', [
    'Which building and system, and what condition is it in today?',
    'Who uses the space, and is it used for school, worship, or both?',
    'Has the work been approved, and do you have quotes?',
  ]),
  template('safety', 'Safety and security', ['security', 'facilities'], 'Make buildings safer for students, staff and visitors.', [
    'Has anyone assessed the site, and when? (Keep the details of any weakness out of GrantFinder.)',
    'Which kinds of improvements are you considering?',
    'Who needs to approve the work?',
  ]),
  template('stem', 'STEM, AI and digital learning', ['stem', 'technology', 'ai', 'innovation'], 'Equipment, software or programs for science, technology and digital learning.', [
    'Which grades and subjects would use it?',
    'What will teachers do differently, and what training do they need?',
    'How will you know students learned more?',
  ]),
  template('student-support', 'Student support and accessibility', ['special_education', 'mental_health', 'education'], 'Services, staff or changes that help students who need extra support.', [
    'Which kinds of support, for about how many students? (Totals only, no names.)',
    'Who provides the support now?',
    'What result would show it is working?',
  ]),
  template('teacher-development', 'Teacher professional development', ['teacher_development', 'education'], 'Training, coursework or coaching for teachers.', [
    'What training, and for how many teachers?',
    'Does the funder want the teacher or the school to apply?',
    'How will it show up in classrooms?',
  ]),
  template('tuition', 'Tuition assistance and access', ['tuition_assistance', 'scholarships', 'catholic_schools'], 'Help families afford the school.', [
    'How do families apply for help, and who decides?',
    'About how many families would it reach? (Totals only, no names.)',
    'How much assistance does the school give today?',
  ]),
  template('outreach', 'Outreach and food', ['community', 'human_services', 'hunger_relief', 'social_services'], 'Food, services or help for people in the community.', [
    'Who is served, where, and is it open to everyone?',
    'How is the need measured locally, and by whom?',
    'Which partners take part?',
  ]),
  template('faith-formation', 'Parish faith formation', ['faith_formation', 'catechesis', 'evangelization', 'ministry'], 'Religious education, sacramental preparation or ministry.', [
    'Who takes part, and how many people?',
    'What will be new or different?',
    'Is any part of it not religious? List that cost separately, since some funders can pay only for that part.',
  ], 'religious'),
  template('energy', 'Energy and sustainability', ['energy', 'environment', 'facilities'], 'Lower energy use, or care for grounds and gardens.', [
    'Which buildings or grounds?',
    'Do you have the last 12 months of utility bills or an energy audit?',
    'Is a rebate or a loan on offer as well as a grant? List each one separately.',
  ]),
];
