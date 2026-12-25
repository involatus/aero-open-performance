import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { validateAircraft } from '../aircraft/validate.ts';
import type { Aircraft } from '../aircraft/schema.ts';
import { calculate } from '../engine/index.ts';
import { applyKey, applyQuick, applyWeather, keyAt, canReport, choosePowerSetting, chosenPowerSetting, changeConfiguration, confirmValue, confirmWeather, isOldCalculation, reportAgeMinutes, fieldsFor, newCalculation, nextFlight, parse, prefill, reconcileAfterInstall, setByPilot, stepOfLimit, tabLabels, toDoList, toInput, type Calculation , runwayAt, runwayWinds, runwayWindText, notesFor, placeOfKey, baseKey, runwayFor, setWindChoice, unconfirmWeather } from './calculation.ts';

const load = (name: string): Aircraft => {
	const r = validateAircraft(JSON.parse(readFileSync(`aircraft-examples/${name}.json`, 'utf8')));
	if (!r.ok) throw new Error(r.problems.join());
	return r.aircraft;
};
const dr = load('test-dr-style'), kf = load('test-kitfox-style');
const NOW = Date.UTC(2026, 10, 6);
function ready(a: Aircraft): Calculation {
	const c = newCalculation(a, 'x', NOW);
	const set = (k: string, v: string) => setByPilot(c, k, v);
	set(`load:${a.stations[0].id}`, '80');
	a.tanks.forEach((t) => set(`fuel:${t.id}`, '20'));
	set('time', '1'); set('flow', '20'); set('elev', '100'); set('rwy', '9'); set('qnh', '1013'); set('oat', '15'); set('wdir', '90'); set('wspd', '5');
	c.values.place = 'LSXX'; c.values.name = 'A Pilot';
	a.notes.forEach((n) => { c.notes[n.id] = true; });
	c.conditionChoice = { takeoff: 'pilot', landing: 'pilot' };
	return c;
}

describe('keypad', () => {
	const f = { decimals: true, negative: true }, whole = { decimals: false, negative: false };
	it('replaces the value on the first press, then appends', () => {
		expect(applyKey(f, '1009', true, '9')).toBe('9');
		expect(applyKey(f, '9', false, '8')).toBe('98');
	});
	it('blocks decimals and minus where the field has none', () => {
		expect(applyKey(whole, '10', false, '.')).toBe('10');
		expect(applyKey(whole, '10', false, 'neg')).toBe('10');
	});
	it('allows one decimal point and starts with zero', () => {
		expect(applyKey(f, '', false, '.')).toBe('0.');
		expect(applyKey(f, '1.5', false, '.')).toBe('1.5');
	});
	it('toggles minus', () => {
		expect(applyKey(f, '5', false, 'neg')).toBe('-5');
		expect(applyKey(f, '-5', false, 'neg')).toBe('5');
	});
	it('drops a leading zero', () => expect(applyKey(f, '0', false, '7')).toBe('7'));
	it('deletes and clears, keeping the value when backspacing a fresh field', () => {
		expect(applyKey(f, '123', true, 'back')).toBe('12');
		expect(applyKey(f, '123', false, 'clear')).toBe('');
	});
	it('always gives something a number parser accepts or an empty value', () => {
		const keys = fc.array(fc.constantFrom('0', '1', '9', '.', 'neg', 'back', 'clear'), { maxLength: 20 });
		fc.assert(fc.property(keys, (presses) => {
			let v = '';
			presses.forEach((k) => { v = applyKey(f, v, false, k); });
			if (v !== '' && v !== '-') expect(Number.isFinite(Number(v))).toBe(true);
		}));
	});
	it('limits length', () => {
		let v = '';
		for (let i = 0; i < 12; i++) v = applyKey(f, v, false, '1');
		expect(v.length).toBe(6);
	});
});

