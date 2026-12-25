/** What the admin GUI can do. Separate from the framework, so every rule can be tested. */
import { draftId } from '../admin/editing.ts';
import { formatIsReadable } from '../aircraft/validate.ts';
import { sameRules } from '../aircraft/operator-rules.ts';
import { buildRelease, nextReleaseNumber, type DraftInput } from '../data/build-release.ts';
import { checkProfile, type OperatorProfile } from '../data/operator-profile.ts';
import { unusualValues } from '../data/publish-checks.ts';
import { parseIndex, type Change, type ReleaseIndex } from '../data/release.ts';
import { sha256 } from '../data/canonical.ts';
import { validateAircraft } from '../aircraft/validate.ts';
import { AlreadyExists, VersionConflict, type Storage } from './storage/index.ts';

export type Draft = { aircraft: unknown; updatedBy: string; updatedAt: string };
/** The admin area's Settings are the whole Operator profile. A setting left empty is removed with the next release. */
export type Settings = OperatorProfile;
export class AdminError extends Error {
	constructor(public status: number, message: string) { super(message); }
}

const INDEX = 'published/index.json';
const SETTINGS = 'settings.json';
const draftPath = (id: string) => {
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) throw new AdminError(400, 'That aircraft name can only use letters, numbers, dots, dashes and underscores.');
	return `drafts/${id}.json`;
};

export async function getSettings(s: Storage): Promise<Settings> {
	return (await s.get<Settings>(SETTINGS))?.data ?? { operator: '' };
}
/** Operator Rules, the logo and the report address reach pilots only with the next release. */
export async function saveSettings(s: Storage, settings: Settings) {
	const checked = checkProfile(settings);
	if (!checked.ok) throw new AdminError(400, checked.problem);
	await s.put(SETTINGS, checked.profile);
	return checked.profile;
}

export async function latestIndex(s: Storage): Promise<ReleaseIndex | null> {
	const stored = await s.get(INDEX);
	return stored ? parseIndex(stored.data) : null;
}

/** Where pilots' copy of a draft's aircraft came from, and whether the draft is still exactly that. */
export type PublishedState = { release: number; revision: number; same: boolean } | null;

