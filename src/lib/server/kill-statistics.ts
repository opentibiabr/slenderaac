import { Prisma, type PrismaClient } from '@prisma/client';

import {
	collectionCoverage,
	type KillTotals,
	killWindow,
} from '$lib/kill-statistics';
import { prisma } from '$lib/server/prisma';

export async function loadKillStatistics(
	now = Math.floor(Date.now() / 1000),
	database: PrismaClient = prisma,
) {
	const minute = killWindow(now).end;
	const cache = caches.get(database);
	if (cache && cache.minute === minute && now < cache.expires)
		return cache.result;
	const result = queryKillStatistics(now, database).catch((error: unknown) => {
		if (caches.get(database)?.result === result) caches.delete(database);
		throw error;
	});
	caches.set(database, { minute, expires: now + 10, result });
	return result;
}

const caches = new Map<
	PrismaClient,
	{
		minute: number;
		expires: number;
		result: ReturnType<typeof queryKillStatistics>;
	}
>();

async function queryKillStatistics(now: number, database: PrismaClient) {
	const window = killWindow(now);
	const [collectors, rows] = await database.$transaction([
		database.killCollector.findMany({
			where: { updated_at: { gte: window.week * 60 } },
			select: { started_at: true, updated_at: true, dropped_events: true },
		}),
		database.$queryRaw<
			{
				race: string;
				dayPlayers: Prisma.Decimal;
				dayMonsters: Prisma.Decimal;
				weekPlayers: Prisma.Decimal;
				weekMonsters: Prisma.Decimal;
			}[]
		>(Prisma.sql`
			SELECT race,
			 SUM(CASE WHEN minute >= ${window.day} THEN players_killed ELSE 0 END) AS dayPlayers,
			 SUM(CASE WHEN minute >= ${window.day} THEN killed_by_players ELSE 0 END) AS dayMonsters,
			 SUM(players_killed) AS weekPlayers, SUM(killed_by_players) AS weekMonsters
			FROM slender_kill_statistics WHERE minute >= ${window.week} AND minute < ${window.end}
			GROUP BY race ORDER BY race ASC
		`),
	]);
	return {
		coverage: collectionCoverage(collectors, now),
		rows: rows.map(
			(row): KillTotals => ({
				race: row.race,
				dayPlayers: Number(row.dayPlayers),
				dayMonsters: Number(row.dayMonsters),
				weekPlayers: Number(row.weekPlayers),
				weekMonsters: Number(row.weekMonsters),
			}),
		),
		through: window.end * 60,
	};
}