describe('fields come from the aircraft file', () => {
	it('uses each aircraft\'s stations, tanks and units', () => {
		const sr = load('test-sr22-style'), [loadFields, fuel] = fieldsFor(sr, { elevationUnit: 'ft' });
		expect(loadFields.map((f) => f.label)).toEqual(sr.stations.map((s) => s.label));
		expect(loadFields[0].unit).toBe('lb');
		expect(fuel[0].unit).toBe('USgal');
		expect(fuel.find((f) => f.key === 'flow')!.unit).toBe('USgal/h');
	});
	it('gives each field its own keypad rules', () => {
		const conditions = fieldsFor(dr, { elevationUnit: 'm' })[2], get = (k: string) => conditions.find((f) => f.key === k)!;
		expect(get('qnh').decimals).toBe(false);
		expect(get('qnh').negative).toBe(false);
		expect(get('oat').negative).toBe(true);
		expect(get('oat').decimals).toBe(true);
		expect(get('elev').negative).toBe(true);
	});
	it('quick buttons change values as labelled', () => {
		const fuel = fieldsFor(dr, { elevationUnit: 'm' })[1][0];
		expect(applyQuick(fuel, '20', 'Full')).toBe('50');
		expect(applyQuick(fuel, '20', '+10')).toBe('30');
		expect(applyQuick(fuel, '5', '-10')).toBe('0');
		expect(applyQuick(fuel, '5', '=1.5')).toBe('1.5');
	});
});

describe('Prefilled Values', () => {
	it('start unconfirmed and appear on the to-do list', () => {
		const c = newCalculation(dr, 'x', NOW);
		prefill(c, 'qnh', '1009', 'METAR');
		expect(c.status.qnh).toBe('pre');
		expect(toDoList(dr, c).some((t) => t.label === 'Confirm the weather')).toBe(true);
		confirmValue(c, 'qnh');
		expect(toDoList(dr, c).some((t) => t.label === 'Confirm the weather')).toBe(false);
	});
	it('take the fuel flow from the published aircraft data without asking, rounded to a tenth', () => {
		const c = newCalculation({ ...dr, fuelFlow: { value: 25.3622589528, source: dr.fuelFlow!.source } }, 'x', NOW);
		expect(c.values.flow).toBe('25.4');
		expect(c.status.flow).toBe('ok');
		expect(toDoList(dr, c).some((t) => t.key === 'flow')).toBe(false);
	});
	it('take a new release\'s fuel flow, but never replace what the pilot typed', () => {
		const c = newCalculation(dr, 'x', NOW);
		reconcileAfterInstall({ ...dr, fuelFlow: { value: 30, source: dr.fuelFlow!.source } }, c, 2);
		expect([c.values.flow, c.status.flow]).toEqual(['30', 'ok']);
		setByPilot(c, 'flow', '12');
		reconcileAfterInstall({ ...dr, fuelFlow: { value: 31, source: dr.fuelFlow!.source } }, c, 3);
		expect([c.values.flow, c.status.flow]).toEqual(['12', 'pilot']);
	});
	describe('with power settings from the manual', () => {
		const settings = [
			{ id: 'p75', label: '75 % best power', percent: 75, mixture: 'bestPower' as const, fuelFlow: 67.4, source: dr.fuelFlow!.source },
			{ id: 'p55', label: '55 % best economy', percent: 55, rpm: 2500, mixture: 'bestEconomy' as const, fuelFlow: 42.77, source: dr.fuelFlow!.source }
		];
		const ps: Aircraft = { ...dr, fuelFlow: undefined, powerSettings: settings };
		it('preselect the first one and use its fuel flow without asking', () => {
			const c = newCalculation(ps, 'x', NOW);
			expect(chosenPowerSetting(ps, c)?.id).toBe('p75');
			expect([c.values.flow, c.status.flow]).toEqual(['67.4', 'ok']);
			expect(toDoList(ps, c).some((t) => t.key === 'flow')).toBe(false);
		});
		it('take the fuel flow of the one the pilot picks, even after typing one', () => {
			const c = newCalculation(ps, 'x', NOW);
			choosePowerSetting(ps, c, null);
			expect(chosenPowerSetting(ps, c)).toBeNull();
			expect([c.values.flow, c.status.flow]).toEqual(['67.4', 'pilot']);
			setByPilot(c, 'flow', '50');
			choosePowerSetting(ps, c, 'p55');
			expect(chosenPowerSetting(ps, c)?.id).toBe('p55');
			expect([c.values.flow, c.status.flow]).toEqual(['42.8', 'ok']);
		});
		it('keep the choice into the next flight, and fall back to the first when a release drops it', () => {
			const c = newCalculation(ps, 'x', NOW);
			choosePowerSetting(ps, c, 'p55');
			const n = nextFlight(ps, c, calculate(ps, toInput(ps, c)), 'y', NOW);
			expect(chosenPowerSetting(ps, n)?.id).toBe('p55');
			reconcileAfterInstall({ ...ps, powerSettings: [settings[0]] }, n, 2);
			expect(chosenPowerSetting(ps, n)?.id).toBe('p75');
			expect(n.values.flow).toBe('67.4');
		});
	});
	it('never replace what the pilot typed', () => {
		const c = newCalculation(dr, 'x', NOW);
		setByPilot(c, 'qnh', '1000');
		prefill(c, 'qnh', '1020', 'METAR');
		expect(c.values.qnh).toBe('1000');
		expect(c.status.qnh).toBe('pilot');
	});
	it('need confirming again and show what changed when replaced', () => {
		const c = newCalculation(dr, 'x', NOW);
		prefill(c, 'qnh', '1009', 'METAR');
		confirmValue(c, 'qnh');
		prefill(c, 'qnh', '1008', 'METAR');
		expect(c.status.qnh).toBe('pre');
		expect(c.changed.qnh).toBe('1009');
	});
});

