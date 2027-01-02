import { error } from '@sveltejs/kit';

import { houseFilters, selectHouses } from '$lib/houses';
import { loadHouses } from '$lib/server/houses';
import { loadThemeAssetMetadata } from '$lib/server/theme-assets/manifest';
import { gameWorlds, mainWorld, worldByName } from '$lib/server/worlds';

import type { PageServerLoad } from './$types';

export const load = (async ({ url }) => {
	const selectedWorld = url.searchParams.get('world');
	const world = selectedWorld
		? await worldByName(selectedWorld)
		: await mainWorld();
	if (!world) throw error(404, 'World not found');
	const houses = await loadHouses(world.database, {
		keepUndescribed: world.id !== 0,
	});
	const towns = [...new Set(houses.map((house) => house.town))].sort((a, b) =>
		a.localeCompare(b, 'en'),
	);
	const filters = houseFilters(url.searchParams, towns);
	const id = url.searchParams.get('houseid');
	const house =
		id && /^\d+$/.test(id)
			? houses.find((house) => house.id === Number(id))
			: undefined;
	if (id !== null && !house) throw error(404, 'House not found');
	const picture = house?.definition?.clientId
		? (await loadThemeAssetMetadata('classic')).assets[
				`house-${house.definition.clientId}`
			]
		: undefined;
	return {
		title: 'Houses',
		world: world.name,
		worlds: (await gameWorlds()).map(({ name }) => name),
		towns,
		filters,
		searched: Boolean(selectedWorld),
		houses: selectedWorld && !house ? selectHouses(houses, filters) : [],
		house: house ?? null,
		picture,
	};
}) satisfies PageServerLoad;
