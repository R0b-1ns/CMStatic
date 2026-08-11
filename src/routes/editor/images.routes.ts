import { Router } from 'express';
import multer from 'multer';
import type { Request, Response, NextFunction } from 'express';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { asyncHandler, HttpError } from '../../middleware/errorHandler';
import { readConfig, readContent, writeContent, getProjectDir } from '../../services/projectStore';
import { optimizeImage } from '../../services/imageService';
import { slugify } from '../../utils/slugify';
import { SHARED_IMAGE_KEY } from '../../config/constants';

export interface ImagesRouterDeps {
  projectsRoot: string;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) {
      cb(new Error('Le fichier doit être une image'));
      return;
    }
    cb(null, true);
  },
});

/**
 * Wraps multer's single-file upload middleware so that any error it produces
 * (oversized file, non-image mimetype rejected by fileFilter, etc.) becomes a
 * clean HttpError(400) instead of an uncaught MulterError/library error that
 * would otherwise fall through to errorHandler's generic 500 branch.
 */
function uploadSingleImage(req: Request, res: Response, next: NextFunction): void {
  upload.single('image')(req, res, (err: unknown) => {
    if (err) {
      const message = err instanceof Error ? err.message : 'Fichier invalide';
      next(new HttpError(400, 'INVALID_FILE', message));
      return;
    }
    next();
  });
}

export function createImagesRouter(deps: ImagesRouterDeps): Router {
  const router = Router();

  router.post(
    '/:slug/images',
    uploadSingleImage,
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      if (!req.file) {
        throw new HttpError(400, 'MISSING_FILE', 'Image requise (champ "image")');
      }
      const { key, lang } = req.body as { key?: string; lang?: string };
      if (!key) {
        throw new HttpError(400, 'MISSING_KEY', 'Clé requise');
      }
      if (['__proto__', 'constructor', 'prototype'].includes(key)) {
        throw new HttpError(400, 'INVALID_KEY', 'Clé invalide');
      }

      const config = await readConfig(slug, deps.projectsRoot);
      if (lang !== undefined && !config.languages.includes(lang)) {
        throw new HttpError(400, 'INVALID_LANG', 'Langue non autorisée');
      }

      const { buffer, format } = await optimizeImage(req.file.buffer);
      const langFolder = lang || SHARED_IMAGE_KEY;
      const projectDir = getProjectDir(slug, deps.projectsRoot);
      const assetsDir = path.resolve(projectDir, 'assets', langFolder);
      if (!assetsDir.startsWith(path.resolve(projectDir) + path.sep)) {
        throw new HttpError(400, 'INVALID_PATH', 'Chemin invalide');
      }
      await fs.mkdir(assetsDir, { recursive: true });
      const filename = `${slugify(key)}-${Date.now()}.${format}`;
      await fs.writeFile(path.join(assetsDir, filename), buffer);

      const relativePath = `assets/${langFolder}/${filename}`;
      const content = await readContent(slug, deps.projectsRoot);
      const entry = content[key] || {};
      entry[lang ? lang : SHARED_IMAGE_KEY] = relativePath;
      content[key] = entry;
      await writeContent(slug, content, deps.projectsRoot);

      res.json({ ok: true, path: relativePath });
    })
  );

  return router;
}
