import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as prismaClient from '@prisma/client';
import * as kit from '@sveltejs/kit';
import invariant from 'tiny-invariant';

import * as worldRules from '../worlds';
import { loadModuleForTest } from './load-module-for-test';
import * as mainCharacter from './main-character';

const GOD = 'GOD';
const ACCOUNT = 1;
type Action = (event: unknown) => Promise<unknown>;

/** The game server copies the gods of the main world, with the same names. */
function setup(several = true, silentWorld = false) {
	const changed: string[] = [];
	const database = (world: string, id: number) => {
		const tx = {
			$executeRaw: () => Promise.resolve(1),
			$queryRaw: () => Promise.resolve([]),
			accounts: { findFirst: () => Promise.resolve({ password: '' }) },
			players: {
				findFirst: ({
					where,
				}: {
					where: { name?: string; is_main?: boolean };
				}) => {
					if (world === 'Silent') return Promise.reject(new Error('no answer'));
					if (where.name === GOD)
						return Promise.resolve({
							id,
							name: GOD,
							is_main: silentWorld && world === 'Main',
						});
					const isNext = where.is_main === false && world === 'Second';
					return Promise.resolve(isNext ? { id: id + 1 } : null);
				},
				update: () => {
					changed.push(world);
					return Promise.resolve();
				},
				updateMany: () => Promise.resolve({ count: 0 }),
			},
		};
		return {
			...tx,
			$transaction: (run: unknown) =>
				typeof run === 'function'
					? (run as (database: typeof tx) => unknown)(tx)
					: Promise.all(run as Promise<unknown>[]),
		};
	};
	const main = database('Main', 7);
	const second = database('Second', 10_000_001);
	const silent = database('Silent', 20_000_001);
	const logging = { log: () => {}, errorCode: () => '' };
	const worlds = loadModuleForTest<object>('lib/server/worlds.ts', {
		'@sveltejs/kit': kit,
		'$lib/server/catalog': { loadWorldConfig: () => Promise.resolve({}) },
		'$lib/server/logging': logging,
		'$lib/server/prisma': {
			prisma: main,
			databaseConfiguration: { database: 'main' },
			openDatabase: (name: string) => ({ second, silent })[name] ?? main,
		},
		'$lib/server/world-list': {
			assertMainName: () => {},
			loadWorlds: () =>
				[
					{ id: 1, name: 'Second', port: 7272, database: 'second' },
					{ id: 2, name: 'Silent', port: 7372, database: 'silent' },
				].slice(0, several ? (silentWorld ? 2 : 1) : 0),
		},
		'$lib/worlds': worldRules,
		'$env/dynamic/private': { env: { SERVER_NAME: 'Main' } },
		'$env/static/private': { SERVER_ADDRESS: '', SERVER_PORT: '' },
	});
	const action = (route: string) =>
		loadModuleForTest<{ actions: { default: Action } }>(
			`routes/(app)/account/(authenticated)/characters/${route}/+page.server.ts`,
			{
				'@prisma/client': prismaClient,
				'@sveltejs/kit': kit,
				'sveltekit-flash-message/server': {
					redirect: () => new Error('redirect'),
				},
				'tiny-invariant': { __esModule: true, default: invariant },
				'$lib/players': { parsePlayerPronoun: () => undefined },
				'$lib/server/logging': logging,
				'$lib/server/main-character': mainCharacter,
				'$lib/server/prisma': { prisma: main },
				'$lib/server/session': { requireLogin: () => {} },
				'$lib/server/utils': { comparePassword: () => true },
				'$lib/server/validations': {
					stringValidator: () => null,
					validate: () => Promise.resolve({}),
				},
				'$lib/server/worlds': worlds,
			},
		).actions.default;

	return {
		changed,
		async submit(
			route: string,
			query = '',
			fields: Record<string, string> = {},
		) {
			const url = new URL(`http://localhost/${query}`);
			const body = new FormData();
			for (const [name, value] of Object.entries(fields)) body.set(name, value);
			try {
				return await action(route)({
					url,
					request: new Request(url, { method: 'POST', body }),
					params: { name: GOD },
					locals: { session: { accountId: ACCOUNT } },
				});
			} catch (cause) {
				assert.equal((cause as Error).message, 'redirect');
			}
		},
	};
}

void test('an action of the account page changes the character of its world', async () => {
	const { changed, submit } = setup();
	await submit('[name]/delete', '?world=Second', { password: 'x' });
	await submit('[name]/delete', '?world=Second&cancel=true');
	await submit('[name]/edit', '?world=Second');
	await submit('set-main', '', { name: GOD, world: 'Second' });
	assert.deepEqual(changed, ['Second', 'Second', 'Second', 'Second']);

	changed.length = 0;
	await submit('[name]/delete', '?world=Main', { password: 'x' });
	assert.deepEqual(changed, ['Main']);
});

void test('a world that does not exist changes nothing', async () => {
	const { changed, submit } = setup();
	await submit('[name]/delete', '?world=Other', { password: 'x' });
	assert.deepEqual(changed, []);
});

void test('with one world the parameter chooses nothing', async () => {
	const { changed, submit } = setup(false);
	await submit('[name]/delete', '?world=Other', { password: 'x' });
	assert.deepEqual(changed, ['Main']);
});

void test('a world that does not answer does not leave the account without a main character', async () => {
	const { changed, submit } = setup(true, true);
	await submit('[name]/delete', '?world=Main', { password: 'x' });
	assert.deepEqual(changed, ['Main', 'Second']);
});
