import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const AIRCRAFT = ['TEST-DR', 'TEST-SR', 'TEST-GL', 'TEST-KF'];

async function failOnErrors(page: Page) {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
	return errors;
}
const stepButton = (page: Page, name: string) => page.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: new RegExp(`^${name}`) });
const summary = (page: Page) => page.getByRole('region', { name: 'Summary' });
const reportRows = (page: Page) => page.getByRole('list', { name: 'Reports' }).getByRole('listitem');
async function newCalculation(page: Page, item: 'Next flight' | 'New aircraft') {
	await page.getByRole('button', { name: 'New calculation' }).click();
	await page.getByRole('menuitem', { name: new RegExp(`^${item}`) }).click();
}
/** In a calculation it sits in the More menu; on the aircraft list it is a button. */
async function checkForNewData(page: Page) {
	const button = page.getByRole('button', { name: 'Check for new data' });
	if (await button.isVisible()) { await button.click(); return; }
	await page.getByRole('button', { name: 'More' }).click();
	await page.getByRole('menuitem', { name: 'Check for new data' }).click();
}
/** The station field and its buttons fold away once there is weather; open them when they are hidden. */
async function getMetar(page: Page) {
	const button = page.getByRole('button', { name: 'Get METAR' });
	if (!(await button.isVisible())) await page.getByRole('button', { name: /^(Get a METAR|Use another station)$/ }).click();
	await button.click();
}
/** Confirms the takeoff and landing conditions as they stand, as a pilot taps the chosen one. */
async function confirmSurfaces(page: Page) {
	for (const phase of ['takeoff', 'landing']) {
		const chosen = page.locator(`[id="w-condition:${phase}"]`).getByRole('radio', { checked: true });
		const name = await chosen.getAttribute('aria-label') ?? await chosen.innerText();
		await chosen.click();
		// Tapping the chosen one confirms it and leaves it chosen.
		await expect(page.locator(`[id="w-condition:${phase}"]`).getByRole('radio', { name, exact: true })).toBeChecked();
	}
}
async function type(page: Page, id: string, value: string) {
	await page.locator(`[id="f-${id}"]`).click();
	for (const key of value) await page.locator('.keys button', { hasText: new RegExp(`^${key === '.' ? '\\.' : key}$`) }).click();
}

for (const name of AIRCRAFT) {
	test(`${name}: every step opens without an error`, async ({ page }) => {
		const errors = await failOnErrors(page);
		await page.goto('/');
		await page.getByRole('button', { name: new RegExp(`^${name}`) }).click();
		for (const step of ['2 · Fuel', '3 · Conditions', '4 · Send', '1 · Load']) {
			await stepButton(page, step).click();
			await expect(page.getByRole('navigation', { name: 'Steps' }).locator('[aria-current=step]')).toContainText(step);
		}
		await page.getByRole('button', { name: 'Calculation steps' }).click();
		await expect(summary(page)).toBeVisible();
		await expect(page.getByRole('img', { name: /^CG envelope/ }).first()).toBeVisible();
		expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
		expect(errors).toEqual([]);
	});
}

