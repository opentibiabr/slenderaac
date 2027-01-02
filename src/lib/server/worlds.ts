import type { Prisma, PrismaClient } from '@prisma/client';
import { error } from '@sveltejs/kit';

import { loadWorldConfig } from '$lib/server/catalog';
import { errorCode, log } from '$lib/server/logging';
import {
	databaseConfiguration,
	openDatabase,
	prisma,
} from '$lib/server/prisma';
import { assertMainName, loadWorlds } from '$lib/server/world-list';
import { parseWorldConfig, type WorldConfig } from '$lib/worlds';

import { env } from '$env/dynamic/private';
import { SERVER_ADDRESS, SERVER_PORT } from '$env/static/private';

export type World = WorldConfig & {
	/** 0 is the main world. */
	id: number;
	name: string;
	address: string;
	port: string;
	database: PrismaClient;
};

const additionalWorlds: World[] = loadWorlds(env.WORLDS_FILE, {
	name: env.SERVER_NAME,
	database: databaseConfiguration.database,
}).map(({ database, port, location, ...world }) => ({
	...world,
	...(location ? { location } : {}),
	port: String(port),
	database: openDatabase(database),
}));

export const hasSeveralWorlds = additionalWorlds.length > 0;

/**
 * Holds the lock of createWithUniqueName. Its one connection is apart from the
 * others, so whoever waits for the lock does not take what the holder needs.
 * Prisma connects at the first use, which a site with one world never has.
 */
const nameLock = openDatabase(databaseConfiguration.database, 1);
const NAME_LOCK = 'slender_world_names';
/** Apart from the name lock, so a slow creation does not delay other accounts. */
const accountLock = openDatabase(databaseConfiguration.database, 1);

export async function serverName(): Promise<string> {
	return env.SERVER_NAME?.trim() || (await loadWorldConfig()).name || 'Server';
}

export async function mainWorld(): Promise<World> {
	const name = await serverName();
	assertMainName(name, additionalWorlds);
	return {
		id: 0,
		name,
		address: SERVER_ADDRESS,
		port: SERVER_PORT,
		database: prisma,
	};
}

/** Every world, the main one first. */
export async function gameWorlds(): Promise<World[]> {
	return [await mainWorld(), ...additionalWorlds];
}

/**
 * What a page may show of a world. Never send the world itself, it has the
 * database. The details of the main one come from the imported server data, so
 * only a page that shows them depends on that file.
 */
export async function publicWorld(
	world: World,
): Promise<WorldConfig & { name: string }> {
	const { name, location, pvpType, maxPlayers } =
		world.id === 0
			? {
					...parseWorldConfig({
						...(await loadWorldConfig()),
						...(env.PVP_TYPE?.trim() ? { pvpType: env.PVP_TYPE.trim() } : {}),
					}),
					name: world.name,
				}
			: world;
	return { name, location, pvpType, maxPlayers };
}

/** Adds the name of the world to a character, when there are several to tell apart. */
export function withWorld<T extends object>(
	character: T,
	world: World,
): T & { world?: string } {
	return hasSeveralWorlds ? { ...character, world: world.name } : character;
}

/** The names for a world selector. Empty with a single world. */
export async function worldNames(): Promise<string[]> {
	return hasSeveralWorlds ? (await gameWorlds()).map(({ name }) => name) : [];
}

export async function worldByName(name: string): Promise<World | null> {
	const wanted = name.trim().toLowerCase();
	return (
		(await gameWorlds()).find((world) => world.name.toLowerCase() === wanted) ??
		null
	);
}

/** The world of `?world=`, or the main one when the address has none. */
export async function requestedWorld(url: URL): Promise<World> {
	const name = url.searchParams.get('world')?.trim();
	// With a single world the parameter never chose anything on these pages.
	if (!name || !hasSeveralWorlds) return mainWorld();
	const world = await worldByName(name);
	if (!world) throw error(404, 'World not found');
	return world;
}

