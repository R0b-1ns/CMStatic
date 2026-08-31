// src/routes/admin/projects.routes.ts
import { Router } from 'express';
import multer from 'multer';
import path from 'node:path';
import { asyncHandler, HttpError } from '../../middleware/errorHandler';
import { readRegistry } from '../../services/projectRegistry';
import {
  scanUploadedZip,
  createProject,
  deleteProject,
  walkHtmlFiles,
  assertSafeStagingId,
  rescanStagingDir,
} from '../../services/adminProjectService';
import { extractTagsInStaging } from '../../services/aiTagService';
import { publishProject } from '../../services/publishService';
import { readConfig, readContent, writeConfig, projectExists } from '../../services/projectStore';
import type { ContentMap, ProjectConfig } from '../../types/project';
import { signSession } from '../../utils/jwt';
import { CLIENT_SESSION_COOKIE } from '../../middleware/clientAuth';
import { SESSION_TTL_SECONDS } from '../../config/constants';

export interface ProjectsRouterDeps {
  projectsRoot: string;
  registryPath: string;
  stagingRoot: string;
  netlifyApiToken: string;
  sessionSecret: string;
  secureCookies: boolean;
  anthropicApiKey: string;
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } });

export function createProjectsRouter(deps: ProjectsRouterDeps): Router {
  const router = Router();

  router.get(
    '/',
    asyncHandler(async (_req, res) => {
      const registry = await readRegistry(deps.registryPath);
      res.json(registry);
    })
  );

  router.post(
    '/scan',
    upload.single('site'),
    asyncHandler(async (req, res) => {
      if (!req.file) {
        throw new HttpError(400, 'MISSING_FILE', 'Fichier zip requis (champ "site")');
      }
      const defaultLanguage = (req.body.defaultLanguage as string) || 'fr';
      const result = await scanUploadedZip(req.file.buffer, defaultLanguage, deps.stagingRoot);
      res.json(result);
    })
  );

  router.post(
    '/:stagingId/extract',
    asyncHandler(async (req, res) => {
      const { stagingId } = req.params;
      assertSafeStagingId(stagingId);
      if (!deps.anthropicApiKey) {
        throw new HttpError(
          503,
          'AI_NOT_CONFIGURED',
          "Extraction IA non configurée (ANTHROPIC_API_KEY manquante)"
        );
      }
      const defaultLanguage = (req.body.defaultLanguage as string) || 'fr';
      const stagingDir = path.join(deps.stagingRoot, stagingId);

      const htmlFiles = await walkHtmlFiles(stagingDir);
      const extraction = await extractTagsInStaging(stagingDir, htmlFiles, deps.anthropicApiKey);
      const scanResult = await rescanStagingDir(stagingDir, defaultLanguage);

      res.json({ ...scanResult, files: extraction.files });
    })
  );

  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const { stagingId, name, languages, defaultLanguage, authorizedEmails, content } = req.body as {
        stagingId?: string;
        name?: string;
        languages?: string[];
        defaultLanguage?: string;
        authorizedEmails?: string[];
        content?: ContentMap;
      };
      if (!stagingId || !name || !languages?.length || !defaultLanguage || !content) {
        throw new HttpError(400, 'MISSING_FIELDS', 'Champs requis manquants pour créer le projet');
      }
      const config = await createProject({
        stagingId,
        stagingRoot: deps.stagingRoot,
        projectsRoot: deps.projectsRoot,
        registryPath: deps.registryPath,
        name,
        languages,
        defaultLanguage,
        authorizedEmails: authorizedEmails ?? [],
        content,
        netlifyApiToken: deps.netlifyApiToken,
      });
      res.status(201).json(config);
    })
  );

  router.get(
    '/:slug',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      if (!(await projectExists(slug, deps.projectsRoot))) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', `Projet "${slug}" introuvable`);
      }
      const config = await readConfig(slug, deps.projectsRoot);
      const content = await readContent(slug, deps.projectsRoot);
      res.json({ config, content });
    })
  );

  router.patch(
    '/:slug',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      if (!(await projectExists(slug, deps.projectsRoot))) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', `Projet "${slug}" introuvable`);
      }
      const config = await readConfig(slug, deps.projectsRoot);
      const { languages, authorizedEmails } = req.body as { languages?: unknown; authorizedEmails?: unknown };

      if (languages !== undefined && (!Array.isArray(languages) || !languages.every((l) => typeof l === 'string'))) {
        throw new HttpError(400, 'INVALID_LANGUAGES', 'languages doit être un tableau de chaînes');
      }
      if (
        authorizedEmails !== undefined &&
        (!Array.isArray(authorizedEmails) || !authorizedEmails.every((e) => typeof e === 'string'))
      ) {
        throw new HttpError(400, 'INVALID_EMAILS', 'authorizedEmails doit être un tableau de chaînes');
      }

      const updated: ProjectConfig = {
        ...config,
        languages: (languages as string[] | undefined) ?? config.languages,
        authorizedEmails: (authorizedEmails as string[] | undefined) ?? config.authorizedEmails,
      };
      await writeConfig(slug, updated, deps.projectsRoot);
      res.json(updated);
    })
  );

  router.delete(
    '/:slug',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      if (!(await projectExists(slug, deps.projectsRoot))) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', `Projet "${slug}" introuvable`);
      }
      await deleteProject(slug, deps.projectsRoot, deps.registryPath);
      res.status(204).send();
    })
  );

  router.post(
    '/:slug/publish',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      if (!(await projectExists(slug, deps.projectsRoot))) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', `Projet "${slug}" introuvable`);
      }
      const config = await publishProject(slug, deps.projectsRoot, deps.netlifyApiToken);
      res.json(config);
    })
  );

  router.get(
    '/:slug/edit-session',
    asyncHandler(async (req, res) => {
      const { slug } = req.params;
      if (!(await projectExists(slug, deps.projectsRoot))) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', `Projet "${slug}" introuvable`);
      }
      const sessionToken = signSession({ slug, email: 'admin' }, deps.sessionSecret, SESSION_TTL_SECONDS, 'client');
      res.cookie(CLIENT_SESSION_COOKIE, sessionToken, {
        httpOnly: true,
        secure: deps.secureCookies,
        sameSite: 'lax',
        maxAge: SESSION_TTL_SECONDS * 1000,
      });
      res.redirect(`/edit/${encodeURIComponent(slug)}`);
    })
  );

  return router;
}
