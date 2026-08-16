import path from 'node:path';
import { promises as fs } from 'node:fs';
import { generateSite } from './siteGenerator';
import { zipDirectory } from './zipService';
import { deploySite } from './netlifyClient';
import type { ContentMap, LangCode } from '../types/project';

export async function directoryExists(dir: string): Promise<boolean> {
  try {
    const stats = await fs.stat(dir);
    return stats.isDirectory();
  } catch {
    return false;
  }
}

export interface BuildAndDeploySiteParams {
  projectDir: string;
  sourceDir: string;
  distDir: string;
  content: ContentMap;
  languages: LangCode[];
  defaultLanguage: LangCode;
  siteId: string;
  netlifyApiToken: string;
}

/**
 * Client-uploaded images live in projectDir/assets/ and are referenced from
 * content.json as root-relative /assets/... URLs, so they must be copied
 * into distDir/assets/ or every deployed page 404s on every uploaded image.
 * The directory only exists once a first image has been uploaded. `fs.cp`
 * throws ENOENT if `assetsDir` is passed but doesn't exist on disk, so it's
 * only passed once `directoryExists()` confirms it's present.
 */
export async function buildAndDeploySite(params: BuildAndDeploySiteParams): Promise<void> {
  const { projectDir, sourceDir, distDir, content, languages, defaultLanguage, siteId, netlifyApiToken } = params;

  const projectAssetsDir = path.join(projectDir, 'assets');
  const hasAssets = await directoryExists(projectAssetsDir);
  await generateSite({
    sourceDir,
    outDir: distDir,
    content,
    languages,
    defaultLanguage,
    ...(hasAssets ? { assetsDir: projectAssetsDir } : {}),
  });

  const zipBuffer = await zipDirectory(distDir);
  await deploySite(siteId, zipBuffer, netlifyApiToken);
}
