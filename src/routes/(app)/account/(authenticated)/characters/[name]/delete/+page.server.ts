import type { Prisma } from '@prisma/client';
import { fail } from '@sveltejs/kit';
import { redirect } from 'sveltekit-flash-message/server';
import invariant from 'tiny-invariant';

import { errorCode, log } from '$lib/server/logging';
import { prisma } from '$lib/server/prisma';
import { requireLogin } from '$lib/server/session';
import { comparePassword } from '$lib/server/utils';
import {
	findInWorlds,
	hasSeveralWorlds,
	withAccountLock,
	worldByName,
} from '$lib/server/worlds';

import type { Actions, PageServerLoad } from './$types';

export const load = (async ({ params, url }) => {
	const name = params.name;
	if (!name) {
		throw redirect(302, '/account');
	}
	const world = url.searchParams.get('world');
	return {
		name,
		world:
			world && hasSeveralWorlds ? (await worldByName(world))?.name : undefined,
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
		const world = url.searchParams.get('world');
		const undelete = url.searchParams.get('cancel');
		if (undelete === 'true') {
			const found = await findCharacter(accountId, characterName, world);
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

		// With the change of the main character, so both choose from the same state.
		const scheduled = await withAccountLock(accountId, () =>
			scheduleDeletion(accountId, characterName, world),
		);
		if (!scheduled) {
			return fail(400, {
				errors: {
					characterName: ['Character does not exist'],
				} as Record<string, string[]>,
			});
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

function findCharacter(accountId: number, name: string, world: string | null) {
	return findInWorlds(
		(database) =>
			database.players.findFirst({ where: { name, account_id: accountId } }),
		world,
	);
}

/** The character that becomes the main one, unless the account still has one. */
async function findNextMain(accountId: number, deletedId: number) {
	// Each search fails alone: a world that does not answer must not leave the
	// account without a main character. Two of them can be repaired on its page.
	const find = async (isMain: boolean) => {
		try {
			return await findInWorlds((database) =>
				database.players.findFirst({
					where: {
						account_id: accountId,
						id: { not: deletedId },
						is_main: isMain,
						deletion: 0,
					},
				}),
			);
		} catch (cause) {
			log(
				'error',
				'worlds',
				`Could not look for the next main character code=${errorCode(cause)}`,
			);
			return null;
		}
	};
	return (await find(true)) ? null : find(false);
}

async function scheduleDeletion(
	accountId: number,
	name: string,
	worldName: string | null,
): Promise<boolean> {
	const found = await findCharacter(accountId, name, worldName);
	if (!found) return false;
	const { value: character, world } = found;

	const deletionDate = new Date();
	deletionDate.setDate(deletionDate.getDate() + 30);
	const ops: Prisma.PrismaPromise<unknown>[] = [
		world.database.players.update({
			where: { id: character.id },
			data: {
				deletion: Math.floor(deletionDate.getTime() / 1000),
				is_main: false,
			},
		}),
	];

	const next = character.is_main
		? await findNextMain(accountId, character.id)
		: null;
	const nextMain = next?.world.database.players.update({
		where: { id: next.value.id },
		data: { is_main: true },
	});
	const sameWorld = next?.world.id === world.id;
	if (nextMain && sameWorld) ops.push(nextMain);
	await world.database.$transaction(ops);

	// A transaction covers one world only.
	if (nextMain && !sameWorld) {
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
	}
	return true;
}
