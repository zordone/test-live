/**
 * Publishes a release of Test Live on GitHub. The version is package.json's: bump it and commit first.
 *
 *   yarn release            # the whole thing; asks before anything goes public
 *   yarn release --dry-run  # everything up to that question, then stops (the files stay in out/release)
 *   yarn release --draft    # the GitHub Release is created as a draft, to publish on github.com
 *
 * 1. Preflight: on main with nothing uncommitted, origin is the repo in package.json, `gh` is logged in, and neither
 *    the tag v<version> nor its release exists yet.
 * 2. FFmpeg's source code, which the GPL asks for: pinned, verified and packed into
 *    out/release/test-live-<version>-ffmpeg-sources.tar (scripts/ffmpeg-sources.ts).
 * 3. Checks and a new .dmg: lint, typecheck, the unit tests, a clean `yarn dist`, and the smoke test on that app.
 * 4. SHA256SUMS.txt and the release notes, in out/release.
 * 5. After a yes: tags v<version>, pushes main and the tag, and creates the GitHub Release with the .dmg, the
 *    sources and the checksums.
 */
import { execFile, spawn } from 'node:child_process';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { sha256File } from './fetch-binaries.ts';
import { buildSourcesArchive } from './ffmpeg-sources.ts';

const root = path.join(import.meta.dirname, '..');
const OUT = path.join(root, 'out', 'release');

class ReleaseError extends Error {
  override name = 'ReleaseError';
}

/** Runs a command with its output on the terminal; rejects if it fails. */
function run(cmd: string, args: string[]): Promise<void> {
  console.log(`\n$ ${[cmd, ...args].join(' ')}`);
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: root, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new ReleaseError(`\`${[cmd, ...args].join(' ')}\` failed (exit ${code}).`)),
    );
  });
}

/** Runs a command quietly: its output, or undefined if it failed. `env` adds to the environment. */
async function output(cmd: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<string | undefined> {
  try {
    return (await promisify(execFile)(cmd, args, { cwd: root, env: { ...process.env, ...env } })).stdout.trim();
  } catch {
    return undefined;
  }
}

function step(title: string): void {
  console.log(`\n=== ${title}`);
}

interface Release {
  version: string;
  tag: string;
  homepage: string;
  /** The commit being released. */
  head: string;
}

async function preflight(): Promise<Release> {
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as {
    version: string;
    homepage: string;
  };
  const { version, homepage } = pkg;
  const tag = `v${version}`;
  /** The repo's SSH address: pushes use the SSH key, as in any other repo (HTTPS would ask for a token). */
  const sshUrl = `${homepage.replace(/^https:\/\/github\.com\//, 'git@github.com:')}.git`;
  const problems: string[] = [];
  if (!/^\d+\.\d+\.\d+$/.test(version)) problems.push(`package.json's version, "${version}", isn't x.y.z.`);
  const branch = await output('git', ['branch', '--show-current']);
  if (branch !== 'main')
    problems.push(`You're on ${branch ? `"${branch}"` : 'a detached HEAD'}: releases are made from main.`);
  if ((await output('git', ['status', '--porcelain'])) !== '') problems.push('There are uncommitted changes.');
  if ((await output('git', ['remote', 'get-url', 'origin'])) === undefined) {
    problems.push(`There's no origin remote: \`git remote add origin ${sshUrl}\`.`);
  }
  if ((await output('gh', ['auth', 'status'])) === undefined)
    problems.push("The GitHub CLI isn't logged in: `gh auth login`.");
  if (problems.length > 0) throw new ReleaseError(problems.join('\n'));

  const repo = await output('gh', ['repo', 'view', '--json', 'url', '--jq', '.url']);
  if (repo !== homepage) {
    throw new ReleaseError(
      `origin is ${repo ?? 'not a GitHub repo gh can see'}, but package.json's homepage is ${homepage}.`,
    );
  }
  await run('git', ['fetch', '--quiet', '--tags', 'origin']);
  if ((await output('git', ['rev-parse', '--quiet', '--verify', `refs/tags/${tag}`])) !== undefined) {
    problems.push(`The tag ${tag} exists already. Bump the version, or delete the tag if it's left from a failed run.`);
  }
  if ((await output('gh', ['release', 'view', tag])) !== undefined) problems.push(`The release ${tag} exists already.`);
  const remoteMain = await output('git', ['rev-parse', '--quiet', '--verify', 'refs/remotes/origin/main']);
  if (remoteMain && (await output('git', ['merge-base', '--is-ancestor', 'origin/main', 'HEAD'])) === undefined) {
    problems.push("origin/main has commits that main doesn't: pull first.");
  }
  // Pushing uses git's own credentials (the SSH key), not gh's login: a dry-run push checks them now, not after the
  // checks. No username prompt: GitHub takes no passwords.
  if (
    (await output('git', ['push', '--dry-run', '--quiet', 'origin', 'main'], { GIT_TERMINAL_PROMPT: '0' })) ===
    undefined
  ) {
    problems.push(`git can't push to origin. Is it the SSH address? \`git remote set-url origin ${sshUrl}\``);
  }
  if (problems.length > 0) throw new ReleaseError(problems.join('\n'));
  const head = (await output('git', ['rev-parse', 'HEAD'])) ?? '';
  return { version, tag, homepage, head };
}

/** Lint, types, unit tests, then a new .dmg from a clean dist/ and the smoke test on it. Returns the .dmg. */
async function checkAndBuild(version: string): Promise<string> {
  await run('yarn', ['lint']);
  await run('yarn', ['typecheck']);
  await run('yarn', ['test']);
  await rm(path.join(root, 'dist'), { recursive: true, force: true });
  await run('yarn', ['dist']);
  const dmg = path.join(root, 'dist', `Test-Live-${version}-arm64.dmg`);
  try {
    await access(dmg);
  } catch {
    throw new ReleaseError(`yarn dist didn't make ${path.relative(root, dmg)}.`);
  }
  await run('yarn', ['test:smoke:dist']);
  return dmg;
}

async function releaseNotes(r: Release, checksums: string): Promise<string> {
  const previous = await output('git', ['describe', '--tags', '--abbrev=0', '--match', 'v*', 'HEAD']);
  const changes = previous
    ? ((await output('git', ['log', '--no-merges', '--format=- %s', `${previous}..HEAD`])) ?? '')
    : 'The first release.';
  return [
    `Test Live ${r.version}, for Macs with Apple Silicon.`,
    '',
    '## Install',
    '',
    `Download **Test-Live-${r.version}-arm64.dmg** below, open it and drag Test Live into Applications. The first`,
    "launch needs one extra step, because the app isn't signed with an Apple Developer ID: see",
    `[Install](${r.homepage}/blob/${r.tag}/README.md#install).`,
    '',
    '## Changes',
    '',
    changes,
    '',
    "## FFmpeg's source code",
    '',
    'Test Live bundles FFmpeg 9.1, which is licensed under the GPL v3. Its complete source code, with every library',
    `built into it and the build script, is **test-live-${r.version}-ffmpeg-sources.tar** below. Test Live itself is`,
    'MIT-licensed.',
    '',
    '## SHA256 checksums',
    '',
    '```',
    checksums.trim(),
    '```',
    '',
  ].join('\n');
}

async function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
}

