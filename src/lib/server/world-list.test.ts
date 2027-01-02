import assert from 'node:assert/strict';
import { test } from 'node:test';

import { assertMainName, loadWorlds, parseWorlds } from './world-list';

const main = { name: 'Main', database: 'canary' };
const second = {
	id: 1,
	name: 'Second',
	ip: '10.0.0.2',
	port: 7272,
	location: 'BRA',
	database: 'canary_second',
	worldType: 'retro-pvp',
};

void test('a site without the file has one world', () => {
	assert.deepEqual(loadWorlds(undefined, main), []);
	assert.deepEqual(loadWorlds('  ', main), []);
});

void test('a world of the login server file is read', () => {
	assert.deepEqual(parseWorlds([second], main), [
		{
			id: 1,
			name: 'Second',
			address: '10.0.0.2',
			port: 7272,
			location: 'BRA',
			pvpType: 'retro-pvp',
			database: 'canary_second',
		},
	]);
	const [withoutLocation] = parseWorlds([{ ...second, location: '' }], main);
	assert.equal(withoutLocation.location, '');
});

void test('a file that would mix or hide worlds is refused', () => {
	const refused: [unknown, RegExp][] = [
		[second, /must hold a list/],
		[[null], /must be an object/],
		[[{ ...second, id: 0 }], /id must be/],
		[[{ ...second, id: 33 }], /id must be/],
		[[{ ...second, id: 1.5 }], /id must be/],
		[[{ ...second, port: 70000 }], /port is invalid/],
		[[{ ...second, ip: ' ' }], /ip is empty/],
		[[{ ...second, database: 'canary`; DROP' }], /database is invalid/],
		[[{ ...second, database: 'CANARY' }], /database is already used/],
		[[{ ...second, name: 'main' }], /name is already used/],
		[[{ ...second, worldType: undefined }], /worldType is empty/],
		[[{ ...second, worldType: 'other' }], /./],
		[[{ ...second, pvpType: 'pvp' }], /unknown field "pvpType"/],
		[[second, { ...second, name: 'Third', database: 'c' }], /id is already/],
		[[second, { ...second, id: 2, database: 'c' }], /name is already used/],
		[[second, { ...second, id: 2, name: 'Third' }], /database is already/],
	];
	for (const [source, reason] of refused)
		assert.throws(() => parseWorlds(source, main), reason);
});

void test('the name of the main world is also checked once it is known', () => {
	const worlds = parseWorlds([second], { database: 'canary' });
	assert.throws(() => assertMainName('second', worlds), /name is already used/);
	assertMainName('Main', worlds);
});
