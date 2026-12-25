/**
 * Reading what is published, for anyone outside the admin area: pilots' devices, and the server's own icons.
 * It is the one place that tells "nothing is published here" from "the storage can't be read just now".
 * The first lets a caller fall back to the data bundled with the app. The second must not: a caller that fell
 * back would hand out the bundled demo data, or the plain icons, in place of the Operator's.
 */
import { parseIndex, type ReleaseIndex } from '../data/release.ts';
import { publishedFile } from './admin.ts';
import type { Storage } from './storage/index.ts';

export type Published<T = unknown> =
	/** `immutable`: a release file, which never changes. The index does. */
	| { kind: 'file'; data: T; immutable: boolean }
	| { kind: 'nothing' }
	| { kind: 'unavailable' };

/** `storage` is null where no admin area is set up, so nothing is published there. */
export async function readPublished(storage: Storage | null, path: string): Promise<Published> {
	if (!storage) return { kind: 'nothing' };
	try {
		const file = await publishedFile(storage, path);
		return file ? { kind: 'file', data: file.data, immutable: path !== 'index.json' } : { kind: 'nothing' };
	} catch (error) {
		console.error('Published data could not be read', path, error);
		return { kind: 'unavailable' };
	}
}

/** The published index, read and checked. One that can't be understood is as unusable as one that can't be read. */
export async function readPublishedIndex(storage: Storage | null): Promise<Published<ReleaseIndex>> {
	const read = await readPublished(storage, 'index.json');
	if (read.kind !== 'file') return read;
	try {
		return { kind: 'file', data: parseIndex(read.data), immutable: false };
	} catch (error) {
		console.error('The published index could not be understood', error);
		return { kind: 'unavailable' };
	}
}
