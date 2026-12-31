import { json } from '@sveltejs/kit';
import { createHash } from 'crypto';
import parseDuration from 'parse-duration';

import { PlayerGroup, PlayerSex, vocationString } from '$lib/players';
import {
	checkAuthenticatorToken,
	withLockedAccount,
} from '$lib/server/account-2fa';
import {
	boostedClientResponse,
	loadBoostedSelections,
} from '$lib/server/boosted';
import { requireEmailVerification } from '$lib/server/config';
import { allowLoginAttempt } from '$lib/server/login-attempts';
import { prisma } from '$lib/server/prisma';
import {
	comparePassword,
	migrateAuthenticatedPassword,
} from '$lib/server/utils';
import {
	hasSeveralWorlds,
	publicWorld,
	readEveryWorld,
} from '$lib/server/worlds';
import { pvpTypeCode } from '$lib/worlds';

import {
	DEPRECATED_USE_SHA1_PASSWORDS,
	FREE_PREMIUM,
	GAME_SESSION_EXPIRATION_TIME,
	PVP_TYPE,
} from '$env/static/private';

import type { RequestHandler } from './$types';

const SESSION_DURATION =
	parseDuration(GAME_SESSION_EXPIRATION_TIME ?? '1d') ?? 3600 * 24;

type Params =
	| {
			type: 'cacheinfo' | 'boostedcreature' | 'eventschedule' | 'news';
	  }
	| LoginParams;

interface LoginParams {
	type: 'login';
	email: string;
	password: string;
	token?: string;
}

interface LoginSession {
	sessionkey: string;
	lastlogintime: string;
	ispremium: boolean;
	premiumuntil: number;
	status: string;
	returnernotification: boolean;
	showrewardnews: boolean;
	isreturner: boolean;
	fpstracking: boolean;
	optiontracking: boolean;
	emailcoderequest: boolean;
}

interface LoginWorld {
	id: number;
	name: string;
	externaladdress: string;
	externalport: number;
	externaladdressprotected: string;
	externalportprotected: number;
	externaladdressunprotected: string;
	externalportunprotected: number;
	previewstate: number;
	location: string;
	anticheatprotection: boolean;
	pvptype: number;
	restrictedstore: boolean;
}

interface LoginCharacter {
	worldid: number;
	name: string;
	ismale: boolean;
	tutorial: boolean;
	level: number;
	vocation: string;
	outfitid: number;
	headcolor: number;
	torsocolor: number;
	legscolor: number;
	detailcolor: number;
	addonsflags: number;
	ishidden: number;
	ismaincharacter: boolean;
	dailyrewardstate: number;
}

interface LoginResponse {
	session: LoginSession;
	playdata: {
		worlds: LoginWorld[];
		characters: LoginCharacter[];
	};
}

interface ErrorResponse {
	errorCode: number;
	errorMessage: string;
}

const invalidCredentials = {
	errorCode: 3,
	errorMessage: 'Email or password is not correct.',
};

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	const params = (await request.json()) as Params;
	switch (params.type) {
		case 'news':
			return json({});
		case 'cacheinfo':
			return json(await handleCacheInfo());
		case 'boostedcreature':
			return json(await handleBoostedCreature());
		case 'eventschedule':
			return json({});
		case 'login':
			if (!(await allowLoginAttempt('source', getClientAddress))) {
				return json(invalidCredentials);
			}
			return json(await handleLogin(params));
		default:
			// eslint-disable-next-line no-case-declarations
			const unknownParams: { type: string } = params;
			// eslint-disable-next-line @typescript-eslint/restrict-template-expressions
			throw new Error(`Unknown login type: ${unknownParams.type}`);
	}
};

async function handleCacheInfo() {
	const counts = await readEveryWorld((database) =>
		database.playerOnline.count({
			where: { player: { group_id: { lt: PlayerGroup.Gamemaster } } },
		}),
	);
	const playersonline = counts.reduce((sum, { value }) => sum + value, 0);
	return {
		playersonline,
		twitchstreams: 0,
		twitchviewer: 0,
		gamingyoutubestreams: 0,
		gamingyoutubeviewer: 0,
	};
}

async function handleBoostedCreature() {
	return boostedClientResponse(await loadBoostedSelections());
}

