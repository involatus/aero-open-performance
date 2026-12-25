/**
 * A Data Owner's session in the admin area: who is signed in, what is published, the draft being edited and
 * whether it has unsaved changes. Everything that talks to the server goes through here, so the page only
 * shows this state and calls these actions. The server comes in as `api`, and tests stand in for it.
 */
import type { Aircraft } from '../aircraft/schema.ts';
import type { OperatorProfile } from '../data/operator-profile.ts';
import { nextReleaseNumber } from '../data/build-release.ts';
import type { AdminStatus, Overview } from '../server/admin-requests.ts';
import { NEW_AIRCRAFT, copyForNewAircraft } from './table-grid.ts';
import { draftId } from './editing.ts';

/** One request to the admin area of the server. Rejects with the message for the person when it is refused. */
export type AdminApi = (action: string, body?: Record<string, unknown>) => Promise<any>;

export const browserApi: AdminApi = async (action, body = {}) => {
	const response = await fetch('/api/admin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...body }) });
	const data = await response.json();
	if (!response.ok) throw new Error(data.error ?? 'That didn\'t work.');
	return data;
};

export type PublishRequest = { notes: string; withdraw?: { registration: string; reason: string }; include: string[] };

export class AdminSession {
	status = $state<AdminStatus | null>(null);
	overview = $state<Overview | null>(null);
	/** What the last action has to say, or why it failed. */
	message = $state('');
	/** What stopped the last publish. */
	problems = $state<string[]>([]);
	working = $state(false);
	/** A draft has the shape of an aircraft file, even while values are still missing or invalid. */
	editing = $state<{ id: string; aircraft: Aircraft; version: string | null } | null>(null);
	dirty = $state(false);
	/** Leaving a draft with unsaved changes, or deleting one, takes a second tap. */
	confirmDiscard = $state(false);
	confirmDelete = $state<string | null>(null);
	#api: AdminApi;
	#opened: () => void;

	/** `opened` runs each time a draft is opened for editing, so the page can start it on its first section. */
	constructor(api: AdminApi, opened: () => void = () => {}) {
		this.#api = api;
		this.#opened = opened;
	}

	/** The number the next release gets, unless files left by a failed publish make the server pass it. */
	get nextRelease() { return nextReleaseNumber(this.overview?.index ?? null); }
	/** Pilots can only lose an aircraft through a withdrawal, so every published one can be withdrawn. */
	get withdrawable(): string[] {
		const published = this.overview?.index?.aircraft.filter((e) => !e.withdrawn).map((e) => e.registration) ?? [];
		const drafts = this.overview?.drafts.map((d) => d.registration).filter(Boolean) ?? [];
		return [...new Set([...published, ...drafts])];
	}
	/** What pilots have of an aircraft now, unless it is withdrawn. */
	published(registration: string) {
		return this.overview?.index?.aircraft.find((e) => e.registration === registration && !e.withdrawn);
	}

	/** One action at a time. A failure becomes the message; true when it went through. */
	async run(task: () => Promise<void>): Promise<boolean> {
		this.working = true; this.message = ''; this.problems = [];
		let ok = true;
		try { await task(); } catch (e) { this.message = (e as Error).message; ok = false; }
		this.working = false;
		return ok;
	}

	async start() {
		try {
			this.status = await this.#api('status');
			if (this.status!.signedIn) await this.refresh();
		} catch (e) { this.message = (e as Error).message; }
	}
	async refresh() {
		this.overview = await this.#api('overview');
	}
	reload() {
		return this.run(async () => { await this.refresh(); this.message = 'Reloaded.'; });
	}
	signIn(name: string, password: string) {
		return this.run(async () => {
			await this.#api('signIn', { name, password });
			this.status = await this.#api('status');
			await this.refresh();
		});
	}
	async signOut() {
		await this.#api('signOut');
	}

	#open(id: string, aircraft: unknown, version: string | null) {
		this.editing = { id, aircraft: structuredClone(aircraft) as Aircraft, version };
		this.dirty = false;
		this.#opened();
	}
	openDraft(id: string) {
		return this.run(async () => { const d = await this.#api('getDraft', { id }); this.#open(id, d.data.aircraft, d.version); });
	}
	/** A blank aircraft, or an independent copy of another draft, saved and opened. */
	createAircraft(registration: string, copyFrom: string) {
		return this.run(async () => {
			const reg = registration.trim();
			if (!reg) throw new Error('Enter a registration first.');
			let aircraft: unknown = NEW_AIRCRAFT(reg);
			if (copyFrom) aircraft = copyForNewAircraft((await this.#api('getDraft', { id: copyFrom })).data.aircraft, reg);
			const id = draftId(reg), saved = await this.#api('saveDraft', { id, aircraft });
			await this.refresh();
			this.#open(id, aircraft, saved.version);
		});
	}
	/** An aircraft file as text becomes a draft under its registration. */
	importDraft(text: string) {
		return this.run(async () => {
			let aircraft: { registration?: string };
			try { aircraft = JSON.parse(text); } catch { throw new Error('That file isn\'t valid JSON.'); }
			if (!aircraft?.registration) throw new Error('That file has no registration.');
			await this.#api('saveDraft', { id: draftId(aircraft.registration), aircraft });
			await this.refresh();
			this.message = `Imported ${aircraft.registration} as a draft.`;
		});
	}
	touch() { this.dirty = true; }
	save() {
		return this.run(async () => {
			const e = this.editing!;
			const saved = await this.#api('saveDraft', { id: e.id, aircraft: $state.snapshot(e.aircraft), version: e.version });
			e.version = saved.version;
			this.dirty = false;
			this.message = 'Saved.';
		});
	}
	/** Back to the list. With unsaved changes the first call only asks, and the second discards them. */
	async close() {
		if (this.dirty && !this.confirmDiscard) { this.confirmDiscard = true; return; }
		this.confirmDiscard = false; this.dirty = false;
		this.editing = null;
		await this.run(() => this.refresh());
	}
	/** The first call only asks, and the second deletes. */
	async removeDraft(id: string) {
		if (this.confirmDelete !== id) { this.confirmDelete = id; return; }
		this.confirmDelete = null;
		await this.run(async () => { await this.#api('deleteDraft', { id }); await this.refresh(); });
	}

	saveSettings(settings: OperatorProfile) {
		return this.run(async () => { await this.#api('saveSettings', { settings }); await this.refresh(); this.message = 'Saved.'; });
	}
	/** True when a release was published. When the checks stop it, `problems` says what to fix. */
	async publish(request: PublishRequest): Promise<boolean> {
		let published = false;
		await this.run(async () => {
			const withdraw = request.withdraw ? { [request.withdraw.registration]: request.withdraw.reason } : undefined;
			const result = await this.#api('publish', { notes: request.notes, withdraw, include: request.include });
			if (!result.ok) { this.problems = result.problems; this.message = 'Nothing was published. Fix these first:'; return; }
			await this.refresh();
			this.message = `Published Release ${result.release}. Pilots see it when they next check for new data.`;
			published = true;
		});
		return published;
	}
	restore(release: number, registration: string) {
		return this.run(async () => {
			await this.#api('restore', { release, registration });
			await this.refresh();
			this.message = `${registration} from Release ${release} is now the draft. Publish to make it a new release.`;
		});
	}
}
