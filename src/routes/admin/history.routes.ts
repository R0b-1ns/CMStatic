// src/routes/admin/history.routes.ts
import { Router } from 'express';
import { asyncHandler, HttpError } from '../../middleware/errorHandler';
import { listHistory, parseSnapshotTimestamp } from '../../services/historyService';
import { rollbackProject } from '../../services/adminProjectService';
import { getProjectDir, projectExists } from '../../services/projectStore';

export interface HistoryRouterDeps {
  projectsRoot: string;
  netlifyApiToken: string;
}

export function createHistoryRouter(deps: HistoryRouterDeps): Router {
  const router = Router();

  router.get(
    '/:slug/history',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      if (!(await projectExists(slug, deps.projectsRoot))) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', `Projet "${slug}" introuvable`);
      }
      const files = await listHistory(getProjectDir(slug, deps.projectsRoot));
      const history = files.map((filename, index) => ({
        filename,
        timestamp: parseSnapshotTimestamp(filename),
        position: index + 1,
      }));
      res.json({ history });
    })
  );

  router.post(
    '/:slug/history/:filename/rollback',
    asyncHandler(async (req, res) => {
      const { slug, filename } = req.params;
      if (!(await projectExists(slug, deps.projectsRoot))) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', `Projet "${slug}" introuvable`);
      }
      const config = await rollbackProject(slug, filename, deps.projectsRoot, deps.netlifyApiToken);
      res.json(config);
    })
  );

  return router;
}