describe('reporting gate', () => {
	it('is ready only when everything is done', () => {
		const c = ready(dr);
		expect(toDoList(dr, c)).toEqual([]);
		expect(canReport(dr, c, calculate(dr, toInput(dr, c)))).toBe(true);
	});
	it.each(['elev', 'qnh', 'oat', 'rwy', 'wdir', 'wspd', 'time', 'flow'])('requires %s', (key) => {
		const c = ready(dr);
		c.values[key] = '';
		expect(toDoList(dr, c).map((t) => t.key)).toContain(key);
	});
	it('requires a load, the place, the name and every note', () => {
		const c = ready(dr);
		c.values['load:pilot'] = '0'; c.values.place = ' '; c.values.name = ''; c.notes = {};
		expect(toDoList(dr, c).map((t) => t.key).sort()).toEqual(['load:pilot', 'name', `note:${dr.notes[0].id}`, 'place'].sort());
	});
	it('counts an empty tank as empty, and asks for fuel only when every tank is empty', () => {
		const c = ready(dr);
		c.values['fuel:rear'] = '';
		expect(toDoList(dr, c)).toEqual([]);
		expect(toInput(dr, c).fuel.rear).toBe(0);
		c.values['fuel:front'] = '';
		expect(toDoList(dr, c).map((t) => t.label)).toEqual([`Enter ${dr.tanks[0].label}`]);
	});
	it('flags an implausible value', () => {
		const c = ready(dr);
		c.values.qnh = '500';
		expect(toDoList(dr, c).find((t) => t.key === 'qnh')?.label).toBe('Check QNH');
	});
	it('blocks when a limit is exceeded', () => {
		const c = ready(dr);
		setByPilot(c, 'load:rear', '101');
		const r = calculate(dr, toInput(dr, c));
		expect(r.exceeded).toContain('station:rear');
		expect(canReport(dr, c, r)).toBe(false);
		expect(stepOfLimit('station:rear')).toBe(0);
	});
	it('does not block on a no-data result', () => {
		const c = ready(dr);
		c.landingCondition = 'grass';
		const r = calculate(dr, toInput(dr, c));
		expect(r.landing.status).toBe('noData');
		expect(canReport(dr, c, r)).toBe(true);
	});
});

describe('wind for the distances', () => {
	it('is as entered unless the pilot chooses, also for older saved calculations', () => {
		const c = ready(dr);
		expect(toInput(dr, c).windForDistances).toBe('entered');
		c.windForDistances = 'tail3';
		expect(toInput(dr, c).windForDistances).toBe('tail3');
	});
	it('starts as entered on the next flight, because wind belongs to the place', () => {
		const c = ready(dr);
		c.windForDistances = 'none';
		expect(nextFlight(dr, c, calculate(dr, toInput(dr, c)), 'z', NOW).windForDistances).toBeUndefined();
	});
});

describe('next flight', () => {
	const c = ready(dr);
	const r = calculate(dr, toInput(dr, c));
	const n = nextFlight(dr, c, r, 'y', NOW);
	it('keeps aircraft, load and name', () => {
		expect(n.values['load:pilot']).toBe('80');
		expect(n.values.name).toBe('A Pilot');
		expect(n.aircraft).toBe(dr.registration);
	});
	it('starts from landing fuel, to confirm', () => {
		expect(n.values['fuel:front']).toBe('10');
		expect(n.values['fuel:rear']).toBe('10');
		expect(n.status['fuel:front']).toBe('pre');
		expect(n.sources['fuel:front']).toBe('previous flight');
	});
	it('clears everything specific to the place and flight', () => {
		for (const k of ['elev', 'rwy', 'qnh', 'oat', 'wdir', 'wspd', 'time', 'place']) expect(n.values[k]).toBeUndefined();
		expect(Object.values(n.notes)).toEqual([]);
	});
	it('does not change the original', () => expect(c.values['fuel:front']).toBe('20'));
});

