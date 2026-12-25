import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { handleAdminRequest } from '../server/admin-requests.ts';
import { memoryStorage, type Storage } from '../server/storage/index.ts';
import { sectionStatus, type Check } from '../data/publish-checks.ts';
import { newTable } from './table-grid.ts';
import { AdminSession, type AdminApi } from './session.svelte.ts';

const raw = (name: string) => JSON.parse(readFileSync(`aircraft-examples/${name}.json`, 'utf8'));

/** The second adapter: the real admin requests on storage in memory, with the session cookie kept as a browser would. */
function server(storage: Storage = memoryStorage()) {
	let cookie: string | undefined;
	const calls: string[] = [];
	let failing: string | null = null;
	const api: AdminApi = async (action, body = {}) => {
		calls.push(action);
		if (failing === action) throw new Error('The server could not be reached.');
		const reply = await handleAdminRequest({ action, ...structuredClone(body) }, { storage, password: 'correct horse', sessionCookie: cookie, now: Date.UTC(2026, 11, 25), version: 'test', updateAvailable: async () => null });
		if (reply.session && 'set' in reply.session) cookie = reply.session.set as string;
		if (reply.session && 'clear' in reply.session) cookie = undefined;
		if (reply.status >= 400) throw new Error((reply.body as { error?: string }).error ?? 'That didn\'t work.');
		return JSON.parse(JSON.stringify(reply.body));
	};
	return { api, calls, fail: (action: string | null) => { failing = action; } };
}
async function signedIn(storage?: Storage) {
	const s = server(storage);
	let opened = 0;
	const session = new AdminSession(s.api, () => { opened++; });
	await session.start();
	await session.signIn('Anna', 'correct horse');
	return { session, ...s, opened: () => opened };
}

describe('signing in', () => {
	it('starts signed out, and reads what is published only once signed in', async () => {
		const s = server();
		const session = new AdminSession(s.api);
		await session.start();
		expect(session.status).toMatchObject({ configured: true, signedIn: false });
		expect(session.overview).toBeNull();
		expect(await session.signIn('Anna', 'wrong')).toBe(false);
		expect(session.message).toContain('password');
		expect(session.overview).toBeNull();
		expect(await session.signIn('Anna', 'correct horse')).toBe(true);
		expect(session.status).toMatchObject({ signedIn: true, name: 'Anna' });
		expect(session.overview?.drafts).toEqual([]);
		expect(session.working).toBe(false);
	});
	it('says so when the server can\'t be reached at the start', async () => {
		const s = server();
		s.fail('status');
		const session = new AdminSession(s.api);
		await session.start();
		expect(session.message).toBe('The server could not be reached.');
	});
});

describe('drafts', () => {
	let t: Awaited<ReturnType<typeof signedIn>>;
	beforeEach(async () => { t = await signedIn(); });

	it('adds a blank aircraft, saves it and opens it', async () => {
		expect(await t.session.createAircraft(' ', '')).toBe(false);
		expect(t.session.message).toBe('Enter a registration first.');
		expect(await t.session.createAircraft(' HB-NEW ', '')).toBe(true);
		expect(t.session.editing).toMatchObject({ id: 'HB-NEW', aircraft: { registration: 'HB-NEW' } });
		expect(t.session.dirty).toBe(false);
		expect(t.opened()).toBe(1);
		expect(t.session.overview?.drafts.map((d) => d.id)).toEqual(['HB-NEW']);
	});
	it('imports a file as a draft, and explains one it can\'t read', async () => {
		expect(await t.session.importDraft('{ not json')).toBe(false);
		expect(t.session.message).toBe('That file isn\'t valid JSON.');
		expect(await t.session.importDraft('{}')).toBe(false);
		expect(t.session.message).toBe('That file has no registration.');
		expect(await t.session.importDraft(JSON.stringify(raw('test-kitfox-style')))).toBe(true);
		expect(t.session.message).toBe('Imported TEST-KF as a draft.');
		expect(t.session.editing).toBeNull();
	});
	it('copies another draft as an independent aircraft', async () => {
		await t.session.importDraft(JSON.stringify(raw('test-kitfox-style')));
		await t.session.createAircraft('HB-TWO', 'TEST-KF');
		expect(t.session.editing?.aircraft).toMatchObject({ registration: 'HB-TWO', type: raw('test-kitfox-style').type });
	});
	it('tracks unsaved changes, and saves under the version it read', async () => {
		await t.session.importDraft(JSON.stringify(raw('test-kitfox-style')));
		await t.session.openDraft('TEST-KF');
		const version = t.session.editing!.version;
		t.session.editing!.aircraft.type = 'Changed';
		t.session.touch();
		expect(t.session.dirty).toBe(true);
		expect(await t.session.save()).toBe(true);
		expect(t.session).toMatchObject({ dirty: false, message: 'Saved.' });
		expect(t.session.editing!.version).not.toBe(version);
		await t.session.close();
		await t.session.openDraft('TEST-KF');
		expect(t.session.editing!.aircraft.type).toBe('Changed');
	});
	it('keeps the changes when saving fails, such as when someone else saved first', async () => {
		await t.session.importDraft(JSON.stringify(raw('test-kitfox-style')));
		await t.session.openDraft('TEST-KF');
		t.session.editing!.version = 'stale';
		t.session.touch();
		expect(await t.session.save()).toBe(false);
		expect(t.session.dirty).toBe(true);
		expect(t.session.message).not.toBe('');
		expect(t.session.editing).not.toBeNull();
	});
	it('asks before discarding unsaved changes, and goes back at once without any', async () => {
		await t.session.importDraft(JSON.stringify(raw('test-kitfox-style')));
		await t.session.openDraft('TEST-KF');
		await t.session.close();
		expect(t.session.editing).toBeNull();
		await t.session.openDraft('TEST-KF');
		t.session.editing!.aircraft.type = 'Discarded';
		t.session.touch();
		await t.session.close();
		expect(t.session).toMatchObject({ confirmDiscard: true, dirty: true });
		expect(t.session.editing).not.toBeNull();
		await t.session.close();
		expect(t.session).toMatchObject({ confirmDiscard: false, dirty: false, editing: null });
		await t.session.openDraft('TEST-KF');
		expect(t.session.editing!.aircraft.type).not.toBe('Discarded');
	});
	it('deletes a draft only on the second tap', async () => {
		await t.session.importDraft(JSON.stringify(raw('test-kitfox-style')));
		await t.session.removeDraft('TEST-KF');
		expect(t.session.confirmDelete).toBe('TEST-KF');
		expect(t.session.overview?.drafts).toHaveLength(1);
		await t.session.removeDraft('TEST-KF');
		expect(t.session.confirmDelete).toBeNull();
		expect(t.session.overview?.drafts).toEqual([]);
	});
});

