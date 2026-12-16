import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Prisma } from '@prisma/client';
import * as kit from '@sveltejs/kit';
import Stripe from 'stripe';

import { loadModuleForTest } from './load-module-for-test';
import * as prices from './shop-stripe-price';
import * as fulfillment from './stripe-coin-fulfillment';

type Route = typeof import('../../routes/(app)/shop/stripe-webhooks/+server');
type StripeModule = typeof import('./stripe');

const webhookSecret = 'whsec_test_fixture';

function webhookFixture(env: {
	SECRET_STRIPE_KEY: string;
	STRIPE_WEBHOOK_SECRET: string;
}) {
	const order = {
		id: 'order',
		account_id: 1,
		amount: 100,
		price: new Prisma.Decimal('10.50'),
		currency: 'usd',
		stripe_amount_minor: BigInt(1050),
		stripe_fulfillment_enabled: true,
		status: 'PENDING',
		payment_token: 'pi_order',
	};
	const account = { coins_transferable: 0 };
	const warnings: string[] = [];
	const prisma = {
		coinOrders: {
			findUnique: ({ where }: { where: { payment_token: string } }) =>
				Promise.resolve(
					where.payment_token === order.payment_token ? { ...order } : null,
				),
			updateMany: ({
				where,
				data,
			}: {
				where: {
					id?: string;
					payment_token?: string;
					status: { in: string[] };
				};
				data: { status: string };
			}) => {
				const matches =
					(where.id === order.id ||
						where.payment_token === order.payment_token) &&
					where.status.in.includes(order.status);
				if (matches) order.status = data.status;
				return Promise.resolve({ count: matches ? 1 : 0 });
			},
		},
		coinsTransactions: { create: () => Promise.resolve() },
		accounts: {
			update: ({
				data,
			}: {
				data: { coins_transferable: { increment: number } };
			}) => {
				account.coins_transferable += data.coins_transferable.increment;
				return Promise.resolve();
			},
		},
		$transaction: (work: (client: unknown) => unknown) => work(prisma),
	};
	const stripeModule = loadModuleForTest<StripeModule>('lib/server/stripe.ts', {
		'$env/static/private': env,
		'$lib/server/logging': {
			log: (_level: string, _scope: string, message: string) =>
				warnings.push(message),
		},
		stripe: Stripe,
	});
	const route = loadModuleForTest<Route>(
		'routes/(app)/shop/stripe-webhooks/+server.ts',
		{
			'$lib/server/prisma': { prisma },
			'$lib/server/shop-stripe-price': prices,
			'$lib/server/stripe': stripeModule,
			'$lib/server/stripe-coin-fulfillment': fulfillment,
			'@sveltejs/kit': kit,
		},
	);

	return {
		account,
		order,
		stripeEnabled: stripeModule.stripe !== null,
		warnings,
		// Returns the HTTP status that SvelteKit would send.
		async send(type: string, signingSecret: string) {
			const payload = JSON.stringify({
				id: 'evt_test',
				object: 'event',
				type,
				data: {
					object: {
						id: order.payment_token,
						object: 'payment_intent',
						status: 'succeeded',
						currency: 'usd',
						amount_received: 1050,
					},
				},
			});
			const signature = new Stripe('sk_test_signer', {
				apiVersion: '2023-10-16',
			}).webhooks.generateTestHeaderString({ payload, secret: signingSecret });
			const request = new Request('https://test.invalid/shop/stripe-webhooks', {
				method: 'POST',
				headers: { 'stripe-signature': signature },
				body: payload,
			});
			try {
				const event = { request } as Parameters<Route['POST']>[0];
				return (await route.POST(event)).status;
			} catch (thrown) {
				// SvelteKit turns exceptions without a status into a 500 response.
				return (thrown as { status?: number }).status ?? 500;
			}
		},
	};
}

void test('without a webhook secret, forged payments are refused and credit nothing', async () => {
	// A blank value or an example ending in "..." is as guessable as an empty one.
	for (const secret of ['', '   ', 'whsec_...']) {
		const shop = webhookFixture({
			SECRET_STRIPE_KEY: 'sk_test_fixture',
			STRIPE_WEBHOOK_SECRET: secret,
		});
		for (const type of [
			'payment_intent.succeeded',
			'payment_intent.canceled',
			'payment_intent.payment_failed',
			'customer.created',
		]) {
			assert.equal(await shop.send(type, secret), 503, `${type} "${secret}"`);
		}
		assert.equal(shop.order.status, 'PENDING');
		assert.equal(shop.account.coins_transferable, 0);
		assert.match(shop.warnings.join('\n'), /STRIPE_WEBHOOK_SECRET/);
	}
});

void test('the example secret key leaves Stripe disabled', async () => {
	for (const key of ['', 'sk_test_...', 'sk_live_...']) {
		const shop = webhookFixture({
			SECRET_STRIPE_KEY: key,
			STRIPE_WEBHOOK_SECRET: webhookSecret,
		});
		assert.equal(shop.stripeEnabled, false, key);
		assert.equal(
			await shop.send('payment_intent.succeeded', webhookSecret),
			503,
		);
		assert.equal(shop.account.coins_transferable, 0);
	}
});

void test('with a webhook secret, only correctly signed payments credit coins, once', async () => {
	const shop = webhookFixture({
		SECRET_STRIPE_KEY: 'sk_test_fixture',
		STRIPE_WEBHOOK_SECRET: webhookSecret,
	});
	assert.equal(shop.stripeEnabled, true);
	assert.deepEqual(shop.warnings, []);

	for (const wrongSecret of ['', 'whsec_other']) {
		assert.equal(await shop.send('payment_intent.succeeded', wrongSecret), 400);
	}
	assert.equal(shop.order.status, 'PENDING');
	assert.equal(shop.account.coins_transferable, 0);

	for (let delivery = 0; delivery < 2; delivery++) {
		assert.equal(
			await shop.send('payment_intent.succeeded', webhookSecret),
			200,
		);
	}
	assert.equal(shop.order.status, 'COMPLETED');
	assert.equal(shop.account.coins_transferable, 100);
});