describe('landing at another airfield', () => {
	const elsewhere = () => {
		const c = ready(dr);
		c.landingElsewhere = true;
		return c;
	};
	const fill = (c: Calculation) => {
		for (const [k, v] of [['elev', '450'], ['rwy', '25'], ['qnh', '1005'], ['oat', '20'], ['wdir', '250'], ['wspd', '10']]) setByPilot(c, keyAt('landing', k), v);
		c.values['land:place'] = 'LSYY';
	};
	it('adds the landing fields to Conditions, named as landing', () => {
		const labels = fieldsFor(dr, elsewhere())[2].map((f) => f.label);
		expect(labels).toEqual(['Elevation', 'Runway', 'QNH', 'OAT', 'Wind from', 'Wind speed', 'Landing elevation', 'Landing runway', 'Landing QNH', 'Landing OAT', 'Landing wind from', 'Landing wind speed']);
		expect(fieldsFor(dr, ready(dr))[2]).toHaveLength(6);
	});
	it('asks for the landing values and airfield before a Report', () => {
		const c = elsewhere();
		expect(toDoList(dr, c).map((t) => t.label)).toEqual(expect.arrayContaining(['Enter Landing QNH', 'Enter landing airfield']));
		fill(c);
		expect(toDoList(dr, c)).toEqual([]);
	});
	it('passes the landing conditions to the engine only when landing elsewhere', () => {
		const c = elsewhere();
		fill(c);
		c.landingWindForDistances = 'tail3';
		expect(toInput(dr, c).landingAt).toEqual({ elevation: { value: 450, unit: 'm' }, qnh: 1005, oat: 20, windDirection: 250, windSpeed: 10, runwayHeading: 250, windForDistances: 'tail3' });
		expect(toInput(dr, c).qnh).toBe(1013);
		c.landingElsewhere = false;
		expect(toInput(dr, c).landingAt).toBeUndefined();
	});
	it('applies variable wind as a tailwind on the landing runway', () => {
		const c = elsewhere();
		fill(c);
		setByPilot(c, 'land:wdir', 'VRB');
		expect(toInput(dr, c).landingAt?.windDirection).toBe('VRB');
		const landing = calculate(dr, toInput(dr, c)).landingAt!;
		expect(landing.wind!.headwind).toBeLessThan(0);
		expect(landing.wind!.crosswind).toBe(0);
		expect(toDoList(dr, c)).toEqual([]);
	});
	it('prefills landing weather under its own keys', () => {
		const c = elsewhere();
		applyWeather(c, { raw: 'METAR LSYY 061250Z 27012KT 9999 18/06 Q1004', station: 'LSYY', stationName: null, distanceKm: 0 }, Date.UTC(2026, 10, 6, 13), 'landing');
		expect([c.values['land:qnh'], c.values['land:wspd'], c.values.qnh]).toEqual(['1004', '12', '1013']);
		expect(c.status['land:qnh']).toBe('pre');
		expect(c.landingWeather?.station).toBe('LSYY');
		confirmWeather(c, 'landing');
		expect(c.status['land:qnh']).toBe('ok');
	});
	it('starts the next flight at the landing airfield', () => {
		const c = elsewhere();
		fill(c);
		const n = nextFlight(dr, c, calculate(dr, toInput(dr, c)), 'n', NOW);
		expect([n.values.place, n.values.elev, n.status.elev, n.landingElsewhere]).toEqual(['LSYY', '450', 'pre', undefined]);
	});
});

