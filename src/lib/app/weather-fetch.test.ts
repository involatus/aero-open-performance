import { describe, expect, it } from 'vitest';
import { WeatherFetch } from './weather-fetch.svelte.ts';
import type { WeatherLookup } from '../weather/lookup.ts';
import type { WeatherQuery, WeatherReport } from '../weather/provider.ts';

const report = (station: string): WeatherReport => ({ raw: `${station} 081220Z 27005KT`, station, stationName: null, distanceKm: 0 });
const LSZK = { lat: 47.37, lon: 8.76 }, LSZH = { lat: 47.46, lon: 8.55 };

/** The second adapter: every look-up and position waits until the test answers it. */
function device({ canLocate = true } = {}) {
	const lookUps: Array<{ query: WeatherQuery; answer: (r: WeatherLookup) => void }> = [];
	const positions: Array<{ found: (p: { lat: number; lon: number }) => void; failed: () => void }> = [];
	const applied: string[] = [];
	let begun = 0;
	const fetching = new WeatherFetch(
		{
			lookUp: (query) => new Promise((answer) => lookUps.push({ query, answer })),
			canLocate: () => canLocate,
			locate: () => new Promise((found, failed) => positions.push({ found, failed }))
		},
		() => { begun++; return (r) => applied.push(r.station); }
	);
	return { fetching, lookUps, positions, applied, begun: () => begun };
}
const ok = (station: string): WeatherLookup => ({ ok: true, report: report(station) });

describe('fetching the weather for an airfield', () => {
	it('applies the report, and is busy only while waiting', async () => {
		const d = device();
		const done = d.fetching.load({ station: 'LSZH' });
		expect(d.fetching.busy).toBe(true);
		d.lookUps[0].answer(ok('LSZH'));
		expect(await done).toBe(true);
		expect(d.applied).toEqual(['LSZH']);
		expect(d.fetching.busy).toBe(false);
	});
	it('says why there is no weather, and clears that on the next try', async () => {
		const d = device();
		const failed = d.fetching.load({ station: 'XXXX' });
		d.lookUps[0].answer({ ok: false, message: 'No such station.' });
		expect(await failed).toBe(false);
		expect(d.fetching).toMatchObject({ busy: false, message: 'No such station.' });
		expect(d.applied).toEqual([]);
		d.fetching.load({ station: 'LSZH' });
		expect(d.fetching.message).toBe('');
	});
	it('ignores a second tap while one request is running', async () => {
		const d = device();
		d.fetching.load({ station: 'LSZH' });
		expect(await d.fetching.load({ station: 'LSZK' })).toBe(false);
		expect(d.lookUps).toHaveLength(1);
		expect(d.begun()).toBe(1);
	});
	it('drops the METAR of the airfield chosen before, however late it arrives', async () => {
		const d = device();
		const first = d.fetching.forAirfield(LSZK, '', true);
		const second = d.fetching.forAirfield(LSZH, '', true);
		expect(d.lookUps.map((l) => l.query)).toEqual([LSZK, LSZH]);
		d.lookUps[0].answer(ok('LSZK'));
		await first;
		expect(d.applied).toEqual([]);
		expect(d.fetching.busy).toBe(true);
		d.lookUps[1].answer(ok('LSZH'));
		await second;
		expect(d.applied).toEqual(['LSZH']);
		expect(d.fetching.busy).toBe(false);
	});
	it('drops it too when it arrives after the new airfield\'s own', async () => {
		const d = device();
		const first = d.fetching.forAirfield(LSZK, '', true);
		const second = d.fetching.forAirfield(LSZH, '', true);
		d.lookUps[1].answer(ok('LSZH'));
		await second;
		d.lookUps[0].answer(ok('LSZK'));
		await first;
		expect(d.applied).toEqual(['LSZH']);
	});
	it('notes a fetch it made by itself only once the report is in', async () => {
		const d = device();
		const refresh = d.fetching.forAirfield(LSZK, 'Weather refreshed: the earlier report was 90 minutes old.');
		expect(d.fetching.note).toBe('');
		d.lookUps[0].answer(ok('LSZK'));
		await refresh;
		expect(d.fetching.note).toContain('Weather refreshed');
		const failing = d.fetching.forAirfield(LSZK, 'Weather refreshed.');
		d.lookUps[1].answer({ ok: false, message: 'The weather service is not available.' });
		await failing;
		expect(d.fetching.note).toBe('');
	});
});

describe('the nearest station', () => {
	it('is looked up from the chosen airfield, without asking for the device\'s position', async () => {
		const d = device();
		const done = d.fetching.nearest('departure', LSZK);
		expect(d.positions).toHaveLength(0);
		expect(d.lookUps[0].query).toEqual(LSZK);
		d.lookUps[0].answer(ok('LSZH'));
		expect(await done).toBe(true);
	});
	it('uses the device\'s position for the departure when no airfield is chosen', async () => {
		const d = device();
		const done = d.fetching.nearest('departure', null);
		expect(d.fetching.busy).toBe(true);
		d.positions[0].found({ lat: 46.9, lon: 7.5 });
		await Promise.resolve();
		expect(d.lookUps[0].query).toEqual({ lat: 46.9, lon: 7.5 });
		d.lookUps[0].answer(ok('LSZB'));
		expect(await done).toBe(true);
		expect(d.applied).toEqual(['LSZB']);
	});
	it('says so when the position isn\'t available, or can\'t be asked for', async () => {
		const d = device();
		const done = d.fetching.nearest('departure', null);
		d.positions[0].failed();
		expect(await done).toBe(false);
		expect(d.fetching).toMatchObject({ busy: false, message: 'Location isn\'t available. Enter a station code instead.' });
		const without = device({ canLocate: false });
		await without.fetching.nearest('departure', null);
		expect(without.fetching.message).toContain('can\'t share its location');
		const landing = device();
		await landing.fetching.nearest('landing', null);
		expect(landing.fetching.message).toContain('Find the landing airfield first');
		expect(landing.positions).toHaveLength(0);
	});
	it('never puts the device\'s weather under an airfield chosen while the position was being found', async () => {
		const d = device();
		const nearest = d.fetching.nearest('departure', null);
		const chosen = d.fetching.forAirfield(LSZH, '', true);
		d.positions[0].found({ lat: 46.9, lon: 7.5 });
		expect(await nearest).toBe(false);
		expect(d.lookUps.map((l) => l.query)).toEqual([LSZH]);
		expect(d.fetching.busy).toBe(true);
		d.lookUps[0].answer(ok('LSZH'));
		await chosen;
		expect(d.applied).toEqual(['LSZH']);
	});
	it('keeps the airfield\'s request when the position fails after the airfield was chosen', async () => {
		const d = device();
		const nearest = d.fetching.nearest('departure', null);
		d.fetching.forAirfield(LSZH, '', true);
		d.positions[0].failed();
		await nearest;
		expect(d.fetching).toMatchObject({ busy: true, message: '' });
	});
});
