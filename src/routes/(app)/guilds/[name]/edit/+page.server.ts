import { type Actions, fail } from '@sveltejs/kit';
import { setFlash } from 'sveltekit-flash-message/server';

import { GUILD_LEADER_LEVEL, GUILD_RANK_LEVELS } from '$lib/guilds';
import {
	ensureGuildWithPermission,
	leadersToKeep,
	withGuildLock,
} from '$lib/server/guilds';
import { prisma } from '$lib/server/prisma';
import {
	guildNickValidator,
	guildRankValidator,
	lengthValidator,
	presenceValidator,
	stringValidator,
	validate,
	type ValidationRules,
} from '$lib/server/validations';
import { $_ } from '$lib/utils';

import type { PageServerLoad } from './$types';

const refused = (status: number, message: string) =>
	fail(status, {
		invalid: true,
		errors: { global: [message] } as Record<string, string[]>,
	});
const demotionRefused = () => refused(403, $_('guilds-leader-demotion'));

// Prisma cuts the decimals of a number, so 3.4 would pass the checks as another
// id and still change the row 3.
const isId = (id: number) => Number.isSafeInteger(id) && id > 0;

export const load = (async ({ parent, locals, params }) => {
	await ensureGuildWithPermission({
		locals,
		params,
		minRank: 3,
	});
	const parentData = await parent();

	return {
		...parentData,
	};
}) satisfies PageServerLoad;

