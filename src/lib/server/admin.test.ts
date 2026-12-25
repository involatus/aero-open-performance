import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { downloadRelease, verifyInstalled } from '../data/release.ts';
import { AdminError, deleteDraft, getDraft, latestIndex, listDrafts, listReleases, publish, publishedFile, restoreRelease, saveDraft, saveSettings } from './admin.ts';
import { fileStorage } from './storage/file.ts';
import { strongEtag } from './storage/vercel-blob.ts';
import { tableFingerprint } from '../data/table-check.ts';
import { AlreadyExists, VersionConflict, memoryStorage, type Storage } from './storage/index.ts';

const raw = (name: string) => JSON.parse(readFileSync(`aircraft-examples/${name}.json`, 'utf8'));
const NOW = Date.UTC(2026, 10, 6);
const ADMIN = 'admin@example.com';
const work = mkdtempSync(join(tmpdir(), 'aop-storage-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe.each([['memory', () => memoryStorage()], ['file', () => fileStorage(join(work, String(Math.random())))]] as Array<[string, () => Storage]>)('%s storage', (_n, make) => {
	let s: Storage;
	beforeEach(() => { s = make(); });
	it('stores and lists', async () => {
		await s.put('a/1.json', { x: 1 });
		await s.put('a/2.json', { x: 2 });
		await s.put('b/1.json', { x: 3 });
		expect(await s.list('a/')).toEqual(['a/1.json', 'a/2.json']);
		expect((await s.get('a/2.json'))?.data).toEqual({ x: 2 });
		expect(await s.get('missing.json')).toBeNull();
		await s.remove('a/1.json');
		expect(await s.list('a/')).toEqual(['a/2.json']);
	});
	it('refuses to overwrite when asked', async () => {
		await s.put('a.json', 1, { ifVersion: null });
		await expect(s.put('a.json', 2, { ifVersion: null })).rejects.toThrow(AlreadyExists);
	});
	it('refuses a stale version', async () => {
		const v1 = await s.put('a.json', 1);
		const v2 = await s.put('a.json', 2, { ifVersion: v1 });
		await expect(s.put('a.json', 3, { ifVersion: v1 })).rejects.toThrow(VersionConflict);
		await s.put('a.json', 3, { ifVersion: v2 });
		await expect(s.put('new.json', 3, { ifVersion: 'x' })).rejects.toThrow(VersionConflict);
	});
});

it('file storage cannot escape its folder', async () => {
	const s = fileStorage(join(work, 'jail'));
	await expect(s.put('../outside.json', 1)).rejects.toThrow('outside');
});

describe('drafts', () => {
	let s: Storage;
	beforeEach(() => { s = memoryStorage(); });
	it('creates, lists and records who changed it', async () => {
		await saveDraft(s, 'TEST-DR', { aircraft: raw('test-dr-style') }, ADMIN, NOW);
		expect((await listDrafts(s))[0]).toMatchObject({ id: 'TEST-DR', registration: 'TEST-DR', updatedBy: ADMIN });
	});
	it('keeps an unfinished draft', async () => {
		await saveDraft(s, 'NEW', { aircraft: { registration: 'HB-XXX' } }, ADMIN, NOW);
		expect((await getDraft(s, 'NEW')).data.aircraft).toEqual({ registration: 'HB-XXX' });
	});
	it('stops two people overwriting each other', async () => {
		const { version } = await saveDraft(s, 'A', { aircraft: {} }, ADMIN, NOW);
		await saveDraft(s, 'A', { aircraft: { a: 1 }, version }, 'first@example.com', NOW);
		await expect(saveDraft(s, 'A', { aircraft: { a: 2 }, version }, 'second@example.com', NOW)).rejects.toMatchObject({ status: 409 });
		expect((await getDraft(s, 'A')).data.aircraft).toEqual({ a: 1 });
	});
	it('won\'t replace an existing draft when creating', async () => {
		await saveDraft(s, 'A', { aircraft: {} }, ADMIN, NOW);
		await expect(saveDraft(s, 'A', { aircraft: {} }, ADMIN, NOW)).rejects.toThrow('already exists');
	});
	it('rejects unsafe names', async () => {
		for (const id of ['../x', 'a/b', '', '.hidden']) await expect(saveDraft(s, id, { aircraft: {} }, ADMIN, NOW)).rejects.toThrow(AdminError);
	});
});

