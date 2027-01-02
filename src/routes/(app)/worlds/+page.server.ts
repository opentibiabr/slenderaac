import { error } from '@sveltejs/kit';

import {
	loadOnlinePlayers,
	publicOnlinePlayers,
} from '$lib/server/online-players';
import { serverReachable } from '$lib/server/server-status';
import {
	gameWorlds,
	publicWorld,
	readEveryWorld,
	withWorld,
	type World,
	worldByName,
} from '$lib/server/worlds';
import { onlineRecord, worldSorting } from '$lib/worlds';

import type { PageServerLoad } from './$types';

async function worldStatus(world: World) {
	const [record, onlineCount, online] = await Promise.all([
		world.database.serverConfig.findUnique({
			where: { config: 'players_record' },
		}),
		world.database.playerOnline.count({ where: publicOnlinePlayers }),
		serverReachable(world.address, world.port),
	]);
	return {
		...(await publicWorld(world)),
		online,
		onlineCount,
		onlineRecord: onlineRecord(record?.value),
	};
}

export const load = (async ({ url }) => {
	const name = url.searchParams.get('world') || null;
	const world = name ? await worldByName(name) : null;
	if (name && !world) throw error(404, 'World not found');
	const { sort, order } = worldSorting(url.searchParams);
	const [worlds, characters] = await Promise.all([
		world
			? [await worldStatus(world)]
			: (await readEveryWorld((_database, each) => worldStatus(each))).map(
					({ value }) => value,
				),
		world ? loadOnlinePlayers(world.database, sort, order, 'name') : [],
	]);
	return {
		title: 'Worlds',
		worlds,
		names: (await gameWorlds()).map((each) => each.name),
		selected: Boolean(world),
		characters: world
			? characters.map((character) => withWorld(character, world))
			: characters,
		sort,
		order,
	};
}) satisfies PageServerLoad;
