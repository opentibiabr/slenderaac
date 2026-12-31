import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
	onlineCounter,
	type OnlineStatus,
	parseOnlineStatus,
	playerOnline,
	pollOnlineStatus,
	worldReachable,
} from './online-status';

void test('database presence requires a confirmed reachable server', () => {
	assert.equal(playerOnline(true, true), true);
	assert.equal(playerOnline(true, false), false);
	assert.equal(playerOnline(true, null), null);
	for (const server of [true, false, null])
		assert.equal(playerOnline(false, server), false);
});

void test('each world has its own reachability when there are several', () => {
	const status = parseOnlineStatus({
		serverOnline: true,
		onlinePlayerCount: 0,
		worlds: { Main: false, Second: true },
	});
	assert.ok(status);
	assert.equal(worldReachable(status, 'Main'), false);
	assert.equal(worldReachable(status, 'Second'), true);
	assert.equal(worldReachable(status), true);
	assert.equal(worldReachable({ serverOnline: false }, 'Main'), false);
});

async function withPollingFixture(
	run: (fixture: {
		advance: (milliseconds: number) => Promise<void>;
		requests: {
			signal: AbortSignal;
			resolve: (response: Response) => void;
			reject: (error: Error) => void;
		}[];
		updates: OnlineStatus[];
		failures: () => number;
		stop: () => void;
	}) => Promise<void>,
) {
	const originalFetch = globalThis.fetch;
	const originalSetTimeout = globalThis.setTimeout;
	const originalClearTimeout = globalThis.clearTimeout;
	const timers = new Map<number, { at: number; callback: () => void }>();
	const requests: {
		signal: AbortSignal;
		resolve: (response: Response) => void;
		reject: (error: Error) => void;
	}[] = [];
	const updates: OnlineStatus[] = [];
	let failures = 0;
	let now = 0;
	let nextId = 0;
	globalThis.setTimeout = ((callback: () => void, delay: number) => {
		const id = ++nextId;
		timers.set(id, { at: now + delay, callback });
		return id;
	}) as unknown as typeof setTimeout;
	globalThis.clearTimeout = ((id: number) =>
		timers.delete(id)) as unknown as typeof clearTimeout;
	globalThis.fetch = ((_url: string, init: RequestInit) =>
		new Promise<Response>((resolve, reject) => {
			requests.push({ signal: init.signal as AbortSignal, resolve, reject });
		})) as typeof fetch;
	const advance = async (milliseconds: number) => {
		now += milliseconds;
		for (const [id, timer] of [...timers]) {
			if (timer.at > now) continue;
			timers.delete(id);
			timer.callback();
		}
		await new Promise<void>((resolve) => setImmediate(resolve));
	};
	const stop = pollOnlineStatus(
		(status) => updates.push(status),
		() => {
			failures++;
		},
	);
	try {
		await run({ advance, requests, updates, failures: () => failures, stop });
	} finally {
		stop();
		globalThis.fetch = originalFetch;
		globalThis.setTimeout = originalSetTimeout;
		globalThis.clearTimeout = originalClearTimeout;
	}
}

void test('status polling validates responses, preserves the last value on failures and recovers', async () => {
	await withPollingFixture(
		async ({ advance, requests, updates, failures: failureCount }) => {
			requests[0].resolve(
				Response.json({
					serverOnline: true,
					onlinePlayerCount: 12,
					topbarStats: {
						twitchChannels: 2.9,
						twitchViewers: -1,
						youtubeChannels: 'wrong',
					},
				}),
			);
			await advance(0);
			assert.deepEqual(updates, [
				{
					serverOnline: true,
					onlinePlayerCount: 12,
					topbarStats: {
						twitchChannels: null,
						twitchViewers: null,
						youtubeChannels: null,
						youtubeViewers: null,
					},
				},
			]);
			const failures = [
				new Response('unavailable', { status: 503 }),
				new Response('not json'),
				Response.json(null),
				Response.json({ serverOnline: 'true', onlinePlayerCount: 14 }),
				Response.json({ serverOnline: false, onlinePlayerCount: -1 }),
				Response.json({ serverOnline: true, onlinePlayerCount: 1.5 }),
				new Error('network disconnected'),
			];
			for (const failure of failures) {
				await advance(5000);
				const request = requests[requests.length - 1];
				if (failure instanceof Error) request.reject(failure);
				else request.resolve(failure);
				await advance(0);
				assert.equal(updates.length, 1);
			}
			assert.equal(failureCount(), failures.length);
			await advance(5000);
			requests[requests.length - 1].resolve(
				Response.json({ serverOnline: false, onlinePlayerCount: 0 }),
			);
			await advance(0);
			assert.equal(updates.length, 2);
			assert.equal(updates[1].serverOnline, false);
			assert.equal(updates[1].onlinePlayerCount, 0);
		},
	);
});

void test('a slow status request is aborted without overlapping or publishing its late response', async () => {
	await withPollingFixture(
		async ({ advance, requests, updates, failures, stop }) => {
			await advance(5000);
			assert.equal(requests[0].signal.aborted, true);
			assert.equal(requests.length, 1);
			requests[0].resolve(
				Response.json({ serverOnline: true, onlinePlayerCount: 99 }),
			);
			await advance(0);
			assert.equal(updates.length, 0);
			assert.equal(failures(), 1);
			await advance(5000);
			assert.equal(requests.length, 2);
			stop();
			assert.equal(requests[1].signal.aborted, true);
			requests[1].resolve(
				Response.json({ serverOnline: true, onlinePlayerCount: 1 }),
			);
			await advance(10000);
			assert.equal(updates.length, 0);
			assert.equal(requests.length, 2);
			assert.equal(failures(), 1, 'Unmounting must not publish a stale status');
		},
	);
});

void test('missing or invalid audience metrics remain unknown while measured zero is preserved', () => {
	for (const value of [
		undefined,
		null,
		'',
		'0',
		-1,
		1.5,
		NaN,
		Infinity,
		Number.MAX_SAFE_INTEGER + 1,
	])
		assert.equal(onlineCounter(value), null);
	for (const value of [0, 1, 5728]) assert.equal(onlineCounter(value), value);
});

void test('zero population remains distinct from server availability across status transitions', async () => {
	await withPollingFixture(async ({ advance, requests, updates }) => {
		for (const serverOnline of [true, false, true]) {
			requests[requests.length - 1].resolve(
				Response.json({ serverOnline, onlinePlayerCount: 0 }),
			);
			await advance(0);
			assert.equal(updates.at(-1)?.serverOnline, serverOnline);
			assert.equal(updates.at(-1)?.onlinePlayerCount, 0);
			await advance(5000);
		}
	});
});

void test('audience metrics can move from unknown to measured and back without inventing zero', async () => {
	await withPollingFixture(async ({ advance, requests, updates }) => {
		const stats = {
			twitchChannels: 0,
			twitchViewers: 12,
			youtubeChannels: 1,
			youtubeViewers: 42,
		};
		for (const topbarStats of [null, stats, null]) {
			requests[requests.length - 1].resolve(
				Response.json({
					serverOnline: true,
					onlinePlayerCount: 0,
					topbarStats,
				}),
			);
			await advance(0);
			assert.deepEqual(
				updates.at(-1)?.topbarStats,
				topbarStats ?? {
					twitchChannels: null,
					twitchViewers: null,
					youtubeChannels: null,
					youtubeViewers: null,
				},
			);
			await advance(5000);
		}
	});
});
