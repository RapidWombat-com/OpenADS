# Getting started with OpenADS

## Run the application locally

Use Node 26.13 or a newer Node 26 release. Install the locked dependencies, then run the fixture preview to try the dashboard without connecting an ad account:

```sh
npm ci --ignore-scripts
npm run preview:local -- --fixtures
```

The fixture preview uses a local database and simulated Google Ads and Meta Ads responses. It is not a live-provider verification environment.

## Run the checks

```sh
npm test
npm run build
npm run test:integration
```

The first command runs TypeScript checks and unit tests. The integration suite invokes the built Worker with a local test database and fixture providers, including X Ads. See the [development guide](dev.md) for the architecture and API contracts.

## Deploy and connect a source

1. Follow the [Cloudflare deployment guide](SELF_HOSTING_CLOUDFLARE.md). If you are updating an instance, review its [upgrade instructions](SELF_HOSTING_CLOUDFLARE.md#upgrade-from-v001) before deploying.
2. In **Sources**, follow the guide for [Google Ads](SELF_HOSTING_GOOGLE_ADS.md), [Meta Ads](SELF_HOSTING_META_ADS.md), [X Ads](SELF_HOSTING_X_ADS.md), or [OpenAI Ads](SELF_HOSTING_OPENAI_ADS.md).
3. Choose the accounts you want to report on. Use **Projects** to group accounts by brand or client, then choose a project and platform in **Overview**.

## Release candidate

[Project reporting API design](reporting-api-proposal.md) · [Connect a client](reporting-api-setup.md) for v0.2.0 and later.

[OpenAI Ads setup](SELF_HOSTING_OPENAI_ADS.md) is available from v0.2.0 onward.

[Version 0.3.0 release notes and upgrade steps](releases/v0.3.0.md)
