import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';

import type { Cookies, Handle } from '@sveltejs/kit';
import * as kit from '@sveltejs/kit';
import { setFlash } from 'sveltekit-flash-message/server';
import invariant from 'tiny-invariant';

import * as accounts from '$lib/accounts';

import * as requestCookies from './cookies';
import { loadModuleForTest } from './load-module-for-test';

type SessionModule = typeof import('./session');
type CookieJar = {
	cookies: Cookies;
	new_cookies: Record<string, unknown>;
};
type KitCookies = {
	get_cookies: (request: Request, url: URL, trailingSlash: string) => CookieJar;
	add_cookies_to_headers: (headers: Headers, cookies: unknown[]) => void;
};

// Use SvelteKit's own cookie jar, so the test covers its real defaults.
Object.assign(globalThis, { __SVELTEKIT_DEV__: false });
const kitCookies = (await import(
	new URL(
		'../../../node_modules/@sveltejs/kit/src/runtime/server/cookie.js',
		import.meta.url,
	).href
)) as KitCookies;

function loadHooks() {
	const imports = {
		'$lib/accounts': accounts,
		'$lib/server/config': { themeSwitcherEnabled: false },
		'$lib/server/cookies': requestCookies,
		'$lib/server/database-config': { checkDatabaseConfiguration: () => {} },
		'$lib/server/diagnostics': {
			diagnosticsEnabled: false,
			diagnosticStep: (_name: string, work: () => unknown) => work(),
		},
		'$lib/server/logging': {
			errorCode: () => 'Error',
			log: () => {},
			startLogOperation: () => () => {},
		},
		'$lib/server/prisma': {
			prisma: {
				accountSessions: { deleteMany: () => ({ count: 0 }) },
				coinOffers: { findMany: () => [] },
				currencyExchangeRates: { findMany: () => [] },
			},
		},
		'$lib/server/theme-assets/selection-redirect': {},
		'@sveltejs/kit': kit,
		crypto,
		'node:crypto': crypto,
		'svelte-i18n': { locale: { set: () => {} } },
		'tiny-invariant': invariant,
	};
	// Both modules start maintenance timers that this test does not need.
	const originalInterval = globalThis.setInterval;
	globalThis.setInterval = (() => 0) as unknown as typeof setInterval;
	try {
		const session = loadModuleForTest<SessionModule>(
			'lib/server/session.ts',
			imports,
		);
		const { handle } = loadModuleForTest<{ handle: Handle }>(
			'hooks.server.ts',
			{ ...imports, '$lib/server/session': session },
		);
		return { handle, session };
	} finally {
		globalThis.setInterval = originalInterval;
	}
}

const { handle, session } = loadHooks();

// Returns the Set-Cookie headers produced while one request is handled.
async function setCookieHeaders(
	origin: string,
	respond: (cookies: Cookies) => void = () => {},
) {
	const url = new URL('/support/get-help', origin);
	const request = new Request(url, { headers: { cookie: 'sid=expired' } });
	const jar = kitCookies.get_cookies(request, url, 'never');
	const event = {
		cookies: jar.cookies,
		locals: {},
		request,
		route: { id: '/(app)/support/get-help' },
		url,
	} as unknown as Parameters<Handle>[0]['event'];
	await handle({
		event,
		resolve: ({ cookies }) => {
			respond(cookies);
			return new Response();
		},
	});
	const headers = new Headers();
	kitCookies.add_cookies_to_headers(headers, Object.values(jar.new_cookies));
	return headers.getSetCookie();
}

const cookieWriters: Record<string, (cookies: Cookies) => void> = {
	'login session': (cookies) =>
		session.setWebSessionCookie(cookies, 'v2.session'),
	logout: (cookies) => session.clearWebSessionCookie(cookies),
	'cleared layout preference': (cookies) =>
		cookies.delete('slender-theme', { path: '/' }),
	'recent help articles': (cookies) =>
		cookies.set('help_views', 'article', { path: '/support/get-help' }),
	'flash message library': (cookies) =>
		setFlash({ type: 'success', message: 'Saved' }, cookies),
};

void test('cookies are Secure over HTTPS and usable over plain HTTP on any host', async () => {
	for (const [origin, secure] of [
		['http://192.168.0.10:3000', false],
		['http://game.example', false],
		['http://localhost:5173', false],
		['https://game.example', true],
		['https://localhost:5173', true],
	] as const) {
		const [expired] = await setCookieHeaders(origin);
		assert.match(expired, /^sid=;/);
		assert.equal(/; Secure/.test(expired), secure, `expired: ${origin}`);

		for (const [name, write] of Object.entries(cookieWriters)) {
			const header = (await setCookieHeaders(origin, write)).at(-1) ?? '';
			assert.equal(/; Secure/.test(header), secure, `${name}: ${origin}`);
		}
	}
});

void test('the session cookie keeps its other protections over plain HTTP', async () => {
	const [header] = await setCookieHeaders('http://192.168.0.10:3000', (jar) =>
		session.setWebSessionCookie(jar, 'v2.session'),
	);
	assert.match(header, /^sid=v2\.session;/);
	assert.match(header, /; HttpOnly/);
	assert.match(header, /; SameSite=Lax/);
	assert.match(header, /; Path=\//);
});

void test('a cookie that sets Secure itself keeps its own value', async () => {
	for (const secure of [true, false]) {
		const headers = await setCookieHeaders('http://192.168.0.10', (cookies) =>
			cookies.set('example', '1', { path: '/', secure }),
		);
		assert.equal(/; Secure/.test(headers.at(-1) ?? ''), secure);
	}
});