describe('tabs and configurations', () => {
	it('names tabs by aircraft, place and date, numbering repeats', () => {
		const a = newCalculation(kf, 'a', NOW), b = newCalculation(kf, 'b', NOW), d = newCalculation(kf, 'd', NOW);
		a.values.place = 'LSXX';
		expect(tabLabels([a, b, d])).toEqual(['TEST-KF LSXX, 6 Nov', 'TEST-KF, 6 Nov', 'TEST-KF, 6 Nov (2)']);
	});
	it('name a tab by airfield code, and by both when landing elsewhere', () => {
		const a = newCalculation(kf, 'a', NOW);
		a.values.place = 'LSZK Speck-Fehraltorf Airfield';
		expect(tabLabels([a])).toEqual(['TEST-KF LSZK, 6 Nov']);
		a.landingElsewhere = true;
		a.values['land:place'] = 'LSZH Zurich Airport';
		expect(tabLabels([a])).toEqual(['TEST-KF LSZK-LSZH, 6 Nov']);
	});
	it('a Configuration with no performance gives no data', () => {
		const c = ready(dr);
		changeConfiguration(dr, c, 'skis');
		const r = calculate(dr, toInput(dr, c));
		expect(r.takeoff.status).toBe('noData');
	});
	it('reads comma decimals and rejects junk', () => {
		expect(parse('1,5')).toBe(1.5);
		expect(parse('')).toBeNull();
		expect(parse('-')).toBeNull();
		expect(parse(undefined)).toBeNull();
	});
	it('never crashes the engine, whatever the pilot enters', () => {
		const text = fc.oneof(fc.constant(''), fc.constant('-'), fc.constant('0.'), fc.double({ min: -1000, max: 100000, noNaN: true }).map(String));
		fc.assert(fc.property(fc.dictionary(fc.constantFrom('load:pilot', 'load:rear', 'fuel:front', 'fuel:rear', 'time', 'flow', 'elev', 'hdg', 'qnh', 'oat', 'wdir', 'wspd'), text), (values) => {
			const c = newCalculation(dr, 'x', NOW);
			Object.assign(c.values, values);
			const r = calculate(dr, toInput(dr, c));
			expect(Number.isFinite(r.massBalance.takeoff.mass)).toBe(true);
		}));
	});
});

describe('weather prefill', () => {
	const report = (raw: string) => ({ raw, station: 'LSXX', stationName: 'Example', distanceKm: 8.6 });
	const at = Date.UTC(2026, 10, 6, 13, 0);
	const METAR = 'METAR LSXX 061250Z 24008KT 9999 FEW040 12/06 Q1009';
	it('prefills values to confirm, from the named station', () => {
		const c = newCalculation(dr, 'x', NOW);
		applyWeather(c, report(METAR), at);
		expect([c.values.qnh, c.values.oat, c.values.wdir, c.values.wspd]).toEqual(['1009', '12', '240', '8']);
		expect(c.status.qnh).toBe('pre');
		expect(c.sources.qnh).toBe('METAR LSXX');
		expect(toDoList(dr, c).filter((t) => t.label === 'Confirm the weather')).toHaveLength(1);
		confirmWeather(c);
		expect(toDoList(dr, c).map((t) => t.label)).not.toContain('Confirm QNH');
	});
	it('never touches what the pilot typed, and needs confirming again when newer', () => {
		const c = newCalculation(dr, 'x', NOW);
		applyWeather(c, report(METAR), at);
		confirmWeather(c);
		setByPilot(c, 'oat', '9');
		applyWeather(c, report('METAR LSXX 061320Z 26011KT 14/06 Q1008'), at);
		expect(c.values.oat).toBe('9');
		expect(c.status.oat).toBe('pilot');
		expect(c.values.qnh).toBe('1008');
		expect(c.status.qnh).toBe('pre');
		expect(c.changed.qnh).toBe('1009');
	});
	it('applies variable wind as a tailwind, to confirm', () => {
		const c = newCalculation(kf, 'x', NOW);
		setByPilot(c, 'rwy', '24');
		applyWeather(c, report('METAR LSXX 061320Z VRB04KT 12/06 Q1009'), at);
		expect(c.values.wdir).toBe('VRB');
		expect(c.status.wdir).toBe('pre');
		expect(toDoList(kf, c).map((t) => t.label)).toContain('Confirm the weather');
		confirmWeather(c);
		expect(toDoList(kf, c).map((t) => t.label)).not.toContain('Enter Wind from');
		const w = calculate(kf, toInput(kf, c)).wind!;
		expect(w.headwind).toBeCloseTo(-4, 9);
		expect(w.crosswind).toBeCloseTo(0, 9);
	});
	it('lengthens the distance exactly as a tailwind does', () => {
		const c = ready(kf);
		setByPilot(c, 'rwy', '1'); setByPilot(c, 'wspd', '4'); setByPilot(c, 'wdir', 'VRB');
		const variable = calculate(kf, toInput(kf, c)).takeoff.rawTotal;
		setByPilot(c, 'wdir', '190');
		expect(variable).toBeCloseTo(calculate(kf, toInput(kf, c)).takeoff.rawTotal!, 9);
		setByPilot(c, 'wdir', '10');
		expect(variable!).toBeGreaterThan(calculate(kf, toInput(kf, c)).takeoff.rawTotal!);
	});
	it('is a tailwind on any runway, and waits for a heading', () => {
		const c = ready(kf);
		setByPilot(c, 'rwy', '27'); setByPilot(c, 'wdir', 'VRB'); setByPilot(c, 'wspd', '4');
		expect(calculate(kf, toInput(kf, c)).wind).toEqual({ headwind: -4, crosswind: 0 });
		c.values.rwy = '';
		expect(calculate(kf, toInput(kf, c)).wind).toBeNull();
	});
	it('offers variable wind as a quick choice, and a typed number replaces it', () => {
		const field = fieldsFor(kf, { elevationUnit: 'm' })[2].find((f) => f.key === 'wdir')!;
		expect(field.quick).toContain('VRB');
		expect(applyQuick(field, '240', 'VRB')).toBe('VRB');
		expect(applyKey(field, 'VRB', true, '2')).toBe('2');
	});
	it('reports its age', () => {
		const c = newCalculation(dr, 'x', NOW);
		applyWeather(c, report(METAR), at);
		expect(reportAgeMinutes(c.weather, at)).toBe(10);
		expect(reportAgeMinutes(null, at)).toBeNull();
	});
	it('asks for fresh weather on old calculations', () => {
		const c = newCalculation(dr, 'x', NOW);
		expect(isOldCalculation(c, NOW + 7 * 86400000)).toBe(false);
		expect(isOldCalculation(c, NOW + 7 * 86400000 + 1)).toBe(true);
	});
	it('does not carry weather into the next flight', () => {
		const c = newCalculation(dr, 'x', NOW);
		applyWeather(c, report(METAR), at);
		const n = nextFlight(dr, c, calculate(dr, toInput(dr, c)), 'y', NOW);
		expect(n.weather).toBeUndefined();
		expect(n.values.qnh).toBeUndefined();
		expect(n.values.station).toBeUndefined();
	});
});

