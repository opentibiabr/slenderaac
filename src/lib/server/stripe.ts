import Stripe from 'stripe';

import { log } from '$lib/server/logging';

import { SECRET_STRIPE_KEY, STRIPE_WEBHOOK_SECRET } from '$env/static/private';

// An empty value or an example ending in "..." from .env.dist is public, so it
// can neither call Stripe nor prove that an event came from Stripe.
function configuredSecret(value: string) {
	const secret = value.trim();
	return secret && !secret.endsWith('...') ? secret : null;
}

const secretKey = configuredSecret(SECRET_STRIPE_KEY);

export const stripe = secretKey
	? new Stripe(secretKey, { apiVersion: '2023-10-16' })
	: null;

export const stripeWebhookSecret = configuredSecret(STRIPE_WEBHOOK_SECRET);

if (stripe && !stripeWebhookSecret) {
	log(
		'warn',
		'stripe',
		'STRIPE_WEBHOOK_SECRET is not set: payment events are refused and paid orders are not credited',
	);
}
