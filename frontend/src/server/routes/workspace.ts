/**
 * /api/workspace: who can apply, projects, pursuits, tasks, and the Today and Opportunities screens.
 * The rules live in lifecycle/ (one file per record kind); this file only reads the request.
 *
 *   GET    /api/workspace/today
 *   GET    /api/workspace/opportunities                      ?project_id= checks grants for that project
 *   POST   /api/workspace/opportunities                      add a grant by hand
 *   POST   /api/workspace/opportunities/:grantId/dismiss     DELETE undoes it
 *   GET    /api/workspace/organization                       who grants are checked for, and what is missing
 *   POST   /api/workspace/organization                       another parish or school; .../st-theresa loads the built-in one
 *   GET    /api/workspace/project-templates                  editable starting points
 *   CRUD   /api/workspace/{applicants,projects,pursuits,tasks}
 *   GET    /api/workspace/backup                             ?part=setup|workspace|correspondence|writer when it is too large
 *   POST   /api/workspace/restore                            { backup, dry_run } (a dry run unless dry_run is false)
 */
import type { RequestContext } from '../http';
import { makeBackup, MAX_RESTORE_BYTES } from '../lifecycle/backup';
import { textField, type Body } from '../lifecycle/fields';
import { addOpportunity, dismiss, opportunities, undismiss } from '../lifecycle/opportunities';
import { getOrganization, setUpOrganization, setUpStTheresa } from '../lifecycle/organization';
import { createProject, listProjects, projectTemplates, removeProject, updateProject } from '../lifecycle/projects';
import { createPursuit, listPursuits, removePursuit, updatePursuit } from '../lifecycle/pursuits';
import { listItems } from '../lifecycle/repo';
import { restore, tooLargeToRestore } from '../lifecycle/restore';
import { createTask, removeTask, updateTask } from '../lifecycle/tasks';
import { today } from '../lifecycle/today';
import { createApplicant, listApplicants, removeApplicant, updateApplicant } from '../lifecycle/workspaceApplicants';
import type { Router } from '../router';

interface Calls {
  list: (userId: string) => Promise<unknown[]>;
  create: (userId: string, body: Body) => Promise<unknown>;
  update: (userId: string, id: string, body: Body) => Promise<unknown>;
  remove: (userId: string, id: string) => Promise<void>;
}

const userId = async (ctx: RequestContext) => (await ctx.user()).id;

function crud(router: Router, path: string, calls: Calls): void {
  router.get(path, async (ctx) => ({ items: await calls.list(await userId(ctx)) }));
  router.post(path, async (ctx) => calls.create(await userId(ctx), await ctx.json()));
  router.put(`${path}/:id`, async (ctx) => calls.update(await userId(ctx), ctx.params.id, await ctx.json()));
  router.delete(`${path}/:id`, async (ctx) => {
    await calls.remove(await userId(ctx), ctx.params.id);
    return { deleted: true };
  });
}

export function registerWorkspaceRoutes(router: Router): void {
  router.get('/api/workspace/today', async (ctx) => today(await userId(ctx)));

  router.get('/api/workspace/opportunities', async (ctx) => opportunities(await userId(ctx), ctx.query.get('project_id') || null));
  router.post('/api/workspace/opportunities', async (ctx) => addOpportunity(await userId(ctx), await ctx.json()));
  router.post('/api/workspace/opportunities/:grantId/dismiss', async (ctx) => {
    const user = await userId(ctx);
    await dismiss(user, ctx.params.grantId, textField(await ctx.json(), 'reason', 1000) ?? null);
    return { ok: true };
  });
  router.delete('/api/workspace/opportunities/:grantId/dismiss', async (ctx) => {
    await undismiss(await userId(ctx), ctx.params.grantId);
    return { ok: true };
  });

  router.get('/api/workspace/organization', async (ctx) => getOrganization(await userId(ctx)));
  router.post('/api/workspace/organization', async (ctx) => setUpOrganization(await userId(ctx), await ctx.json()));
  router.post('/api/workspace/organization/st-theresa', async (ctx) => setUpStTheresa(await userId(ctx), await ctx.json()));

  router.get('/api/workspace/project-templates', async (ctx) => {
    await ctx.user();
    return { items: projectTemplates };
  });

  crud(router, '/api/workspace/applicants', { list: listApplicants, create: createApplicant, update: updateApplicant, remove: removeApplicant });
  crud(router, '/api/workspace/projects', { list: listProjects, create: createProject, update: updateProject, remove: removeProject });
  crud(router, '/api/workspace/pursuits', { list: listPursuits, create: createPursuit, update: updatePursuit, remove: removePursuit });
  crud(router, '/api/workspace/tasks', { list: (user) => listItems(user, 'tasks'), create: createTask, update: updateTask, remove: removeTask });

  router.get('/api/workspace/backup', async (ctx) => makeBackup(await userId(ctx), ctx.query.get('part') || null));
  router.post('/api/workspace/restore', async (ctx) => {
    const user = await userId(ctx);
    const declared = Number(ctx.req.headers.get('content-length') || 0);
    if (declared > MAX_RESTORE_BYTES) throw tooLargeToRestore(declared);
    return restore(user, await ctx.json());
  });
}
