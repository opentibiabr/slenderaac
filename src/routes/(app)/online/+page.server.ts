import { loadOnlinePlayers } from '$lib/server/online-players';
import { serverReachable } from '$lib/server/server-status';
import { requestedWorld, withWorld } from '$lib/server/worlds';
import { isOrder, isSort } from '$lib/sorting';

import type { PageServerLoad } from './$types';

export const load = (async ({ url }) => {
	const requestedSort = url.searchParams.get('sort');
	const requestedOrder = url.searchParams.get('order');
	const sort = isSort(requestedSort) ? requestedSort : 'name';
	const order = isOrder(requestedOrder) ? requestedOrder : 'asc';
	const world = await requestedWorld(url);
	const [serverOnline, characters] = await Promise.all([
		serverReachable(world.address, world.port),
		loadOnlinePlayers(world.database, sort, order),
	]);

	return {
		title: "Who's online?",
		serverOnline,
		characters: characters.map((character) => withWorld(character, world)),
		sort,
		order,
	};
}) satisfies PageServerLoad;
