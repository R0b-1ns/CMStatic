import AdmZip from 'adm-zip';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { scanHtml, type ScanResult } from './scanner';
import type { ContentMap } from '../types/project';

export interface ScanUploadResult {
  stagingId: string;
  content: ContentMap;
  textKeys: string[];
  imageKeys: string[];
}

async function walkHtmlFiles(dir: string, base = dir): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkHtmlFiles(full, base)));
    } else if (entry.isFile() && entry.name.endsWith('.html')) {
      files.push(path.relative(base, full));
    }
  }
  return files;
}

export async function scanUploadedZip(
  zipBuffer: Buffer,
  defaultLanguage: string,
  stagingRoot: string
): Promise<ScanUploadResult> {
  const stagingId = randomBytes(16).toString('hex');
  const stagingDir = path.join(stagingRoot, stagingId);
  await fs.mkdir(stagingDir, { recursive: true });

  const zip = new AdmZip(zipBuffer);
  zip.extractAllTo(stagingDir, true);

  const htmlFiles = await walkHtmlFiles(stagingDir);
  const content: ContentMap = {};
  const textKeys: string[] = [];
  const imageKeys: string[] = [];

  for (const relFile of htmlFiles) {
    const html = await fs.readFile(path.join(stagingDir, relFile), 'utf-8');
    const result: ScanResult = scanHtml(html, defaultLanguage);
    for (const key of result.textKeys) {
      if (!(key in content)) textKeys.push(key);
      content[key] = result.content[key];
    }
    for (const key of result.imageKeys) {
      if (!(key in content)) imageKeys.push(key);
      content[key] = result.content[key];
    }
  }

  return { stagingId, content, textKeys, imageKeys };
}
