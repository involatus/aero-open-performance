<script lang="ts">
	import type { Snippet } from 'svelte';
	import { ToggleGroup } from 'bits-ui';
	import InfoTip from './InfoTip.svelte';

	type Option = { id: string; label: string; detail?: string };
	let {
		label, options, value, onchange, inline = false, minWidth = 104, info, textDetail = false
	}: {
		label: string; options: Option[]; value: string; onchange: (id: string) => void;
		/** The label sits beside the choices instead of above them. */
		inline?: boolean;
		/** Each choice is at least this wide; a longer label wraps inside its choice. */
		minWidth?: number;
		/** Explanation behind an info icon beside the label, so the choices stay uncluttered. */
		info?: Snippet;
		/** Each choice's `detail` is words, not figures, so it is set in the text font. */
		textDetail?: boolean;
	} = $props();
	const id = $props.id();
</script>

<div class={['flex min-w-0 gap-x-3 gap-y-1.5', inline ? 'flex-wrap items-center' : 'flex-col']}>
	<span class={['flex items-center gap-1', inline && 'flex-[0_0_80px]']}><span id={id} class="label-caps">{label}</span>{#if info}<InfoTip label={`About ${label.toLowerCase()}`}>{@render info()}</InfoTip>{/if}</span>
	<!-- One option is always chosen. The choice is always read from `value`, so tapping the current one can't clear it on screen; it is reported again, as a confirmation. -->
	<ToggleGroup.Root
		type="single"
		bind:value={() => value, (next) => onchange(next || value)}
		aria-labelledby={id}
		style={`grid-template-columns: repeat(auto-fit, minmax(${minWidth}px, 1fr))`}
		class={['grid min-w-0 gap-1 rounded-[10px] bg-canvas p-1', inline && 'flex-[1_1_440px]']}
	>
		{#each options as option (option.id)}
			<ToggleGroup.Item
				value={option.id}
				class="flex min-h-11 flex-col items-center justify-center rounded-[7px] border-0 bg-transparent px-2 py-1 text-center leading-tight font-normal text-balance break-words text-ink-2 data-[state=on]:bg-surface data-[state=on]:font-semibold data-[state=on]:text-ink data-[state=on]:shadow-raised"
			>
				{option.label}
				{#if option.detail}<small class={['text-xs font-normal text-muted', !textDetail && 'num']}>{option.detail}</small>{/if}
			</ToggleGroup.Item>
		{/each}
	</ToggleGroup.Root>
</div>
