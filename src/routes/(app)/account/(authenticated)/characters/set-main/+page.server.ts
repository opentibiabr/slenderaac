import { fail, redirect } from '@sveltejs/kit';
import invariant from 'tiny-invariant';

import { requireLogin } from '$lib/server/session';
import { findInWorlds, gameWorlds } from '$lib/server/worlds';

import type { Actions, PageServerLoad } from './$types';

export const load = (() => {
	throw redirect(302, '/account');
}) satisfies PageServerLoad;

export const actions = {
	default: async ({ locals, request }) => {
		requireLogin(locals);

		const data = await request.formData();
		const characterName = data.get('name');
		invariant(characterName, 'Missing required fields');
		invariant(typeof characterName === 'string', 'Name must be a string');

		const accountId = locals.session.accountId;
		const found = await findInWorlds((database) =>
			database.players.findFirst({
				where: { name: characterName, account_id: accountId },
			}),
		);
		if (!found) {
			return fail(400, {
				errors: {
					characterName: ['Character does not exist'],
				} as Record<string, string[]>,
			});
		}

		const { value: existingPlayer, world } = found;
		// Before the change, so a world that does not answer never leaves two main characters.
		for (const other of await gameWorlds()) {
			if (other.id !== world.id)
				await other.database.players.updateMany({
					where: { account_id: accountId, is_main: true },
					data: { is_main: false },
				});
		}
		await world.database.$transaction([
			world.database.players.updateMany({
				where: {
					account_id: accountId,
					id: { not: existingPlayer.id },
				},
				data: { is_main: false },
			}),
			world.database.players.update({
				where: { id: existingPlayer.id },
				data: { is_main: true },
			}),
		]);
	},
} satisfies Actions;
