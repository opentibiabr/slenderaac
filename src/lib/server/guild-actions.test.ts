import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as kit from '@sveltejs/kit';
import invariant from 'tiny-invariant';

import * as guildRules from '../guilds';
import { loadModuleForTest } from './load-module-for-test';

type Action = (event: unknown) => Promise<{ status?: number }>;

const OWNER_ACCOUNT = 1;
const LEADER_ACCOUNT = 2;
const MEMBER_ACCOUNT = 3;
const OUTSIDER_ACCOUNT = 4;
const FORGED_ACCOUNT = 6;

const members = [
	{ id: 10, name: 'Owner', account_id: OWNER_ACCOUNT, level: 3 },
	{ id: 20, name: 'Leader', account_id: LEADER_ACCOUNT, level: 3 },
	{ id: 21, name: 'Second', account_id: 5, level: 3 },
	{ id: 30, name: 'Member', account_id: MEMBER_ACCOUNT, level: 1 },
	// a level saved before the levels were checked
	{ id: 40, name: 'Forged', account_id: FORGED_ACCOUNT, level: 4 },
];

// the level of each rank is its id
const ranks = [{ id: 1 }, { id: 2 }, { id: 3 }].map(({ id }) => ({
	id,
	level: id,
}));

type GuildQuery = {
	where: {
		OR?: {
			owner?: { account_id: number };
			guild_membership?: {
				some: {
					rank: { level: { gte: number } };
					player: { account_id: number };
				};
			};
		}[];
	};
};

const mayUse = ({ where }: GuildQuery) =>
	!where.OR ||
	where.OR.some(({ owner, guild_membership: membership }) =>
		owner
			? owner.account_id === OWNER_ACCOUNT
			: members.some(
					(member) =>
						member.account_id === membership?.some.player.account_id &&
						member.level >= membership.some.rank.level.gte,
				),
	);

function setup({ invitations = [] as number[] } = {}) {
	const writes: [string, unknown][] = [];
	let locked = false;
	const record = (name: string) => (query: unknown) => {
		// a change of the guild waits for the others; joining only adds a member
		assert.ok(
			locked || name === 'membership.create',
			`${name} without the lock`,
		);
		writes.push([name, query]);
		return Promise.resolve({ count: 1 });
	};
	const guilds = {
		findFirst: (query: GuildQuery) =>
			Promise.resolve(
				!mayUse(query)
					? null
					: {
							id: 7,
							name: 'Guild',
							ownerid: 10,
							owner: { account_id: OWNER_ACCOUNT },
							guild_membership: members.map((member) => ({
								player_id: member.id,
								player: { name: member.name, account_id: member.account_id },
								rank: { level: member.level },
							})),
						},
			),
	};
	const tx = {
		guilds: { ...guilds, update: record('guild.update') },
		guildRanks: {
			findMany: () => Promise.resolve([...ranks].reverse()),
			findFirst: ({ where }: { where: { id: number } }) =>
				Promise.resolve(ranks.find(({ id }) => id === where.id) ?? null),
			delete: record('rank.delete'),
			updateMany: record('rank.update'),
		},
		guildMembership: {
			findFirst: ({ where }: { where: { player: { name: string } } }) => {
				const member = members.find((m) => m.name === where.player.name);
				return Promise.resolve(member ? { player_id: member.id } : null);
			},
			findMany: ({
				where,
			}: {
				where: {
					guild: { owner: { account_id: { not: number } } };
					rank: { level: { gte: number } };
					player: { account_id: { not: number } };
				};
			}) =>
				Promise.resolve(
					members
						.filter(
							(member) =>
								where.guild.owner.account_id.not !== OWNER_ACCOUNT &&
								member.level >= where.rank.level.gte &&
								member.account_id !== where.player.account_id.not,
						)
						.map(({ id, level }) => ({
							player_id: id,
							rank_id: Math.min(level, 3),
						})),
				),
			count: ({ where }: { where: { rank_id: number } }) =>
				Promise.resolve(
					members.filter(({ level }) => level === where.rank_id).length,
				),
			create: record('membership.create'),
			updateMany: record('membership.update'),
			deleteMany: record('membership.delete'),
		},
		guildInvites: {
			deleteMany: (query: { where: { player_id: number } }) => {
				const count = invitations.includes(query.where.player_id) ? 1 : 0;
				if (count) writes.push(['invite.delete', query]);
				return Promise.resolve({ count });
			},
		},
	};
	// what the pages may do in the world without a transaction
	const database = {
		guilds,
		players: {
			// one character of each account, plus an invited stranger
			findFirst: ({
				where,
			}: {
				where: { name: string; account_id?: number };
			}) => {
				const player = [
					...members,
					{ id: 50, name: 'Outsider', account_id: OUTSIDER_ACCOUNT },
				].find(
					(p) =>
						p.name === where.name &&
						(where.account_id === undefined ||
							p.account_id === where.account_id),
				);
				return Promise.resolve(player ?? null);
			},
		},
		$transaction: (run: (client: unknown) => Promise<unknown>) =>
			run({
				...tx,
				$queryRaw: (query: TemplateStringsArray, name: string) => {
					locked = query.join('?').endsWith('FOR UPDATE') && name === 'Guild';
					return Promise.resolve([]);
				},
			}),
	};
	// the guild is in the second world, so the first one has nothing to give
	const worlds = [
		{ database: { guilds: { findFirst: () => Promise.resolve(null) } } },
		{ database },
	];
	const findInWorlds = async (find: (client: unknown) => Promise<unknown>) => {
		for (const world of worlds) {
			const value = await find(world.database);
			if (value !== null) return { world, value };
		}
		return null;
	};

	const shared = {
		'@sveltejs/kit': kit,
		'tiny-invariant': invariant,
		'$lib/guilds': guildRules,
		'$lib/server/worlds': { findInWorlds },
		'$lib/utils': { $_: (key: string) => key },
	};
	const guildModule = loadModuleForTest<Record<string, unknown>>(
		'lib/server/guilds.ts',
		{ ...shared, '$lib/server/session': { requireLogin: () => {} } },
	);

	const action = (route: string, name: string) =>
		loadModuleForTest<{ actions: Record<string, Action> }>(
			`routes/(app)/guilds/[name]/${route}/+page.server.ts`,
			{
				...shared,
				'sveltekit-flash-message/server': {
					setFlash: () => {},
					redirect: () => new Error('redirect'),
				},
				'$lib/server/guilds': {
					...guildModule,
					ensureGuildWithInvitation: () =>
						Promise.resolve({ guild: { id: 7 }, database }),
					guildLowestRankId: () => Promise.resolve(1),
				},
				'$lib/server/players': { PlayerSelectForList: {} },
				'$lib/server/validations': {
					validate: () => Promise.resolve({}),
					guildNickValidator: () => null,
					guildRankValidator: () => null,
					presenceValidator: () => null,
					stringValidator: () => null,
					lengthValidator: () => () => null,
				},
			},
		).actions[name];

	async function submit(
		route: string,
		name: string,
		accountId: number,
		fields: Record<string, string>,
	) {
		const body = new FormData();
		for (const [key, value] of Object.entries(fields)) body.set(key, value);
		try {
			return await action(
				route,
				name,
			)({
				locals: { session: { accountId } },
				params: { name: 'Guild' },
				request: new Request('http://localhost', { method: 'POST', body }),
				url: new URL(`http://localhost/?${new URLSearchParams(fields)}`),
			});
		} catch (error) {
			return error as { status?: number };
		}
	}

	return { writes, submit };
}

