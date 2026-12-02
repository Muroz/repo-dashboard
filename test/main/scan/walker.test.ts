import type { BigIntStats } from 'node:fs';
import { mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_INODE_ZERO_DEPTH,
  walkRoots,
  type FoundRepo,
  type WalkError,
  type WalkOptions,
} from '../../../src/main/scan/walker.ts';
import { createFixture, type Fixture } from './fixtures.ts';

// Hooks into the walker's fs calls, so tests can fake a bind mount (which
// needs root to create) or change the tree between two reads.
const fsHooks = vi.hoisted(() => ({
  /** Maps a path to the folder that backs it, as a bind mount does. */
  backing: (p: string): string => p,
  beforeReaddir: async (_p: string): Promise<void> => {},
  /** Rewrites what a stat call reports, as some mounts do. */
  stats: (_p: string, _stats: BigIntStats): void => {},
  readdirCalls: 0,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  const readdir = (async (p: string, options: never) => {
    // Turns a walk that never ends into a failure.
    if (++fsHooks.readdirCalls > 500) throw new Error('readdir called too often');
    await fsHooks.beforeReaddir(p);
    return real.readdir(fsHooks.backing(p), options);
  }) as typeof real.readdir;
  const fakeStats = <S extends { ino: number | bigint }>(p: string, stats: S): S => {
    if (typeof stats.ino === 'bigint') fsHooks.stats(p, stats as unknown as BigIntStats);
    return stats;
  };
  const lstat = (async (p: string, options: never) =>
    fakeStats(p, await real.lstat(fsHooks.backing(p), options))) as typeof real.lstat;
  const stat = (async (p: string, options: never) =>
    fakeStats(p, await real.stat(fsHooks.backing(p), options))) as typeof real.stat;
  // A bind mount is not a symlink, so its path is already real.
  const realpath = (async (p: string) =>
    fsHooks.backing(p) === p ? real.realpath(p) : p) as typeof real.realpath;
  return { ...real, readdir, lstat, stat, realpath };
});

/** Makes `from` show the contents of `to`, the way `mount --bind to from` does. */
function bindMount(from: string, to: string): void {
  fsHooks.backing = (p) => {
    while (p === from || p.startsWith(`${from}/`)) p = to + p.slice(from.length);
    return p;
  };
}

const NO_FILTERS: WalkOptions = { skipList: [], ignorePatterns: [] };
const isRoot = process.getuid?.() === 0;

let fx: Fixture;

beforeEach(async () => {
  fx = await createFixture();
});

afterEach(async () => {
  fsHooks.backing = (p) => p;
  fsHooks.beforeReaddir = async () => {};
  fsHooks.stats = () => {};
  fsHooks.readdirCalls = 0;
  await fx.cleanup();
});

async function walk(
  roots: string[],
  options: WalkOptions = NO_FILTERS,
): Promise<{ repos: FoundRepo[]; errors: WalkError[] }> {
  const repos: FoundRepo[] = [];
  const errors: WalkError[] = [];
  await walkRoots(roots, options, (repo) => repos.push(repo), (error) => errors.push(error));
  return { repos, errors };
}

const paths = (repos: FoundRepo[]): string[] => repos.map((repo) => repo.path).sort();

describe('walkRoots', () => {
  it('reports a plain repo with its name, path, realpath and gitKind', async () => {
    const repo = await fx.repo('code/plain');
    const { repos, errors } = await walk([fx.abs('code')]);
    expect(repos).toEqual([{ name: 'plain', path: repo, realpath: repo, gitKind: 'dir', entryNames: ['.git'] }]);
    expect(errors).toEqual([]);
  });

  it("passes on the names its readdir found in the repo's top folder, and nothing below it", async () => {
    const repo = await fx.repo('code/app');
    await writeFile(path.join(repo, 'Gemfile'), '');
    await fx.dir('code/app/App.xcodeproj');
    await fx.dir('code/app/web');
    await writeFile(path.join(repo, 'web/package.json'), '');
    await symlink('/nonexistent', path.join(repo, 'mix.exs'));
    const { repos } = await walk([fx.abs('code')]);
    expect([...repos[0]!.entryNames].sort()).toEqual(['.git', 'App.xcodeproj', 'Gemfile', 'mix.exs', 'web']);
  });

  it('reports a root that is itself a repo', async () => {
    const repo = await fx.repo('code');
    expect(paths((await walk([repo])).repos)).toEqual([repo]);
  });

  it('finds a repo inside a non-repo folder', async () => {
    const foo = await fx.repo('code/projects/foo');
    await fx.dir('code/projects/notes');
    expect(paths((await walk([fx.abs('code')])).repos)).toEqual([foo]);
  });

  it("reports a submodule-style .git file as gitKind 'file'", async () => {
    await fx.repo('code/sub', 'file');
    const { repos } = await walk([fx.abs('code')]);
    expect(repos).toEqual([expect.objectContaining({ name: 'sub', gitKind: 'file' })]);
  });

  it("lists a repo inside another repo's working tree separately", async () => {
    const outer = await fx.repo('code/outer');
    const inner = await fx.repo('code/outer/vendor/inner');
    const { repos } = await walk([fx.abs('code')]);
    expect(paths(repos)).toEqual([outer, inner]);
  });

  it('reports a repo before it walks into the repo', async () => {
    await fx.repo('code/outer');
    await fx.repo('code/outer/inner');
    const { repos } = await walk([fx.abs('code')]);
    expect(repos.map((repo) => repo.name)).toEqual(['outer', 'inner']);
  });

  it('ignores a folder that has neither a .git folder nor a .git file', async () => {
    await fx.dir('code/plain-folder/src');
    expect((await walk([fx.abs('code')])).repos).toEqual([]);
  });

  it('never descends into .git', async () => {
    const repo = await fx.repo('code/app');
    await fx.repo('code/app/.git/modules/hidden');
    expect(paths((await walk([fx.abs('code')])).repos)).toEqual([repo]);
  });

  it('never descends into a skip-list folder, at any depth', async () => {
    const app = await fx.repo('code/app');
    await fx.repo('code/node_modules/dep');
    await fx.repo('code/app/node_modules/dep');
    const { repos } = await walk([fx.abs('code')], {
      skipList: ['node_modules'],
      ignorePatterns: [],
    });
    expect(paths(repos)).toEqual([app]);
  });

  it('never descends into a folder that matches an ignore glob relative to the root', async () => {
    const keep = await fx.repo('code/keep');
    await fx.repo('code/archive/old');
    await fx.repo('code/clients/archive/older');
    await fx.repo('code/.hidden/archive/oldest');
    const { repos } = await walk([fx.abs('code')], {
      skipList: [],
      ignorePatterns: ['**/archive/**'],
    });
    expect(paths(repos)).toEqual([keep]);
  });

  it('matches ignore globs against the path relative to the root, not the absolute path', async () => {
    const repo = await fx.repo('archive/code/app');
    const { repos } = await walk([fx.abs('archive/code')], {
      skipList: [],
      ignorePatterns: ['**/archive/**'],
    });
    expect(paths(repos)).toEqual([repo]);
  });

  it('finishes when a symlink makes a loop', async () => {
    const repo = await fx.repo('code/app');
    await fx.link('code/app/loop', fx.abs('code'));
    await fx.link('code/a', fx.abs('code/b'));
    await fx.link('code/b', fx.abs('code/a'));
    const { repos, errors } = await walk([fx.abs('code')]);
    expect(paths(repos)).toEqual([repo]);
    expect(errors).toEqual([]);
  });

  it('does not report a repo reached only through a symlink', async () => {
    await fx.repo('elsewhere/secret');
    await fx.link('code/linked-dir', fx.abs('elsewhere'));
    await fx.link('code/linked-repo', fx.abs('elsewhere/secret'));
    expect((await walk([fx.abs('code')])).repos).toEqual([]);
  });

  it.each([
    ['parent first', ['code', 'code/projects']],
    ['child first', ['code/projects', 'code']],
    ['same root twice', ['code', 'code']],
  ])('reports each repo once across overlapping roots (%s)', async (_label, roots) => {
    await fx.repo('code/top');
    await fx.repo('code/projects/foo');
    await fx.repo('code/projects/bar');
    const { repos } = await walk(roots.map(fx.abs));
    const realpaths = repos.map((repo) => repo.realpath);
    expect(realpaths.sort()).toEqual(
      [fx.abs('code/projects/bar'), fx.abs('code/projects/foo'), fx.abs('code/top')].sort(),
    );
  });

  it('dedupes a root reached through a symlink against the real root', async () => {
    await fx.repo('code/app');
    await fx.link('code-link', fx.abs('code'));
    const { repos } = await walk([fx.abs('code'), fx.abs('code-link')]);
    expect(repos).toHaveLength(1);
  });

  // ADR-0007 clause 1: the walker resolves symlinks in the configured root
  // path, wherever they sit in it, and none below it.
  it.each([
    ['the root itself is a symlink', 'code-link', 'code'],
    ['a folder above the root is a symlink', 'code-link/projects', 'code/projects'],
  ])('follows a root path where %s', async (_label, root, realRoot) => {
    await fx.repo(`${realRoot}/app`);
    await fx.repo('elsewhere/secret');
    await fx.link(`${realRoot}/app/out`, fx.abs('elsewhere'));
    await fx.link('code-link', fx.abs('code'));
    const { repos, errors } = await walk([fx.abs(root)]);
    expect(repos).toEqual([
      expect.objectContaining({ path: fx.abs(`${root}/app`), realpath: fx.abs(`${realRoot}/app`) }),
    ]);
    expect(errors).toEqual([]);
  });

  // The guard must hold while the looped folder changes between its two
  // views, as build output and editor temp files make it do.
  it.each([
    ['stays the same', async () => {}],
    ['gains an entry', () => writeFile(fx.abs('code/new-file'), '')],
    ['loses an entry', () => rm(fx.abs('code/temp-file'))],
  ])('stops a bind-mount loop whose folder %s during the scan', async (_label, change) => {
    const app = await fx.repo('code/app');
    await fx.dir('code/app/mnt');
    await writeFile(fx.abs('code/temp-file'), '');
    bindMount(fx.abs('code/app/mnt'), fx.abs('code'));
    fsHooks.beforeReaddir = async (p) => {
      if (p === fx.abs('code/app/mnt')) await change();
    };
    const { repos, errors } = await walk([fx.abs('code')]);
    expect(paths(repos)).toEqual([app]);
    const mnt = fx.abs('code/app/mnt');
    expect(errors).toEqual([
      { kind: 'dirError', path: mnt, code: 'ELOOP', message: expect.stringContaining(mnt) },
    ]);
  });

  it('stops a bind-mount loop at the depth cap on a mount that reports inode 0', async () => {
    await fx.repo('code/app');
    await fx.dir('code/app/mnt');
    bindMount(fx.abs('code/app/mnt'), fx.abs('code'));
    fsHooks.stats = (_p, stats) => {
      stats.ino = 0n;
    };
    const { repos, errors } = await walk([fx.abs('code')]);
    // Each lap of the loop is two folders: app, then mnt.
    expect(repos).toHaveLength(MAX_INODE_ZERO_DEPTH / 2);
    expect(repos.every((repo) => repo.name === 'app')).toBe(true);
    expect(errors).toEqual([
      {
        kind: 'dirError',
        path: expect.stringMatching(/\/app\/mnt$/),
        code: 'ELOOP',
        message: expect.any(String),
      },
    ]);
  });

  // Distinct folders that share an id must all be walked: only a match with
  // an ancestor on the current path counts as a loop.
  it.each<[string, (p: string, stats: BigIntStats) => void]>([
    ['reports inode 0 for every folder', (_p, stats) => void (stats.ino = 0n)],
    ['reports one inode number for every folder', (_p, stats) => void (stats.ino = 7n)],
    [
      'gives two sibling folders the same inode number',
      (p, stats) => {
        if (p.endsWith('/one') || p.endsWith('/two')) stats.ino = 7n;
      },
    ],
    [
      'gives identical copies the same inode, birth time and modify time',
      (p, stats) => {
        if (!/\/(one|two)(\/app)?$/.test(p)) return;
        Object.assign(stats, { ino: p.endsWith('/app') ? 8n : 7n, birthtimeNs: 1n, mtimeNs: 1n });
      },
    ],
    ...(
      [
        ['a folder and its parent', /\/code\/two(\/lib)?$/],
        ['a folder and its grandparent', /\/code\/two(\/lib\/nested)?$/],
        ['a folder and the root', /\/code(\/two\/lib)?$/],
      ] as const
    ).map(([who, pattern]): [string, (p: string, stats: BigIntStats) => void] => [
      `gives ${who} the same inode and birth time`,
      (p, stats) => {
        if (pattern.test(p)) Object.assign(stats, { ino: 7n, birthtimeNs: 1n });
      },
    ]),
  ])('walks every folder on a mount that %s', async (_label, fake) => {
    const expected = [
      await fx.repo('code/one/app'),
      await fx.repo('code/two/app'),
      await fx.repo('code/two/lib'),
      await fx.repo('code/two/lib/nested'),
    ];
    fsHooks.stats = fake;
    const { repos, errors } = await walk([fx.abs('code')]);
    expect(paths(repos)).toEqual(expected.sort());
    expect(errors).toEqual([]);
  });

  // A folder that shares an id with an ancestor counts as a loop only if
  // what lies below it repeats the path from that ancestor. A step on that
  // path that is not a folder, or that reports inode 0, takes its own branch
  // in `repeatsBelow`.
  it.each([
    ['a file', (at: string) => writeFile(fx.abs(at), '')],
    ['a symlink to a folder', (at: string) => fx.link(at, fx.abs('code/two'))],
  ])('walks a folder that shares an id with its parent when its repeat is %s', async (_label, make) => {
    const lib = await fx.repo('code/two/lib');
    await make('code/two/lib/lib');
    fsHooks.stats = (p, stats) => {
      if (/\/code\/two(\/lib(\/lib)?)?$/.test(p)) Object.assign(stats, { ino: 7n, birthtimeNs: 1n });
    };
    const { repos, errors } = await walk([fx.abs('code')]);
    expect(paths(repos)).toEqual([lib]);
    expect(errors).toEqual([]);
  });

  it.each([
    ['the first folder', /\/app$/],
    ['a middle folder', /\/sub$/],
    ['every folder between', /\/(app|sub)$/],
  ])('stops a bind-mount loop when %s on the loop reports inode 0', async (_label, inodeZero) => {
    const app = await fx.repo('code/app');
    await fx.dir('code/app/sub/mnt');
    bindMount(fx.abs('code/app/sub/mnt'), fx.abs('code'));
    fsHooks.stats = (p, stats) => {
      if (inodeZero.test(p)) stats.ino = 0n;
    };
    const { repos, errors } = await walk([fx.abs('code')]);
    expect(paths(repos)).toEqual([app]);
    const mnt = fx.abs('code/app/sub/mnt');
    expect(errors).toEqual([{ kind: 'dirError', path: mnt, code: 'ELOOP', message: expect.any(String) }]);
  });

  // The documented limit of `repeatsBelow` in walker.ts: distinct folders
  // whose names and ids repeat the path from a matching ancestor.
  it.each([
    ['a same-named chain', 'a/a/a', 'a/a'],
    ['a repeated two-name chain', 'a/b/a/b/a', 'a/b/a'],
    ['a repeated chain with an inode-0 step', 'a/z/a/z/a', 'a/z/a'],
  ])('skips %s that shares ids on an id-reusing mount', async (_label, tree, skipped) => {
    await fx.repo(`code/${tree}`);
    fsHooks.stats = (p, stats) => {
      if (p.endsWith('/a')) Object.assign(stats, { ino: 7n, birthtimeNs: 1n });
      if (p.endsWith('/b')) Object.assign(stats, { ino: 8n, birthtimeNs: 1n });
      if (p.endsWith('/z')) stats.ino = 0n;
    };
    const { repos, errors } = await walk([fx.abs('code')]);
    expect(repos).toEqual([]);
    expect(errors).toEqual([
      { kind: 'dirError', path: fx.abs(`code/${skipped}`), code: 'ELOOP', message: expect.any(String) },
    ]);
  });

  // Dedupe is by realpath only, and a bind mount gives a folder a second real
  // path. A bind mount that isn't a loop lists its repos once per view.
  it.each([
    ['a second root that bind-mounts the first', 'code/app', 'view', 'code', ['code', 'view']],
    ['a sibling folder bind-mounted elsewhere in the tree', 'code/a/app', 'code/b', 'code/a', ['code']],
  ])('lists repos once per view through %s', async (_label, repo, from, to, roots) => {
    await fx.repo(repo);
    await fx.dir(from);
    bindMount(fx.abs(from), fx.abs(to));
    const { repos, errors } = await walk(roots.map(fx.abs));
    const views = [fx.abs(repo), fx.abs(from) + fx.abs(repo).slice(fx.abs(to).length)];
    expect(repos.map((r) => [r.path, r.realpath]).sort()).toEqual(views.map((v) => [v, v]).sort());
    expect(errors).toEqual([]);
  });

  it.each([
    ['the folder itself', 'code/victim', 'code/victim', 'elsewhere/secret'],
    ['a folder above it', 'code/a/b', 'code/a', 'elsewhere'],
  ])(
    'skips a folder when %s becomes a symlink after the parent was read',
    async (_label, readDir, swapped, target) => {
      const keep = await fx.repo('code/keep');
      await fx.dir('code/victim');
      await fx.dir('code/a/b');
      await fx.repo('elsewhere/secret');
      await fx.repo('elsewhere/b');
      fsHooks.beforeReaddir = async (p) => {
        if (p !== fx.abs(readDir)) return;
        await mkdir(fx.abs('moved'), { recursive: true });
        await rename(fx.abs(swapped), fx.abs(`moved/${path.basename(swapped)}`));
        await symlink(fx.abs(target), fx.abs(swapped), 'dir');
      };
      const { repos, errors } = await walk([fx.abs('code')]);
      expect(paths(repos)).toEqual([keep]);
      expect(errors).toEqual([
        {
          kind: 'dirError',
          path: fx.abs(readDir),
          code: 'ECHANGED',
          message: expect.stringContaining(fx.abs(readDir)),
        },
      ]);
    },
  );

  it.skipIf(isRoot)('reports an unreadable folder and walks its siblings', async () => {
    await fx.repo('code/a-locked/hidden');
    const sibling = await fx.repo('code/b-sibling');
    const locked = await fx.lock('code/a-locked');
    const { repos, errors } = await walk([fx.abs('code')]);
    expect(paths(repos)).toEqual([sibling]);
    expect(errors).toEqual([
      { kind: 'dirError', path: locked, code: 'EACCES', message: expect.stringContaining('EACCES') },
    ]);
  });

  it('reports a missing root as a rootError with code ENOENT and walks the other roots', async () => {
    const repo = await fx.repo('code/app');
    const missing = fx.abs('missing');
    const { repos, errors } = await walk([missing, fx.abs('code')]);
    expect(paths(repos)).toEqual([repo]);
    expect(errors).toEqual([
      { kind: 'rootError', root: missing, code: 'ENOENT', message: expect.any(String) },
    ]);
  });

  it.skipIf(isRoot)('reports an unreadable root as a rootError with its own code', async () => {
    await fx.repo('code/app');
    const root = await fx.lock('code');
    const { repos, errors } = await walk([root]);
    expect(repos).toEqual([]);
    expect(errors).toEqual([
      { kind: 'rootError', root, code: 'EACCES', message: expect.any(String) },
    ]);
  });

  it('reports a root that is a file as a rootError', async () => {
    const file = fx.abs('not-a-folder');
    await writeFile(file, '');
    const { errors } = await walk([file]);
    expect(errors).toEqual([
      { kind: 'rootError', root: file, code: 'ENOTDIR', message: expect.any(String) },
    ]);
  });
});

describe('walker imports', () => {
  const repoRoot = path.resolve(__dirname, '../../..');
  const IMPORT = /\b(?:from|import)\s*\(?\s*['"`]([^'"`]+)['"`]/g;

  // Follows relative imports from walker.ts so a helper module can't pull in
  // the git runner on its behalf.
  async function importGraph(entry: string): Promise<Map<string, string[]>> {
    const graph = new Map<string, string[]>();
    const visit = async (file: string): Promise<void> => {
      if (graph.has(file)) return;
      const text = await readFile(file, 'utf8');
      const specifiers = [...text.matchAll(IMPORT)].map((match) => match[1]!);
      graph.set(file, specifiers);
      for (const spec of specifiers) {
        if (!spec.startsWith('.')) continue;
        const target = path.resolve(path.dirname(file), spec);
        await visit(target.endsWith('.ts') ? target : `${target}.ts`);
      }
    };
    await visit(entry);
    return graph;
  }

  it('never imports the git runner or child_process', async () => {
    const graph = await importGraph(path.join(repoRoot, 'src/main/scan/walker.ts'));
    const gitDir = path.join(repoRoot, 'src/main/git');
    for (const [file, specifiers] of graph) {
      expect(file.startsWith(gitDir), file).toBe(false);
      for (const spec of specifiers) {
        expect(spec, file).not.toMatch(/child_process|runGit|\/git\//);
      }
    }
    expect(graph.get(path.join(repoRoot, 'src/main/scan/walker.ts'))).toEqual([
      'node:fs/promises',
      'node:path',
      'picomatch',
    ]);
  });
});