describe('after installing new data', () => {
	it('clears confirmations and says so, keeping what the pilot typed', () => {
		const c = ready(dr);
		delete c.status.qnh;
		prefill(c, 'qnh', '1009', 'METAR LSXX');
		confirmValue(c, 'qnh');
		reconcileAfterInstall(dr, c, 7);
		expect(c.status.qnh).toBe('pre');
		expect(c.status.oat).toBe('pilot');
		expect(c.values.oat).toBe('15');
		expect(Object.keys(c.notes)).toEqual([]);
		expect(c.notice).toContain('Release 7');
		expect(toDoList(dr, c).map((t) => t.label)).toContain('Confirm the weather');
	});
	it('resets choices that no longer exist', () => {
		const c = ready(dr);
		c.configuration = 'gone'; c.burnPlan = 'gone'; c.takeoffCondition = 'gone'; c.landingCondition = 'gone'; c.positions.pilot = 'gone';
		reconcileAfterInstall(dr, c, 2);
		expect(() => calculate(dr, toInput(dr, c))).not.toThrow();
		expect(c.configuration).toBe('standard');
	});
});

describe('runway number', () => {
	it('stands for its heading in tens of degrees when nothing was measured', () => {
		const c = newCalculation(dr, 'x', NOW);
		for (const [typed, heading] of [['08', 80], ['8', 80], ['36', 360]] as const) { setByPilot(c, 'rwy', typed); expect(runwayAt(c, 'departure')?.heading).toBe(heading); }
		setByPilot(c, 'rwy', '');
		expect(runwayAt(c, 'departure')).toBeNull();
	});
	it('leaves a runway chosen from the list behind when another number is typed', () => {
		const c = newCalculation(dr, 'x', NOW);
		c.airfield = { ident: 'LSZH', name: 'Z', date: 'd', runway: { designator: '28', surface: 'CON', lengthM: 2500, heading: 273 } };
		setByPilot(c, 'rwy', '28');
		expect(runwayFor(c, 'takeoff')?.lengthM).toBe(2500);
		expect(runwayAt(c, 'departure')).toEqual({ number: 28, heading: 273, measured: true });
		setByPilot(c, 'rwy', '10');
		expect(runwayFor(c, 'takeoff')).toBeNull();
		expect(runwayAt(c, 'departure')).toEqual({ number: 10, heading: 100, measured: false });
	});
});

