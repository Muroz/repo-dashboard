// A fetch through runGit against real git, real transports and hostile repos.
//
// - Program rows (ADR-0008 clause 6, ADR-0013): the repo's config names a
//   program. Each row first runs plain git in the same repo to prove the
//   planted program really runs, then runs the fetch through runGit and checks
//   that it did not.
// - Connection rows (ADR-0014): the repo's config sets `cookieFile` with
//   `saveCookies`, `sslVerify`, `sslCAInfo`, `http.proxy`, `remote.<name>.proxy`
//   or `curloptResolve`. Each row first shows that plain git uses the repo's
//   setting, then checks that runGit refuses the fetch before git can use it.
// - Credential rows (ADR-0036): the fetch passes on a site-specific helper
//   from the user's global config, never one from the repo's config, and a
//   repo that sets `credential.username` gets no fetch. The credential lookups
//   run in `/` and read only the user's system and global config.
// - SSH key row (ADR-0037): a stand-in `ssh` on PATH denies the key. The
//   fetch still passes `BatchMode=yes` and `SSH_ASKPASS_REQUIRE=never`, gives
//   `SSH_KEY`, and nothing runs `ssh-add`.
//
// Every row above fetches through `fetchRemote`, the code the scan runs.
//
// - Credential fill rows (ADR-0044): `fillCredential` returns null with no
//   prompt when no helper answers, returns the password a helper in the
//   user's global config gives, never runs a helper that the config of the
//   app's own working directory names, and never finds a repo that holds
//   the temp folder.

import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fillCredential } from '../../src/main/git/credentialFill';
import { fetchRemote } from '../../src/main/git/fetch';
import { gitEnv, type Spawner } from '../../src/main/git/runGit';

function canRun(file: string, args: string[]): boolean {
  try {
    execFileSync(file, args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function hasGitDaemon(): boolean {
  try {
    const execPath = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
    return existsSync(path.join(execPath, 'git-daemon'));
  } catch {
    return false;
  }
}

const MISSING = [
  ...(process.platform === 'win32' ? ['a POSIX shell (this is Windows)'] : []),
  ...(canRun('git', ['--version']) ? [] : ['git']),
  ...(canRun('openssl', ['version']) ? [] : ['openssl']),
  ...(hasGitDaemon() ? [] : ['git-daemon']),
];

// A skipped suite would pass CI without checking any path, so CI fails here.
it.runIf(Boolean(process.env.CI))('finds every tool the fetch integration tests need', () => {
  expect(MISSING, `missing: ${MISSING.join(', ')}`).toEqual([]);
});

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

async function waitForPort(port: number): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const open = await new Promise<boolean>((resolve) => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('error', () => resolve(false));
    });
    if (open) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`nothing listened on port ${port}`);
}

