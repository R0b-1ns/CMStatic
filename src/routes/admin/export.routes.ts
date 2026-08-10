// src/routes/admin/export.routes.ts
import { Router } from 'express';
import { asyncHandler, HttpError } from '../../middleware/errorHandler';
import { exportProject } from '../../services/adminProjectService';
import { projectExists } from '../../services/projectStore';

export interface ExportRouterDeps {
  projectsRoot: string;
}

export function createExportRouter(deps: ExportRouterDeps): Router {
  const router = Router();

  router.get(
    '/:slug/export',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      if (!(await projectExists(slug, deps.projectsRoot))) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', `Projet "${slug}" introuvable`);
      }
      const zipBuffer = await exportProject(slug, deps.projectsRoot);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${slug}.zip"`);
      res.send(zipBuffer);
    })
  );

  return router;
}
