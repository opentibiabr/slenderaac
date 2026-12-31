import type { Guilds, Prisma, PrismaClient } from '@prisma/client';
import { redirect } from '@sveltejs/kit';
import invariant from 'tiny-invariant';

import {
	canRemoveGuildMember,
	GUILD_LEADER_LEVEL,
	GUILD_OWNER_LEVEL,
} from '$lib/guilds';
import { requireLogin } from '$lib/server/session';
import { findInWorlds, type World } from '$lib/server/worlds';

/** A guild and the database of its world. */
export type GuildInWorld = {
	guild: Guilds;
	world: World;
	database: PrismaClient;
};

async function findGuild(
	where: Prisma.GuildsWhereInput,
): Promise<GuildInWorld | null> {
	const found = await findInWorlds((database) =>
		database.guilds.findFirst({ where }),
	);
	return (
		found && {
			guild: found.value,
			world: found.world,
			database: found.world.database,
		}
	);
}

type GuildAccess = {
	locals: App.Locals;
	params: Partial<Record<string, string>>;
	minRank: number;
};

function guildNameOf(params: GuildAccess['params']): string {
	const guildName = params.name;
	invariant(typeof guildName === 'string', 'guildName is not a string');
	return guildName;
}

// The guild of this name, where the account has at least this rank.
function guildWithRank({ locals, params, minRank }: GuildAccess) {
	requireLogin(locals);
	const { accountId } = locals.session;

	return {
		name: guildNameOf(params),
		OR: [
			// no rank grants the rights of the owner
			...(minRank < GUILD_OWNER_LEVEL
				? [
						{
							guild_membership: {
								some: {
									rank: { level: { gte: minRank } },
									player: { account_id: accountId },
								},
							},
						},
					]
				: []),
			{ owner: { account_id: accountId } },
		],
	} satisfies Prisma.GuildsWhereInput;
}

export async function ensureGuildWithPermission(
	access: GuildAccess,
): Promise<GuildInWorld> {
	const guild = await findGuild(guildWithRank(access));
	if (!guild) {
		throw redirect(303, `/guilds/${guildNameOf(access.params)}`);
	}
	return guild;
}

export async function getGuildWithInvitation({
	guildName,
	accountId,
}: {
	guildName: string;
	accountId: number;
}) {
	return findGuild({
		name: guildName,
		guild_invites: { some: { player: { account_id: accountId } } },
	});
}

export async function ensureGuildWithInvitation({
	locals,
	params,
}: {
	locals: App.Locals;
	params: Partial<Record<string, string>>;
}): Promise<GuildInWorld> {
	requireLogin(locals);

	const guildName = params.name;
	invariant(typeof guildName === 'string', 'guildName is not a string');

	const guild = await getGuildWithInvitation({
		guildName,
		accountId: locals.session.accountId,
	});

	if (!guild) {
		throw redirect(303, `/guilds/${guildName}`);
	}

	return guild;
}

// The guild, if the account of the session may remove this character from it.
// Call it inside withGuildLock, with its client.
export async function ensureGuildMemberRemoval({
	locals,
	params,
	characterName,
	client,
}: {
	locals: App.Locals;
	params: Partial<Record<string, string>>;
	characterName: string;
	client: Prisma.TransactionClient;
}) {
	requireLogin(locals);

	const guildName = params.name;
	invariant(typeof guildName === 'string', 'guildName is not a string');
	const { accountId } = locals.session;

	const guild = await client.guilds.findFirst({
		where: { name: guildName },
		select: {
			id: true,
			ownerid: true,
			owner: { select: { account_id: true } },
			guild_membership: {
				select: {
					player_id: true,
					player: { select: { name: true, account_id: true } },
					rank: { select: { level: true } },
				},
			},
		},
	});
	const target = guild?.guild_membership.find(
		(member) =>
			member.player.name.toLowerCase() === characterName.toLowerCase(),
	);

	if (
		!guild ||
		!target ||
		!canRemoveGuildMember({
			actorLevel:
				guild.owner.account_id === accountId
					? GUILD_OWNER_LEVEL
					: Math.max(
							-1,
							...guild.guild_membership
								.filter((member) => member.player.account_id === accountId)
								.map((member) =>
									Math.min(member.rank.level, GUILD_OWNER_LEVEL - 1),
								),
						),
			targetLevel: target.rank.level,
			ownCharacter: target.player.account_id === accountId,
			targetIsOwner: target.player_id === guild.ownerid,
		})
	) {
		throw redirect(303, `/guilds/${guildName}`);
	}

	return { guildId: guild.id, playerId: target.player_id };
}

// Runs the changes of members, ranks and owner of a guild one after the other,
// in the database of its world, so what one of them checks with this client is still true when it writes.
export async function withGuildLock<T>(
	{
		locals,
		params,
	}: { locals: App.Locals; params: Partial<Record<string, string>> },
	run: (tx: Prisma.TransactionClient) => Promise<T>,
) {
	requireLogin(locals);

	const guildName = params.name;
	invariant(typeof guildName === 'string', 'guildName is not a string');

	const found = await findInWorlds((database) =>
		database.guilds.findFirst({
			where: { name: guildName },
			select: { id: true },
		}),
	);
	if (!found) {
		throw redirect(303, `/guilds/${guildName}`);
	}

	return found.world.database.$transaction(
		async (tx) => {
			await tx.$queryRaw`SELECT id FROM guilds WHERE name = ${guildName} FOR UPDATE`;
			return run(tx);
		},
		// a big guild saves hundreds of members, one by one
		{ timeout: 30_000 },
	);
}

// The same, only for an account that still has this rank when its turn comes.
export async function changeGuild<T>(
	access: GuildAccess,
	run: (tx: Prisma.TransactionClient, guild: Guilds) => Promise<T>,
) {
	return withGuildLock(access, async (tx) => {
		const guild = await tx.guilds.findFirst({ where: guildWithRank(access) });
		if (!guild) {
			throw redirect(303, `/guilds/${guildNameOf(access.params)}`);
		}
		return run(tx, guild);
	});
}

// Only the owner may take the leader level from the character of another
// account. These are the ones this account must leave as leaders.
export async function leadersToKeep(
	tx: Prisma.TransactionClient,
	guildId: number,
	locals: App.Locals,
) {
	requireLogin(locals);
	const { accountId } = locals.session;

	return tx.guildMembership.findMany({
		where: {
			guild: { id: guildId, owner: { account_id: { not: accountId } } },
			rank: { level: { gte: GUILD_LEADER_LEVEL } },
			player: { account_id: { not: accountId } },
		},
		select: { player_id: true, rank_id: true },
	});
}

export async function guildLowestRankId(
	guildId: number,
	database: PrismaClient,
) {
	const ranks = await database.guildRanks.findMany({
		where: { guild_id: guildId },
		orderBy: [{ level: 'asc' }, { order: 'desc' }],
	});
	return ranks[0].id;
}
