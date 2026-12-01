import { cp, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

if (process.env.DESTINATION_DIR) {
  const destination = resolve(process.env.DESTINATION_DIR);
  if (destination === process.cwd()) throw new Error('Build destination must differ from the source root');
  await mkdir(destination, { recursive: true });
  for (const file of ['index.js', 'intake.js', 'queue.js', 'package.json', 'node_modules']) {
    await cp(file, resolve(destination, file), { recursive: true, verbatimSymlinks: true });
  }
}