function logUnavailable(world: World, cause: unknown) {
	log(
		'error',
		'worlds',
		`The database of world ${world.id} is unavailable code=${errorCode(cause)}`,
	);
}

/**
 * Looks for something that only one world has, such as a character or a guild:
 * their names do not repeat between worlds. When nothing is found and a world
 * did not answer, this fails, because the answer is not known.
 * `only` is the name of the one world to look in: the game server gives each
 * world a copy of the gods of the main one, so their names do repeat.
 */
export async function findInWorlds<T>(
	find: (database: PrismaClient, world: World) => Promise<T | null>,
	only?: string | null,
): Promise<{ world: World; value: T } | null> {
	let worlds = await gameWorlds();
	if (only && hasSeveralWorlds) {
		const world = await worldByName(only);
		worlds = world ? [world] : [];
	}
	let failure: { cause: unknown } | undefined;
	for (const world of worlds) {
		try {
			const value = await find(world.database, world);
			if (value !== null) return { world, value };
		} catch (cause) {
			if (world.id === 0) throw cause;
			logUnavailable(world, cause);
			failure = { cause };
		}
	}
	if (failure) throw failure.cause;
	return null;
}

/**
 * Reads the same thing in every world. A world whose database does not answer is
 * left out and logged, so the others stay available. The main one must answer.
 */
export async function readEveryWorld<T>(
	read: (database: PrismaClient, world: World) => Promise<T>,
): Promise<{ world: World; value: T }[]> {
	const results = await Promise.all(
		(await gameWorlds()).map(async (world) => {
			try {
				return [{ world, value: await read(world.database, world) }];
			} catch (cause) {
				if (world.id === 0) throw cause;
				logUnavailable(world, cause);
				return [];
			}
		}),
	);
	return results.flat();
}

/**
 * Creates a character or a guild only while no world has its name. Each database
 * keeps its own names unique, and the lock covers two worlds at the same time.
 * Returns null when the name is taken.
 */
export async function createWithUniqueName<T>(
	kind: 'players' | 'guilds',
	name: string,
	create: () => Promise<T>,
): Promise<T | null> {
	const isTaken = async () =>
		(await findInWorlds<{ id: number }>((database) =>
			kind === 'players'
				? database.players.findFirst({ where: { name }, select: { id: true } })
				: database.guilds.findFirst({ where: { name }, select: { id: true } }),
		)) !== null;
	if (!hasSeveralWorlds) return (await isTaken()) ? null : create();

	return whileLocked(nameLock, NAME_LOCK, async (tx) => {
		if (await isTaken()) return null;
		// Fails when the transaction ran out of time, and with it the lock.
		await tx.$queryRaw`SELECT 1`;
		return create();
	});
}

/** One change at a time for an account, also between processes of the site. */
export async function withAccountLock<T>(
	accountId: number,
	change: () => Promise<T>,
): Promise<T> {
	if (!hasSeveralWorlds) return change();
	return whileLocked(accountLock, `slender_account_${accountId}`, change);
}

/** Runs while a row of `server_config` of the main database is locked. */
async function whileLocked<T>(
	lock: PrismaClient,
	key: string,
	run: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
	const done: T[] = [];
	try {
		// The end of the transaction frees the row, also when the process stops.
		await lock.$transaction(
			async (tx) => {
				// One statement: a shared lock first, as INSERT IGNORE takes, could deadlock.
				await tx.$executeRaw`
					INSERT INTO server_config (config, value) VALUES (${key}, '')
					ON DUPLICATE KEY UPDATE value = value`;
				done.push(await run(tx));
			},
			{ maxWait: 10_000, timeout: 20_000 },
		);
	} catch (cause) {
		if (!done.length) throw cause;
		// What ran is saved in other connections, so it did not fail.
		log('error', 'worlds', `A lock ended early code=${errorCode(cause)}`);
	}
	return done[0];
}