export async function listDrafts(s: Storage) {
	const paths = await s.list('drafts/'), index = await latestIndex(s);
	const out = [];
	for (const path of paths) {
		const stored = await s.get<Draft>(path);
		if (!stored) continue;
		const a = stored.data.aircraft as { registration?: string; type?: string; revision?: number } | null;
		const live = index?.aircraft.find((e) => e.registration === a?.registration && !e.withdrawn);
		// The index holds each file's checksum, so no published file needs reading. Its path names the release it came from.
		const published: PublishedState = live?.file && live.sha256
			? { release: Number(/releases\/(\d+)\//.exec(live.file)?.[1] ?? index!.release), revision: live.revision, same: (await sha256(stored.data.aircraft)) === live.sha256 }
			: null;
		out.push({ id: path.slice('drafts/'.length, -'.json'.length), registration: a?.registration ?? '', type: a?.type ?? '', revision: a?.revision ?? null, updatedBy: stored.data.updatedBy, updatedAt: stored.data.updatedAt, published });
	}
	return out;
}

export async function getDraft(s: Storage, id: string) {
	const stored = await s.get<Draft>(draftPath(id));
	if (!stored) throw new AdminError(404, 'That draft does not exist.');
	return stored;
}

/** A second person's save can't silently replace a first: `version` must still match. */
export async function saveDraft(s: Storage, id: string, body: { aircraft: unknown; version?: string | null }, admin: string, now: number) {
	if (body?.aircraft === undefined) throw new AdminError(400, 'The draft has no aircraft.');
	const draft: Draft = { aircraft: body.aircraft, updatedBy: admin, updatedAt: new Date(now).toISOString() };
	try {
		return { version: await s.put(draftPath(id), draft, { ifVersion: body.version === undefined ? null : body.version }) };
	} catch (error) {
		if (error instanceof VersionConflict) throw new AdminError(409, 'Someone else changed this draft. Reload it before saving, so their changes aren\'t lost.');
		if (error instanceof AlreadyExists) throw new AdminError(409, 'A draft with that name already exists.');
		throw error;
	}
}

export async function deleteDraft(s: Storage, id: string) {
	await s.remove(draftPath(id));
}

export { unusualValues, validateAircraft };

/**
 * Publishing a chosen set of drafts: aircraft already published but not chosen carry over unchanged,
 * and an aircraft only leaves pilots' devices by being withdrawn with a reason.
 * Publishing writes every aircraft file first and the index last. Pilots only ever follow
 * the index, so a failure part-way leaves the previous release in force.
 */
export async function publish(s: Storage, request: { notes?: string; withdraw?: Record<string, string>; include?: string[] }, admin: string, now: number) {
	const previous = await s.get(INDEX);
	const previousIndex = previous ? parseIndex(previous.data) : null;
	const settings = await getSettings(s);
	const drafts: DraftInput[] = [];
	for (const path of await s.list('drafts/')) {
		const stored = await s.get<Draft>(path);
		const name = path.slice('drafts/'.length, -'.json'.length);
		// Only the chosen drafts are checked and published. Without a choice, all of them are.
		if (Array.isArray(request?.include) && !request.include.includes(name)) continue;
		if (stored) drafts.push({ name, data: stored.data.aircraft });
	}
	// Changed rules apply to every aircraft, so every one is checked with them before pilots get them.
	if (previousIndex && !sameRules(previousIndex.operatorRules, settings.operatorRules) && Array.isArray(request?.include)) {
		const all = (await s.list('drafts/')).map((path) => path.slice('drafts/'.length, -'.json'.length));
		if (all.some((name) => !request.include!.includes(name))) return { ok: false as const, problems: ['The Operator rules changed. Publish all aircraft together, so each one is checked with the new rules.'] };
	}
	const written = await writeRelease(s, nextReleaseNumber(previousIndex), (release) => buildRelease({ drafts, previous: previousIndex, release, profile: settings, notes: request?.notes, withdraw: request?.withdraw, carryOver: true, now }));
	if (!written.ok) return written;
	const { release, built } = written;
	try {
		await s.put(INDEX, built.index, { ifVersion: previous?.version ?? null });
	} catch (error) {
		if (error instanceof VersionConflict || error instanceof AlreadyExists) throw new AdminError(409, 'Someone else published at the same time. Nothing changed for pilots. Try again.');
		throw error;
	}
	await s.put(`history/${release}.json`, { release, publishedBy: admin, published: built.index.published, changes: built.changes, notes: built.index.notes ?? null });
	return { ok: true as const, release, changes: built.changes, index: built.index };
}

type Built = Awaited<ReturnType<typeof buildRelease>>;

/**
 * Writes a release's aircraft files under the first number that is free for them, and says which number that was.
 * A publish that failed part-way leaves files under its number that no index names. A file that is the same is
 * reused; a different one is never replaced, as another publish may be about to name it, so the next number is taken.
 * The index is not written here: until it is, pilots stay on the previous release.
 */
async function writeRelease(s: Storage, first: number, build: (release: number) => Promise<Built>): Promise<{ ok: true; release: number; built: Extract<Built, { ok: true }> } | Extract<Built, { ok: false }>> {
	// Each number left behind is passed once, so this ends; the limit only guards against a storage that never accepts.
	for (let release = first; release < first + 50; release++) {
		const built = await build(release);
		if (!built.ok) return built;
		if (await writeReleaseFiles(s, built.files)) return { ok: true, release, built };
	}
	throw new AdminError(409, 'Someone else published at the same time. Nothing changed for pilots. Try again.');
}

/** False when a different file already has one of the paths. */
async function writeReleaseFiles(s: Storage, files: Array<{ path: string; data: unknown }>): Promise<boolean> {
	for (const file of files) {
		try {
			await s.put(`published/${file.path}`, file.data, { ifVersion: null });
		} catch (error) {
			if (!(error instanceof AlreadyExists)) throw error;
			const existing = await s.get(`published/${file.path}`);
			if (!existing || (await sha256(existing.data)) !== (await sha256(file.data))) return false;
		}
	}
	return true;
}

export async function listReleases(s: Storage) {
	const out = [];
	for (const path of await s.list('history/')) {
		const stored = await s.get<{ release: number; publishedBy: string; published: string; changes: Change[]; notes: string | null }>(path);
		if (stored) out.push(stored.data);
	}
	return out.sort((a, b) => b.release - a.release);
}

/** Undo: turns a published file back into a draft, to republish under a new number. */
export async function restoreRelease(s: Storage, release: number, registration: string, admin: string, now: number) {
	const name = `${encodeURIComponent(registration)}.json`;
	const stored = await s.get(`published/releases/${Number(release)}/${name}`);
	if (!stored) throw new AdminError(404, 'That release does not hold this aircraft.');
	const id = draftId(registration);
	const current = await s.get<Draft>(draftPath(id));
	return saveDraft(s, id, { aircraft: stored.data, version: current?.version ?? null }, admin, now);
}

/** Public read for pilots' devices. Only the published folder is reachable. */
export async function publishedFile(s: Storage, path: string) {
	if (path !== 'index.json' && !/^releases\/\d+\/[A-Za-z0-9._%-]+\.json$/.test(path)) return null;
	return s.get(`published/${path}`);
}

export { formatIsReadable };
