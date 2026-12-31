import type { PrismaClient } from '@prisma/client';

type CharacterWorld = { id: number; database: PrismaClient };

/**
 * Makes a character the main one of its account. The choice is saved first, so
 * a failure in another world never leaves the account without a main character.
 */
export async function setMainCharacter<W extends CharacterWorld>(
	accountId: number,
	characterId: number,
	world: W,
	worlds: W[],
	failed: (world: W, cause: unknown) => void,
): Promise<void> {
	await world.database.$transaction([
		world.database.players.updateMany({
			where: { account_id: accountId, id: { not: characterId } },
			data: { is_main: false },
		}),
		world.database.players.update({
			where: { id: characterId },
			data: { is_main: true },
		}),
	]);
	for (const other of worlds) {
		if (other.id === world.id) continue;
		try {
			await other.database.players.updateMany({
				where: { account_id: accountId, is_main: true },
				data: { is_main: false },
			});
		} catch (cause) {
			failed(other, cause);
		}
	}
}
