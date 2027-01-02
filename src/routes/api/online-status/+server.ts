import { json } from '@sveltejs/kit';

import { publicOnlinePlayers } from '$lib/server/online-players';
import { serverReachable } from '$lib/server/server-status';
import { gameWorlds, readEveryWorld } from '$lib/server/worlds';

import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => {
	const worlds = await gameWorlds();
	const [reachable, counts] = await Promise.all([
		Promise.all(
			worlds.map(({ address, port }) => serverReachable(address, port)),
		),
		readEveryWorld((database) =>
			database.playerOnline.count({ where: publicOnlinePlayers }),
		),
	]);
	const serverOnline = reachable.includes(true);
	const onlinePlayerCount = counts.reduce((sum, { value }) => sum + value, 0);

	return json({
		...(worlds.length > 1
			? {
					worlds: Object.fromEntries(
						worlds.map(({ name }, index) => [name, reachable[index]]),
					),
				}
			: {}),
		serverOnline,
		onlinePlayerCount,
		topbarStats: null,
	});
};
