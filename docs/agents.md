# For AI agents

x402-bookable is built agent-first: no signup, no API key, no OAuth dance. If
your agent controls a wallet holding USDC — **on Base or on Solana** — it can
book an appointment.

## Discovery

Two machine-readable entry points, both free:

1. **`GET /.well-known/x402`** — the x402 manifest: every resource, price,
   network, asset, output schema, and both `accepts` rails. This is the format
   indexed by [x402scan.com](https://x402scan.com), the x402 Bazaar, and
   [agentic.market](https://agentic.market).
2. **[`skill.md`](https://github.com/nirholas/x402-bookable/blob/main/skill.md)**
   (repo root) — a prose+schema skill file (the agentres.dev pattern) an LLM can
   read directly to learn endpoints, prices, request shapes, and error codes.

`GET /services` (also free) is the catalogue: service ids, durations, modes,
opening hours, and the cancellation policy. Read it before paying for anything —
it tells you which `service` values are valid.

Recommended agent bootstrap: fetch `/.well-known/x402`, feed `skill.md` into
context, read `/services`, then call the paid endpoints with an x402-capable HTTP
client.

## Protocol version

This service speaks **x402 v2**. An unpaid request returns 402 with the
`PaymentRequired` object `{ x402Version: 2, error, resource, accepts: [...], extensions }`
in the base64 `PAYMENT-REQUIRED` header and as the JSON body. Networks are
CAIP-2 ids (`eip155:84532`, `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`), and
`extensions.bazaar` says how to call the route (`info.input`) and what comes
back (`info.output`), generated from `openapi.json` so the two can never drift.

v1 clients (`x402-fetch`, `x402-axios` 1.x) send an `X-PAYMENT` header with a
v1 payload; this server answers that with a 402 asking for `PAYMENT-SIGNATURE`.
Use a v2 client such as `@x402/fetch`.

## Two payment rails

Every paid route answers an unpaid request with a `402` whose `accepts` array
holds **both** rails. Your agent picks whichever it can settle:

| Rail | `network` | Asset | payTo | How the client signs |
|---|---|---|---|---|
| EVM | `eip155:84532` Base Sepolia (default) / `eip155:8453` Base | USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e` (Base Sepolia) | `0x40252CFDF8B20Ed757D61ff157719F33Ec332402` | EIP-3009 `transferWithAuthorization` — pure client-side signature |
| Solana | `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` Devnet (default) / `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` mainnet | USDC `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` (Devnet) | `WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW` | SPL `transferChecked`, signed as a serialized transaction; `extra.feePayer` pays the SOL fee |

Solana follows the EVM side: Devnet next to Base Sepolia, mainnet next to Base
(`NETWORK=base`). One facilitator verifies and settles both rails:
`https://x402.org/facilitator` on testnets and `https://facilitator.payai.network`
on mainnet unless `FACILITATOR_URL` is set; a rail the facilitator cannot settle
is left out of `accepts`. The `PAYMENT-RESPONSE` receipt names the network the
payment actually settled on. Ignore the entry you can't pay; the server
does not care which one you choose.

Settlement is deferred until the handler returns `2xx`, so a booking that fails
(`409 SLOT_TAKEN`) costs your agent nothing.

## Paying

Any x402 v2 client works. With `@x402/fetch` (EVM rail):

```ts
import { decodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";

const client = new x402Client().register("eip155:*", new ExactEvmScheme(privateKeyToAccount(KEY)));
const payFetch = wrapFetchWithPayment(fetch, client);
const res = await payFetch(`${BASE}/appointments`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body,
});
const artifact = await res.json();                       // the appointment
const receipt = decodePaymentResponseHeader(res.headers.get("PAYMENT-RESPONSE")!); // on-chain receipt
```

The client handles the 402 → sign → retry loop automatically. Cap spend with
`client.onBeforePaymentCreation`, which sees `selectedRequirements.amount` before
anything is signed (see [`examples/mcp-tool.md`](https://github.com/nirholas/x402-bookable/blob/main/examples/mcp-tool.md)).

On the **Solana rail**, register `ExactSvmScheme` from `@x402/svm/exact/client`
for `"solana:*"` on the same `x402Client`. By hand: pick the `accepts[]` entry
whose `network` starts with `solana:`, build an SPL `transferChecked` to its
`payTo` for `amount` atomic units of the `asset` mint (USDC, 6 decimals) with
`extra.feePayer` as fee payer, sign it, and send the base64 x402 v2
`PaymentPayload` in `PAYMENT-SIGNATURE`. Browser agents can reuse the checkout helper this
server already mounts at `POST /api/x402-checkout?action=prepare` (build) and
`?action=encode` (wrap) — see
[`examples/agent-client.ts`](https://github.com/nirholas/x402-bookable/blob/main/examples/agent-client.ts).

## What you get back (and should persist)

| Field | Why it matters |
|---|---|
| `appointmentId` | canonical reference |
| `cancelToken` | **bearer credential** — required to cancel or look up; store securely |
| `meetingLink` | join URL for `video` services; nothing else grants access |
| `cancelPolicy` | when the $0.01 hold is refundable |
| `ics` | base64 calendar invite — attach to the user's calendar |
| `signature` | provider HMAC over the artifact — keep for dispute evidence |
| `PAYMENT-RESPONSE` header | settlement receipt `{ success, transaction, network, payer }` — your proof of payment, on either rail |

## Booking policy for agents

- Always call `GET /slots` (paid, $0.001) before booking; the grid moves.
- On `409 SLOT_TAKEN`, re-query `/slots` rather than retrying the same time.
- Cancel with `POST /cancel/:id` as soon as plans change — outside the
  free-cancellation window the hold refunds; the response includes the signed
  refund ledger entry.
- Idempotency: booking twice books two appointments. Record `appointmentId`
  before retrying network failures.

## MCP integration

Expose the service as Claude tools (`list_services`, `find_slots`,
`book_appointment`, `cancel_appointment`) with the wrapper in
[`examples/mcp-tool.md`](https://github.com/nirholas/x402-bookable/blob/main/examples/mcp-tool.md),
including a `claude_desktop_config.json` snippet.

## Listing your deployment

Running a public instance? Get discovered:

- **x402scan.com** — indexes services exposing `/.well-known/x402`; submit your
  base URL.
- **x402 Bazaar** — the facilitator-side discovery list; keep the manifest's
  resource descriptions and output schemas accurate so listings are useful.
- **agentic.market** — agent-service marketplace; list the base URL and point at
  `skill.md`.

Keep the manifest served over HTTPS at your public origin — indexers and agents
will refuse plaintext payment endpoints.

## Contact

**nichxbt@gmail.com**
