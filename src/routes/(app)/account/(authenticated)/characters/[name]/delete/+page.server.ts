import type { Prisma } from '@prisma/client';
import { fail } from '@sveltejs/kit';
import { redirect } from 'sveltekit-flash-message/server';
import invariant from 'tiny-invariant';

import { errorCode, log } from '$lib/server/logging';
import { prisma } from '$lib/server/prisma';
import { requireLogin } from '$lib/server/session';
import { comparePassword } from '$lib/server/utils';
import { findInWorlds } from '$lib/server/worlds';

import type { Actions, PageServerLoad } from './$types';

export const load = (({ params }) => {
	const name = params.name;
	if (!name) {
		throw redirect(302, '/account');
	}
	return {
		name,
	};
}) satisfies PageServerLoad;

export const actions = {
	default: async (event) => {
		const { request, locals, params, url } = event;
		requireLogin(locals);

		const data = await request.formData();
		const password = data.get('password');
		const characterName = params.name;
		invariant(characterName, 'Missing required fields');

		const accountId = locals.session.accountId;
		const found = await findInWorlds((database) =>
			database.players.findFirst({
				where: { name: characterName, account_id: accountId },
			}),
		);

		const undelete = url.searchParams.get('cancel');
		if (undelete === 'true') {
			await found?.world.database.players.update({
				where: { id: found.value.id },
				data: { deletion: 0 },
			});
			throw redirect(
				'/account',
				{
					type: 'success',
					message: 'Character deletion cancelled',
				},
				event,
			);
		}

		invariant(password, 'Missing required fields');
		invariant(typeof password === 'string', 'Password must be a string');

		const account = await prisma.accounts.findFirst({
			where: {
				id: locals.session?.accountId,
			},
		});
		if (!account || !comparePassword(password, account.password)) {
			return fail(400, {
				errors: {
					password: ['Invalid password'],
				} as Record<string, string[]>,
			});
		}

		if (!found) {
			return fail(400, {
				errors: {
					characterName: ['Character does not exist'],
				} as Record<string, string[]>,
			});
		}

		const { value: existingPlayer, world } = found;
		// calculnate deletion date (30 days from now)
		const deletionDate = new Date();
		deletionDate.setDate(deletionDate.getDate() + 30);
		// onvert to timestamp (seconds)
		const deletionTimestamp = Math.floor(deletionDate.getTime() / 1000);
		let nextMain: Prisma.PrismaPromise<unknown> | undefined;
		const ops: Prisma.PrismaPromise<unknown>[] = [
			world.database.players.update({
				where: { id: existingPlayer.id },
				data: { deletion: deletionTimestamp, is_main: false },
			}),
		];

		if (existingPlayer.is_main) {
			const other = await findInWorlds((database) =>
				database.players.findFirst({
					where: {
						account_id: accountId,
						id: { not: existingPlayer.id },
						is_main: false,
						deletion: 0,
					},
				}),
			).catch((cause: unknown) => {
				log(
					'error',
					'worlds',
					`Could not look for the next main character code=${errorCode(cause)}`,
				);
				return null;
			});
			if (other) {
				ops.push(
					other.world.database.players.update({
						where: { id: other.value.id },
						data: { is_main: true },
					}),
				);
				if (other.world.id !== world.id) nextMain = ops.pop();
			}
		}

		await world.database.$transaction(ops);
		// A transaction covers one world only.
		try {
			await nextMain;
		} catch (cause) {
			// The character is already scheduled. The player can choose another main one.
			log(
				'error',
				'worlds',
				`Could not set the next main character code=${errorCode(cause)}`,
			);
		}

		throw redirect(
			'/account',
			{
				type: 'success',
				message: `Character ${characterName} scheduled for deletion`,
			},
			event,
		);
	},
} satisfies Actions;