test('full flow: confirm, block on a limit, next flight, and keep it after a reload', async ({ page }) => {
	const errors = await failOnErrors(page);
	await page.goto('/');
	await page.getByRole('button', { name: /^TEST-DR/ }).click();
	await type(page, 'load:pilot', '80');
	await page.locator('.keys button', { hasText: 'Next field' }).click();

	await stepButton(page, '2 · Fuel').click();
	await expect(page.locator('[id="w-flow"]')).toContainText('From aircraft data');
	await expect(page.locator('[id="w-flow"]').getByRole('button', { name: 'Confirm' })).toHaveCount(0);
	await type(page, 'fuel:front', '20');
	await type(page, 'fuel:rear', '20');
	await type(page, 'time', '1');
	await page.locator('.keys button', { hasText: 'Next field' }).click();

	await stepButton(page, '3 · Conditions').click();
	for (const [id, value] of [['elev', '500'], ['rwy', '9'], ['qnh', '1013'], ['oat', '15'], ['wdir', '90'], ['wspd', '5']]) await type(page, id, value);
	await page.locator('.keys button', { hasText: 'Done' }).click();
	await confirmSurfaces(page);

	await stepButton(page, '4 · Send').click();
	await page.locator('#f-place').fill('LSXX');
	await page.locator('#f-name').fill('A Pilot');
	await page.getByRole('checkbox').click();
	await expect(summary(page).getByRole('button')).toHaveText('All checked');

	await stepButton(page, '1 · Load').click();
	await type(page, 'load:rear', '101');
	await expect(summary(page).getByRole('button')).toHaveText('1 limit over');
	await page.locator('[id="w-load:rear"]').getByRole('button', { name: 'Empty' }).click();
	await expect(summary(page).getByRole('button')).toHaveText('All checked');

	await newCalculation(page, 'Next flight');
	await expect(page.getByRole('tab')).toHaveCount(2);
	await expect(page.locator('[id="w-fuel:front"]')).toContainText('From previous flight');
	await expect(page.locator('[id="f-fuel:front"]')).toHaveValue('8');

	// Saving is asynchronous: wait until the store holds both tabs, which also proves it was written.
	await expect.poll(() => page.evaluate(() => new Promise((done) => {
		const open = indexedDB.open('keyval-store');
		open.onsuccess = () => {
			const get = open.result.transaction('keyval').objectStore('keyval').get('calculations-v1');
			get.onsuccess = () => done(get.result?.tabs?.length ?? 0);
		};
	}))).toBe(2);
	await page.reload();
	await expect(page.getByRole('tab')).toHaveCount(2);
	await expect(page.getByRole('tab').first()).toContainText('TEST-DR LSXX');
	expect(errors).toEqual([]);
});

test('the version shows on the aircraft list and in the More menu, with its commit', async ({ page }) => {
	const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
	const build = new RegExp(`ersion ${version.replaceAll('.', '\\.')} \\([0-9a-f]{7}\\)`);
	await page.goto('/');
	await expect(page.getByText(build)).toBeVisible();
	await expect(page.getByRole('link', { name: "What's new" })).toHaveAttribute('href', `https://github.com/involatus/aero-open-performance/releases/tag/v${version}`);
	await page.getByRole('button', { name: 'More' }).click();
	await expect(page.getByRole('menu').getByText(build)).toBeVisible();
	if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
});

test('tabs close with ×, and the start page can check for new data', async ({ page }) => {
	const errors = await failOnErrors(page);
	await page.goto('/');
	await page.getByRole('button', { name: /^TEST-DR/ }).click();
	await newCalculation(page, 'New aircraft');
	await page.getByRole('button', { name: /^TEST-KF/ }).click();
	await expect(page.getByRole('tab')).toHaveCount(2);
	await page.getByRole('button', { name: /^Close .*TEST-KF/ }).click();
	await expect(page.getByRole('tab')).toHaveCount(1);
	await expect(page.getByRole('tab', { selected: true })).toContainText('TEST-DR');
	await page.getByRole('button', { name: /^Close / }).click();
	await expect(page.getByRole('heading', { name: 'Choose an aircraft' })).toBeVisible();
	await checkForNewData(page);
	await expect(page.getByText('This is the latest data.')).toBeVisible();
	expect(errors).toEqual([]);
});

