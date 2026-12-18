# x402-bookable

x402-bookable is a self-hosted appointment booking server (TypeScript, Express) that sells open calendar slots to AI agents and humans over x402, paid in USDC on Base or Solana. Reading the open grid costs $0.001, booking costs a $0.01 hold, and each paid response carries its artifact: the appointment, meeting link, cancel token, cancellation policy and an `.ics` calendar invite. Services, opening hours and the cancellation policy come from `config/services.json`; the shipped file is a demo provider ("Dr. Ada's Practice").

Docs site: **https://nirholas.github.io/x402-bookable/**

## Why x402 for this

A scheduling platform wants an account, a signup funnel and a cut. With x402 the payment is the authentication: any wallet, human or agent, pays to read your real availability and pays a small hold to claim a slot. There is no account, subscription or integration contract, and the booking loop is a paid `GET /slots` followed by a paid `POST /appointments`.

## Quickstart

Needs Node `^22.20.0 || >=24.5.0` (see `engines` in `package.json`).

```bash
git clone https://github.com/nirholas/x402-bookable
cd x402-bookable
npm install
npm run dev            # http://localhost:4022
```

The server runs with no `.env`, using the x402 Suite's public receive addresses. Set `PAY_TO_ADDRESS` (Base) and `SOLANA_PAY_TO_ADDRESS` (Solana) to be paid yourself, and edit `config/services.json` for your own services.

See the paywall with no wallet:

```bash
curl -s "http://localhost:4022/slots" | jq '.accepts[] | {network, payTo, asset, amount}'
# HTTP 402, one entry per rail
```

Run the full agent flow (slots, book, cancel) with a Base Sepolia key funded from https://faucet.circle.com:

```bash
PRIVATE_KEY=0xFundedBaseSepoliaKey npm run client
```

Open http://localhost:4022 for the human checkout page.

## API

| Route | Price | What you get back |
|---|---|---|
| `GET /slots` | $0.001 | Open start times per service (`date`, `time`, `endsAt`), duration, mode and the cancellation policy. Query: `service`, `date` (YYYY-MM-DD), `days`. |
| `POST /appointments` | $0.01 hold | `{appointmentId, time, endsAt, service, meetingLink?, location, cancelPolicy, cancelToken, ledgerEntry, ics (base64), signature}`. Body: `service`, `date`, `time`, `name` required; `email`, `notes` optional. |
| `POST /cancel/:id` | free (`cancelToken`) | Cancellation record and a refund or forfeit ledger entry, signed |
| `GET /appointments/:id` | free (`cancelToken`) | The appointment and its ledger |
| `GET /services`, `GET /health`, `GET /.well-known/x402` | free | Catalogue, liveness, discovery manifest |

Full reference: [docs/api.md](docs/api.md), [openapi.json](openapi.json).

## What the 402 asks for

The paid routes answer HTTP 402 with the x402 v2 `PaymentRequired` object in the base64 `PAYMENT-REQUIRED` header and as the JSON body: `x402Version: 2`, a `resource` object, and an `accepts` array holding both rails. Scheme is `exact`, networks are CAIP-2 ids, `maxTimeoutSeconds` is 300, and `amount` is the price in USDC atomic units (6 decimals): `1000` for slots, `10000` for a booking. Pay by retrying with `PAYMENT-SIGNATURE`; the receipt comes back in `PAYMENT-RESPONSE`. A v1 `X-PAYMENT` payload gets a 402 asking for `PAYMENT-SIGNATURE`.

| Rail | Network (default) | Override |
|------|-------------------|----------|
| EVM | `eip155:84532` Base Sepolia | `NETWORK=base` for `eip155:8453` (Base) |
| Solana | `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` Solana Devnet (follows `NETWORK`) | `SOLANA_NETWORK` (`devnet`, `mainnet-beta` or a CAIP-2 id) |

Both rails default to testnets: Solana follows the Base side unless `SOLANA_NETWORK` is set (Devnet next to Base Sepolia, mainnet next to Base). One facilitator verifies and settles both rails: `https://x402.org/facilitator` on testnets (it lists only test networks) and `https://facilitator.payai.network` on mainnet, unless `FACILITATOR_URL` is set. At startup the server reads the facilitator's `/supported` list and leaves out any rail it cannot settle; the Solana entry carries the facilitator's `extra.feePayer`, so buyers need USDC but no SOL.