async function main(): Promise<void> {
  const flags = new Set(process.argv.slice(2));
  const dryRun = flags.has('--dry-run');
  const draft = flags.has('--draft');

  step('Preflight');
  const r = await preflight();
  console.log(`Releasing Test Live ${r.version} (${r.tag}) from ${r.head.slice(0, 7)} to ${r.homepage}.`);

  step("FFmpeg's source code");
  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  const sources = await buildSourcesArchive(r.version, OUT);

  step('Checks and a new .dmg');
  const dmg = await checkAndBuild(r.version);

  step('Checksums and release notes');
  const assets = [dmg, sources];
  const sums = `${(await Promise.all(assets.map(async (f) => `${await sha256File(f)}  ${path.basename(f)}`))).join('\n')}\n`;
  const sumsFile = path.join(OUT, 'SHA256SUMS.txt');
  await writeFile(sumsFile, sums);
  const notesFile = path.join(OUT, 'notes.md');
  await writeFile(notesFile, await releaseNotes(r, sums));
  console.log(sums);
  console.log(`Release notes: ${path.relative(root, notesFile)}`);

  // Nothing may have changed while the checks ran: this commit is the one that was checked.
  if (
    (await output('git', ['rev-parse', 'HEAD'])) !== r.head ||
    (await output('git', ['status', '--porcelain'])) !== ''
  ) {
    throw new ReleaseError('The working tree changed during the release. Commit, then run it again.');
  }
  const files = [...assets, sumsFile];
  if (dryRun) {
    console.log(`\nDry run: stopping here. The files are in ${path.relative(root, OUT)} and dist/.`);
    return;
  }
  const yes = await confirm(
    `\nPublish Test Live ${r.version}? This pushes main and the tag ${r.tag} to ${r.homepage} and creates the` +
      ` ${draft ? 'draft ' : ''}release with ${files.map((f) => path.basename(f)).join(', ')}. [y/N] `,
  );
  if (!yes) {
    console.log('Not published. Nothing was pushed.');
    return;
  }

  step('Publishing');
  await run('git', ['tag', '--annotate', r.tag, '--message', `Test Live ${r.version}`, r.head]);
  try {
    await run('git', ['push', '--atomic', '--set-upstream', 'origin', 'main', `refs/tags/${r.tag}`]);
  } catch (err) {
    throw new ReleaseError(
      `${(err as Error).message}\nNothing was pushed. Delete the local tag (\`git tag -d ${r.tag}\`) and run it again.`,
    );
  }
  const create = ['release', 'create', r.tag, '--verify-tag', '--title', `Test Live ${r.version}`];
  create.push('--notes-file', notesFile, ...(draft ? ['--draft'] : []), ...files);
  try {
    await run('gh', create);
  } catch (err) {
    const quoted = create.map((a) => (/[\s"]/.test(a) ? `"${a}"` : a)).join(' ');
    throw new ReleaseError(
      `${(err as Error).message}\nmain and ${r.tag} are pushed already. To finish, run:\n\n  gh ${quoted}`,
    );
  }
  console.log(`\nDone: ${r.homepage}/releases/tag/${r.tag}${draft ? ' (a draft: publish it on GitHub)' : ''}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: Error) => {
    console.error(`\nrelease failed:\n\n${err instanceof ReleaseError ? err.message : (err.stack ?? err.message)}\n`);
    process.exitCode = 1;
  });
}
