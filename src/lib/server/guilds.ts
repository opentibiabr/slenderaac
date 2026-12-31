import type { Guilds, Prisma } from '@prisma/client';
import { redirect } from '@sveltejs/kit';
import invariant from 'tiny-invariant';

import {
	canRemoveGuildMember,
	GUILD_LEADER_LEVEL,
	GUILD_OWNER_LEVEL,
} from '$lib/guilds';
import { prisma } from '$lib/server/prisma';
import { requireLogin } from '$lib/server/session';

export async function getGuildWithMinRank({
	guildName,
	accountId,
	minRank,
}: {
	guildName: string;
	accountId: number;
	minRank: number;
}) {
	return prisma.guilds.findFirst({
		where: {
			name: guildName,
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
		},
	});
}

export async function ensureGuildWithPermission({
	locals,
	params,
	minRank,
}: {
	locals: App.Locals;
	params: Partial<Record<string, string>>;
	minRank: number;
}): Promise<Guilds> {
	requireLogin(locals);

	const guildName = params.name;
	invariant(typeof guildName === 'string', 'guildName is not a string');

	// check if guild exists and user is a member with rank >= 2 (vice-leader)
	const guild = await getGuildWithMinRank({
		guildName,
		accountId: locals.session.accountId,
		minRank,
	});

	if (!guild) {
		throw redirect(303, `/guilds/${guildName}`);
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
	return prisma.guilds.findFirst({
		where: {
			name: guildName,
			guild_invites: { some: { player: { account_id: accountId } } },
		},
	});
}

export async function ensureGuildWithInvitation({
	locals,
	params,
}: {
	locals: App.Locals;
	params: Partial<Record<string, string>>;
}): Promise<Guilds> {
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
export async function ensureGuildMemberRemoval({
	locals,
	params,
	characterName,
}: {
	locals: App.Locals;
	params: Partial<Record<string, string>>;
	characterName: string;
}) {
	requireLogin(locals);

	const guildName = params.name;
	invariant(typeof guildName === 'string', 'guildName is not a string');
	const { accountId } = locals.session;

	const guild = await prisma.guilds.findFirst({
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

// Runs the changes of members and ranks of a guild one after the other, so what
// one of them checks is still true when it writes.
export async function withGuildLock<T>(
	guildId: number,
	run: (tx: Prisma.TransactionClient) => Promise<T>,
) {
	return prisma.$transaction(
		async (tx) => {
			await tx.$queryRaw`SELECT id FROM guilds WHERE id = ${guildId} FOR UPDATE`;
			return run(tx);
		},
		// a big guild saves hundreds of members, one by one
		{ timeout: 30_000 },
	);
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

export async function guildLowestRankId(guildId: number) {
	const ranks = await prisma.guildRanks.findMany({
		where: { guild_id: guildId },
		orderBy: [{ level: 'asc' }, { order: 'desc' }],
	});
	return ranks[0].id;
}
