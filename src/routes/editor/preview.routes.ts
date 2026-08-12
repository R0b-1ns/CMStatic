// src/routes/editor/preview.routes.ts
import { Router } from 'express';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { asyncHandler, HttpError } from '../../middleware/errorHandler';
import { readConfig, readContent, getProjectDir } from '../../services/projectStore';
import { renderPreviewHtml } from '../../services/siteGenerator';

export interface PreviewRouterDeps {
  projectsRoot: string;
}

/** Resolves `requested` under `baseDir`, rejecting anything that escapes it. */
function resolveSafePreviewPath(baseDir: string, requested: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolved = path.resolve(baseDir, requested);
  if (resolved !== resolvedBase && !resolved.startsWith(resolvedBase + path.sep)) {
    throw new HttpError(400, 'INVALID_PATH', 'Chemin invalide');
  }
  return resolved;
}

export function createPreviewRouter(deps: PreviewRouterDeps): Router {
  const router = Router();

  const handler = asyncHandler(async (req, res) => {
    const { slug, lang } = req.params as { slug: string; lang: string };
    const requestedRaw = (req.params[0] as string | undefined) || '';
    const requested = requestedRaw || 'index.html';
    const projectDir = getProjectDir(slug, deps.projectsRoot);

    if (requested.startsWith('assets/')) {
      const assetsDir = path.join(projectDir, 'assets');
      const filePath = resolveSafePreviewPath(assetsDir, requested.slice('assets/'.length));
      res.sendFile(filePath);
      return;
    }

    const sourceDir = path.join(projectDir, 'source');
    const filePath = resolveSafePreviewPath(sourceDir, requested);

    if (!requested.endsWith('.html')) {
      res.sendFile(filePath);
      return;
    }

    const config = await readConfig(slug, deps.projectsRoot);
    const activeLang = config.languages.includes(lang) ? lang : config.defaultLanguage;
    const content = await readContent(slug, deps.projectsRoot);
    const rawHtml = await fs.readFile(filePath, 'utf-8');
    const previewBasePath = `/api/edit/${encodeURIComponent(slug)}/preview/${encodeURIComponent(activeLang)}`;
    const rendered = renderPreviewHtml(rawHtml, content, activeLang, config.defaultLanguage, previewBasePath);
    const injected = rendered.replace(
      '</body>',
      `<link rel="stylesheet" href="/editor/css/inject.css">` +
        `<script>window.__CMSTATIC_SLUG__=${JSON.stringify(slug)};window.__CMSTATIC_LANG__=${JSON.stringify(activeLang)};` +
        // Same base path renderPreviewHtml() uses to rewrite root-relative URLs in the
        // initial render, exposed so the injected script can apply the same rewrite to
        // root-relative paths it receives at runtime (e.g. an upload response's path).
        `window.__CMSTATIC_PREVIEW_BASE__=${JSON.stringify(previewBasePath)};</script>` +
        `<script src="/editor/js/editor-api.js"></script>` +
        `<script src="/editor/js/inject/editable.js"></script></body>`
    );
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.send(injected);
  });

  router.get('/:slug/preview/:lang', handler);
  router.get('/:slug/preview/:lang/*', handler);

  return router;
}