test('airfield list: find offline, choose a runway, confirm; unknown fields are typed by hand', async ({ page, context }) => {
	const errors = await failOnErrors(page);
	await page.goto('/');
	await page.waitForFunction(async () => (await navigator.serviceWorker.ready).active?.state === 'activated');
	await page.reload();
	await page.getByRole('button', { name: /^TEST-GL/ }).click();
	await stepButton(page, '3 · Conditions').click();
	await context.setOffline(true);
	await page.getByLabel('Departure airfield').fill('LSZF');
	await page.getByRole('button', { name: 'Find' }).click();
	await expect(page.locator('#airfield-found')).toContainText('LSZF Birrfeld Airfield · 396 m');
	await expect(page.locator('[id="f-elev"]')).toHaveValue('396');
	await page.getByRole('radio', { name: /^08R 080° Grass/ }).click();
	// The runway from the list is the pilot's choice: its fields fold away until Change.
	await expect(page.locator('[id="f-rwy"]')).toHaveCount(0);
	await page.locator('#airfield-found').getByRole('button', { name: 'Change' }).click();
	await expect(page.locator('[id="f-rwy"]')).toHaveValue('08');
	await expect(page.getByText('Runway 08, heading 080°')).toBeVisible();
	await expect(page.getByText('Runway 08R is GRASS in the airfield list')).toBeVisible();
	// The other takeoff condition is for paved runways, so the list's grass settles it: nothing to confirm.
	const takeoffSurface = page.locator('[id="w-condition:takeoff"]');
	await expect(takeoffSurface.getByRole('radio', { name: 'Soft grass' })).toBeChecked();
	await expect(takeoffSurface).not.toContainText('Choose the takeoff surface');
	await expect(page.locator('#w-rwy')).toContainText('From airfield list LSZF');
	await page.getByLabel('Departure airfield').fill('Nowhere strip');
	await page.getByRole('button', { name: 'Find' }).click();
	await expect(page.getByText('Not in the airfield list. Enter the elevation and runway by hand.')).toBeVisible();
	await context.setOffline(false);
	expect(errors).toEqual([]);
});

test('starts with no connection', async ({ page, context }) => {
	await page.goto('/');
	await page.evaluate(() => navigator.serviceWorker.ready);
	await page.reload();
	await context.setOffline(true);
	await page.reload();
	await expect(page.getByRole('heading', { name: 'Choose an aircraft' })).toBeVisible();
	await context.setOffline(false);
});

test('report: created, shared, permanent, and stale after a change', async ({ page }) => {
	const errors = await failOnErrors(page);
	await page.addInitScript(() => {
		const w = window as unknown as { shared: { name: string; type: string; head: string; size: number; b64: string }[] };
		w.shared = [];
		navigator.canShare = () => true;
		navigator.share = async (data) => {
			const file = (data as { files: File[] }).files[0];
			const bytes = new Uint8Array(await file.arrayBuffer());
			let binary = '';
			bytes.forEach((b) => { binary += String.fromCharCode(b); });
			w.shared.push({ name: file.name, type: file.type, head: binary.slice(0, 5), size: file.size, b64: btoa(binary) });
		};
	});
	await page.goto('/');
	await page.getByRole('button', { name: /^TEST-DR/ }).click();
	await type(page, 'load:pilot', '80');
	await page.locator('.keys button', { hasText: 'Next field' }).click();
	await stepButton(page, '2 · Fuel').click();
	await type(page, 'fuel:front', '20');
	await type(page, 'fuel:rear', '20');
	await type(page, 'time', '1');
	await page.locator('.keys button', { hasText: 'Next field' }).click();
	await stepButton(page, '3 · Conditions').click();
	for (const [id, value] of [['elev', '500'], ['rwy', '9'], ['qnh', '1013'], ['oat', '15'], ['wdir', '90'], ['wspd', '5']]) await type(page, id, value);
	await page.locator('.keys button', { hasText: 'Done' }).click();
	await confirmSurfaces(page);
	await stepButton(page, '4 · Send').click();
	await expect(page.getByRole('button', { name: 'Create report' })).toBeDisabled();
	await page.locator('#f-place').fill('LSXX');
	await page.locator('#f-name').fill('A Pilot');
	await page.getByRole('checkbox').click();

	await page.getByRole('button', { name: 'Create report' }).click();
	await expect(page.locator('.banner')).toContainText('Not sent');
	await page.getByRole('button', { name: 'Share PDF' }).click();
	await expect(page.locator('.banner')).toContainText('Shared, delivery unknown');
	const shared = await page.evaluate(() => (window as unknown as { shared: { name: string; type: string; head: string; size: number; b64: string }[] }).shared);
	expect(shared).toHaveLength(1);
	expect(shared[0].head).toBe('%PDF-');
	expect(shared[0].type).toBe('application/pdf');
	expect(shared[0].name).toMatch(/^AOP-\d{14}-[0-9A-F]{8}\.pdf$/);
	if (process.env.REPORT_PDF_OUT) writeFileSync(process.env.REPORT_PDF_OUT, Buffer.from(shared[0].b64, 'base64'));

	await stepButton(page, '1 · Load').click();
	await type(page, 'load:pilot', '85');
	await page.locator('.keys button', { hasText: 'Next field' }).click();
	await stepButton(page, '4 · Send').click();
	await expect(page.locator('.banner')).toContainText('The inputs changed');
	await expect(page.getByRole('button', { name: 'Create report' })).toBeEnabled();
	await page.getByRole('button', { name: 'Create report' }).click();
	await expect(page.getByRole('button', { name: 'Reports, 2' })).toBeVisible();

	await page.reload();
	await page.getByRole('button', { name: 'Reports, 2' }).click();
	await expect(reportRows(page)).toHaveCount(2);
	await expect(reportRows(page).nth(1)).toContainText('Shared, delivery unknown');
	await expect(reportRows(page).nth(0)).toContainText('Not sent');
	await reportRows(page).nth(0).getByRole('button', { name: 'Delete' }).click();
	await expect(reportRows(page)).toHaveCount(2);
	await page.getByRole('button', { name: 'Tap again to delete' }).click();
	await expect(reportRows(page)).toHaveCount(1);
	expect(errors).toEqual([]);
});

