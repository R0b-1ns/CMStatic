import { Router } from 'express';
import { asyncHandler } from '../../middleware/errorHandler';
import { publishProject } from '../../services/publishService';

export interface PublishRouterDeps {
  projectsRoot: string;
  netlifyApiToken: string;
}

export function createPublishRouter(deps: PublishRouterDeps): Router {
  const router = Router();

  router.post(
    '/:slug/publish',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      const config = await publishProject(slug, deps.projectsRoot, deps.netlifyApiToken);
      res.json(config);
    })
  );

  return router;
}
