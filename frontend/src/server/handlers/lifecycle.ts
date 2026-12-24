/** Background jobs for correspondence, awards and reports: every lifecycle Claude call runs here. */
import type { JobHandler } from '../jobs';
import { awardJobs } from './awards';
import { correspondenceJobs } from './correspondence';

export const lifecycleJobs: Record<string, JobHandler> = { ...awardJobs, ...correspondenceJobs };
