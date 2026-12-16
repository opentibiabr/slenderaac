import type { Cookies } from '@sveltejs/kit';

// SvelteKit marks cookies Secure by default everywhere except http://localhost,
// and browsers discard Secure cookies received over plain HTTP. Follow the
// protocol of the request instead, including for cookies set by libraries.
export function matchCookiesToProtocol(cookies: Cookies, url: URL) {
	const secure = url.protocol === 'https:';
	const set = cookies.set.bind(cookies);
	const remove = cookies.delete.bind(cookies);
	const serialize = cookies.serialize.bind(cookies);

	cookies.set = (name, value, options) =>
		set(name, value, { secure, ...options });
	cookies.delete = (name, options) => remove(name, { secure, ...options });
	cookies.serialize = (name, value, options) =>
		serialize(name, value, { secure, ...options });
}