void test('a rank cannot get a level or a guild that the form does not offer', async () => {
	const { writes, submit } = setup();
	const forged = await submit('edit', 'saveRanks', LEADER_ACCOUNT, {
		'ranks.1.level': '4',
	});
	assert.equal(forged.status, 400);
	assert.equal(writes.length, 0);

	await submit('edit', 'saveRanks', LEADER_ACCOUNT, {
		'ranks.1.level': '3',
		'ranks.1.guild_id': '99',
	});
	assert.deepEqual(writes, [
		[
			'rank.update',
			{
				where: { id: 1, guild_id: 7 },
				data: { name: undefined, level: 3, order: undefined },
			},
		],
	]);
});

void test('a member cannot get a rank of another guild', async () => {
	const { writes, submit } = setup();
	const forged = await submit('edit', 'saveMembers', LEADER_ACCOUNT, {
		'members.30.rank': '99',
	});
	assert.equal(forged.status, 400);
	assert.equal(writes.length, 0);

	await submit('edit', 'saveMembers', LEADER_ACCOUNT, {
		'members.30.rank': '2',
	});
	assert.deepEqual(
		writes.map(([name]) => name),
		['membership.update'],
	);
});

void test('only the owner demotes a leader', async () => {
	const cases: [number, string, Record<string, string>, boolean][] = [
		[LEADER_ACCOUNT, 'saveMembers', { 'members.21.rank': '1' }, false],
		[LEADER_ACCOUNT, 'saveMembers', { 'members.10.rank': '1' }, false],
		[LEADER_ACCOUNT, 'saveRanks', { 'ranks.3.level': '2' }, false],
		[LEADER_ACCOUNT, 'deleteRank', { rankId: '3' }, false],
		[OWNER_ACCOUNT, 'saveMembers', { 'members.21.rank': '1' }, true],
		[OWNER_ACCOUNT, 'saveRanks', { 'ranks.3.level': '2' }, true],
		[OWNER_ACCOUNT, 'deleteRank', { rankId: '3' }, true],
		// the form sends every member and rank, also the ones that stay equal
		[
			LEADER_ACCOUNT,
			'saveMembers',
			{ 'members.21.rank': '3', 'members.30.rank': '2' },
			true,
		],
		[
			LEADER_ACCOUNT,
			'saveRanks',
			{ 'ranks.3.level': '3', 'ranks.2.level': '1' },
			true,
		],
		// a leader may step down
		[LEADER_ACCOUNT, 'saveMembers', { 'members.20.rank': '1' }, true],
	];
	for (const [account, name, fields, allowed] of cases) {
		const { writes, submit } = setup();
		const result = await submit('edit', name, account, fields);
		const label = `${account} ${name} ${JSON.stringify(fields)}`;
		assert.equal(writes.length > 0, allowed, label);
		if (!allowed) {
			assert.equal(result.status, 403, label);
		}
	}
});