describe('publishing', () => {
	let s: Storage;
	beforeEach(async () => {
		s = memoryStorage();
		await saveSettings(s, { operator: 'Test club' });
		await saveDraft(s, 'TEST-KF', { aircraft: raw('test-kitfox-style') }, ADMIN, NOW);
	});
	it('publishes a release pilots\' devices accept', async () => {
		const r = await publish(s, { notes: 'First' }, ADMIN, NOW);
		expect(r.ok).toBe(true);
		const index = await latestIndex(s);
		expect(index?.release).toBe(1);
		expect(index?.operator).toBe('Test club');
		const installed = await downloadRelease(index!, async (f) => (await publishedFile(s, f))!.data, NOW);
		expect(await verifyInstalled(installed)).toBe(true);
		expect((await listReleases(s))[0]).toMatchObject({ release: 1, publishedBy: ADMIN });
	});
	it('says for each draft whether pilots already have exactly this version', async () => {
		expect((await listDrafts(s))[0].published).toBeNull();
		await publish(s, {}, ADMIN, NOW);
		expect((await listDrafts(s))[0].published).toEqual({ release: 1, revision: 1, same: true });
		const changed = raw('test-kitfox-style');
		changed.type = 'Changed type';
		await saveDraft(s, 'TEST-KF', { aircraft: changed, version: (await getDraft(s, 'TEST-KF')).version }, ADMIN, NOW);
		expect((await listDrafts(s))[0].published).toEqual({ release: 1, revision: 1, same: false });
	});
	it('has no way past a failing check, and leaves pilots on the old release', async () => {
		await publish(s, {}, ADMIN, NOW);
		const bad = raw('test-kitfox-style');
		bad.handCases[0].expected.takeoff.total += 1;
		const { version } = await getDraft(s, 'TEST-KF');
		await saveDraft(s, 'TEST-KF', { aircraft: bad, version }, ADMIN, NOW);
		const r = await publish(s, { force: true } as never, ADMIN, NOW);
		expect(r.ok).toBe(false);
		expect((await latestIndex(s))?.release).toBe(1);
		expect(await s.list('published/releases/2')).toEqual([]);
	});
	it('publishes the Operator rules with the release, checked against every aircraft when they change', async () => {
		await saveDraft(s, 'TEST-DR', { aircraft: raw('test-dr-style') }, ADMIN, NOW);
		await publish(s, {}, ADMIN, NOW);
		const rules = { aboveTable: { takeoffPercentPer1000ft: 10, landingPercentPer1000ft: 5, alertAboveM: 500 } };
		await expect(saveSettings(s, { operator: 'Test club', operatorRules: { aboveTable: { takeoffPercentPer1000ft: -1 } } as never })).rejects.toThrow('Operator rules are not valid');
		await saveSettings(s, { operator: 'Test club', operatorRules: rules });
		const partial = await publish(s, { include: ['TEST-KF'] }, ADMIN, NOW + 1);
		expect(partial.ok).toBe(false);
		if (!partial.ok) expect(partial.problems.join()).toContain('Publish all aircraft together');
		// A hand-calculated case that expected no result above the table now gets one, so it must be redone first.
		const stale = await publish(s, { include: ['TEST-KF', 'TEST-DR'] }, ADMIN, NOW + 2);
		if (!stale.ok) expect(stale.problems.join()).toContain('dr-outside, takeoff.status: expected noResult, got ok');
		else throw new Error('should not publish');
		await deleteDraft(s, 'TEST-DR');
		const all = await publish(s, { include: ['TEST-KF'] }, ADMIN, NOW + 3);
		if (!all.ok) throw new Error(all.problems.join('\n')); expect(all.changes).toContainEqual({ registration: 'All aircraft', text: 'Operator rules changed' });
		expect((await latestIndex(s))?.operatorRules).toEqual(rules);
		// The aircraft files stay as they were, so pilots' copies still match their checksums.
		expect((await listDrafts(s))[0].published?.same).toBe(true);
	});
	it('publishes the Operator logo with the release, and refuses one that is not an image', async () => {
		const light = 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 1"><rect width="4" height="1"/></svg>');
		await expect(saveSettings(s, { operator: 'Test club', logo: { light: 'data:image/png;base64,AAAA' } })).rejects.toThrow('logo is not valid');
		expect(await saveSettings(s, { operator: 'Test club', logo: { light } })).toEqual({ operator: 'Test club', logo: { light } });
		const r = await publish(s, {}, ADMIN, NOW);
		if (!r.ok) throw new Error(r.problems.join('\n'));
		expect((await latestIndex(s))?.logo).toEqual({ light });
		await saveSettings(s, { operator: 'Test club' });
		const next = await publish(s, {}, ADMIN, NOW + 1);
		if (!next.ok) throw new Error(next.problems.join('\n'));
		expect(next.changes).toContainEqual({ registration: 'Test club', text: 'Logo removed' });
	});
	it('publishes the report address with the release, and refuses one that is not an address', async () => {
		await expect(saveSettings(s, { operator: 'Test club', reportEmail: 'reports at club' })).rejects.toThrow('The report address reports at club is not an email address.');
		expect(await saveSettings(s, { operator: 'Test club', reportEmail: ' reports@club.example ' })).toEqual({ operator: 'Test club', reportEmail: 'reports@club.example' });
		const r = await publish(s, {}, ADMIN, NOW);
		if (!r.ok) throw new Error(r.problems.join('\n'));
		const index = await latestIndex(s);
		expect(index?.reportEmail).toBe('reports@club.example');
		expect(index?.formatVersion).toBe('0.7.0');
		await saveSettings(s, { operator: 'Test club', reportEmail: '' });
		const next = await publish(s, {}, ADMIN, NOW + 1);
		if (!next.ok) throw new Error(next.problems.join('\n'));
		// The change list is shown to pilots, so it names the change without the address.
		expect(next.changes).toContainEqual({ registration: 'Test club', text: 'Report address removed' });
		expect((await latestIndex(s))?.formatVersion).toBe('0.1.0');
	});
	it('needs the Operator name', async () => {
		const empty = memoryStorage();
		await saveDraft(empty, 'TEST-KF', { aircraft: raw('test-kitfox-style') }, ADMIN, NOW);
		const r = await publish(empty, {}, ADMIN, NOW);
		expect(r.ok).toBe(false);
		await expect(saveSettings(empty, { operator: ' ' })).rejects.toThrow('Operator');
	});
	it('real aircraft need every table compared with the manual', async () => {
		const real = raw('test-kitfox-style'); real.fictional = false;
		const { version } = await getDraft(s, 'TEST-KF');
		const saved = await saveDraft(s, 'TEST-KF', { aircraft: real, version }, ADMIN, NOW);
		const none = await publish(s, {}, ADMIN, NOW);
		if (!none.ok) expect(none.problems.join()).toContain('not yet compared with the manual');
		else throw new Error('should not publish');
		for (const table of Object.values(real.tables) as any[]) table.checked = { by: ADMIN, date: '2026-11-08', fingerprint: tableFingerprint(table) };
		await saveDraft(s, 'TEST-KF', { aircraft: real, version: saved.version }, ADMIN, NOW);
		expect((await publish(s, {}, ADMIN, NOW)).ok).toBe(true);
	});
	it('numbers releases upward and never overwrites one', async () => {
		await publish(s, {}, ADMIN, NOW);
		const first = await s.get('published/releases/1/TEST-KF.json');
		await publish(s, {}, ADMIN, NOW + 1);
		expect((await latestIndex(s))?.release).toBe(2);
		expect((await s.get('published/releases/1/TEST-KF.json'))?.version).toBe(first?.version);
	});
	it('withdraws an aircraft with a required reason', async () => {
		await publish(s, {}, ADMIN, NOW);
		const noReason = await publish(s, { withdraw: { 'TEST-KF': ' ' } }, ADMIN, NOW);
		expect(noReason.ok).toBe(false);
		expect((await publish(s, { withdraw: { 'TEST-KF': 'Data error' } }, ADMIN, NOW)).ok).toBe(true);
		expect((await latestIndex(s))?.aircraft[0].withdrawn?.reason).toBe('Data error');
	});
	it('undoes by republishing an earlier version under a new number', async () => {
		await publish(s, {}, ADMIN, NOW);
		const changed = raw('test-kitfox-style'); changed.revision = 2;
		const { version } = await getDraft(s, 'TEST-KF');
		await saveDraft(s, 'TEST-KF', { aircraft: changed, version }, ADMIN, NOW);
		await publish(s, {}, ADMIN, NOW);
		await restoreRelease(s, 1, 'TEST-KF', ADMIN, NOW);
		expect((await publish(s, {}, ADMIN, NOW)).ok).toBe(true);
		const index = await latestIndex(s);
		expect(index?.release).toBe(3);
		expect(index?.aircraft[0].revision).toBe(1);
	});
	it('leaves pilots on the old release if writing fails part-way', async () => {
		await publish(s, {}, ADMIN, NOW);
		const { version } = await getDraft(s, 'TEST-KF');
		await saveDraft(s, 'TEST-KF', { aircraft: { ...raw('test-kitfox-style'), revision: 2 }, version }, ADMIN, NOW);
		const failing: Storage = { ...s, put: async (path, data, o) => { if (path === 'published/index.json') throw new Error('storage down'); return s.put(path, data, o); } };
		await expect(publish(failing, {}, ADMIN, NOW)).rejects.toThrow('storage down');
		expect((await latestIndex(s))?.release).toBe(1);
	});
	describe('after a publish that failed part-way', () => {
		const indexDown = (): Storage => ({ ...s, put: async (path, data, o) => { if (path === 'published/index.json') throw new Error('storage down'); return s.put(path, data, o); } });
		const revise = async (revision: number) => {
			const { version } = await getDraft(s, 'TEST-KF');
			await saveDraft(s, 'TEST-KF', { aircraft: { ...raw('test-kitfox-style'), revision }, version }, ADMIN, NOW);
		};
		beforeEach(async () => {
			await publish(s, {}, ADMIN, NOW);
			await revise(2);
			await expect(publish(indexDown(), {}, ADMIN, NOW)).rejects.toThrow('storage down');
		});
		it('the same publish goes through under the same number, reusing the files left behind', async () => {
			expect(await publishedFile(s, 'releases/2/TEST-KF.json')).not.toBeNull();
			const r = await publish(s, {}, ADMIN, NOW);
			expect(r).toMatchObject({ ok: true, release: 2 });
			expect((await latestIndex(s))?.release).toBe(2);
		});
		it('a changed draft takes the next number, and the file left behind is never replaced', async () => {
			const left = await publishedFile(s, 'releases/2/TEST-KF.json');
			await revise(3);
			const r = await publish(s, {}, ADMIN, NOW);
			expect(r).toMatchObject({ ok: true, release: 3 });
			const index = await latestIndex(s);
			expect(index?.release).toBe(3);
			expect(index?.aircraft.find((a) => a.registration === 'TEST-KF')?.revision).toBe(3);
			expect(await publishedFile(s, 'releases/2/TEST-KF.json')).toEqual(left);
			expect((await listReleases(s)).map((h) => h.release).sort()).toEqual([1, 3]);
		});
		it('several failures in a row are all passed', async () => {
			for (const revision of [3, 4, 5, 6, 7, 8]) {
				await revise(revision);
				await expect(publish(indexDown(), {}, ADMIN, NOW)).rejects.toThrow('storage down');
			}
			await revise(9);
			expect(await publish(s, {}, ADMIN, NOW)).toMatchObject({ ok: true, release: 9 });
		});
		it('a storage that never accepts a file ends in a refusal, with pilots on the old release', async () => {
			await revise(3);
			const never: Storage = { ...s, put: async (path, data, o) => { if (path.startsWith('published/releases/')) throw new AlreadyExists(path); return s.put(path, data, o); }, get: async (path) => (path.startsWith('published/releases/') ? null : s.get(path)) as never };
			await expect(publish(never, {}, ADMIN, NOW)).rejects.toMatchObject({ status: 409 });
			expect((await latestIndex(s))?.release).toBe(1);
		});
	});
	it('exposes only published files to the public route', async () => {
		await publish(s, {}, ADMIN, NOW);
		expect(await publishedFile(s, 'index.json')).not.toBeNull();
		expect(await publishedFile(s, 'releases/1/TEST-KF.json')).not.toBeNull();
		for (const path of ['../settings.json', 'settings.json', '../drafts/TEST-KF.json', 'releases/1/../../../drafts/TEST-KF.json', 'history/1.json']) expect(await publishedFile(s, path)).toBeNull();
	});
	it('publishes only the chosen aircraft, while another draft is unfinished', async () => {
		await saveDraft(s, 'HB-WIP', { aircraft: { registration: 'HB-WIP' } }, ADMIN, NOW);
		const all = await publish(s, {}, ADMIN, NOW);
		expect(all.ok).toBe(false);
		const chosen = await publish(s, { include: ['TEST-KF'] }, ADMIN, NOW);
		expect(chosen.ok).toBe(true);
		expect((await latestIndex(s))?.aircraft.map((e) => e.registration)).toEqual(['TEST-KF']);
	});
	it('keeps aircraft that weren\'t chosen exactly as pilots have them, including withdrawals', async () => {
		await saveDraft(s, 'TEST-DR', { aircraft: raw('test-dr-style') }, ADMIN, NOW);
		await publish(s, {}, ADMIN, NOW);
		const first = await latestIndex(s);
		const kf = first!.aircraft.find((e) => e.registration === 'TEST-KF')!;
		const changed = raw('test-dr-style'); changed.revision = 2;
		const { version } = await getDraft(s, 'TEST-DR');
		await saveDraft(s, 'TEST-DR', { aircraft: changed, version }, ADMIN, NOW);
		expect((await publish(s, { include: ['TEST-DR'] }, ADMIN, NOW)).ok).toBe(true);
		const second = await latestIndex(s);
		expect(second!.aircraft.find((e) => e.registration === 'TEST-KF')).toEqual(kf);
		expect(second!.aircraft.find((e) => e.registration === 'TEST-DR')?.revision).toBe(2);
		const installed = await downloadRelease(second!, async (f) => (await publishedFile(s, f))!.data, NOW);
		expect(await verifyInstalled(installed)).toBe(true);
		await publish(s, { include: [], withdraw: { 'TEST-KF': 'Data error' } }, ADMIN, NOW);
		await publish(s, { include: ['TEST-DR'] }, ADMIN, NOW);
		expect((await latestIndex(s))!.aircraft.find((e) => e.registration === 'TEST-KF')?.withdrawn?.reason).toBe('Data error');
	});
	it('keeps a published aircraft for pilots when its draft is deleted; only a withdrawal removes it', async () => {
		await publish(s, {}, ADMIN, NOW);
		await deleteDraft(s, 'TEST-KF');
		await saveDraft(s, 'TEST-DR', { aircraft: raw('test-dr-style') }, ADMIN, NOW);
		await publish(s, { include: ['TEST-DR'] }, ADMIN, NOW);
		expect((await latestIndex(s))?.aircraft.map((e) => e.registration).sort()).toEqual(['TEST-DR', 'TEST-KF']);
	});
	it('removes a draft without touching what was published', async () => {
		await publish(s, {}, ADMIN, NOW);
		await deleteDraft(s, 'TEST-KF');
		expect(await listDrafts(s)).toEqual([]);
		expect(await publishedFile(s, 'releases/1/TEST-KF.json')).not.toBeNull();
	});
});

describe('Vercel Blob versions', () => {
	it('treats a compressed file\'s weak tag as the same version', () => {
		expect(strongEtag('W/"d2ed81b4325cd35f970fadf74f2d8199"')).toBe('"d2ed81b4325cd35f970fadf74f2d8199"');
		expect(strongEtag('"21bd2987"')).toBe('"21bd2987"');
	});
});