The paywall verifies the payment first and settles only after the handler returns a 2xx. A booking that fails (`SLOT_TAKEN`, `OUTSIDE_HOURS`, missing `name`) therefore never charges the payer, and if settlement fails after a booking was committed the booking and its hold entry are removed, so the slot is free again and the ledger shows no hold, refund or forfeit for money that never moved.

## Configuration

Full list: [.env.example](.env.example).

| Env | Default | Effect |
|-----|---------|--------|
| `PORT` | `4022` | Listen port |
| `PAY_TO_ADDRESS`, `SOLANA_PAY_TO_ADDRESS` | suite addresses | Where USDC is paid. The server prints a note while the defaults are active. |
| `NETWORK`, `SOLANA_NETWORK` | `base-sepolia`; Solana follows (`devnet` with Base Sepolia, mainnet with Base) | Chains for each rail (v1 names or CAIP-2 ids; sent to buyers as CAIP-2) |
| `FACILITATOR_URL` | x402.org on testnets, PayAI on mainnet | One facilitator verifies and settles both rails |
| `SOLANA_RPC_URL`, `SOLANA_DEVNET_RPC_URL` | public Solana mainnet / Devnet RPC | RPCs the browser checkout uses to build the Solana transfer |
| `SIGNING_SECRET` | a public development string | HMAC key for confirmations, cancellations and cancel tokens. **Set it in production.** |
| `SERVICES_CONFIG` | `config/services.json` | Provider profile, hours, services, booking window, cancellation policy |
| `DATA_DIR` | `data` | Where `appointments.json` and `ledger.json` are written |
| `PUBLIC_BASE_URL` | request host | Absolute base for the `resource` field of the 402 |

State is two JSON files, so run one instance per data directory. Opening hours are read in the server's local timezone: run it in the provider's timezone.

## Known limitations

- **The "refundable hold" is bookkeeping, not an escrow.** The $0.01 settles to your `payTo` address when the booking succeeds. A refund is a signed ledger entry that the customer can present; sending USDC back is the operator's action. Cancelling at least `freeCancellationHours` ahead records a `refund`, later a `forfeit`.
- **`SIGNING_SECRET` falls back to a public default with no warning** (`src/sign.ts` line 9, `??` so an empty string is also accepted). Cancel tokens are the first 32 hex characters of an HMAC over the appointment id (`src/service.ts`), so with the default secret anyone who learns an appointment id can compute its cancel token. Set a long random secret before exposing the server. Do not copy the placeholder from `.env.example`.
- **Video meeting links are not real.** For `video` services the link is `meetingLinkBase/<appointmentId>`, and `meetingLinkBase` defaults to `https://meet.example.com` (`src/service.ts` line 196). Set `meetingLinkBase` in `config/services.json` to a URL scheme your video tool honors; the server does not create meetings.
- `GET /slots` with a non-numeric `days` (for example `days=abc`) returns an empty 200 and settles the $0.001.
- The shipped `config/services.json` is a demo provider and the default `payTo` addresses are the suite's, not yours.

## Human checkout

