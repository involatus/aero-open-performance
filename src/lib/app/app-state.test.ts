import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AppState, type DeviceStore } from './app-state.svelte.ts';
import { newCalculation, setByPilot, toInput } from './calculation.ts';
import { calculate } from '../engine/index.ts';
import type { StoredReport } from '../report/report.ts';

/** The second adapter: device storage in memory, and published files from the repo's demo release. */
function memory(fail: (key: string) => boolean = () => false): DeviceStore & { map: Map<string, unknown> } {
	const map = new Map<string, unknown>();
	return {
		map,
		async get(key) { return structuredClone(map.get(key)) as never; },
		async set(key, value) { if (fail(key)) throw new Error('disk full'); map.set(key, structuredClone(value)); },
		async del(key) { map.delete(key); }
	};
}
const demo: typeof fetch = async (url) => {
	const path = String(url);
	if (path.startsWith('/api/data/')) return new Response('null', { status: 200 });
	try { return new Response(readFileSync(`static${path}`, 'utf8'), { status: 200 }); } catch { return new Response('', { status: 404 }); }
};
const NOW = Date.UTC(2026, 10, 8);
const device = (store = memory(), fetch = demo) => ({ store, fetch, online: () => true, now: () => NOW });

describe('app state on a device', () => {
	it('installs the data on first launch, and checks it on the next start', async () => {
		const store = memory();
		const first = new AppState(device(store));
		await first.load();
		await first.check();
		expect(first.data?.aircraft.length).toBeGreaterThan(0);
		const second = new AppState(device(store));
		await second.load();
		expect(second.data?.index.release).toBe(first.data?.index.release);
		expect(await second.dataStillValid()).toBe(true);
	});
	it('keeps the last verified data when a download fails', async () => {
		const store = memory();
		const app = new AppState(device(store));
		await app.load(); await app.check();
		const broken = new AppState(device(store, async () => new Response('', { status: 500 })));
		await broken.load();
		await broken.check(true);
		expect(broken.updateError).toBeTruthy();
		expect(broken.data?.index.release).toBe(app.data?.index.release);
	});
	it('never takes the bundled data for the Operator\'s when the published data can\'t be read', async () => {
		// The server answers 503 for a storage fault, and "null" only when nothing is published.
		const asked: string[] = [];
		const faulty: typeof fetch = async (url, init) => {
			asked.push(String(url));
			return String(url).startsWith('/api/data/') ? new Response('{"error":"unavailable"}', { status: 503 }) : demo(url, init);
		};
		const fresh = new AppState(device(memory(), faulty));
		await fresh.load(); await fresh.check();
		expect(fresh.data).toBeNull();
		expect(fresh.updateError).toContain('Could not download');
		expect(asked).toEqual(['/api/data/index.json']);
	});
	it('asks for a file whose name needs encoding by its encoded name', async () => {
		const asked: string[] = [];
		const app = new AppState(device(memory(), async (url) => { asked.push(String(url)); return new Response('', { status: 404 }); }));
		await expect((app as unknown as { getJson: (file: string) => Promise<unknown> }).getJson('releases/3/D%20EABC.json')).rejects.toThrow('Could not download');
		expect(asked).toEqual(['/api/data/releases/3/D%2520EABC.json', '/data/releases/3/D%2520EABC.json']);
	});
	it('refuses damaged data on the device', async () => {
		const store = memory();
		const app = new AppState(device(store));
		await app.load(); await app.check();
		const stored = store.map.get('data-release-v1') as { aircraft: { revision: number }[] };
		stored.aircraft[0].revision += 1;
		const again = new AppState(device(store, async () => new Response('', { status: 500 })));
		await again.load();
		expect(again.data).toBeNull();
		expect(again.dataProblem).toContain('damaged');
	});
	it('leaves nothing behind when a Report can\'t be saved', async () => {
		const store = memory((key) => key === 'reports-v1');
		const app = new AppState(device(store));
		await app.load();
		const report = { id: 'r1', created: NOW, delivery: 'notSent' } as unknown as StoredReport;
		await expect(app.addReport(report, new Blob(['pdf']))).rejects.toThrow('disk full');
		expect(app.reports).toEqual([]);
		expect(store.map.has('report-pdf:r1')).toBe(false);
	});
	it('opens and closes tabs, keeping a sensible tab in view', async () => {
		const app = new AppState(device());
		await app.load(); await app.check();
		const a = app.aircraft[0];
		for (const id of ['t1', 't2', 't3']) app.addTab(newCalculation(a, id, NOW));
		expect(app.current).toBe(2);
		app.current = 1;
		app.closeTab(0);
		expect(app.tabs[app.current].id).toBe('t2');
		app.closeTab(app.current);
		expect(app.tabs.map((t) => t.id)).toEqual(['t3']);
		expect(app.current).toBe(0);
		app.closeTab(0);
		expect(app.tabs).toEqual([]);
		expect(app.current).toBe(0);
	});
	it('makes a Report and its PDF from the current data, and saves nothing on damaged data', async () => {
		const store = memory();
		const app = new AppState(device(store));
		await app.load(); await app.check();
		const a = app.aircraft.find((x) => x.registration === 'TEST-DR')!, c = newCalculation(a, 'calc', NOW);
		setByPilot(c, `load:${a.stations[0].id}`, '80');
		a.tanks.forEach((t) => setByPilot(c, `fuel:${t.id}`, '20'));
		for (const [k, v] of [['time', '1'], ['flow', '20'], ['elev', '100'], ['rwy', '9'], ['qnh', '1013'], ['oat', '15'], ['wdir', '90'], ['wspd', '5']]) setByPilot(c, k, v);
		c.values.place = 'LSXX'; c.values.name = 'A Pilot';
		a.notes.forEach((n) => { c.notes[n.id] = true; });
	c.conditionChoice = { takeoff: 'pilot', landing: 'pilot' };
		const results = calculate(a, toInput(a, c));
		const tools = { random: new Uint8Array([1, 2, 3, 4]), render: async () => new Blob(['%PDF']) };
		const report = await app.createReport({ aircraft: a, calc: c, results, toolVersion: 'test' }, tools);
		expect(report.label).toBe('TEST-DR LSXX, 2026-11-08 00:00 UTC');
		expect(report.data.footer.dataRelease).toContain('Data Release');
		expect(store.map.has(`report-pdf:${report.id}`)).toBe(true);
		expect(app.reports.map((r) => r.id)).toEqual([report.id]);

		(store.map.get('data-release-v1') as { aircraft: { revision: number }[] }).aircraft[0].revision += 1;
		await expect(app.createReport({ aircraft: a, calc: c, results, toolVersion: 'test' }, { ...tools, random: new Uint8Array([9, 9, 9, 9]) })).rejects.toThrow('failed its check');
		expect(app.reports).toHaveLength(1);
	});
});

describe('the pilot\'s name on this device', () => {
	it('fills the last name into each new Calculation, keeps a name already there, and survives a restart', async () => {
		const store = memory();
		const app = new AppState(device(store));
		await app.load();
		await app.check();
		const a = app.aircraft[0];
		await app.setPilotName('  Anna   Muster ');
		app.addTab(newCalculation(a, 'one', NOW));
		expect(app.tabs.at(-1)!.values.name).toBe('Anna Muster');
		const other = newCalculation(a, 'two', NOW); other.values.name = 'Ben';
		app.addTab(other);
		expect(app.tabs.at(-1)!.values.name).toBe('Ben');
		const again = new AppState(device(store));
		await again.load();
		expect(again.pilotName).toBe('Anna Muster');
	});
});