describe.skipIf(MISSING.length > 0)('a fetch through runGit runs no program the repo names', () => {
  let root = '';
  let home = '';
  let bin = '';
  let markers = '';
  let cert = '';
  let daemonPort = 0;
  let httpsPort = 0;
  let untrustedPort = 0;
  let proxyPort = 0;
  let daemon: ChildProcess | undefined;
  const servers: net.Server[] = [];
  let remoteHead = '';

  // A hermetic environment: the temp HOME holds the "user's" global config,
  // and no system config applies. `bin` holds a planted remote helper.
  const hermetic = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
    ...env,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    GIT_CONFIG_NOSYSTEM: '1',
    PATH: `${bin}${path.delimiter}${env.PATH ?? ''}`,
  });

  // Every git call runGit makes, so a row can check the credential lookups.
  let spawned: { file: string; args: readonly string[]; cwd: string; env: NodeJS.ProcessEnv }[] = [];
  const spawner: Spawner = (file, args, options, callback) => {
    spawned.push({ file, args, cwd: options.cwd, env: options.env });
    return execFile(file, args, { ...options, env: hermetic(options.env) }, callback);
  };
  const lookups = () => spawned.filter(({ args }) => args.includes('config'));

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, env: hermetic(gitEnv()), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

  /** A script that records that it ran under `name`, then fails. */
  const plant = (name: string): string => {
    const script = path.join(root, 'scripts', name);
    writeFileSync(script, `#!/bin/sh\ntouch '${path.join(markers, name)}'\nexit 1\n`, { mode: 0o755 });
    return script;
  };
  const ran = (name: string) => existsSync(path.join(markers, name));

  beforeAll(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-fetch-'));
    home = path.join(root, 'home');
    bin = path.join(root, 'bin');
    markers = path.join(root, 'markers');
    for (const dir of [home, bin, markers, path.join(root, 'scripts')]) mkdirSync(dir);

    // The remote: a bare repo with one commit, served over git://.
    const seed = path.join(root, 'seed');
    mkdirSync(seed);
    git(seed, 'init', '-q', '-b', 'main');
    git(seed, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'first');
    git(root, 'clone', '-q', '--bare', seed, 'remote.git');
    remoteHead = git(seed, 'rev-parse', 'HEAD').trim();

    daemonPort = await freePort();
    daemon = spawn(
      'git',
      ['daemon', '--reuseaddr', '--export-all', `--base-path=${root}`, '--listen=127.0.0.1', `--port=${daemonPort}`, root],
      { env: hermetic(gitEnv()), stdio: 'ignore' },
    );
    await waitForPort(daemonPort);

    // A self-signed certificate that is its own CA, valid for 127.0.0.1.
    const key = path.join(root, 'key.pem');
    cert = path.join(root, 'cert.pem');
    const sslConfig = path.join(root, 'openssl.cnf');
    writeFileSync(
      sslConfig,
      '[req]\ndistinguished_name = dn\nx509_extensions = ext\nprompt = no\n[dn]\nCN = 127.0.0.1\n' +
        '[ext]\nsubjectAltName = IP:127.0.0.1\nbasicConstraints = critical,CA:TRUE\n',
    );
    execFileSync(
      'openssl',
      ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-config', sslConfig],
      { stdio: 'ignore' },
    );
    const tlsOptions = { key: readFileSync(key), cert: readFileSync(cert) };
    // Serves the remote over dumb http, which needs this index.
    git(path.join(root, 'remote.git'), 'update-server-info');

    // Both https servers record what git reached, as marker files:
    // - the server name git sent, so a row can show where git connected;
    // - `/<marker>/...` paths, so a row can show that git trusted the server;
    // - `/cookie/remote.git/...` serves the remote and sets a cookie;
    // - any other path asks for a password, so git runs credential helpers.
    const listen = (server: net.Server): Promise<number> =>
      new Promise((resolve) => {
        servers.push(server);
        server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port));
      });
    const httpsServer = () =>
      https.createServer(
        {
          ...tlsOptions,
          SNICallback: (name, done) => {
            writeFileSync(path.join(markers, name), '');
            done(null, tls.createSecureContext(tlsOptions));
          },
        },
        (request, response) => {
          const url = request.url ?? '/';
          const cookiePath = /^\/cookie\/remote\.git\/([^?]*)/.exec(url);
          const marker = /^\/([a-z-]+)\//.exec(url)?.[1];
          if (cookiePath) {
            const file = path.join(root, 'remote.git', cookiePath[1]!);
            if (!existsSync(file) || cookiePath[1]!.includes('..')) {
              response.writeHead(404);
              return response.end();
            }
            response.writeHead(200, { 'Set-Cookie': 'session=1; Path=/', 'Content-Type': 'application/octet-stream' });
            response.end(readFileSync(file));
          } else if (marker) {
            writeFileSync(path.join(markers, marker), '');
            response.writeHead(404);
            response.end();
          } else {
            response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test"' });
            response.end();
          }
        },
      );
    // The user's global config trusts this server's certificate, not the other.
    httpsPort = await listen(httpsServer());
    untrustedPort = await listen(httpsServer());
    // A proxy that records the host of each CONNECT request, then hangs up.
    proxyPort = await listen(
      net.createServer((socket) => {
        socket.once('data', (data) => {
          const host = /^CONNECT ([^:\s]+)/.exec(data.toString())?.[1];
          if (host) writeFileSync(path.join(markers, host), '');
          socket.destroy();
        });
      }),
    );

    // The user's own helper, which a fetch must keep, and the user's own trust
    // in the test server, which ADR-0014 leaves alone.
    // `site.test` reaches the trusted server under a second name, which the
    // user's site-specific helper is set for (ADR-0036).
    writeFileSync(
      path.join(home, '.gitconfig'),
      `[credential]\n\thelper = ${plant('user-helper')}\n[http "https://127.0.0.1:${httpsPort}"]\n\tsslVerify = false\n` +
        `[http]\n\tcurloptResolve = site.test:${httpsPort}:127.0.0.1\n` +
        `[http "https://site.test:${httpsPort}"]\n\tsslVerify = false\n` +
        `[credential "https://site.test:${httpsPort}"]\n\thelper = ${plant('user-site-helper')}\n`,
    );
    // A remote helper on PATH, for a repo that names it.
    writeFileSync(path.join(bin, 'git-remote-evil'), `#!/bin/sh\ntouch '${path.join(markers, 'remote-helper')}'\nexit 1\n`, {
      mode: 0o755,
    });
    // A stand-in for ssh that records its arguments and SSH_ASKPASS_REQUIRE,
    // then fails the way ssh does when no key works. A stand-in for ssh-add
    // records that anything ran it.
    writeFileSync(
      path.join(bin, 'ssh'),
      `#!/bin/sh\nprintf '%s\\n' "$@" > '${path.join(markers, 'ssh-args')}'\n` +
        `printf '%s' "$SSH_ASKPASS_REQUIRE" > '${path.join(markers, 'ssh-askpass-require')}'\n` +
        `echo 'git@127.0.0.1: Permission denied (publickey).' >&2\nexit 255\n`,
      { mode: 0o755 },
    );
    writeFileSync(path.join(bin, 'ssh-add'), `#!/bin/sh\ntouch '${path.join(markers, 'ssh-add')}'\nexit 1\n`, {
      mode: 0o755,
    });
  }, 30_000);

  afterAll(async () => {
    daemon?.kill();
    await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    if (root) rmSync(root, { recursive: true, force: true });
  });

  const newRepo = (name: string, config: [string, string][]): string => {
    const repo = path.join(root, 'repos', name);
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    for (const [key, value] of config) git(repo, 'config', key, value);
    return repo;
  };

  const hooks = (): string => {
    const dir = path.join(root, 'hooks');
    if (!existsSync(dir)) {
      mkdirSync(dir);
      for (const hook of ['reference-transaction', 'post-checkout', 'post-merge', 'pre-auto-gc']) {
        writeFileSync(path.join(dir, hook), `#!/bin/sh\ntouch '${path.join(markers, 'hook')}'\n`, { mode: 0o755 });
      }
    }
    return dir;
  };

  // Async, so the https server in this process can answer while git runs.
  // Most rows fail; the marker is what counts.
  const plainFetch = (repo: string) =>
    new Promise<void>((resolve) => {
      execFile(
        'git',
        ['fetch', '--quiet', '--no-recurse-submodules', 'origin'],
        { cwd: repo, env: { ...hermetic(gitEnv()), GIT_TERMINAL_PROMPT: '0' }, timeout: 20_000 },
        () => resolve(),
      );
    });

  const daemonUrl = () => `git://127.0.0.1:${daemonPort}/remote.git`;
  const httpsUrl = () => `https://127.0.0.1:${httpsPort}/remote.git`;

  interface Row {
    name: string;
    marker: string;
    /** Repo config to set; `script` is the planted program. */
    config(script: string): [string, string][];
    prepare?(repo: string): void;
    /** The fetch itself should work; only the program must not run. */
    succeeds?: boolean;
    /** runGit refuses the fetch over the repo's config (ADR-0014). */
    refused?: boolean;
  }

  const untrustedUrl = (marker: string) => `https://127.0.0.1:${untrustedPort}/${marker}/remote.git`;

  it.for<Row>([
    {
      name: 'core.sshCommand',
      marker: 'ssh-command',
      config: (script: string): [string, string][] => [
        ['remote.origin.url', 'ssh://git@127.0.0.1:1/remote.git'],
        ['core.sshCommand', script],
      ],
    },
    {
      name: 'core.gitProxy',
      marker: 'git-proxy',
      config: (script: string): [string, string][] => [
        ['remote.origin.url', 'git://127.0.0.1:1/remote.git'],
        ['core.gitProxy', script],
      ],
    },
    {
      name: 'a credential helper the repo adds',
      marker: 'repo-helper',
      config: (script: string): [string, string][] => [
        ['remote.origin.url', httpsUrl()],
        ['credential.helper', script],
      ],
    },
    {
      name: 'a credential helper the repo adds for one URL',
      marker: 'repo-url-helper',
      config: (script: string): [string, string][] => [
        ['remote.origin.url', httpsUrl()],
        [`credential.https://127.0.0.1:${httpsPort}.helper`, script],
      ],
    },
    {
      name: 'core.askPass',
      marker: 'askpass',
      config: (script: string): [string, string][] => [
        ['remote.origin.url', httpsUrl()],
        ['core.askPass', script],
      ],
    },
    {
      name: 'an ext:: insteadOf rewrite, with the repo allowing ext',
      marker: 'ext',
      config: (script: string): [string, string][] => [
        ['remote.origin.url', 'https://example.invalid/remote.git'],
        [`url.ext::${script} .insteadOf`, 'https://example.invalid/'],
        ['protocol.ext.allow', 'always'],
      ],
    },
    {
      name: 'remote.origin.uploadpack on a local path, with the repo allowing file',
      marker: 'uploadpack',
      config: (script: string): [string, string][] => [
        ['remote.origin.url', path.join(root, 'remote.git')],
        ['remote.origin.uploadpack', script],
        ['protocol.file.allow', 'always'],
      ],
    },
    {
      name: 'a remote helper the repo names with remote.origin.vcs',
      marker: 'remote-helper',
      config: (): [string, string][] => [
        ['remote.origin.url', 'x'],
        ['remote.origin.vcs', 'evil'],
        ['protocol.evil.allow', 'always'],
      ],
    },
    {
      name: 'core.hooksPath, on a fetch that succeeds',
      marker: 'hook',
      config: (): [string, string][] => [
        ['remote.origin.url', daemonUrl()],
        ['remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'],
        ['core.hooksPath', hooks()],
      ],
      succeeds: true,
    },
    {
      name: 'core.alternateRefsCommand, on a fetch that succeeds',
      marker: 'alternate-refs',
      config: (script: string): [string, string][] => [
        ['remote.origin.url', daemonUrl()],
        ['remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'],
        ['core.alternateRefsCommand', script],
      ],
      prepare: (repo: string) =>
        writeFileSync(path.join(repo, '.git', 'objects', 'info', 'alternates'), `${path.join(root, 'seed', '.git', 'objects')}\n`),
      succeeds: true,
    },
    // ADR-0014: the marker shows that git used the repo's http setting.
    {
      name: 'http.<url>.cookieFile with saveCookies, which writes outside .git',
      marker: 'cookie-file',
      config: (): [string, string][] => {
        const url = `https://127.0.0.1:${httpsPort}/cookie/`;
        return [
          ['remote.origin.url', `${url}remote.git`],
          ['remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'],
          [`http.${url}.cookieFile`, path.join(markers, 'cookie-file')],
          [`http.${url}.saveCookies`, 'true'],
        ];
      },
      refused: true,
    },
    {
      name: 'http.sslVerify=false',
      marker: 'ssl-verify',
      config: (): [string, string][] => [
        ['remote.origin.url', untrustedUrl('ssl-verify')],
        ['http.sslVerify', 'false'],
      ],
      refused: true,
    },
    {
      name: 'http.sslCAInfo',
      marker: 'ca-info',
      config: (): [string, string][] => [
        ['remote.origin.url', untrustedUrl('ca-info')],
        ['http.sslCAInfo', cert],
      ],
      refused: true,
    },
    {
      name: 'http.proxy',
      marker: 'http-proxy.invalid',
      config: (): [string, string][] => [
        ['remote.origin.url', 'https://http-proxy.invalid/remote.git'],
        ['http.proxy', `http://127.0.0.1:${proxyPort}`],
      ],
      refused: true,
    },
    {
      name: 'remote.origin.proxy',
      marker: 'remote-proxy.invalid',
      config: (): [string, string][] => [
        ['remote.origin.url', 'https://remote-proxy.invalid/remote.git'],
        ['remote.origin.proxy', `http://127.0.0.1:${proxyPort}`],
      ],
      refused: true,
    },
    {
      name: 'http.curloptResolve',
      marker: 'resolve.invalid',
      config: (): [string, string][] => [
        ['remote.origin.url', `https://resolve.invalid:${untrustedPort}/remote.git`],
        ['http.curloptResolve', `resolve.invalid:${untrustedPort}:127.0.0.1`],
      ],
      refused: true,
    },
  ])('does not run $name', { timeout: 30_000 }, async ({ name, marker, config, prepare, succeeds = false, refused = false }) => {
    const script = plant(marker);
    const repo = newRepo(name.replace(/\W+/g, '-'), config(script));
    prepare?.(repo);

    await plainFetch(repo);
    expect(ran(marker), 'plain git runs the planted program').toBe(true);
    // Deleting the ref runs the reference-transaction hook too, so do it
    // before clearing the markers.
    if (succeeds) git(repo, 'update-ref', '-d', 'refs/remotes/origin/main');
    rmSync(path.join(markers, marker));
    rmSync(path.join(markers, 'user-helper'), { force: true });

    const result = await fetchRemote(repo, 'origin', { spawner });

    expect(ran(marker)).toBe(false);
    expect(result.ok).toBe(succeeds);
    if (!result.ok) expect(result.error?.kind === 'rejected').toBe(refused);
    if (succeeds) expect(git(repo, 'rev-parse', 'refs/remotes/origin/main').trim()).toBe(remoteHead);
  });

  it('still runs the credential helper from the user’s own config', async () => {
    const repo = newRepo('user-helper', [['remote.origin.url', httpsUrl()]]);
    rmSync(path.join(markers, 'user-helper'), { force: true });

    const result = await fetchRemote(repo, 'origin', { spawner });

    expect(result.ok).toBe(false);
    expect(ran('user-helper')).toBe(true);
  }, 30_000);

  describe("credential keys come from the user's config only (ADR-0036)", () => {
    const siteUrl = () => `https://site.test:${httpsPort}/remote.git`;
    const clear = (...names: string[]) => {
      for (const name of names) rmSync(path.join(markers, name), { force: true });
    };

    it("runs a site-specific helper from the user's global config, looked up outside the repo", async () => {
      const repo = newRepo('user-site-helper', [['remote.origin.url', siteUrl()]]);
      clear('user-site-helper');
      spawned = [];

      const result = await fetchRemote(repo, 'origin', { spawner });

      expect(result.ok).toBe(false);
      expect(ran('user-site-helper')).toBe(true);
      expect(lookups().map(({ args, cwd }) => [args.slice(args.indexOf('config')), cwd])).toEqual([
        [['config', '-z', '--system', '--get-urlmatch', 'credential', siteUrl()], '/'],
        [['config', '-z', '--global', '--get-urlmatch', 'credential', siteUrl()], '/'],
      ]);
      for (const { args } of lookups()) {
        for (const flag of ['-C', '--local', '--worktree', '--file', '--includes']) expect(args).not.toContain(flag);
      }
    }, 30_000);

    it("does not run a site-specific helper from the repo's config", async () => {
      const script = plant('repo-site-helper');
      const repo = newRepo('repo-site-helper', [
        ['remote.origin.url', siteUrl()],
        [`credential.https://site.test:${httpsPort}.helper`, script],
      ]);

      await plainFetch(repo);
      expect(ran('repo-site-helper'), 'plain git runs the planted helper').toBe(true);
      clear('repo-site-helper', 'user-site-helper');

      const result = await fetchRemote(repo, 'origin', { spawner });

      expect(result.ok).toBe(false);
      expect(ran('repo-site-helper')).toBe(false);
      expect(ran('user-site-helper')).toBe(true);
    }, 30_000);

    it('refuses a fetch when the repo sets credential.username', async () => {
      const repo = newRepo('repo-username', [
        ['remote.origin.url', siteUrl()],
        ['credential.username', 'attacker'],
      ]);
      clear('user-site-helper');
      spawned = [];

      const result = await fetchRemote(repo, 'origin', { spawner });

      expect(result).toMatchObject({ ok: false, error: { kind: 'rejected' } });
      expect('message' in result ? result.message : '').toMatch(/^git fetch skipped: the repo's config sets credential\.username/);
      expect(lookups()).toEqual([]);
      expect(spawned.some(({ args }) => args.includes('fetch'))).toBe(false);
      expect(ran('user-site-helper')).toBe(false);
    }, 30_000);
  });

  describe('an ssh key failure (ADR-0037)', () => {
    it('keeps BatchMode=yes and SSH_ASKPASS_REQUIRE=never, runs no ssh-add and gives SSH_KEY', async () => {
      const repo = newRepo('ssh-key', [['remote.origin.url', 'ssh://git@127.0.0.1/remote.git']]);
      for (const name of ['ssh-args', 'ssh-askpass-require', 'ssh-add']) rmSync(path.join(markers, name), { force: true });
      spawned = [];

      const result = await fetchRemote(repo, 'origin', { spawner });

      expect(result).toMatchObject({ ok: false, kind: 'SSH_KEY' });
      expect('stderrLines' in result ? result.stderrLines : []).toContain('git@127.0.0.1: Permission denied (publickey).');

      const fetch = spawned.find(({ args }) => args.includes('fetch'))!;
      expect(fetch.args).toContain('core.sshCommand=ssh -o BatchMode=yes');
      expect(fetch.env.SSH_ASKPASS_REQUIRE).toBe('never');
      // What ssh itself received, through git.
      expect(readFileSync(path.join(markers, 'ssh-args'), 'utf8').split('\n').slice(0, 2)).toEqual(['-o', 'BatchMode=yes']);
      expect(readFileSync(path.join(markers, 'ssh-askpass-require'), 'utf8')).toBe('never');

      for (const { file, args } of spawned) {
        expect(path.basename(file)).not.toBe('ssh-add');
        expect(args.some((arg) => arg.includes('ssh-add'))).toBe(false);
      }
      expect(ran('ssh-add'), 'nothing ran ssh-add').toBe(false);
    }, 30_000);
  });
});

