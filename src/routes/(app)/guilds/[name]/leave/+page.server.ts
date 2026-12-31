import { type Actions, fail } from '@sveltejs/kit';

import { ensureGuildMemberRemoval, withGuildLock } from '$lib/server/guilds';
import { $_ } from '$lib/utils';

export const actions = {
	default: async ({ locals, request, params }) => {
		const data = await request.formData();
		const playerName = data.get('name');
		if (typeof playerName !== 'string') {
			return fail(400, { errors: { global: [$_('characters-invalid-name')] } });
		}

		await withGuildLock({ locals, params }, async (tx) => {
			const { guildId, playerId } = await ensureGuildMemberRemoval({
				locals,
				params,
				characterName: playerName,
				client: tx,
			});

			await tx.guildMembership.deleteMany({
				where: { guild_id: guildId, player_id: playerId },
			});
		});

		return {};
	},
} satisfies Actions;