void test('an id that is not a whole number changes nothing', async () => {
	const cases: [string, Record<string, string>][] = [
		['saveMembers', { 'members.214e-1.rank': '1' }],
		['saveMembers', { 'members.-21.rank': '1' }],
		['saveRanks', { 'ranks.34e-1.level': '1' }],
		['deleteRank', { rankId: '3.4' }],
	];
	for (const [name, fields] of cases) {
		const { writes, submit } = setup();
		const result = await submit('edit', name, LEADER_ACCOUNT, fields);
		assert.equal(writes.length, 0, JSON.stringify(fields));
		assert.equal(result.status, name === 'deleteRank' ? 404 : 400);
	}
});

void test('a page refuses who does not have its rank', async () => {
	const cases: [string, string, number, Record<string, string>][] = [
		['edit', 'saveMembers', MEMBER_ACCOUNT, { 'members.30.rank': '3' }],
		['edit', 'saveRanks', MEMBER_ACCOUNT, { 'ranks.1.level': '3' }],
		['edit', 'deleteRank', MEMBER_ACCOUNT, { rankId: '2' }],
		['resign', 'default', LEADER_ACCOUNT, { newOwner: 'Leader' }],
		// no rank level gives the rights of the owner
		['resign', 'default', FORGED_ACCOUNT, { newOwner: 'Forged' }],
	];
	for (const [route, name, account, fields] of cases) {
		const { writes, submit } = setup();
		const result = await submit(route, name, account, fields);
		assert.equal(result.status, 303, `${account} ${route} ${name}`);
		assert.equal(writes.length, 0);
	}
});

void test('only the invited character of the account joins', async () => {
	const { writes, submit } = setup({ invitations: [50] });
	const stranger = await submit('join', 'accept', MEMBER_ACCOUNT, {
		name: 'Outsider',
	});
	assert.equal(stranger.status, 404);
	assert.equal(writes.length, 0);

	await submit('join', 'accept', OUTSIDER_ACCOUNT, { name: 'Outsider' });
	assert.deepEqual(
		writes.map(([name]) => name),
		['invite.delete', 'membership.create'],
	);
});

void test('a character without invitation does not join', async () => {
	const { writes, submit } = setup();
	const result = await submit('join', 'accept', OUTSIDER_ACCOUNT, {
		name: 'Outsider',
	});
	assert.equal(result.status, 403);
	assert.equal(writes.length, 0);
});

void test('removal of members follows ownership and rank', async () => {
	const cases: [number, string, boolean][] = [
		[MEMBER_ACCOUNT, 'Leader', false],
		[OUTSIDER_ACCOUNT, 'Member', false],
		[MEMBER_ACCOUNT, 'Member', true],
		[LEADER_ACCOUNT, 'Member', true],
		[LEADER_ACCOUNT, 'mEMBER', true],
		[FORGED_ACCOUNT, 'Member', true],
		[FORGED_ACCOUNT, 'Leader', false],
		[LEADER_ACCOUNT, 'Second', false],
		[LEADER_ACCOUNT, 'Owner', false],
		[OWNER_ACCOUNT, 'Leader', true],
		[OWNER_ACCOUNT, 'Owner', false],
	];
	for (const [account, name, allowed] of cases) {
		const { writes, submit } = setup();
		const result = await submit('leave', 'default', account, { name });
		assert.equal(writes.length, allowed ? 1 : 0, `${account} removes ${name}`);
		assert.equal(
			result.status,
			allowed ? undefined : 303,
			`${account} removes ${name}`,
		);
	}
});

void test('ownership passes only to a member of the guild', async () => {
	const { writes, submit } = setup();
	const result = await submit('resign', 'default', OWNER_ACCOUNT, {
		newOwner: 'Outsider',
	});
	assert.equal(result.status, 400);
	assert.equal(writes.length, 0);

	await submit('resign', 'default', OWNER_ACCOUNT, { newOwner: 'Member' });
	assert.deepEqual(writes, [
		[
			'guild.update',
			{ where: { id: 7 }, data: { owner: { connect: { id: 30 } } } },
		],
	]);
});
