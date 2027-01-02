import type { Prisma, PrismaClient } from '@prisma/client';
import { json } from '@sveltejs/kit';

import { dbToPlayer, PlayerSelectForList } from '$lib/server/players';
import { readEveryWorld, requestedWorld, withWorld } from '$lib/server/worlds';

import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url }) => {
	const search = url.searchParams.get('q');
	if (!search) {
		return json({ results: [] });
	}
	const where: Prisma.PlayersWhereInput = {};
	const guild = url.searchParams.get('guild');
	if (guild === '0') {
		where.guild_membership = { is: null };
	} else if (guild === '1') {
		where.guild_membership = { isNot: null };
	}

	const read = (database: PrismaClient) =>
		database.players.findMany({
			where: {
				name: { contains: search, not: { contains: '~~' } },
				deletion: 0,
				...where,
			},
			select: PlayerSelectForList,
		});
	const world = url.searchParams.has('world')
		? await requestedWorld(url)
		: null;
	const results = (
		world
			? [{ world, value: await read(world.database) }]
			: await readEveryWorld(read)
	)
		.flatMap(({ value, world }) =>
			value.map((row) => withWorld(dbToPlayer(row), world)),
		)
		.map((player) => ({
			...player,
			experience: player.experience?.toString(),
		}));

	return json({ results });
};
