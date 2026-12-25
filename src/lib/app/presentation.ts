/**
 * What the pilot reads about a result, worded once. The screen and the Report both use this,
 * so they can't drift apart. Calculations stay in the engine; this only turns them into text.
 */
import { OPERATOR_SOURCE, OPERATOR_SOURCE_TEXT } from '../aircraft/operator-rules.ts';
import type { Aircraft, Mixture, PowerSetting, WindForDistances } from '../aircraft/schema.ts';
import { AIRCRAFT_DATA, type Calculation } from './calculation.ts';
import type { Calculation as Results } from '../engine/index.ts';
import type { Limit } from '../engine/mass-balance.ts';
import type { PerformanceResult, Wind } from '../engine/performance.ts';
import { ignoresEnteredTailwind } from '../engine/wind.ts';

export type DistanceText = { title: string; status: PerformanceResult['status']; headline: string; detail: string; warnings: string[]; notes?: string[] };
export type Tone = 'ok' | 'warnb' | 'fail';

/** "2026-11-08 09:02 UTC": times on Reports are always UTC, as in aviation. */
export const utcText = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

export const massText = (a: Aircraft, x: number) => `${x.toFixed(a.display.massDecimals)} ${a.units.mass}`;
export const armText = (a: Aircraft, x: number) => `${x.toFixed(a.display.armDecimals)} ${a.units.arm}`;

/** The short word for a result without a distance, where there's only room for a word. */
export function statusWord(status: PerformanceResult['status']): string {
	return { ok: '', noData: 'No data', noResult: 'No result', needsInput: 'Needs inputs' }[status];
}

export function distanceText(title: string, r: PerformanceResult, mass: string): DistanceText {
	if (r.status !== 'ok') return { title, status: r.status, headline: r.reason ?? statusWord(r.status), detail: r.conditionLabel, warnings: [], notes: [] };
	const hasTotal = r.total !== null;
	return {
		title, status: r.status,
		headline: `${hasTotal ? r.total : r.groundRoll} ${r.unit}`,
		detail: `${hasTotal ? `${r.groundRoll !== null ? `Ground roll ${r.groundRoll} ${r.unit}. ` : ''}Total distance.` : 'Ground roll only.'} ${r.conditionLabel}, ${mass}`,
		warnings: [...r.warnings],
		notes: [...r.notes]
	};
}

export function limitBadge(status: Limit['status']): { text: 'OK' | 'CHECK' | 'OVER'; tone: Tone } {
	return status === 'ok' ? { text: 'OK', tone: 'ok' } : status === 'warning' ? { text: 'CHECK', tone: 'warnb' } : { text: 'OVER', tone: 'fail' };
}

export const MIXTURE_TEXT: Record<Mixture, string> = { bestPower: 'Best power', bestEconomy: 'Best economy' };

/** "2500 rpm · 23 inHg · best economy": how to set it, as far as the manual says. The name and fuel flow are shown apart. */
export function powerSettingDetail(p: Pick<PowerSetting, 'percent' | 'rpm' | 'manifoldPressure' | 'mixture'>, withPercent = false): string {
	return [
		withPercent && p.percent ? `${p.percent} %` : '',
		p.rpm ? `${p.rpm} rpm` : '',
		p.manifoldPressure ? `${p.manifoldPressure} inHg` : '',
		p.mixture ? MIXTURE_TEXT[p.mixture].toLowerCase() : ''
	].filter(Boolean).join(' · ');
}

export type Progress = { tone: 'over' | 'todo' | 'done'; short: string; long: string };

/** How far a step, or the whole calculation, has got. A limit over always outranks inputs still to do. */
export function progressStatus(todo: number, over: number): Progress {
	if (over) return { tone: 'over', short: `${over} over`, long: `${over} limit${over > 1 ? 's' : ''} over` };
	if (todo) return { tone: 'todo', short: `${todo} to do`, long: `${todo} to do` };
	return { tone: 'done', short: 'Done', long: 'All checked' };
}

export function windText(wind: Wind | null, variable: boolean): { headline: string; detail: string } | null {
	if (!wind) return null;
	const kt = Math.abs(wind.headwind).toFixed(0);
	if (variable) return { headline: `${kt} kt tail`, detail: 'Variable wind, applied as a tailwind' };
	return { headline: `${kt} kt ${wind.headwind >= 0 ? 'head' : 'tail'}`, detail: `Crosswind ${wind.crosswind.toFixed(0)} kt` };
}

