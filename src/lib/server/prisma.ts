import 'dotenv/config';

import { PrismaClient } from '@prisma/client';

import { resolveDatabaseConfiguration } from '$lib/server/database-source.js';
import { log } from '$lib/server/logging';

export const databaseConfiguration = resolveDatabaseConfiguration(process.env);
log(
	'info',
	'database.config',
	`source=${databaseConfiguration.source} database=${JSON.stringify(databaseConfiguration.database)}`,
);
if (databaseConfiguration.warning)
	log('warn', 'database.config', databaseConfiguration.warning);

/**
 * The database of the main world: accounts, payments, the content of the site
 * and the characters of the main world. Characters, guilds and houses of any
 * world are in `world.database`, see worlds.ts.
 */
export const prisma = new PrismaClient({
	datasourceUrl: databaseConfiguration.url,
});

/** Another database of the same server, with the same user and options. */
export function openDatabase(
	database: string,
	connections?: number,
): PrismaClient {
	const url = new URL(databaseConfiguration.url);
	// Prisma does not decode the name, so a `$` must stay as it is.
	url.pathname = `/${database}`;
	if (connections)
		url.searchParams.set('connection_limit', String(connections));
	return new PrismaClient({ datasourceUrl: url.href });
}
