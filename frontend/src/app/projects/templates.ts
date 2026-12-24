/** Starting points for a project. They set a name, topics and questions to answer: never a need, a cost or a claim. */
import type { Project } from '@/lib/workspaceApi';

export interface Template {
  id: string;
  name: string;
  about: string;
  tags: string[];
  purpose: Project['purpose'];
  /** Questions a funder will ask, shown as hints beside the boxes. */
  description: string;
  need: string;
  outcomes: string;
}

export const TEMPLATES: Template[] = [
  {
    id: 'facilities', name: 'Building repair or HVAC', about: 'Roofs, heating and cooling, accessibility, renovation', tags: ['facilities', 'capital'], purpose: 'unknown',
    description: 'Which building and system? Do you have quotes?',
    need: 'What condition is it in today, and who uses the space?',
    outcomes: 'What will be different once it is done?',
  },
  {
    id: 'safety', name: 'Safety and security', about: 'Doors, cameras, training, emergency planning', tags: ['security', 'facilities'], purpose: 'unknown',
    description: 'Which improvements are you considering? Keep details of any weakness out of here.',
    need: 'Has anyone assessed the site, and when?',
    outcomes: 'How will you know people are safer?',
  },
  {
    id: 'stem', name: 'STEM, AI and digital learning', about: 'Labs, devices, robotics, coding, AI literacy', tags: ['stem', 'technology', 'ai', 'innovation'], purpose: 'secular',
    description: 'Which grades and subjects would use it?',
    need: 'What can students not do today that this would allow?',
    outcomes: 'How will you know students learned more?',
  },
  {
    id: 'support', name: 'Student support and accessibility', about: 'Learning support, counseling, special education', tags: ['special_education', 'mental_health', 'education'], purpose: 'secular',
    description: 'Which kinds of support, and who would provide them?',
    need: 'About how many students need it now? Totals only, no names.',
    outcomes: 'What result would show it is working?',
  },
  {
    id: 'teachers', name: 'Teacher professional development', about: 'Courses, coaching, certifications, conferences', tags: ['teacher_development', 'education'], purpose: 'secular',
    description: 'What training, and for how many teachers?',
    need: 'What do teachers say they need help with?',
    outcomes: 'How will it show up in classrooms?',
  },
  {
    id: 'tuition', name: 'Tuition assistance and access', about: 'Scholarships and need-based aid', tags: ['tuition_assistance', 'scholarships', 'catholic_schools'], purpose: 'unknown',
    description: 'How do families apply for help, and who decides?',
    need: 'How much help does the school give now, and how much more is asked for? Totals only.',
    outcomes: 'About how many families would it reach?',
  },
  {
    id: 'outreach', name: 'Outreach and food', about: 'Pantry, meals, services for neighbors in need', tags: ['community', 'human_services', 'hunger_relief', 'social_services'], purpose: 'secular',
    description: 'Who is served, where, and is it open to everyone?',
    need: 'How is the need measured locally, and by whom?',
    outcomes: 'What will you count: meals, visits, households?',
  },
  {
    id: 'formation', name: 'Parish faith formation', about: 'Religious education, youth and adult ministry', tags: ['faith_formation', 'catechesis', 'evangelization', 'ministry'], purpose: 'religious',
    description: 'Who takes part, and what will be new or different?',
    need: 'What is missing in formation today?',
    outcomes: 'How will you know people grew in faith and stayed involved?',
  },
  {
    id: 'energy', name: 'Energy and sustainability', about: 'Solar, lighting, insulation, gardens', tags: ['energy', 'environment', 'facilities'], purpose: 'secular',
    description: 'Which buildings or grounds? Is a rebate on offer too?',
    need: 'What do the last 12 months of utility bills show?',
    outcomes: 'How much energy or money should it save?',
  },
];