test('report can be created with no connection', async ({ page, context }) => {
	const errors = await failOnErrors(page);
	await page.goto('/');
	await page.evaluate(() => navigator.serviceWorker.ready);
	await page.reload();
	await page.getByRole('button', { name: /^TEST-KF/ }).click();
	await context.setOffline(true);
	await type(page, 'load:seats', '150');
	await page.locator('.keys button', { hasText: 'Next field' }).click();
	await stepButton(page, '2 · Fuel').click();
	await type(page, 'fuel:main', '60');
	await type(page, 'time', '0');
	await type(page, 'flow', '0');
	await page.locator('.keys button', { hasText: 'Done' }).click();
	await stepButton(page, '3 · Conditions').click();
	for (const [id, value] of [['elev', '0'], ['rwy', '36'], ['qnh', '1013'], ['oat', '15'], ['wdir', '0'], ['wspd', '0']]) await type(page, id, value);
	await page.locator('.keys button', { hasText: 'Done' }).click();
	await stepButton(page, '4 · Send').click();
	await page.locator('#f-place').fill('LSXX');
	await page.locator('#f-name').fill('A Pilot');
	await page.getByRole('button', { name: 'Create report' }).click();
	await expect(page.locator('.banner')).toContainText('Not sent');
	await context.setOffline(false);
	expect(errors).toEqual([]);
});

const METAR = { raw: 'METAR LSXX 061250Z 24008KT 200V280 9999 FEW040 12/06 Q1009', station: 'LSXX', stationName: 'Example Field', distanceKm: 8.6 };
async function toConditions(page: Page) {
	await page.goto('/');
	await page.getByRole('button', { name: /^TEST-KF/ }).click();
	await stepButton(page, '3 · Conditions').click();
}

