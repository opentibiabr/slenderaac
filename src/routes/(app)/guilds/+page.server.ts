import { dbToPlayer, PlayerSelectForList } from '$lib/server/players';
import { requestedWorld } from '$lib/server/worlds';

import type { PageServerLoad } from './$types';

export const load = (async ({ url }) => {
	const title = 'Guilds';
	const { database } = await requestedWorld(url);
	const search = url.searchParams.get('search');

	const guilds = await database.guilds.findMany({
		where: {
			name: {
				...(search ? { contains: search } : {}),
				not: { contains: '~~' },
			},
		},
		select: {
			name: true,
			image_url: true,
			description: true,
			guild_membership: { select: { player: { select: { online: true } } } },
			owner: { select: PlayerSelectForList },
		},
	});

	return {
		title,
		results: guilds.map((guild) => ({
			name: guild.name,
			image_url: guild.image_url,
			description: guild.description,
			members: guild.guild_membership.length,
			onlineMembers: guild.guild_membership.filter((m) => m.player.online)
				.length,
			leader: dbToPlayer(guild.owner),
		})),
	};
}) satisfies PageServerLoad;
