import type { PrismaClient } from '@prisma/client';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { setMainCharacter } from './main-character';

function world(id: number, calls: string[], down = false) {
	const run = (call: string) => {
		if (down) return Promise.reject(new Error('down'));
		calls.push(`${id}:${call}`);
		return Promise.resolve();
	};
	const database = {
		players: {
			updateMany: () => run('clear'),
			update: () => run('set'),
		},
		$transaction: (operations: Promise<void>[]) => Promise.all(operations),
	};
	return { id, database: database as unknown as PrismaClient };
}

void test('the choice is saved before the other worlds are cleared', async () => {
	const calls: string[] = [];
	const worlds = [world(0, calls), world(1, calls), world(2, calls)];
	await setMainCharacter(1, 5, worlds[1], worlds, () => assert.fail());
	assert.deepEqual(calls, ['1:clear', '1:set', '0:clear', '2:clear']);
});

void test('a world that is down does not stop the change', async () => {
	const calls: string[] = [];
	const failed: number[] = [];
	const worlds = [world(0, calls), world(1, calls), world(2, calls, true)];
	await setMainCharacter(1, 5, worlds[0], worlds, ({ id }) => failed.push(id));
	assert.deepEqual(calls, ['0:clear', '0:set', '1:clear']);
	assert.deepEqual(failed, [2]);
});

void test('nothing is cleared when the choice cannot be saved', async () => {
	const calls: string[] = [];
	const worlds = [world(0, calls), world(1, calls, true)];
	await assert.rejects(
		setMainCharacter(1, 5, worlds[1], worlds, () => assert.fail()),
	);
	assert.deepEqual(calls, []);
});