test('weather: prefills, needs confirming, and never overwrites what the pilot typed', async ({ page }) => {
	const errors = await failOnErrors(page);
	let calls = 0;
	await page.route('**/api/metar?*', (route) => { calls++; return route.fulfill({ json: METAR }); });
	await toConditions(page);
	expect(calls).toBe(0);
	await page.locator('#f-station').fill('lsxx');
	await expect(page.locator('#f-station')).toHaveValue(/LSXX/i);
	await getMetar(page);
	await expect(page.locator('.metar .raw')).toHaveText(METAR.raw);
	await expect(page.locator('.metar')).toContainText('8.6 km away');
	await expect(page.locator('.flag')).toContainText('200° to 280°');
	// The METAR's values show as a short list, confirmed together.
	const card = page.locator('[id="w-weather:departure"]');
	await expect(card).toContainText('1009 hPa');
	await expect(page.locator('#f-qnh')).toHaveCount(0);
	await expect(summary(page).getByText('to do')).toBeVisible();

	// Changing a value opens its field; what the pilot types is theirs.
	await card.getByRole('button', { name: 'Change' }).nth(1).click();
	await type(page, 'oat', '9');
	await page.locator('.keys button', { hasText: /Next field|Done/ }).click();
	await page.getByRole('button', { name: 'Confirm weather' }).click();
	await expect(card).toContainText('Weather confirmed');
	await card.getByRole('button', { name: 'Change' }).first().click();
	await expect(page.locator('#w-qnh')).toContainText('From METAR LSXX, confirmed');

	// A new report changes the METAR's values and asks again; the typed value stays.
	await page.unroute('**/api/metar?*');
	await page.route('**/api/metar?*', (route) => route.fulfill({ json: { ...METAR, raw: 'METAR LSXX 061320Z 26011KT 14/06 Q1008' } }));
	await getMetar(page);
	await expect(card).toContainText('1008 hPa');
	await expect(page.getByRole('button', { name: 'Confirm weather' })).toBeVisible();
	await expect(card).toContainText('9 °C');
	expect(errors).toEqual([]);
});

for (const [name, status, body, message] of [
	['service down', 502, { error: 'unavailable' }, 'Weather is unavailable right now'],
	['no key set up', 501, { error: 'notConfigured' }, "Weather isn't set up"],
	['no station', 404, { error: 'noStation' }, 'No report found']
] as const) {
	test(`weather failure falls back to manual entry: ${name}`, async ({ page }) => {
		await page.route('**/api/metar?*', (route) => route.fulfill({ status, json: body }));
		await toConditions(page);
		await page.locator('#f-station').fill('LSXX');
		await getMetar(page);
		await expect(page.locator('.banner')).toContainText(message);
		await type(page, 'qnh', '1013');
		await expect(page.locator('#f-qnh')).toHaveValue('1013');
	});
}

test('weather with no connection says so, and manual entry works', async ({ page, context }) => {
	await page.goto('/');
	await page.evaluate(() => navigator.serviceWorker.ready);
	await page.reload();
	await page.getByRole('button', { name: /^TEST-KF/ }).click();
	await stepButton(page, '3 · Conditions').click();
	await context.setOffline(true);
	await page.locator('#f-station').fill('LSXX');
	await getMetar(page);
	await expect(page.locator('.banner')).toContainText('No connection');
	await type(page, 'qnh', '1013');
	await expect(page.locator('#f-qnh')).toHaveValue('1013');
	await context.setOffline(false);
});

test('an old report gets a strong warning', async ({ page }) => {
	await page.route('**/api/metar?*', (route) => route.fulfill({ json: { ...METAR, raw: 'METAR LSXX 010000Z 24008KT 12/06 Q1009' } }));
	await toConditions(page);
	await page.locator('#f-station').fill('LSXX');
	await getMetar(page);
	await expect(page.locator('.metar .banner')).toContainText('minutes old');
});

test('the proxy has no key in this test, and says so without crashing', async ({ request }) => {
	const r = await request.get('/api/metar?station=LSZH', { headers: { 'sec-fetch-site': 'same-origin' } });
	expect([200, 501]).toContain(r.status());
	expect((await request.get('/api/metar?station=../x')).status()).toBe(400);
	expect((await request.get('/api/metar?station=LSZH', { headers: { 'sec-fetch-site': 'cross-site' } })).status()).toBe(403);
});

async function realIndex(page: Page) {
	return (await page.request.get('/data/index.json')).json();
}