`public/index.html` is a checkout page: pick a service, pay for the grid, pick a time, pay the hold, download the `.ics` and cancel. It loads [`@three-ws/x402-payment-modal`](https://www.npmjs.com/package/@three-ws/x402-payment-modal) from a CDN to pay with Phantom, Solflare or Backpack on Solana, or MetaMask on Base. The Solana browser path needs one server route that builds the SPL transfer: `src/checkout.ts` mounts it at `/api/x402-checkout`, and if the optional peer dependencies are missing that path is disabled and the Base path keeps working.

## For AI agents

- [skill.md](skill.md) is the agent-facing description: endpoints, prices, schemas, both rails.
- [/.well-known/x402](public/.well-known/x402) is the discovery manifest served by the app, indexable by [x402scan.com](https://x402scan.com), the x402 Bazaar and [agentic.market](https://agentic.market).
- [examples/mcp-tool.md](examples/mcp-tool.md) wraps the endpoints as Claude tools. [examples/agent-client.ts](examples/agent-client.ts) is the pay, slots, book, cancel loop using `@x402/fetch`.
- `plugins/x402-bookable` packages it as a Claude Code plugin. More: [docs/agents.md](docs/agents.md), [docs/tutorial.md](docs/tutorial.md), [examples/curl.md](examples/curl.md).

## FAQ

### What is x402-bookable?

A small Express server that publishes a provider's open appointment slots behind an x402 paywall. `GET /slots` costs $0.001, `POST /appointments` costs a $0.01 hold, and the booking confirmation comes back in the same response.

### Which networks, asset and facilitator does it use?

USDC on Base (Base Sepolia, `eip155:84532`, by default) and USDC on Solana (Devnet by default, because Solana follows `NETWORK`; mainnet with `NETWORK=base`). One facilitator settles both: `https://x402.org/facilitator` on testnets, `https://facilitator.payai.network` on mainnet, or `FACILITATOR_URL`.

### Is the booking charged if the slot is already taken?

No. The paywall settles only when the handler answers 2xx, and a taken slot answers `409 SLOT_TAKEN`. Other 4xx answers (missing `name`, bad date or time, unknown service, outside opening hours, a slot in the past) are also never settled.

### Is the hold really refunded?

The server records a `refund` ledger entry when you cancel at least `freeCancellationHours` (12 in the demo config) before the appointment, and a `forfeit` entry later. It does not send USDC back: that is an action for the operator.

### How do I cancel or look up an appointment?

`POST /cancel/:id` and `GET /appointments/:id` are free and need the `cancelToken` returned at booking time, as `cancelToken` in the request body (`POST`) or query string (`GET`), or in an `x-cancel-token` header.

### How do I set my own services and hours?

Edit `config/services.json` (or point `SERVICES_CONFIG` elsewhere): provider profile, weekly hours, services with duration, mode (`video` or `in-person`) and optional buffer, booking window in days, and the cancellation policy.

### Does it need a database or API keys?

No. Appointments and the ledger are written to `data/appointments.json` and `data/ledger.json`. The only secret is `SIGNING_SECRET`, which you should set.

### Can a human use it without an agent?

Yes. `http://localhost:4022/` serves a checkout page that pays with a browser wallet.

## License

Apache-2.0 (see [LICENSE](LICENSE)). Part of the [x402 Suite](https://github.com/nirholas/x402-suite).

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=nirholas/x402-bookable&type=Date)](https://www.star-history.com/#nirholas/x402-bookable&Date)

<!-- three.ws:growth -->
## Support the project

If x402-bookable saves you time, **[star it on GitHub](https://github.com/nirholas/x402-bookable)**. Stars are how other developers and AI agents find the repositories worth trusting, and they cost you one click.

Know someone who would use it? [Post on X](https://twitter.com/intent/tweet?text=x402-bookable%3A%20Self-hosted%20Calendly%20with%20x402%3A%20salons%2C%20doctors%2C%20consultants%20sell%20appointment%20slots%20directly%20to&url=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-bookable) · [Share on Bluesky](https://bsky.app/intent/compose?text=x402-bookable%3A%20Self-hosted%20Calendly%20with%20x402%3A%20salons%2C%20doctors%2C%20consultants%20sell%20appointment%20slots%20directly%20to%20https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-bookable) · [Share on LinkedIn](https://www.linkedin.com/sharing/share-offsite/?url=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-bookable) · [Submit to Hacker News](https://news.ycombinator.com/submitlink?u=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-bookable&t=x402-bookable%3A%20Self-hosted%20Calendly%20with%20x402%3A%20salons%2C%20doctors%2C%20consultants%20sell%20appointment%20slots%20directly%20to) · [Share on Reddit](https://www.reddit.com/submit?url=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-bookable&title=x402-bookable%3A%20Self-hosted%20Calendly%20with%20x402%3A%20salons%2C%20doctors%2C%20consultants%20sell%20appointment%20slots%20directly%20to)

## Built for AI agents too

Coding agents and LLM tooling can read this repo directly: [AGENTS.md](./AGENTS.md), [llms.txt](./llms.txt), [llms-full.txt](./llms-full.txt). Point an agent at `https://github.com/nirholas/x402-bookable` and it has the context it needs.

## More from the same author

- [All repositories by nirholas](https://github.com/nirholas/nirholas#readme): the full catalog, grouped by topic
- [three.ws](https://three.ws): the platform for 3D AI agents with Solana wallets, a skill marketplace and x402 payments
- Questions or ideas: [open an issue](https://github.com/nirholas/x402-bookable/issues) or [start a discussion](https://github.com/nirholas/x402-bookable/discussions)

## Contributors

[![Contributors](https://contrib.rocks/image?repo=nirholas/x402-bookable)](https://github.com/nirholas/x402-bookable/graphs/contributors)

<!-- /three.ws:growth -->

<!-- nirholas:watermark -->

---

<p align="center">
  Built by <a href="https://github.com/nirholas"><b>nirholas</b></a> · <a href="https://x.com/nichxbt">@nichxbt</a> · <a href="https://github.com/nirholas">github.com/nirholas</a>
</p>

<!-- /nirholas:watermark -->
