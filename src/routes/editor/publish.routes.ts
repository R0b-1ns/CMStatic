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
      // Deliberately narrowed, never `res.json(config)`: the full ProjectConfig
      // carries authorizedEmails (every OTHER client authorized on the project)
      // and the Netlify site id, neither of which a client needs or should see.
      res.json({ ok: true, lastPublishedAt: config.lastPublishedAt, url: config.netlify?.url ?? null });
    })
  );

  return router;
}
