import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('installs readable Codex skills across upgrades and language switches while preserving local edits', async () => {
  const home = await mkdtemp(join(tmpdir(), 'agc-install-'));
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const skills = join(home, '.agents', 'skills');
  const file = (name: string) => join(skills, name, 'SKILL.md');
  const run = (...args: string[]) => execFileSync(process.execPath, [join(root, 'install/install.mjs'), ...args], {
    env: { HOME: home, AGC_HOME: join(home, '.agents-control'), CODEX_HOME: join(home, '.codex'), PATH: process.env.PATH },
  });
  try {
    await mkdir(join(skills, 'release-note'), { recursive: true });
    await symlink(join(root, 'skills/release-note/SKILL.ru.md'), file('release-note'));
    await symlink(join(home, '.claude/skills/ag-review'), join(skills, 'ag-review'));
    for (const lang of ['ru', 'ru', 'en', 'ru']) {
      run('--links-only', '--lang', lang);
      for (const name of ['release-note', 'ag-review', 'ag-test']) {
        expect((await lstat(file(name))).isFile()).toBe(true);
        const source = join(root, 'skills', name, lang === 'ru' ? 'SKILL.ru.md' : 'SKILL.md');
        expect(await readFile(file(name), 'utf8')).toBe(await readFile(source, 'utf8'));
      }
    }
    await writeFile(file('ag-test'), 'local version');
    run('--links-only', '--lang', 'ru');
    run('--uninstall', '--no-launchd');
    expect(await readFile(file('ag-test'), 'utf8')).toBe('local version');
    expect((await lstat(join(skills, 'ag-review'))).isSymbolicLink()).toBe(true);
    await expect(lstat(join(skills, 'release-note'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
