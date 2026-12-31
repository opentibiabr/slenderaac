import type { PrismaClient } from '@prisma/client';
import { error } from '@sveltejs/kit';

import { loadWorldConfig } from '$lib/server/catalog';
import { errorCode, log } from '$lib/server/logging';
import {
	databaseConfiguration,
	openDatabase,
	prisma,
} from '$lib/server/prisma';
import { loadWorlds } from '$lib/server/world-list';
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

export async function serverName(): Promise<string> {
	return env.SERVER_NAME?.trim() || (await loadWorldConfig()).name || 'Server';
}

export async function mainWorld(): Promise<World> {
	const imported = await loadWorldConfig();
	return {
		...parseWorldConfig({
			...imported,
			...(env.PVP_TYPE?.trim() ? { pvpType: env.PVP_TYPE.trim() } : {}),
		}),
		id: 0,
		name: await serverName(),
		address: SERVER_ADDRESS,
		port: SERVER_PORT,
		database: prisma,
	};
}

/** Every world, the main one first. */
export async function gameWorlds(): Promise<World[]> {
	return [await mainWorld(), ...additionalWorlds];
}

/** What a page may show of a world. Never send the world itself, it has the database. */
export function publicWorld({
	name,
	location,
	pvpType,
	maxPlayers,
}: World): WorldConfig & { name: string } {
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

/**
 * Looks for something that only one world has, such as a character or a guild:
 * their names do not repeat between worlds.
 */
export async function findInWorlds<T>(
	find: (database: PrismaClient, world: World) => Promise<T | null>,
): Promise<{ world: World; value: T } | null> {
	for (const world of await gameWorlds()) {
		const value = await find(world.database, world);
		if (value !== null) return { world, value };
	}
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
				log(
					'error',
					'worlds',
					`The database of world ${world.id} is unavailable code=${errorCode(cause)}`,
				);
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

	return prisma.$transaction(
		async (tx) => {
			const [lock] = await tx.$queryRaw<{ locked: bigint | null }[]>`
				SELECT GET_LOCK(CONCAT('slender_', ${kind}), 5) AS locked`;
			if (Number(lock.locked) !== 1)
				throw new Error('The names are busy. Try again.');
			try {
				return (await isTaken()) ? null : await create();
			} finally {
				await tx.$queryRaw`SELECT RELEASE_LOCK(CONCAT('slender_', ${kind}))`;
			}
		},
		{ timeout: 15_000 },
	);
}