describe('publishing', () => {
	let t: Awaited<ReturnType<typeof signedIn>>;
	beforeEach(async () => {
		t = await signedIn();
		await t.session.saveSettings({ operator: 'Test club' });
		await t.session.importDraft(JSON.stringify(raw('test-kitfox-style')));
	});

	it('names the next release, publishes it, and says what pilots get', async () => {
		expect(t.session.nextRelease).toBe(1);
		expect(t.session.published('TEST-KF')).toBeUndefined();
		expect(await t.session.publish({ notes: 'First', include: ['TEST-KF'] })).toBe(true);
		expect(t.session.message).toBe('Published Release 1. Pilots see it when they next check for new data.');
		expect(t.session.nextRelease).toBe(2);
		expect(t.session.published('TEST-KF')).toMatchObject({ registration: 'TEST-KF' });
		expect(t.session.withdrawable).toEqual(['TEST-KF']);
	});
	it('lists what stops a publish, and publishes nothing', async () => {
		await t.session.createAircraft('HB-NEW', '');
		await t.session.close();
		expect(await t.session.publish({ notes: '', include: ['HB-NEW'] })).toBe(false);
		expect(t.session.message).toBe('Nothing was published. Fix these first:');
		expect(t.session.problems.length).toBeGreaterThan(0);
		expect(t.session.nextRelease).toBe(1);
		// The next action clears them.
		await t.session.reload();
		expect(t.session).toMatchObject({ problems: [], message: 'Reloaded.' });
	});
	it('withdraws an aircraft with a reason, after which pilots no longer have it', async () => {
		await t.session.publish({ notes: '', include: ['TEST-KF'] });
		expect(await t.session.publish({ notes: '', withdraw: { registration: 'TEST-KF', reason: ' ' }, include: [] })).toBe(false);
		expect(await t.session.publish({ notes: '', withdraw: { registration: 'TEST-KF', reason: 'Data error' }, include: [] })).toBe(true);
		expect(t.session.published('TEST-KF')).toBeUndefined();
	});
	it('turns a published aircraft back into the draft', async () => {
		await t.session.publish({ notes: '', include: ['TEST-KF'] });
		expect(await t.session.restore(1, 'TEST-KF')).toBe(true);
		expect(t.session.message).toBe('TEST-KF from Release 1 is now the draft. Publish to make it a new release.');
		expect(await t.session.restore(9, 'TEST-KF')).toBe(false);
		expect(t.session.message).toContain('does not hold');
	});
	it('reads the saved settings back after saving them', async () => {
		expect(t.session.overview?.settings.operator).toBe('Test club');
		expect(t.session.message).toBe('Imported TEST-KF as a draft.');
		expect(await t.session.saveSettings({ operator: '  Other club ' })).toBe(true);
		expect(t.session.overview?.settings.operator).toBe('Other club');
	});
});

describe('the editor\'s sections and new tables', () => {
	const check = (section: string, status: Check['status']): Check => ({ id: section, group: 'Aircraft data', label: '', section, status, problems: [] });
	it('colours a section by the checks it fixes', () => {
		const checks = [check('Fuel', 'pass'), check('Fuel', 'fail'), check('Load', 'pass'), check('Limits', 'blocked'), check('Limits', 'pass')];
		expect(['Fuel', 'Load', 'Limits', 'Notes'].map((s) => sectionStatus(checks, s))).toEqual(['fail', 'pass', 'blocked', 'none']);
		expect(sectionStatus(undefined, 'Fuel')).toBe('none');
	});
	it('starts a table as altitude by temperature with blank cells and the given source', () => {
		const table = newTable('poh');
		expect(table.axes.map((a) => [a.input, a.values.length])).toEqual([['pressureAltitude', 2], ['temperature', 2]]);
		expect(table.outputs).toEqual({ total: [[null, null], [null, null]] });
		expect(table.source).toBe('poh');
	});
});