export const WIND_CHOICES: Record<WindForDistances, string> = { entered: 'As entered', none: 'No wind', tail3: 'Tailwind 3 kt' };
/** Which wind the distances use, in words, the same on screen and on the Report. */
export function windChoiceText(r: Pick<Results, 'wind' | 'distanceWind'>, choice: WindForDistances = 'entered'): string {
	const label = WIND_CHOICES[choice];
	return ignoresEnteredTailwind(r.wind, choice) ? `${label} chosen: the entered ${Math.round(-r.wind!.headwind)} kt tailwind is not used` : label;
}

/** The landing airfield's atmosphere and wind: its own when landing elsewhere, else the departure's. */
export function landingConditions(r: Results): Pick<Results, 'atmosphere' | 'wind' | 'distanceWind'> {
	return r.landingAt ?? r;
}

/** The exact altitudes, then the rule of thumb in short for beside them and in full for its info tip. */
export function altitudeText(r: Pick<Results, 'atmosphere'>): { pressure: string; density: string; ruleOfThumb: string; ruleOfThumbTip: string } | null {
	const atm = r.atmosphere;
	if (!atm) return null;
	const ft = (x: number) => `${Math.round(x)} ft`, rule = atm.ruleOfThumb;
	const both = `${rule.densityAltitudeFt != null ? `DA ${ft(rule.densityAltitudeFt)}, ` : ''}PA ${ft(rule.pressureAltitudeFt)}`;
	return {
		pressure: ft(atm.pressureAltitudeFt),
		density: atm.densityAltitudeFt != null ? ft(atm.densityAltitudeFt) : 'Not available',
		ruleOfThumb: rule.densityAltitudeFt != null ? `DA ${ft(rule.densityAltitudeFt)}` : `PA ${ft(rule.pressureAltitudeFt)}`,
		ruleOfThumbTip: `Rule of thumb: ${both}, as worked on paper: 27 ft per hPa from 1013 hPa, ISA falls 2 °C per 1000 ft from 15 °C, and 120 ft per °C off ISA. For comparing with your own working only. The distances use the exact values.`
	};
}

/** `lines`: the step's working under it. Reports made before it have none, and all in `step`. */
export type WorkingRow = { step: string; lines?: string[]; total: string; groundRoll: string; source: string };

/** The steps behind a distance, each with its manual source, ending with the rounded result. */
export function workingRows(a: Aircraft, r: PerformanceResult): WorkingRow[] {
	const n = (x: number | null) => (x === null ? '–' : x.toFixed(1));
	const rows: WorkingRow[] = r.steps.map((s, i) => ({ step: `${i + 1}. ${s.detail}`, lines: [...(s.lines ?? []), ...(s.cells ? [`Table values ${s.cells.join(', ')}`] : [])], total: n(s.total), groundRoll: n(s.groundRoll), source: sourceText(a, s.source) }));
	if (r.status === 'ok' && rows.length) rows.push({ step: `Rounded up, ${r.unit}`, total: r.total === null ? '–' : String(r.total), groundRoll: r.groundRoll === null ? '–' : String(r.groundRoll), source: '' });
	return rows;
}

export function sourceText(a: Aircraft, id: string | undefined): string {
	if (id === OPERATOR_SOURCE) return OPERATOR_SOURCE_TEXT;
	const s = id ? a.sources[id] : undefined;
	if (!s) return '';
	return [s.document, s.revision && `Rev. ${s.revision}`, s.page && `p. ${s.page}`].filter(Boolean).join(' ');
}

/** The mass and balance table: one row per item, then takeoff and landing, in display decimals. */
export function massBalanceRows(a: Aircraft, r: Results) {
	const mass = (x: number) => x.toFixed(a.display.massDecimals), arm = (x: number) => x.toFixed(a.display.armDecimals), moment = (x: number) => x.toFixed(2);
	const row = (x: { mass: number; arm: number; moment: number }) => ({ mass: mass(x.mass), arm: arm(x.arm), moment: moment(x.moment) });
	return { rows: r.massBalance.rows.map((x) => ({ id: x.id, label: x.label, ...row(x) })), takeoff: row(r.massBalance.takeoff), landing: row(r.massBalance.landing) };
}

/** Where a value came from, worded the same in the field and on the Report. */
export function valueSource(calc: Pick<Calculation, 'status' | 'sources' | 'changed'>, key: string): string {
	const status = calc.status[key], from = calc.sources[key];
	if (status === 'pre') return `From ${from}${calc.changed[key] ? `, was ${calc.changed[key]}` : ''}, not yet confirmed`;
	if (status === 'ok') return from === AIRCRAFT_DATA ? 'From aircraft data' : `From ${from}, confirmed`;
	return 'Entered by pilot';
}
