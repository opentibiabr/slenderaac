<script lang="ts">
	import { Paginator } from '@skeletonlabs/skeleton';
	import { _ } from 'svelte-i18n';

	import { goto } from '$app/navigation';
	import { page as currentPage } from '$app/stores';

	import CharactersTable from '$lib/components/ui/CharactersTable.svelte';
	import Select from '$lib/components/ui/forms/Select.svelte';
	import WorldSelect from '$lib/components/ui/WorldSelect.svelte';
	import { highscoreCategories } from '$lib/highscores';
	import { vocationFilters as vocations } from '$lib/players';
	import { getThemeContext } from '$lib/themes/context';
	import { keepWorld } from '$lib/worlds';

	import type { PageData } from './$types';

	export let data: PageData;
	const theme = getThemeContext();
	$: classic = $theme.profile.presentation.contentSource === 'reference';
	$: HighscoresRenderer = $theme.components.Highscores;
	$: previewParameters = keepWorld(
		new URL('/highscores', $currentPage.url).searchParams,
		$currentPage.url,
	);

	$: page = {
		page: data.offset,
		offset: data.offset,
		limit: data.limit,
		size: data.count,
		amounts: [50, 100, 200],
	};

	function onPageChange() {
		const parameters = keepWorld(
			new URLSearchParams({
				skill: data.skill,
				vocation: data.vocation,
				page: String(page.page + 1),
				limit: String(page.limit),
			}),
			$currentPage.url,
		);
		void goto(`/highscores?${parameters.toString()}`);
	}

	$: skills = highscoreCategories.map(({ value }) => ({
		value,
		label: $_(`skills.${value}`),
	}));

	let form: HTMLFormElement;
</script>

<WorldSelect />
{#if classic}
	<svelte:component this={HighscoresRenderer} {data} />
{:else}
	<div class="flex flex-col gap-2 min-w-0 max-w-full">
		<form bind:this={form} class="flex flex-row flex-wrap gap-2" method="get">
			{#each Array.from(previewParameters) as [name, value]}
				<input type="hidden" {name} {value} />
			{/each}
			<Select
				name="skill"
				label={$_('skill')}
				variant="horizontal"
				on:change={() => form.requestSubmit()}
				bind:value={data.skill}>
				{#each skills as skill}
					<option value={skill.value}>{skill.label}</option>
				{/each}
			</Select>
			<Select
				name="vocation"
				label={$_('vocation')}
				variant="horizontal"
				on:change={() => form.requestSubmit()}
				bind:value={data.vocation}>
				{#each vocations as vocation}
					<option value={vocation}>{$_(`vocations.${vocation}`)}</option>
				{/each}
			</Select>
		</form>
		<CharactersTable characters={data.characters} skill={data.skill} ranked />
		<Paginator
			bind:settings={page}
			showFirstLastButtons
			amountText="per page"
			on:page={onPageChange}
			on:amount={onPageChange} />
	</div>
{/if}
