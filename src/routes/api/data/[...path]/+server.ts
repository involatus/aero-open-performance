/** Published aircraft data for pilots' devices. The published-data module decides what there is; this only adapts HTTP. */
import { storageFromEnv } from '#lib/server/storage/from-env.ts';
import { readPublished } from '#lib/server/published.ts';
import type { RequestHandler } from './$types';

export const prerender = false;

const answer = (body: unknown, cache: string, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': cache } });

export const GET: RequestHandler = async ({ params }) => {
	const published = await readPublished(await storageFromEnv(), params.path);
	// "Nothing published here" is a normal answer, not an error, so the app can fall back quietly to its bundled data.
	if (published.kind === 'nothing') return answer(null, 'no-store');
	// A storage fault is not that: the app must keep what it has and try again.
	if (published.kind === 'unavailable') return answer({ error: 'unavailable' }, 'no-store', 503);
	return answer(published.data, published.immutable ? 'public, max-age=31536000, immutable' : 'no-store');
};
