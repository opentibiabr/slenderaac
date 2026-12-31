import type { Player } from '$lib/players';

import type { PageLoad } from './$types';

export const load = (async ({ url, fetch, parent }) => {
	const search = url.searchParams.get('search');
	if (!search || search.length < 1) {
		return { results: [] };
	}

	const { guild } = await parent();
	const query = new URLSearchParams({ q: search, guild: '0' });
	// Only a character of the same world can join.
	if (guild?.world) query.set('world', guild.world);
	const response = await fetch(`/api/search/characters?${query.toString()}`);
	const data = (await response.json()) as { results: Player[] };

	return {
		...data,
	};
}) satisfies PageLoad;
