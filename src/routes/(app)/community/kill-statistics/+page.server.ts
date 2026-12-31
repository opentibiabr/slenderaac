import { error } from '@sveltejs/kit';

import { loadKillStatistics } from '$lib/server/kill-statistics';
import { gameWorlds, mainWorld, worldByName } from '$lib/server/worlds';

import type { PageServerLoad } from './$types';

export const load = (async ({ url }) => {
	const selected = url.searchParams.get('world')?.trim() || '';
	const world = selected ? await worldByName(selected) : await mainWorld();
	if (!world) throw error(404, 'World not found');
	return {
		title: 'Kill Statistics',
		world: world.name,
		worlds: (await gameWorlds()).map(({ name }) => name),
		selected: Boolean(selected),
		statistics: selected
			? await loadKillStatistics(undefined, world.database)
			: null,
	};
}) satisfies PageServerLoad;
