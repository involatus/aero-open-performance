import { execFileSync } from 'node:child_process';
import tailwindcss from '@tailwindcss/vite';
import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-vercel';
import { defineConfig } from 'vite';

/** Vercel names the commit; elsewhere Git does. Empty without either, such as in a downloaded archive. */
function commit(): string {
	try {
		return (process.env.VERCEL_GIT_COMMIT_SHA || execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })).slice(0, 7);
	} catch {
		return '';
	}
}

export default defineConfig({
	define: { __COMMIT__: JSON.stringify(commit()) },
	plugins: [
		tailwindcss(),
		sveltekit({
			adapter: adapter(),
			// The cached start page also answers unknown addresses offline, so its file paths must be absolute.
			paths: { relative: false }
		})
	]
});
