import { dbToPlayer, PlayerSelectForList } from '$lib/server/players';
import { findInWorlds, hasSeveralWorlds, withWorld } from '$lib/server/worlds';
import { $_ } from '$lib/utils';

import type { LayoutServerLoad } from './$types';

export const load = (async ({ locals, params }) => {
	const found = await findInWorlds((database) =>
		database.guilds.findFirst({
			where: { name: params.name },
			select: {
				name: true,
				image_url: true,
				description: true,
				created_at: true,
				balance: true,
				owner: { select: { account_id: true, ...PlayerSelectForList } },
				guild_invites: {
					select: {
						player: { select: { account_id: true, ...PlayerSelectForList } },
					},
				},
				guild_ranks: {
					select: {
						id: true,
						name: true,
						level: true,
						order: true,
						guild_membership: {
							select: {
								nick: true,
								player: {
									select: { account_id: true, ...PlayerSelectForList },
								},
							},
						},
					},
					orderBy: [{ level: 'desc' }, { order: 'asc' }],
				},
			},
		}),
	);
	if (!found) {
		return {
			status: 404,
			error: $_('guilds.not-found', { values: { name: params.name } }),
			rankLevelInGuild: -1,
		};
	}

	const { value: guild, world } = found;
	const accountId = locals.session?.accountId;

	const rankLevelInGuild = !accountId
		? -1
		: guild.owner.account_id === accountId
			? 4
			: Math.min(
					guild.guild_ranks.find((rank) =>
						rank.guild_membership.some(
							(membership) => membership.player.account_id === accountId,
						),
					)?.level ?? -1,
					3,
				);

	const amInvited =
		Boolean(accountId) &&
		guild.guild_invites.some(
			(invite) => invite.player.account_id === accountId,
		);

	return {
		rankLevelInGuild,
		amInvited,
		guild: {
			world: hasSeveralWorlds ? world.name : undefined,
			name: guild.name,
			image_url: guild.image_url,
			description: guild.description,
			balance: guild.balance,
			createdAt: guild.created_at,
			owner: withWorld(dbToPlayer(guild.owner), world),
			invited: guild.guild_invites.map((invite) =>
				withWorld(dbToPlayer(invite.player), world),
			),
			memberships: guild.guild_ranks.flatMap((rank) =>
				rank.guild_membership.map((membership) => ({
					id: membership.player.id,
					name: membership.player.name,
					nick: membership.nick,
					rank: {
						id: rank.id,
						name: rank.name,
						level: rank.level,
						order: rank.order,
					},
				})),
			),
			ranks: guild.guild_ranks.map((rank) => ({
				id: rank.id,
				name: rank.name,
				level: rank.level,
				order: rank.order,
				members: rank.guild_membership.map((membership) =>
					withWorld(dbToPlayer(membership.player), world),
				),
			})),
		},
	};
}) satisfies LayoutServerLoad;