test('new data: nothing changes until Install, then the calculation is redone with it', async ({ page }) => {
	const errors = await failOnErrors(page);
	await page.goto('/');
	await page.getByRole('button', { name: /^TEST-DR/ }).click();
	await stepButton(page, '2 · Fuel').click();
	await type(page, 'flow', '12');
	await expect(page.locator('#f-flow')).toHaveValue('12');
	await expect(page.locator('[id="w-flow"]')).not.toContainText('From aircraft data');

	const index = await realIndex(page);
	const next = index.release + 1;
	await page.route('**/data/index.json', (route) => route.fulfill({ json: { ...index, release: next, notes: 'Example update.' } }));
	await checkForNewData(page);
	await expect(page.getByText(`New data available: Release ${next}. Example update.`)).toBeVisible();
	await expect(page.locator('#f-flow')).toHaveValue('12');

	await page.getByRole('button', { name: 'Install' }).click();
	await expect(page.getByText('New data available')).toBeHidden();
	await expect(page.getByText(`Recalculated with Release ${next}`)).toBeVisible();
	// What the pilot typed survives an install.
	await expect(page.locator('#f-flow')).toHaveValue('12');
	expect(errors).toEqual([]);
});

test('a bad download keeps the last verified release', async ({ page }) => {
	await page.goto('/');
	await page.getByRole('button', { name: /^TEST-DR/ }).click();
	const index = await realIndex(page);
	const bad = { ...index, release: index.release + 1, aircraft: index.aircraft.map((e: { sha256: string }, i: number) => (i === 0 ? { ...e, sha256: 'a'.repeat(64) } : e)) };
	await page.route('**/data/index.json', (route) => route.fulfill({ json: bad }));
	await checkForNewData(page);
	await page.getByRole('button', { name: 'Install' }).click();
	await expect(page.getByText(`Update failed, still using Release ${index.release}`)).toBeVisible();
	await expect(summary(page)).toBeVisible();
	await page.unroute('**/data/index.json');
	await page.route('**/data/index.json', (route) => route.abort());
	await page.reload();
	await expect(summary(page)).toBeVisible();
});

test('a withdrawn aircraft is blocked at once, before Install, with the reason', async ({ page }) => {
	await page.goto('/');
	await page.getByRole('button', { name: /^TEST-DR/ }).click();
	await expect(summary(page)).toBeVisible();
	const index = await realIndex(page);
	const withdrawn = { ...index, release: index.release + 1, aircraft: index.aircraft.map((e: { registration: string; type: string; revision: number }) => (e.registration === 'TEST-DR' ? { registration: e.registration, type: e.type, revision: e.revision, withdrawn: { reason: 'Data error found' } } : e)) };
	await page.route('**/data/index.json', (route) => route.fulfill({ json: withdrawn }));
	await checkForNewData(page);
	await expect(page.getByRole('alert')).toContainText('Data error found');
	await expect(summary(page)).toBeHidden();
	await page.getByRole('button', { name: 'New calculation' }).click();
	await expect(page.getByRole('menuitem', { name: /^Next flight/ })).toHaveAttribute('aria-disabled', 'true');
	await page.keyboard.press('Escape');

	await page.route('**/data/index.json', (route) => route.abort());
	await page.reload();
	await expect(page.getByRole('alert')).toContainText('Data error found');

	await page.unroute('**/data/index.json');
	await page.route('**/data/index.json', (route) => route.fulfill({ json: withdrawn }));
	await newCalculation(page, 'New aircraft');
	await expect(page.getByRole('button', { name: /^TEST-DR/ })).toBeHidden();
	await expect(page.getByRole('button', { name: /^TEST-KF/ })).toBeVisible();
});

test('first launch with no data asks to connect, and can then recover', async ({ page }) => {
	await page.route('**/data/index.json', (route) => route.abort());
	await page.goto('/');
	await expect(page.getByText('Connect to the internet once to download aircraft data')).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Choose an aircraft' })).toBeHidden();
	await page.unroute('**/data/index.json');
	await page.getByRole('button', { name: 'Try again' }).click();
	await expect(page.getByRole('heading', { name: 'Choose an aircraft' })).toBeVisible();
});

