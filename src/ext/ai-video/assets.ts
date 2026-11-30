import { createHash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { assetPattern } from './model.js';
import { imageFiles } from './schema.js';

// The usual upgrade is one rename. A partially populated destination can be resumed
// without replacing different files that happen to have the same name.
function moveDirectory(from: string, to: string) {
  if (!lstatSync(to, { throwIfNoEntry: false })) {
    renameSync(from, to);
    return;
  }
  if (!lstatSync(to).isDirectory()) throw new Error(`素材目录迁移冲突：${to}`);
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const oldFile = join(from, entry.name), newFile = join(to, entry.name);
    if (entry.isDirectory()) moveDirectory(oldFile, newFile);
    else if (!lstatSync(newFile, { throwIfNoEntry: false })) renameSync(oldFile, newFile);
    else if (entry.isFile() && lstatSync(newFile).isFile() && readFileSync(oldFile).equals(readFileSync(newFile))) unlinkSync(oldFile);
    else throw new Error(`素材目录里有同名但不同的文件，请核对：${oldFile} 和 ${newFile}`);
  }
  rmdirSync(from);
}

export function canvasDirectory(dataDirectory: string) {
  const directory = resolve(dataDirectory, 'ai-canvas');
  const old = resolve(dataDirectory, 'ext/ai-video/assets');
  if (existsSync(old)) {
    mkdirSync(directory, { recursive: true });
    moveDirectory(old, join(directory, 'assets'));
    for (const parent of [dirname(old), dirname(dirname(old))]) {
      if (readdirSync(parent).length === 0) rmdirSync(parent);
    }
  }
  return directory;
}

const digestOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

// Import existing managed files under their original names. Later startups only
// hash new or modified files. Manually placed files still appear in the library.
export function indexImageFiles(directory: string, db: BetterSQLite3Database) {
  const folder = join(directory, 'assets');
  if (!existsSync(folder)) return;
  const indexed = new Map(db.select().from(imageFiles).all().map(file => [file.path, file.modifiedAt]));
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = 'assets/' + entry.name;
    if (!entry.isFile() || !assetPattern.test(path)) continue;
    const filename = join(directory, path);
    const modifiedAt = statSync(filename).mtimeMs;
    if (indexed.get(path) === modifiedAt) continue;
    const digest = digestOf(readFileSync(filename));
    db.insert(imageFiles).values({ path, digest, modifiedAt })
      .onConflictDoUpdate({ target: imageFiles.path, set: { digest, modifiedAt } }).run();
  }
}

export function storeImage(directory: string, db: BetterSQLite3Database, bytes: Buffer, extension: string) {
  const digest = digestOf(bytes);
  let createdFile: string | undefined;
  try {
    return db.transaction(tx => {
      const matches = tx.select().from(imageFiles).where(eq(imageFiles.digest, digest)).orderBy(imageFiles.path).all();
      for (const file of matches) {
        const filename = join(directory, file.path);
        const stat = lstatSync(filename, { throwIfNoEntry: false });
        if (!stat?.isFile()) {
          tx.delete(imageFiles).where(eq(imageFiles.path, file.path)).run();
          continue;
        }
        // Files may have been replaced by hand while the app was running.
        const existing = readFileSync(filename);
        if (existing.equals(bytes)) return file.path;
        tx.update(imageFiles).set({ digest: digestOf(existing), modifiedAt: stat.mtimeMs }).where(eq(imageFiles.path, file.path)).run();
      }
      const path = `assets/${nanoid(12)}.${extension}`;
      const filename = join(directory, path);
      mkdirSync(dirname(filename), { recursive: true });
      const fd = openSync(filename, 'wx');
      createdFile = filename;
      try { writeFileSync(fd, bytes); } finally { closeSync(fd); }
      tx.insert(imageFiles).values({ path, digest, modifiedAt: statSync(filename).mtimeMs }).run();
      return path;
    }, { behavior: 'immediate' });
  } catch (error) {
    if (createdFile) unlinkSync(createdFile);
    throw error;
  }
}
