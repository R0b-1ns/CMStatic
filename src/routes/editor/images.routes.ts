import { Router } from 'express';
import multer from 'multer';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { asyncHandler, HttpError } from '../../middleware/errorHandler';
import { readContent, writeContent, getProjectDir } from '../../services/projectStore';
import { optimizeImage } from '../../services/imageService';
import { slugify } from '../../utils/slugify';
import { SHARED_IMAGE_KEY } from '../../config/constants';

export interface ImagesRouterDeps {
  projectsRoot: string;
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

export function createImagesRouter(deps: ImagesRouterDeps): Router {
  const router = Router();

  router.post(
    '/:slug/images',
    upload.single('image'),
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      if (!req.file) {
        throw new HttpError(400, 'MISSING_FILE', 'Image requise (champ "image")');
      }
      const { key, lang } = req.body as { key?: string; lang?: string };
      if (!key) {
        throw new HttpError(400, 'MISSING_KEY', 'Clé requise');
      }

      const { buffer, format } = await optimizeImage(req.file.buffer);
      const langFolder = lang || SHARED_IMAGE_KEY;
      const assetsDir = path.join(getProjectDir(slug, deps.projectsRoot), 'assets', langFolder);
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
