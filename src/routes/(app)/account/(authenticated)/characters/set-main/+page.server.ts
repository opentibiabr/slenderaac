import { fail, redirect } from '@sveltejs/kit';
import invariant from 'tiny-invariant';

import { errorCode, log } from '$lib/server/logging';
import { setMainCharacter } from '$lib/server/main-character';
import { requireLogin } from '$lib/server/session';
import { findInWorlds, gameWorlds, withAccountLock } from '$lib/server/worlds';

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
		const world = data.get('world');

		const accountId = locals.session.accountId;
		const saved = await withAccountLock(accountId, async () => {
			const found = await findInWorlds(
				(database) =>
					database.players.findFirst({
						where: { name: characterName, account_id: accountId, deletion: 0 },
					}),
				typeof world === 'string' ? world : null,
			);
			if (!found) return false;
			await setMainCharacter(
				accountId,
				found.value.id,
				found.world,
				await gameWorlds(),
				(other, cause) =>
					log(
						'error',
						'worlds',
						`Could not clear the main character in world ${other.id} code=${errorCode(cause)}`,
					),
			);
			return true;
		});
		if (!saved) {
			return fail(400, {
				errors: {
					characterName: ['Character does not exist'],
				} as Record<string, string[]>,
			});
		}
	},
} satisfies Actions;
