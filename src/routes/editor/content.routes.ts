import { Router } from 'express';
import { asyncHandler, HttpError } from '../../middleware/errorHandler';
import { readConfig, readContent, writeContent } from '../../services/projectStore';

export interface ContentRouterDeps {
  projectsRoot: string;
}

export function createContentRouter(deps: ContentRouterDeps): Router {
  const router = Router();

  router.get(
    '/:slug/content',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      const config = await readConfig(slug, deps.projectsRoot);
      const content = await readContent(slug, deps.projectsRoot);
      res.json({ languages: config.languages, defaultLanguage: config.defaultLanguage, content });
    })
  );

  router.patch(
    '/:slug/content',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      const { key, lang, value } = req.body as { key?: string; lang?: string; value?: string };
      if (!key || !lang || typeof value !== 'string') {
        throw new HttpError(400, 'INVALID_UPDATE', 'Clé, langue et valeur requises');
      }
      const content = await readContent(slug, deps.projectsRoot);
      content[key] = { ...(content[key] || {}), [lang]: value };
      await writeContent(slug, content, deps.projectsRoot);
      res.json({ ok: true });
    })
  );

  return router;
}
