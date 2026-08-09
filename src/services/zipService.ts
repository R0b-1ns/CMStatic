import AdmZip from 'adm-zip';
import { promises as fs } from 'node:fs';
import path from 'node:path';

async function walkFiles(dir: string, base = dir): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(full, base)));
    } else if (entry.isFile()) {
      files.push(path.relative(base, full));
    }
  }
  return files;
}

export async function zipDirectory(dirPath: string): Promise<Buffer> {
  const zip = new AdmZip();
  const files = await walkFiles(dirPath);
  for (const relFile of files) {
    const contents = await fs.readFile(path.join(dirPath, relFile));
    zip.addFile(relFile.split(path.sep).join('/'), contents);
  }
  return zip.toBuffer();
}
