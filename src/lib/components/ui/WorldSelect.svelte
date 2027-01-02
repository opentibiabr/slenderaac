<script lang="ts">
	import { page } from '$app/stores';

	/** Shows nothing when the site has a single world. */
	$: names = ($page.data.worldNames ?? []) as string[];
	$: requested = $page.url.searchParams.get('world')?.trim().toLowerCase();
	$: selected =
		names.find((name) => name.toLowerCase() === requested) ?? names[0];

	function href(name: string, current: URL) {
		const target = new URL(current);
		target.searchParams.set('world', name);
		// The page of a list in one world is not the same place in another.
		target.searchParams.delete('page');
		return target.pathname + target.search;
	}
</script>

{#if names.length > 1}
	<nav class="world-select" aria-label="World">
		<strong>World:</strong>
		{#each names as name}
			{#if name === selected}<span aria-current="page">{name}</span>
			{:else}<a href={href(name, $page.url)}>{name}</a>{/if}
		{/each}
	</nav>
{/if}

<style>
	.world-select {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 12px;
		margin-bottom: 8px;
	}
	.world-select span {
		font-weight: bold;
	}
	.world-select a {
		text-decoration: underline;
	}
</style>
