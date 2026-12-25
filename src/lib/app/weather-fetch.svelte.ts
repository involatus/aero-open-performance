/**
 * Fetching the weather for one airfield on the Conditions step: one request at a time, and an answer that was
 * overtaken is dropped. Choosing an airfield while a METAR or the device's position is still on its way must
 * never put the earlier answer under the new airfield. The component shows `busy`, `message` and `note`.
 */
import type { WeatherLookup } from '../weather/lookup.ts';
import type { WeatherQuery, WeatherReport } from '../weather/provider.ts';
import { nearestFrom } from './place-weather.ts';
import type { Place } from './calculation.ts';

type Position = { lat: number; lon: number };

export type WeatherFetchDevice = {
	lookUp: (query: WeatherQuery) => Promise<WeatherLookup>;
	canLocate: () => boolean;
	/** The device's own position. Rejects when it isn't available. */
	locate: () => Promise<Position>;
};

export class WeatherFetch {
	busy = $state(false);
	/** Why there is no weather, for the pilot. */
	message = $state('');
	/** Says when the app fetched or refreshed the weather by itself, so nothing changes unseen. */
	note = $state('');
	/** The newest request. An answer to an older one is dropped. */
	#request = 0;
	#device: WeatherFetchDevice;
	#begin: () => (report: WeatherReport) => void;

	/** `begin` runs as a request starts; what it returns takes the report, so the report lands where the request started. */
	constructor(device: WeatherFetchDevice, begin: () => (report: WeatherReport) => void) {
		this.#device = device;
		this.#begin = begin;
	}

	/** True once a report was applied. `replace`: takes over from a request still running, whose answer is then dropped. */
	async load(query: WeatherQuery, replace = false): Promise<boolean> {
		if (this.busy && !replace) return false;
		const request = ++this.#request;
		this.busy = true; this.message = '';
		const apply = this.#begin();
		const result = await this.#device.lookUp(query);
		if (request !== this.#request) return false;
		if (result.ok) apply(result.report); else this.message = result.message;
		this.busy = false;
		return result.ok;
	}

	/** A fetch the pilot didn't ask for: the airfield's own METAR, or the nearest station's when it has none. */
	async forAirfield(airfield: Position, note: string, replace = false) {
		this.note = '';
		if (await this.load({ lat: airfield.lat, lon: airfield.lon }, replace)) this.note = note;
	}

	/** From the chosen airfield when there is one, so a field without a METAR gets its nearest station. */
	nearest(place: Place, airfield: Position | null): Promise<boolean> {
		this.message = '';
		const from = nearestFrom(place, airfield, this.#device.canLocate());
		if (from.from === 'airfield') return this.load({ lat: from.lat, lon: from.lon });
		if (from.from === 'none') { this.message = from.message; return Promise.resolve(false); }
		// Waiting for the position counts as a request, so an airfield chosen meanwhile takes over from it too.
		const request = ++this.#request;
		this.busy = true;
		return this.#device.locate().then(
			(p) => { if (request !== this.#request) return false; this.busy = false; return this.load({ lat: p.lat, lon: p.lon }); },
			() => { if (request !== this.#request) return false; this.busy = false; this.message = 'Location isn\'t available. Enter a station code instead.'; return false; }
		);
	}
}