describe('wind on each runway', () => {
	const runways = [{ designator: '03', number: 3 }, { designator: '21', number: 21 }];
	it('splits the wind for every runway and marks the one most into it', () => {
		const { winds, intoWind } = runwayWinds(runways, '30', '10');
		expect(winds.get('03')!.headwind).toBeCloseTo(10, 6);
		expect(winds.get('21')!.headwind).toBeCloseTo(-10, 6);
		expect(intoWind).toBe('03');
		expect(runwayWindText(winds.get('21')!)).toBe('Tailwind 10 kt');
		expect(runwayWindText(runwayWinds(runways, '120', '10').winds.get('03')!)).toBe('cross 10 kt');
		expect(runwayWindText(runwayWinds(runways, '60', '10').winds.get('03')!)).toBe('Headwind 9 kt · cross 5 kt');
	});
	it('counts variable wind as a tailwind everywhere, so no runway is into wind', () => {
		const { winds, intoWind } = runwayWinds(runways, 'VRB', '3');
		expect(intoWind).toBeNull();
		expect(runwayWindText(winds.get('03')!)).toBe('Variable: tailwind 3 kt');
	});
	it('says nothing without a full wind, and marks no runway in calm', () => {
		expect(runwayWinds(runways, undefined, '5').winds.size).toBe(0);
		expect(runwayWinds(runways, '30', '0').intoWind).toBeNull();
		expect(runwayWindText(runwayWinds(runways, '30', '0').winds.get('03')!)).toBe('Calm');
	});
});

describe('manual notes for the pilot\'s choices', () => {
	const withConfigs = (): Aircraft => {
		const a = structuredClone(dr);
		a.configurations = [a.configurations[0], { ...a.configurations[0], id: 'skis', label: 'Skis' }];
		a.notes = [
			{ id: 'always', text: 'Always', source: a.notes[0].source },
			{ id: 'ski', text: 'With skis only', source: a.notes[0].source, appliesTo: { configurations: ['skis'] } },
			{ id: 'grass', text: 'Grass takeoff on skis', source: a.notes[0].source, appliesTo: { configurations: ['skis'], takeoffConditions: ['grass'] } }
		];
		return a;
	};
	it('shows a note only when every choice it names is picked', () => {
		const a = withConfigs(), c = newCalculation(a, 'x', NOW);
		expect(notesFor(a, c).map((n) => n.id)).toEqual(['always']);
		c.configuration = 'skis';
		expect(notesFor(a, c).map((n) => n.id)).toEqual(['always', 'ski']);
		c.takeoffCondition = 'grass';
		expect(notesFor(a, c).map((n) => n.id)).toEqual(['always', 'ski', 'grass']);
	});
	it('asks to confirm only the notes that apply', () => {
		const a = withConfigs(), c = newCalculation(a, 'x', NOW);
		expect(toDoList(a, c).filter((t) => t.key.startsWith('note:')).map((t) => t.key)).toEqual(['note:always']);
	});
	it('refuses a note naming a choice the aircraft doesn\'t have', () => {
		const a = withConfigs();
		a.notes[1].appliesTo = { configurations: ['floats'], landingConditions: ['ice'] };
		const r = validateAircraft(a);
		expect(r.ok ? [] : r.problems).toEqual(['Note ski: unknown configuration "floats"', 'Note ski: unknown landing condition "ice"']);
	});
});

describe('departure and landing keys', () => {
	it('tells the place of a key and its base, without callers parsing the prefix', () => {
		expect(placeOfKey(keyAt('landing', 'rwy'))).toBe('landing');
		expect(placeOfKey('rwy')).toBe('departure');
		expect(baseKey(keyAt('landing', 'rwy'))).toBe('rwy');
		expect(baseKey('qnh')).toBe('qnh');
	});
	it('uses the departure runway for landing unless the landing is elsewhere', () => {
		const c = newCalculation(dr, 'x', NOW);
		c.airfield = { ident: 'LSZS', name: 'S', date: 'd', runway: { designator: '21', surface: 'ASP', lengthM: 1800 } };
		c.landingAirfield = { ident: 'LSZH', name: 'Z', date: 'd', runway: { designator: '28', surface: 'ASP', lengthM: 2500 } };
		setByPilot(c, 'rwy', '21'); setByPilot(c, 'land:rwy', '28');
		expect(runwayFor(c, 'landing')?.designator).toBe('21');
		c.landingElsewhere = true;
		expect(runwayFor(c, 'landing')?.designator).toBe('28');
		setWindChoice(c, 'landing', 'tail3');
		expect(c.landingWindForDistances).toBe('tail3');
	});
});

