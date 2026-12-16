# Deploy SlenderAAC

This guide covers a Node.js service behind Nginx on a Linux server. For local
testing, use [Getting started](getting-started.md). `npm run dev` is intended for
development, not a public production service.

## Prepare the application

Install [Node.js LTS](https://nodejs.org/en/about/previous-releases),
[Bun](https://bun.sh/docs/installation) and [Nginx](https://nginx.org/en/).
Follow the [initial setup](getting-started.md#first-installation) for the checkout,
dependencies, configuration, database migrations and external assets. Use the
game database you intend to serve and back it up before migrations.

Run the commands below from the application root. Configure `.env` for the public
site before building, including `PUBLIC_BASE_URL`, public links, SMTP and any
enabled payment integration. Public/static environment values can be compiled
into the application, so changing them requires another build.
Keep private values outside version control.

To sell coins through Stripe, replace the example `SECRET_STRIPE_KEY` and
`PUBLIC_STRIPE_KEY`, create a webhook endpoint in Stripe for
`/shop/stripe-webhooks` and copy its signing secret to `STRIPE_WEBHOOK_SECRET`.
Payment methods stay disabled with the example secret key. Without the signing
secret the endpoint answers every event with HTTP 503, because it cannot tell a
Stripe event from a forged one, and paid orders are not credited.

Use the [separate database credential mode](database.md#separate-site-and-migration-credentials)
to give the running site its own limited MySQL account. Supply the migration
credential only during the migration step. In legacy mode, the runtime must
be able to read `SERVER_CONFIG_FILE` when configured. Give it read access to
the external asset directories and optional server catalog. A checkout's
`.env` does not override service-supplied variables.
See [database configuration](database.md) and [asset installation](classic-assets.md).

## Build and start

```sh
npm run generate
npm run build
```

This creates the Node application in `build`, including server code and browser
assets. External image packs remain outside the checkout. Build again after an
application update or a change to compiled configuration.

Start the generated application, replacing the example origin with your public URL:

```sh
NODE_ENV=production HOST=127.0.0.1 PORT=3000 ORIGIN=https://your-server.example node -r dotenv/config build
```

The `dotenv/config` preload loads `.env` for the Node process. The database resolver
also applies at runtime. `ORIGIN` must match the public origin used by browsers,
including HTTPS; `PUBLIC_BASE_URL` should point to the same site. See the
[SvelteKit Node adapter documentation](https://svelte.dev/docs/kit/adapter-node)
for runtime settings and proxy behavior.

Cookies, including the login session, are marked `Secure` when the request uses
HTTPS. Without `ORIGIN` the Node adapter assumes HTTPS, so to test a build over
plain HTTP on a local network set the exact address, for example
`ORIGIN=http://192.168.0.10:3000`. Plain HTTP sends the session cookie
unencrypted; use HTTPS for a public site.

Use a service manager for persistent operation, with the application folder as
its working directory and read access to the configured files. Run as a dedicated
service user. Capture stdout/stderr through that manager; the application does
not create log files automatically.

## Reverse proxy

Nginx forwards requests to the application on port 3000. A basic HTTP example is:

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name your-server.example;

    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy strict-origin-when-cross-origin always;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Add TLS using your hosting provider's HTTPS setup and keep the application's
origin consistent with that public URL. The example above alone does not configure
HTTPS. Keep the Node listener private behind the proxy. Another reverse proxy
can serve the same role.

## Browser security headers

The application supplies the Content Security Policy for rendered pages. The
example proxy supplies `X-Content-Type-Options` and `Referrer-Policy`. Check the
response from the outermost proxy for duplicate headers and verify that the
headers are still present on redirects, errors and static assets. Nginx
locations with their own `add_header` directives may need the headers repeated.

The application blocks plugins and limits the document base URL to its own
origin. To evaluate the stricter policy, route a same-origin POST path to your
CSP report collector and set `CSP_REPORT_URI=/csp-reports` in the build
environment before running `npm run build`. The built application sends the
candidate policy in `Content-Security-Policy-Report-Only`. Limit access to
reports and set retention at the collector because reports can include URLs.

Check navigation and enhanced forms in Classic and Legbone, Classic fonts and
trailers, configured image and audio origins, and Stripe test checkout,
including 3-D Secure where enabled. Resolve violations for required resources
before enforcing a stronger policy. Enable HSTS at the HTTPS proxy after
verifying HTTPS on the domain. Include subdomains only when they all support
HTTPS.

After deployment, check the public pages, login/forms and the
[asset URLs](classic-assets.md#store-and-animation-checks). Use
[diagnostics](diagnostics.md) if requests fail or live data is unavailable.

### Login rate limits

Web and game login share short-lived rate limits in the website database.
The defaults allow 120 login submissions per address over one minute,
20 password checks per account over two minutes, and eight second-factor
checks per account over three minutes. Opening the second-factor prompt
without a code uses no second-factor attempt. Game news, cache info, boosted
creatures and the event schedule retain their usual request handling.

For the single Nginx proxy shown above, set `ADDRESS_HEADER=x-forwarded-for`
and `XFF_DEPTH=1` in the Node service environment. Keep the Node listener
private and have the trusted proxy supply the client IP. For a proxy chain, set
the depth to match the trusted hops and verify the resolved address before
serving users. With a direct Node listener, leave `ADDRESS_HEADER` unset so
the adapter uses the peer address. When the configured header is unavailable,
login requests share a fallback address bucket. An incorrect proxy
configuration can make unrelated players share a limit.

## Update an existing service

Stop the service, back up its database and configuration, and follow the
[update sequence](getting-started.md#updating). Do not repeat the initial migration
baseline. Install any asset updates before building, rebuild the application,
then restart the managed Node service instead of running the development server.
