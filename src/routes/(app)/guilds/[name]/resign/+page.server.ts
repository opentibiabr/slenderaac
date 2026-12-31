import { type Actions, fail } from '@sveltejs/kit';
import { redirect } from 'sveltekit-flash-message/server';

import { changeGuild, ensureGuildWithPermission } from '$lib/server/guilds';
import { $_ } from '$lib/utils';

import type { PageServerLoad } from './$types';

export const load = (async ({ locals, params }) => {
	await ensureGuildWithPermission({
		locals,
		params,
		minRank: 4,
	});

	return { resigning: true };
}) satisfies PageServerLoad;

export const actions = {
	default: async (event) => {
		const { locals, request, params } = event;
		const data = await request.formData();
		const playerName = data.get('newOwner');
		if (typeof playerName !== 'string') {
			return fail(400, { errors: { global: [$_('characters-invalid-name')] } });
		}

		const guildName = await changeGuild(
			{ locals, params, minRank: 4 },
			async (tx, guild) => {
				const member = await tx.guildMembership.findFirst({
					where: { guild_id: guild.id, player: { name: playerName } },
					select: { player_id: true },
				});
				if (!member) {
					return undefined;
				}

				await tx.guilds.update({
					where: { id: guild.id },
					data: { owner: { connect: { id: member.player_id } } },
				});
				return guild.name;
			},
		);
		if (guildName === undefined) {
			return fail(400, { errors: { global: [$_('characters-invalid-name')] } });
		}

		throw redirect(
			`/guilds/${guildName}`,
			{
				type: 'success',
				message: $_('guilds-resign-success', { values: { name: playerName } }),
			},
			event,
		);
	},
} satisfies Actions;
