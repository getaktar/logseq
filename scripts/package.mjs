// The release zip Logseq's marketplace installs from: one folder, "aktar",
// with package.json, the built dist/, the icon, README and LICENSE. Run
// after `pnpm build`; writes aktar-logseq-<version>.zip.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
if (!existsSync(join(root, 'dist', 'main.js'))) throw new Error('Run pnpm build first.');

const staging = mkdtempSync(join(tmpdir(), 'aktar-logseq-'));
const folder = join(staging, 'aktar');
for (const file of ['package.json', 'dist', 'icon.png', 'README.md', 'LICENSE', 'CHANGELOG.md']) cpSync(join(root, file), join(folder, file), { recursive: true });
const zip = join(root, `aktar-logseq-${version}.zip`);
rmSync(zip, { force: true });
// -X: no extra file attributes (macOS metadata stays out of the archive).
execFileSync('zip', ['-qrX', zip, 'aktar'], { cwd: staging, env: { ...process.env, COPYFILE_DISABLE: '1' } });
rmSync(staging, { recursive: true, force: true });
console.log(`Wrote ${zip}`);
