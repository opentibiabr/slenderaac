import { fail } from '@sveltejs/kit';
import { redirect } from 'sveltekit-flash-message/server';
import invariant from 'tiny-invariant';

import { AccountType } from '$lib/accounts';
import { parsePlayerPronoun, parsePlayerSex } from '$lib/players';
import {
	newInitialEmailVerification,
	sendEmailVerificationLinks,
} from '$lib/server/email-verification';
import { errorCode, log } from '$lib/server/logging';
import { generateCharacterInput } from '$lib/server/players';
import { prisma } from '$lib/server/prisma';
import { getAvailableTowns } from '$lib/server/towns';
import { hashPassword } from '$lib/server/utils';
import {
	characterNameValidator,
	emailValidator,
	numberValidator,
	presenceValidator,
	stringValidator,
	validate,
} from '$lib/server/validations';
import { createWithUniqueName, requestedWorld } from '$lib/server/worlds';

import type { Actions, PageServerLoad } from './$types';

export const load = (async ({ url }) => {
	const { database } = await requestedWorld(url);
	return {
		title: 'Create Account',
		availableTowns: await getAvailableTowns(database),
	};
}) satisfies PageServerLoad;

export const actions = {
	default: async (event) => {
		const { request } = event;

		const data = await request.formData();
		let email = data.get('email');
		const password = data.get('password');
		const characterName = data.get('characterName');
		const characterSex = data.get('characterSex');
		const characterPronouns = data.get('characterPronouns');
		const startingTown = data.get('startingTown');

		const errors = await validate(
			{
				email: [presenceValidator, emailValidator],
				password: [presenceValidator, stringValidator],
				passwordConfirmation: [
					presenceValidator,
					stringValidator,
					(value) => {
						if (value !== password) {
							return 'Passwords do not match';
						}
						return null;
					},
				],
				characterName: [presenceValidator, characterNameValidator],
				characterSex: [presenceValidator, stringValidator],
				startingTown: [presenceValidator, numberValidator],
			},
			data,
		);

		if (Object.keys(errors).length > 0) {
			return fail(400, { invalid: true, errors: errors });
		}

		invariant(
			email && password && characterName && characterSex,
			'Missing required fields',
		);
		invariant(typeof email === 'string', 'Email must be a string');
		invariant(typeof password === 'string', 'Password must be a string');
		invariant(typeof characterName === 'string', 'Name must be a string');
		invariant(typeof characterSex === 'string', 'Name must be a string');
		invariant(
			typeof startingTown === 'string',
			'Starting town must be a string',
		);

		const characterSexValue = parsePlayerSex(characterSex);
		const characterPronounsValue = parsePlayerPronoun(characterPronouns);
		const startingTownValue = Number(startingTown) ?? 1;
		const tutorial = data.get('tutorial');

		email = email.toLowerCase();

		const account = await prisma.accounts.findUnique({ where: { email } });
		if (account) {
			return fail(400, {
				errors: {
					email: ['Email is already taken'],
				} as Record<string, string[]>,
			});
		}

		const hashedPassword = hashPassword(password);
		const characterInput = await generateCharacterInput({
			name: characterName,
			pronoun: characterPronounsValue,
			sex: characterSexValue,
			startingTown: startingTownValue,
			tutorial: tutorial === 'on',
		});

		const world = await requestedWorld(event.url);
		const verification = newInitialEmailVerification(email);
		const createAccount = (characters: (typeof characterInput)[]) =>
			prisma.accounts.create({
				data: {
					email,
					password: hashedPassword,
					creation: Math.trunc(Date.now() / 1000),

					type: AccountType.Normal,

					players: {
						createMany: {
							data: characters.map((character) => ({
								...character,
								is_main: true,
							})),
						},
					},

					emailVerification: { create: verification.data },
				},
			});
		const created = await createWithUniqueName(
			'players',
			characterName,
			async () => {
				if (world.id === 0) return createAccount([characterInput]);
				const newAccount = await createAccount([]);
				try {
					await world.database.players.create({
						data: {
							...characterInput,
							account_id: newAccount.id,
							is_main: true,
						},
					});
				} catch (cause) {
					// Two databases have no common transaction, so take the account back.
					await prisma.accounts
						.delete({ where: { id: newAccount.id } })
						.catch((error: unknown) =>
							log(
								'error',
								'worlds',
								`Account ${newAccount.id} was left without a character code=${errorCode(error)}`,
							),
						);
					throw cause;
				}
				return newAccount;
			},
		);
		if (!created) {
			return fail(400, {
				errors: {
					characterName: ['Character name is already taken'],
				} as Record<string, string[]>,
			});
		}
		const delivered = await sendEmailVerificationLinks([verification.mail]);
		throw redirect(
			'/account/login',
			{
				type: 'success',
				message: delivered
					? 'Account created. Check your email to confirm your account.'
					: 'Account created. Sign in to request another confirmation email.',
			},
			event,
		);
	},
} satisfies Actions;