test('damaged stored data is refused, and calculations cannot run on it', async ({ page }) => {
	await page.goto('/');
	await expect(page.getByRole('heading', { name: 'Choose an aircraft' })).toBeVisible();
	await expect.poll(() => page.evaluate(() => new Promise((done) => {
		const open = indexedDB.open('keyval-store');
		open.onsuccess = () => {
			const get = open.result.transaction('keyval').objectStore('keyval').get('data-release-v1');
			get.onsuccess = () => done(!!get.result);
		};
	}))).toBe(true);
	await page.evaluate(() => new Promise<void>((done) => {
		const open = indexedDB.open('keyval-store');
		open.onsuccess = () => {
			const store = open.result.transaction('keyval', 'readwrite').objectStore('keyval');
			const get = store.get('data-release-v1');
			get.onsuccess = () => {
				const data = get.result;
				data.aircraft[0].tables[Object.keys(data.aircraft[0].tables)[0]].source = 'tampered';
				store.put(data, 'data-release-v1').onsuccess = () => done();
			};
		};
	}));
	await page.route('**/data/index.json', (route) => route.abort());
	await page.reload();
	await expect(page.getByText("The aircraft data on this device is damaged")).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Choose an aircraft' })).toBeHidden();
	await page.unroute('**/data/index.json');
	await page.getByRole('button', { name: 'Try again' }).click();
	await expect(page.getByRole('heading', { name: 'Choose an aircraft' })).toBeVisible();
});

test('warns strongly after 30 days without a check, but still calculates', async ({ page }) => {
	await page.goto('/');
	await page.getByRole('button', { name: /^TEST-KF/ }).click();
	await expect(summary(page)).toBeVisible();
	await expect.poll(() => page.evaluate(() => new Promise((done) => {
		const open = indexedDB.open('keyval-store');
		open.onsuccess = () => {
			const store = open.result.transaction('keyval', 'readwrite').objectStore('keyval');
			const get = store.get('data-meta-v1');
			get.onsuccess = () => {
				if (!get.result) return done(false);
				store.put({ ...get.result, lastCheck: Date.now() - 31 * 86400000 }, 'data-meta-v1').onsuccess = () => done(true);
			};
		};
	}))).toBe(true);
	await page.route('**/data/index.json', (route) => route.abort());
	await page.reload();
	await expect(page.getByText('No check for new aircraft data in over 30 days')).toBeVisible();
	await expect(summary(page)).toBeVisible();
});

test('wind for the calculation: a conservative choice changes distances, never the crosswind', async ({ page }) => {
	const errors = await failOnErrors(page);
	await page.goto('/');
	await page.getByRole('button', { name: /^TEST-KF/ }).click();
	await stepButton(page, '3 · Conditions').click();
	for (const [id, value] of [['elev', '400'], ['rwy', '07'], ['qnh', '1013'], ['oat', '15'], ['wdir', '070'], ['wspd', '12']]) await type(page, id, value);
	await page.getByRole('button', { name: 'Close keypad' }).click();
	const results = page.getByRole('complementary', { name: 'Results' });
	const takeoff = results.getByText('Takeoff · ').locator('..');
	const withHeadwind = await takeoff.textContent();
	await page.getByRole('radio', { name: /^No wind/ }).click();
	await expect(results).toContainText('Distances: No wind');
	await expect(results).toContainText('12 kt head');
	await expect(takeoff).not.toHaveText(withHeadwind!);
	await page.getByRole('radio', { name: /^As entered/ }).click();
	await expect(results).not.toContainText('Distances:');
	expect(errors).toEqual([]);
});