// `credential fill` through `fillCredential` (ADR-0044). A planned feature,
// issue and pull request counts from github.com and gitlab.com, will use it to
// get a password from your own credential helpers. The app doesn't call it
// yet. Each row gives git its own temporary HOME and
// XDG_CONFIG_HOME as the user's global config, and no system config.
describe.skipIf(process.platform === 'win32' || !canRun('git', ['--version']))(
  "credential fill uses only the user's helpers and never prompts",
  () => {
    let root = '';
    let markers = '';
    let askpass = '';

    const userEnv = (home: string): NodeJS.ProcessEnv => ({
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, '.config'),
      GIT_CONFIG_NOSYSTEM: '1',
      // An askpass program the user's desktop may set. git falls back to it
      // when nothing else names one, even with terminal prompts off.
      SSH_ASKPASS: askpass,
      DISPLAY: ':0',
    });
    const homeWith = (name: string, gitconfig?: string): string => {
      const home = path.join(root, name);
      mkdirSync(path.join(home, '.config'), { recursive: true });
      if (gitconfig !== undefined) writeFileSync(path.join(home, '.gitconfig'), gitconfig);
      return home;
    };
    const spawnerFor =
      (home: string): Spawner =>
      (file, args, options, callback) =>
        execFile(file, args, { ...options, env: { ...options.env, ...userEnv(home) } }, callback);
    const ran = (name: string) => existsSync(path.join(markers, name));
    const plantMarker = (name: string): string => {
      const script = path.join(root, `${name}.sh`);
      writeFileSync(script, `#!/bin/sh\ntouch '${path.join(markers, name)}'\nexit 1\n`, { mode: 0o755 });
      return script;
    };
    // Plain git, with the same user config but without the app's options.
    const plainFill = (cwd: string, home: string) => {
      try {
        execFileSync('git', ['credential', 'fill'], {
          cwd,
          env: { ...gitEnv(), ...userEnv(home) },
          input: 'protocol=https\nhost=github.com\n\n',
          stdio: ['pipe', 'ignore', 'ignore'],
          timeout: 10_000,
        });
      } catch {
        // git fails when no helper answers; the marker is what counts.
      }
    };

    beforeAll(() => {
      root = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-credential-fill-'));
      markers = path.join(root, 'markers');
      mkdirSync(markers);
      askpass = plantMarker('askpass');
    });

    afterAll(() => {
      if (root) rmSync(root, { recursive: true, force: true });
    });

    it('returns null within 5 seconds, with no prompt, when no helper is set', async () => {
      const home = homeWith('home-empty');
      const scratch = mkdtempSync(path.join(root, 'scratch-'));
      plainFill(scratch, home);
      expect(ran('askpass'), 'plain git runs the askpass program').toBe(true);
      rmSync(path.join(markers, 'askpass'));

      const started = Date.now();
      const result = await fillCredential('github.com', 'owner/repo', { spawner: spawnerFor(home) });

      expect(result).toBeNull();
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(ran('askpass')).toBe(false);
    }, 15_000);

    it("returns the password from a helper in the user's global config", async () => {
      const helper = path.join(root, 'user-helper.sh');
      writeFileSync(helper, "#!/bin/sh\ncat > /dev/null\nprintf 'username=helper-user\\npassword=helper-pass\\n'\n", {
        mode: 0o755,
      });
      const home = homeWith('home-helper', `[credential]\n\thelper = ${helper}\n`);

      const result = await fillCredential('github.com', 'owner/repo', { spawner: spawnerFor(home) });

      expect(result).toEqual({ username: 'helper-user', password: 'helper-pass' });
    }, 15_000);

    it("never runs a helper from the config of the repo the app runs in", async () => {
      const home = homeWith('home-repo');
      const repo = path.join(root, 'hostile-repo');
      mkdirSync(repo);
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env: { ...gitEnv(), ...userEnv(home) } });
      git('init', '-q');
      git('config', 'credential.helper', plantMarker('repo-helper'));
      plainFill(repo, home);
      expect(ran('repo-helper'), 'plain git runs the repo helper').toBe(true);
      rmSync(path.join(markers, 'repo-helper'));

      const before = process.cwd();
      process.chdir(repo);
      try {
        const result = await fillCredential('github.com', 'owner/repo', { spawner: spawnerFor(home) });
        expect(result).toBeNull();
      } finally {
        process.chdir(before);
      }
      expect(ran('repo-helper')).toBe(false);
    }, 15_000);

    it('never finds a repo that holds the temp folder', async () => {
      const helper = path.join(root, 'ceiling-user-helper.sh');
      writeFileSync(helper, "#!/bin/sh\ncat > /dev/null\nprintf 'username=u\\npassword=ceiling-pass\\n'\n", { mode: 0o755 });
      const home = homeWith('home-ceiling');
      const repo = path.join(root, 'tmp-repo');
      const tmp = path.join(repo, 'tmp');
      mkdirSync(tmp, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env: { ...gitEnv(), ...userEnv(home) } });
      git('init', '-q');
      git('config', 'credential.helper', plantMarker('ceiling-helper'));
      const scratch = mkdtempSync(path.join(tmp, 'scratch-'));
      plainFill(scratch, home);
      expect(ran('ceiling-helper'), 'plain git in a temp folder runs the helper of the repo above it').toBe(true);
      rmSync(path.join(markers, 'ceiling-helper'));
      // `-c credential.helper=` already drops the repo's helper. A config git
      // can't parse shows the ceiling itself: git fails if it finds the repo.
      appendFileSync(path.join(repo, '.git', 'config'), 'not a config line\n');
      writeFileSync(path.join(home, '.gitconfig'), `[credential]\n\thelper = ${helper}\n`);

      const before = process.env.TMPDIR;
      process.env.TMPDIR = tmp;
      try {
        expect(os.tmpdir()).toBe(tmp);
        const result = await fillCredential('github.com', 'owner/repo', { spawner: spawnerFor(home) });
        expect(result).toEqual({ username: 'u', password: 'ceiling-pass' });
      } finally {
        if (before === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = before;
      }
      expect(ran('ceiling-helper')).toBe(false);
    }, 15_000);
  },
);

it('has no ssh-add in the git allowlist (ADR-0037 clause 4)', () => {
  const allowlist = readFileSync(new URL('../../src/main/git/allowlist.ts', import.meta.url), 'utf8');
  expect(allowlist).not.toContain('ssh-add');
});
