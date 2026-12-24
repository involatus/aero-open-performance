// Sets the next app version in package.json and package-lock.json. Run `npm run release`; see docs/RELEASING.md.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { nextVersion } from '../tools/release/next-version.ts';

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
const next = nextVersion(version, new Date());
execFileSync('npm', ['version', next, '--no-git-tag-version'], { stdio: 'ignore' });
console.log(`${version} → ${next}. Commit this and merge it to main: GitHub then tags v${next} and publishes the release.`);