test('landing at another airfield: its own conditions for the landing, on the Report, and the next flight starts there', async ({ page }) => {
	const errors = await failOnErrors(page);
	await page.addInitScript(() => {
		const w = window as unknown as { shared: string[] };
		w.shared = [];
		navigator.canShare = () => true;
		navigator.share = async (data) => {
			const bytes = new Uint8Array(await (data as { files: File[] }).files[0].arrayBuffer());
			let binary = '';
			bytes.forEach((b) => { binary += String.fromCharCode(b); });
			w.shared.push(btoa(binary));
		};
	});
	await page.goto('/');
	// Its landing table has altitude, temperature and a wind correction.
	await page.getByRole('button', { name: /^TEST-SR/ }).click();
	await type(page, 'load:front', '340');
	await stepButton(page, '2 · Fuel').click();
	await type(page, 'fuel:main', '50');
	await type(page, 'time', '1');
	await type(page, 'flow', '15');
	await stepButton(page, '3 · Conditions').click();
	for (const [id, value] of [['elev', '400'], ['rwy', '9'], ['qnh', '1013'], ['oat', '15'], ['wdir', '90'], ['wspd', '5']]) await type(page, id, value);
	await page.getByRole('button', { name: 'Close keypad' }).click();
	await expect(stepButton(page, '3 · Conditions')).toContainText('2 to do');
	await confirmSurfaces(page);
	const results = page.getByRole('complementary', { name: 'Results' });
	const landing = results.getByText(/^Landing · /).locator('..');
	const atDeparture = await landing.textContent();

	await page.getByRole('radio', { name: 'Another airfield' }).click();
	await expect(page.getByRole('heading', { name: 'Landing weather' })).toBeVisible();
	await expect(page.getByText(/A METAR is the weather now, not at your arrival/)).toBeVisible();
	await expect(stepButton(page, '3 · Conditions')).toContainText('6 to do');
	for (const [id, value] of [['elev', '1000'], ['rwy', '36'], ['qnh', '1000'], ['oat', '25'], ['wdir', '90'], ['wspd', '20']]) await type(page, `land:${id}`, value);
	await page.getByRole('button', { name: 'Close keypad' }).click();
	await expect(results).toContainText('Landing density alt.');
	await expect(results).toContainText('Landing wind');
	await expect(landing).not.toHaveText(atDeparture!);
	await expect(results).toContainText('Crosswind 20 kt');

	await stepButton(page, '4 · Send').click();
	await expect(page.getByRole('button', { name: /Enter landing airfield/ })).toBeVisible();
	await page.locator('#f-place').fill('LSXX');
	await page.locator('[id="f-land:place"]').fill('LSYY');
	await page.locator('#f-name').fill('A Pilot');
	await page.getByRole('button', { name: 'Create report' }).click();
	await page.getByRole('button', { name: 'Share PDF' }).click();
	await expect(page.locator('.banner')).toContainText('Shared, delivery unknown');
	const shared = await page.evaluate(() => (window as unknown as { shared: string[] }).shared);
	expect(shared).toHaveLength(1);
	if (process.env.LANDING_PDF_OUT) writeFileSync(process.env.LANDING_PDF_OUT, Buffer.from(shared[0], 'base64'));

	await newCalculation(page, 'Next flight');
	await stepButton(page, '3 · Conditions').click();
	await expect(page.locator('[id="f-elev"]')).toHaveValue('1000');
	await expect(page.getByRole('radio', { name: 'Departure airfield' })).toBeChecked();
	await stepButton(page, '4 · Send').click();
	await expect(page.locator('#f-place')).toHaveValue('LSYY');
	expect(errors).toEqual([]);
});

test('power settings: the first is preselected, picking one sets the fuel flow, and typing one is Other', async ({ page }) => {
	const errors = await failOnErrors(page);
	await page.goto('/');
	await page.getByRole('button', { name: /^TEST-SR/ }).click();
	await stepButton(page, '2 · Fuel').click();
	const settings = page.getByRole('group', { name: 'Power setting' });
	const chosen = settings.locator('[data-state=on]');
	await expect(chosen).toContainText('75 % best power');
	await expect(page.locator('#f-flow')).toHaveValue('17.5');
	await settings.getByText('55 % best economy').click();
	await expect(page.locator('#f-flow')).toHaveValue('11.4');
	await expect(settings.getByText('2500 rpm · best economy · 11.4 USgal/h')).toBeVisible();
	await type(page, 'flow', '14');
	await expect(chosen).toContainText('Other');
	await settings.getByText('65 % best power').click();
	await expect(page.locator('#f-flow')).toHaveValue('15.2');
	expect(errors).toEqual([]);
});