async function handleLogin(
	params: LoginParams,
): Promise<LoginResponse | ErrorResponse> {
	if (typeof params.email !== 'string' || typeof params.password !== 'string') {
		return invalidCredentials;
	}
	const account = await prisma.accounts.findUnique({
		where: { email: params.email },
	});
	if (
		!account ||
		!(await allowLoginAttempt('password', account.id)) ||
		!comparePassword(params.password, account.password)
	) {
		return invalidCredentials;
	}

	const authentication = await withLockedAccount<
		| ErrorResponse
		| {
				sessionKey: string;
				account: { id: number; password: string; is_verified: boolean };
		  }
	>(prisma, account.id, async (tx, current) => {
		if (
			!current ||
			(current.password !== account.password &&
				!comparePassword(params.password, current.password)) ||
			current.email !== account.email
		) {
			return invalidCredentials;
		}
		if (requireEmailVerification && !current.is_verified) {
			return {
				errorCode: 5,
				errorMessage:
					'Your account has not been verified. Please check your email to verify your account.',
			};
		}
		if (current.token_secret) {
			if (!params.token) {
				return {
					errorCode: 6,
					errorMessage: 'Two-factor token required for authentication',
				};
			}
			if (!(await allowLoginAttempt('factor', current.id, tx))) {
				return {
					errorCode: 6,
					errorMessage: 'Too many authentication attempts. Try again later.',
				};
			}
			if (!checkAuthenticatorToken(params.token, current.token_secret)) {
				return {
					errorCode: 6,
					errorMessage: 'Two-factor token is not correct.',
				};
			}
		}

		if (DEPRECATED_USE_SHA1_PASSWORDS === 'true') {
			return {
				sessionKey: `${params.email}\n${params.password}`,
				account: current,
			};
		}
		const sessionKey = crypto.randomUUID();
		await tx.gameAccountSessions.create({
			data: {
				id: createHash('sha1').update(sessionKey).digest('hex'),
				account_id: account.id,
				expires: Math.trunc((Date.now() + SESSION_DURATION) / 1000),
			},
		});
		return { sessionKey, account: current };
	});
	if ('errorCode' in authentication) {
		return authentication;
	}
	const { sessionKey } = authentication;
	if (DEPRECATED_USE_SHA1_PASSWORDS !== 'true') {
		await migrateAuthenticatedPassword(authentication.account, params.password);
	}

	const worlds = await readEveryWorld((database) =>
		database.players.findMany({
			where: { account_id: account.id, deletion: 0 },
			select: {
				name: true,
				sex: true,
				istutorial: true,
				level: true,
				looktype: true,
				vocation: true,
				lookhead: true,
				lookbody: true,
				looklegs: true,
				lookfeet: true,
				lookaddons: true,
				is_main: true,
				isreward: true,
				settings: true,
			},
		}),
	);
	// With several worlds, the codes are the ones that the login server sends.
	const pvpTypes = hasSeveralWorlds
		? await Promise.all(
				worlds.map(async ({ world }) =>
					pvpTypeCode((await publicWorld(world)).pvpType ?? 'no-pvp'),
				),
			)
		: [['pvp', 'no-pvp', 'pvp-enforced'].indexOf(PVP_TYPE)];
	const now = Math.trunc(Date.now() / 1000);

	return {
		session: {
			sessionkey: sessionKey,
			lastlogintime: '0', // TODO: implement last login
			ispremium: FREE_PREMIUM === 'true' ? true : account.lastday > now,
			premiumuntil: account.lastday,
			status: 'active',
			returnernotification: false,
			showrewardnews: true,
			isreturner: true,
			fpstracking: false,
			optiontracking: false,
			emailcoderequest: false,
		},
		playdata: {
			worlds: worlds.map(
				({ world }, index): LoginWorld => ({
					id: world.id,
					name: world.name,
					externaladdress: world.address,
					externalport: Number(world.port),
					externaladdressprotected: world.address,
					externalportprotected: Number(world.port),
					externaladdressunprotected: world.address,
					externalportunprotected: Number(world.port),
					previewstate: 0,
					location: world.id === 0 ? 'USA' : (world.location ?? ''),
					anticheatprotection: false,
					pvptype: pvpTypes[index],
					restrictedstore: false,
				}),
			),
			characters: worlds.flatMap(({ world, value }) =>
				value.map(
					(player): LoginCharacter => ({
						worldid: world.id,
						name: player.name,
						ismale: player.sex === Number(PlayerSex.Male),
						tutorial: player.istutorial,
						level: player.level,
						vocation: vocationString(player.vocation),
						outfitid: player.looktype,
						headcolor: player.lookhead,
						torsocolor: player.lookbody,
						legscolor: player.looklegs,
						detailcolor: player.lookfeet,
						addonsflags: player.lookaddons,
						ishidden: player.settings?.hidden ? 1 : 0,
						ismaincharacter: player.is_main,
						dailyrewardstate: player.isreward ? 1 : 0,
					}),
				),
			),
		},
	};
}
