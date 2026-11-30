import { execFile } from 'node:child_process';
import { dirname } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export async function revealImage(filename: string) {
  if (process.platform === 'darwin') {
    await run('open', ['-R', filename]);
  } else if (process.platform === 'win32') {
    try { await run('explorer.exe', ['/select,', filename]); }
    catch (error) {
      // Explorer can report exit code 1 after opening the selection.
      if ((error as { code?: unknown }).code !== 1) throw error;
    }
  } else {
    await run('xdg-open', [dirname(filename)]);
  }
}
