<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { Performance } from '#lib/aircraft/schema.ts';
	import type { Calculation as Results } from '#lib/engine/index.ts';
	import { OLD_CALCULATION_DAYS, chooseCondition, conditionChoiceAt, conditionCorrections, conditionItemKey, conditionSettled, isOldCalculation, placeOfKey, runwayFor, type Calculation, type Field } from '#lib/app/calculation.ts';
	import Card from '../../ui/Card.svelte';
	import Segmented from '../../ui/Segmented.svelte';
	import PlaceConditions from './PlaceConditions.svelte';
	import StepHeading from './StepHeading.svelte';

	let { calc, results, perf, fields, numberField, closePad }: {
		calc: Calculation; results: Results; perf: Performance | null; fields: Field[]; numberField: Snippet<[Field]>;
		closePad: () => void;
	} = $props();

	const now = Date.now();
	const fieldsAt = (place: 'departure' | 'landing') => fields.filter((f) => placeOfKey(f.key) === place);
	/** What the airfield list says about each chosen runway, to help choose the matching condition. */
	let surfaceNote = $derived.by(() => {
		const line = (r: NonNullable<Calculation['airfield']>['runway'] | undefined, name: string) => (r ? `${name} ${r.designator} is ${r.surface || 'of unknown surface'} in the airfield list.` : '');
		if (!calc.landingElsewhere) return line(runwayFor(calc, 'takeoff'), 'Runway');
		return [line(runwayFor(calc, 'takeoff'), 'Departure runway'), line(runwayFor(calc, 'landing'), 'Landing runway')].filter(Boolean).join(' ');
	});
	/** A condition's name up to its first comma on the main line and the rest below, such as "Grass" over "skis raised", so long labels fit side by side. */
	function conditionOption(c: { id: string; label: string }) {
		const [name, ...rest] = c.label.split(', ');
		return { id: c.id, label: name, detail: rest.join(', ') || undefined };
	}
</script>

<StepHeading title="Conditions" subtitle={calc.landingElsewhere ? 'Departure and landing airfields, weather and runway surface.' : 'Departure airfield, weather and runway surface.'} />

{#if isOldCalculation(calc, now)}<div class="banner unk" role="status">This calculation is more than {OLD_CALCULATION_DAYS} days old. Get fresh weather.</div>{/if}

<PlaceConditions place="departure" named={!!calc.landingElsewhere} {calc} {results} fields={fieldsAt('departure')} {numberField} {closePad} />

<Card title="Landing">
	<Segmented
		inline label="Landing at"
		options={[{ id: 'same', label: 'Departure airfield' }, { id: 'elsewhere', label: 'Another airfield' }]}
		value={calc.landingElsewhere ? 'elsewhere' : 'same'}
		onchange={(id) => { closePad(); calc.landingElsewhere = id === 'elsewhere'; }}
	>
		{#snippet info()}{calc.landingElsewhere ? 'The landing distance uses the landing airfield\'s elevation, runway and weather. The takeoff keeps the departure values.' : 'The landing distance uses the departure airfield\'s elevation, runway and weather.'}{/snippet}
	</Segmented>
</Card>

{#if calc.landingElsewhere}
	<PlaceConditions place="landing" named {calc} {results} fields={fieldsAt('landing')} {numberField} {closePad} />
{/if}

{#if perf}
	<Card title="Runway surface" description={surfaceNote || 'Choose the condition that matches the runway.'}>
		{#each [['takeoff', 'Takeoff', perf.takeoff, calc.takeoffCondition], ['landing', 'Landing', perf.landing, calc.landingCondition]] as const as [phase, label, list, chosen] (phase)}
			{@const condition = list.find((c) => c.id === chosen)}
			{@const corrections = conditionCorrections(condition)}
			{@const by = conditionChoiceAt(calc, phase)}
			{@const open = list.length > 1 && !conditionSettled(calc, phase)}
			{@const runway = runwayFor(calc, phase)}
			<div id={`w-${conditionItemKey(phase)}`} class={['-mx-2 flex scroll-m-4 flex-col gap-1 rounded-xl p-2', open && 'ring-2 ring-amber']}>
				<Segmented inline {label} options={list.map(conditionOption)} minWidth={88} textDetail value={chosen} onchange={(id) => chooseCondition(calc, phase, id)}>
					{#snippet info()}
						{#if condition}<strong class="text-ink">{condition.label}.</strong>{/if}
						{#if by === 'runway' && runway}Chosen from the airfield list: runway {runway.designator} is {runway.surface}.
						{:else if by === 'airfield' && runway}Chosen from the airfield list: runway {runway.designator} is {runway.surface}, but the list can't tell, for example, snow.
						{:else if open && runway}Runway {runway.designator}'s surface in the airfield list matches no single condition.{/if}
						{corrections.length ? `Corrections: ${corrections.join('; ')}.` : 'No correction beyond the table and wind.'}
					{/snippet}
				</Segmented>
				{#if open}<p class="text-[13px] font-semibold text-ink sm:pl-[92px]">{by === 'airfield' && runway ? 'Tap the chosen surface to confirm it, or choose another.' : `Choose the ${phase} surface.`}</p>{/if}
			</div>
		{/each}
	</Card>

{/if}