describe('METAR wind turned magnetic', () => {
	const report = { raw: 'LSMD 061450Z 14302KT 9999 03/M01 Q1015', station: 'LSMD', stationName: null, distanceKm: 8 };
	it('turns the true wind magnetic with the airfield\'s variation and says so under the field', () => {
		const c = newCalculation(dr, 'x', NOW);
		applyWeather(c, report, NOW, 'departure', 3.4);
		expect(c.values.wdir).toBe('140');
		expect(c.weather).toMatchObject({ trueDirection: 143, variation: 3.4 });
		expect(fieldsFor(dr, c).flat().find((f) => f.key === 'wdir')!.hint).toBe('Magnetic: METAR 143° true, variation 3° E');
	});
	it('leaves the wind as reported when the variation is tiny or unknown, with no hint', () => {
		for (const v of [0.3, null]) {
			const c = newCalculation(dr, 'x', NOW);
			applyWeather(c, report, NOW, 'departure', v);
			expect(c.values.wdir).toBe('143');
			expect(c.weather?.trueDirection).toBeUndefined();
			expect(fieldsFor(dr, c).flat().find((f) => f.key === 'wdir')!.hint).toBeUndefined();
		}
	});
	it('drops the hint once the pilot types their own wind', () => {
		const c = newCalculation(dr, 'x', NOW);
		applyWeather(c, report, NOW, 'departure', 3.4);
		setByPilot(c, 'wdir', '150');
		expect(fieldsFor(dr, c).flat().find((f) => f.key === 'wdir')!.hint).toBeUndefined();
	});
});

describe('the weather, confirmed as one', () => {
	const METAR_RAW = { raw: 'LSXX 061450Z 24008KT 12/06 Q1009', station: 'LSXX', stationName: null, distanceKm: null };
	it('is one to-do item per airfield, confirmed and taken back together, keeping typed values', () => {
		const c = newCalculation(dr, 'x', NOW);
		applyWeather(c, METAR_RAW, NOW);
		expect(toDoList(dr, c).filter((t) => t.key === 'weather:departure')).toHaveLength(1);
		setByPilot(c, 'oat', '14');
		confirmWeather(c);
		expect(toDoList(dr, c).some((t) => t.key === 'weather:departure')).toBe(false);
		unconfirmWeather(c);
		expect([c.status.qnh, c.status.oat]).toEqual(['pre', 'pilot']);
	});
});

describe('sliders', () => {
	const gl = load('test-glastar-style');
	const fuelFields = (a: Aircraft) => fieldsFor(a, newCalculation(a, 'x', NOW))[1];
	it('give each tank the quarter points of its capacity', () => {
		const front = fuelFields(dr).find((f) => f.key === 'fuel:front')!;
		expect(front.slider!.marks.map((m) => [m.label, m.value])).toEqual([['0', 0], ['¼', 12.5], ['½', 25], ['¾', 37.5], ['Full', 50]]);
		expect(front.slider!.step).toBe(1);
	});
	it('never put Full above a converted capacity, nor a hundredth below a round one', () => {
		const full = (capacity: number) => {
			const a = structuredClone(dr);
			a.tanks[0].capacity = capacity;
			return fuelFields(a).find((f) => f.key === `fuel:${a.tanks[0].id}`)!.slider!;
		};
		// 25 US gal in litres: rounding to the nearest hundredth gave 94.64, more than the tank holds.
		expect(full(94.6352946).marks.at(-1)!.value).toBe(94.63);
		// 65.6 × 100 is 6559.999… in floating point.
		expect(full(65.6).marks.at(-1)!.value).toBe(65.6);
		fc.assert(fc.property(fc.double({ min: 1, max: 2000, noNaN: true }), (capacity) => {
			const s = full(capacity);
			for (const m of s.marks) expect(m.value).toBeLessThanOrEqual(s.max);
			expect(s.max - s.marks.at(-1)!.value).toBeLessThan(0.01);
		}));
	});
	it('run flight time up to how long full tanks last at the lowest fuel flow, in quarter hours', () => {
		// 100 L at 24 L/h: 4.17 h, so 4.25.
		expect(fuelFields(dr).find((f) => f.key === 'time')!.slider!.max).toBe(4.25);
		// 40 US gal at 6.3 US gal/h, the GlaStar-style's 55 %: 6.35 h, so 6.5.
		const time = fuelFields(gl).find((f) => f.key === 'time')!;
		expect(time.slider!.max).toBe(6.5);
		expect(time.quick).toEqual(['=0.5', '=0.75', '=1', '=1.5', '=2', '=3']);
	});
});
