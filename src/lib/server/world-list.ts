import fs from 'node:fs';

import { parseWorldConfig, type WorldConfig } from '$lib/worlds';

/**
 * A game world that shares the accounts of the main one. Its characters are in
 * another database of the same database server. See docs/worlds.md.
 */
export type AdditionalWorld = {
	id: number;
	name: string;
	address: string;
	port: number;
	location: string;
	pvpType: NonNullable<WorldConfig['pvpType']>;
	database: string;
};

const fields = new Set([
	'id',
	'name',
	'ip',
	'port',
	'location',
	'database',
	'worldType',
]);

const sameName = (left: string, right?: string) =>
	left.toLowerCase() === right?.trim().toLowerCase();

/**
 * The main world can take its name from the imported server data, which the
 * file cannot be checked against when it is read.
 */
export function assertMainName(
	name: string,
	worlds: { id: number; name: string }[],
): void {
	const world = worlds.find((world) => sameName(world.name, name));
	if (world)
		throw new Error(`WORLDS_FILE: world ${world.id}: name is already used.`);
}

/** The file is the WORLDS_FILE of the login server, so an owner writes it once. */
export function parseWorlds(
	source: unknown,
	main: { name?: string; database: string },
): AdditionalWorld[] {
	if (!Array.isArray(source)) throw new Error('WORLDS_FILE must hold a list.');
	const worlds: AdditionalWorld[] = [];
	for (const entry of source as unknown[]) {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry))
			throw new Error('WORLDS_FILE: every world must be an object.');
		const value = entry as Record<string, unknown>;
		const fail = (reason: string): never => {
			throw new Error(`WORLDS_FILE: world ${String(value.id)}: ${reason}.`);
		};
		const unknownField = Object.keys(value).find((key) => !fields.has(key));
		if (unknownField) fail(`unknown field "${unknownField}"`);
		const { id, port, ip, database } = value;
		if (!Number.isInteger(id) || Number(id) < 1 || Number(id) > 32)
			fail('id must be the worldId of its config.lua, from 1 to 32');
		if (!Number.isInteger(port) || Number(port) < 1 || Number(port) > 65535)
			fail('port is invalid');
		if (typeof ip !== 'string' || !ip.trim()) fail('ip is empty');
		if (
			typeof database !== 'string' ||
			!/^[A-Za-z0-9_$-]{1,64}$/.test(database)
		)
			fail('database is invalid');
		const { name, location, pvpType } = parseWorldConfig({
			name: value.name,
			location: value.location || undefined,
			pvpType: value.worldType,
		});
		if (!name) return fail('name is empty');
		if (!pvpType) return fail('worldType is empty');
		const world: AdditionalWorld = {
			id: Number(id),
			name,
			address: String(ip).trim(),
			port: Number(port),
			location: location ?? '',
			pvpType,
			database: String(database),
		};
		if (worlds.some((other) => other.id === world.id))
			fail('id is already used');
		if ([main, ...worlds].some((other) => sameName(world.name, other.name)))
			fail('name is already used');
		if (
			[main, ...worlds].some((other) =>
				sameName(world.database, other.database),
			)
		)
			fail('database is already used');
		worlds.push(world);
	}
	return worlds;
}

/** An invalid file stops the site: without it, the characters of a world would seem lost. */
export function loadWorlds(
	path: string | undefined,
	main: { name?: string; database: string },
): AdditionalWorld[] {
	return path?.trim()
		? parseWorlds(JSON.parse(fs.readFileSync(path.trim(), 'utf8')), main)
		: [];
}
