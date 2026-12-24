/** The app's version as people see it. SvelteKit's own `version` is a build timestamp, used only to detect updates. */
import { version } from '../../package.json';

declare const __COMMIT__: string;

/** The release, such as 2026.12.0: year, month, and a counter from 0 within the month. */
export const APP_VERSION: string = version;
/** With the commit it was built from, because a copy can deploy commits made after the release. */
export const APP_BUILD: string = __COMMIT__ ? `${version} (${__COMMIT__})` : version;

const RELEASES = 'https://github.com/involatus/aero-open-performance/releases';
export const releaseNotes = (v: string) => `${RELEASES}/tag/v${v}`;