export const actions = {
	saveDescription: async (event) => {
		const { request, locals, params } = event;
		const guild = await ensureGuildWithPermission({
			locals,
			params,
			minRank: 3,
		});

		const data = await request.formData();
		const errors = await validate(
			{
				description: [stringValidator, lengthValidator(0, 1000)],
			},
			data,
		);
		if (Object.keys(errors).length > 0) {
			return fail(400, { invalid: true, errors });
		}
		await prisma.guilds.update({
			where: { id: guild.id },
			data: {
				description: data.get('description')?.toString(),
			},
		});

		setFlash({ type: 'success', message: $_('guilds.info-saved') }, event);
	},

	saveMembers: async (event) => {
		const { request, locals, params } = event;
		const guild = await ensureGuildWithPermission({
			locals,
			params,
			minRank: 3,
		});

		const memberData: Record<number, { nick: string; rank: number }> = {};

		const data = await request.formData();
		const rules: ValidationRules = {};
		for (const key of data.keys()) {
			const value = data.get(key);
			if (typeof value !== 'string') {
				continue;
			}
			const [, playerId, field] = key.split('.');
			memberData[Number(playerId)] = {
				...memberData[Number(playerId)],
				[field]: field === 'nick' ? value.trim() : Number(value),
			};
			if (field === 'nick') {
				rules[key] = [guildNickValidator];
			}
		}

		const errors = await validate(rules, data);
		if (Object.keys(errors).length > 0) {
			return fail(400, { invalid: true, errors });
		}

		if (!Object.keys(memberData).every((id) => isId(Number(id)))) {
			return refused(400, $_('validations.number'));
		}

		const refusal = await withGuildLock(guild.id, async (tx) => {
			const guildRanks = await tx.guildRanks.findMany({
				where: { guild_id: guild.id },
				select: { id: true, level: true },
			});
			if (
				Object.values(memberData).some(
					({ rank }) =>
						rank !== undefined && !guildRanks.some(({ id }) => id === rank),
				)
			) {
				return fail(400, {
					invalid: true,
					errors: { global: [$_('guilds-ranks-not-found')] } as Record<
						string,
						string[]
					>,
				});
			}

			const leaders = await leadersToKeep(tx, guild.id, locals);
			if (
				leaders.some(({ player_id }) => {
					const rank = guildRanks.find(
						({ id }) => id === memberData[player_id]?.rank,
					);
					return rank && rank.level < GUILD_LEADER_LEVEL;
				})
			) {
				return demotionRefused();
			}

			for (const memberId of Object.keys(memberData)) {
				const member = memberData[Number(memberId)];
				await tx.guildMembership.updateMany({
					where: {
						guild_id: guild.id,
						player_id: Number(memberId),
					},
					data: {
						nick: member.nick,
						rank_id: member.rank,
					},
				});
			}
		});
		if (refusal) return refusal;

		setFlash({ type: 'success', message: $_('guilds.members-saved') }, event);
	},

	saveRanks: async (event) => {
		const { request, locals, params } = event;
		const guild = await ensureGuildWithPermission({
			locals,
			params,
			minRank: 3,
		});

		const rankData: Record<
			number,
			{ name: string; level: number; order: number }
		> = {};

		const data = await request.formData();
		const rules: ValidationRules = {};
		for (const key of data.keys()) {
			const value = data.get(key);
			if (typeof value !== 'string') {
				continue;
			}
			const [, rankId, field] = key.split('.');
			rankData[Number(rankId)] = {
				...rankData[Number(rankId)],
				[field]: field === 'name' ? value.trim() : Number(value),
			};
			if (field === 'name') {
				rules[key] = [presenceValidator, guildRankValidator];
			}
		}

		const errors = await validate(rules, data);
		if (Object.keys(errors).length > 0) {
			return fail(400, { invalid: true, errors });
		}

		if (
			!Object.keys(rankData).every((id) => isId(Number(id))) ||
			Object.values(rankData).some(
				({ level }) =>
					level !== undefined && !GUILD_RANK_LEVELS.includes(level),
			)
		) {
			return fail(400, {
				invalid: true,
				errors: { global: [$_('validations.number')] } as Record<
					string,
					string[]
				>,
			});
		}

		const refusal = await withGuildLock(guild.id, async (tx) => {
			const leaders = await leadersToKeep(tx, guild.id, locals);
			if (
				leaders.some(
					({ rank_id }) => rankData[rank_id]?.level < GUILD_LEADER_LEVEL,
				)
			) {
				return demotionRefused();
			}

			for (const rankId of Object.keys(rankData)) {
				// only the fields of the form: never the id or the guild of the rank
				const { name, level, order } = rankData[Number(rankId)];
				await tx.guildRanks.updateMany({
					where: { id: Number(rankId), guild_id: guild.id },
					data: { name, level, order },
				});
			}
		});
		if (refusal) return refusal;

		setFlash({ type: 'success', message: $_('guilds.ranks-saved') }, event);
	},

	addRank: async ({ locals, params }) => {
		const guild = await ensureGuildWithPermission({
			locals,
			params,
			minRank: 3,
		});

		await prisma.guildRanks.create({
			data: {
				guild_id: guild.id,
				name: $_('guilds-ranks-new'),
				level: 1,
				order: await prisma.guildRanks.count({
					where: { guild_id: guild.id, level: 1 },
				}),
			},
		});

		return {};
	},

	deleteRank: async ({ url, locals, params }) => {
		const guild = await ensureGuildWithPermission({
			locals,
			params,
			minRank: 3,
		});

		const rankId = Number(url.searchParams.get('rankId'));
		if (!isId(rankId)) {
			return refused(404, $_('guilds-ranks-not-found'));
		}

		return withGuildLock(guild.id, async (tx) => {
			const rank = await tx.guildRanks.findFirst({
				where: { id: rankId, guild_id: guild.id },
			});
			if (!rank) {
				return fail(404, {
					errors: { global: [$_('guilds-ranks-not-found')] } as Record<
						string,
						string[]
					>,
				});
			}
			if (
				(await tx.guildMembership.count({ where: { rank_id: rank.id } })) === 0
			) {
				await tx.guildRanks.delete({ where: { id: rank.id } });
				return {};
			}

			const ranks = await tx.guildRanks.findMany({
				where: {
					guild_id: guild.id,
				},
				orderBy: [{ level: 'desc' }, { order: 'asc' }],
			});
			if (ranks.length <= 1) {
				return fail(400, {
					errors: { global: [$_('guilds-ranks-delete-last')] } as Record<
						string,
						string[]
					>,
				});
			}

			const nextRank = ranks.find(
				(r) => r.id !== rank.id && r.level <= rank.level,
			);
			if (!nextRank) {
				return fail(400, {
					errors: { global: [$_('guilds-ranks-delete-promotion')] } as Record<
						string,
						string[]
					>,
				});
			}

			if (nextRank.level < GUILD_LEADER_LEVEL) {
				const leaders = await leadersToKeep(tx, guild.id, locals);
				if (leaders.some(({ rank_id }) => rank_id === rank.id)) {
					return demotionRefused();
				}
			}

			await tx.guildMembership.updateMany({
				where: { rank_id: rank.id },
				data: { rank_id: nextRank.id },
			});
			await tx.guildRanks.delete({ where: { id: rank.id } });

			return { errors: {} as Record<string, string[]> };
		});
	},
} satisfies Actions;
