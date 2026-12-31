import type { PrismaClient } from '@prisma/client';

import { prisma } from '$lib/server/prisma';

export async function getAvailableTowns(database: PrismaClient = prisma) {
	let towns = await database.towns.findMany({
		where: { starter: true },
		select: { id: true, name: true },
	});

	towns =
		towns.length > 0
			? towns
			: [
					{
						id: 1,
						name: 'Dawnport Tutorial',
					},
					{
						id: 2,
						name: 'Dawnport',
					},
					{
						id: 3,
						name: 'Rookgaard',
					},
				];

	if (towns[0].name === 'Dawnport Tutorial') {
		towns = towns.slice(1);
		towns[0].id = 1;
	}

	return towns;
}
