# Raw HTTP walkthrough: 402 → pay → 200

x402 is plain HTTP. Here is the exact wire flow with `curl` against a local
server (`npm run dev` — it ships with working default receive addresses).

## 1. Free routes need no payment

```bash
curl -s http://localhost:4022/services | jq
curl -s http://localhost:4022/.well-known/x402 | jq
```

`/services` gives you the catalogue — service ids, durations, modes, hours,
cancellation policy, and the two payment rails.

## 2. Calling a paid route without payment → HTTP 402

```bash
curl -si "http://localhost:4022/slots?service=consult-30"
```

```http
HTTP/1.1 402 Payment Required
Content-Type: application/json
PAYMENT-REQUIRED: eyJ4NDAyVmVyc2lvbiI6Miwi…
```

The `PAYMENT-REQUIRED` header is the base64 of the same x402 v2 object the
body carries:

```json
{
  "x402Version": 2,
  "error": "PAYMENT-SIGNATURE header is required",
  "resource": {
    "url": "http://localhost:4022/slots",
    "description": "Bookable start times for one service or every service…",
    "mimeType": "application/json"
  },
  "accepts": [
    {
      "scheme": "exact",
      "network": "eip155:84532",
      "amount": "1000",
      "asset": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
      "payTo": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402",
      "maxTimeoutSeconds": 300,
      "extra": { "name": "USDC", "version": "2" }
    },
    {
      "scheme": "exact",
      "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
      "amount": "1000",
      "asset": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
      "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW",
      "maxTimeoutSeconds": 300,
      "extra": { "feePayer": "<the facilitator's fee payer>" }
    }
  ],
  "extensions": { "bazaar": { "info": { "input": { … }, "output": { … } }, "schema": { … } } }
}
```

Two entries, two rails: **USDC on Base** and **USDC on Solana**. Networks are
CAIP-2 ids: `eip155:84532` is Base Sepolia and
`solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` is Solana Devnet (the defaults). With
`NETWORK=base` they are `eip155:8453` and `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`. `1000` is
0.001 USDC in atomic units (6 decimals). Pick one, ignore the other.

```bash
# just the rails:
curl -s "http://localhost:4022/slots" | jq '.accepts[] | {network, payTo, asset, amount}'
```

## 3. Pay: sign the requirement, retry with PAYMENT-SIGNATURE

**Base rail:** the client signs an EIP-3009 `transferWithAuthorization` for
`amount` USDC to `payTo` in the `eip155:…` entry. No gas needed from you: the
facilitator submits it.

**Solana rail:** the client builds an SPL `transferChecked` of `amount` USDC
to the `solana:…` entry's `payTo`, with `extra.feePayer` as the transaction fee
payer, and signs it. You need USDC only: the facilitator pays the SOL fee.

Either way it is one header: the base64 x402 v2 `PaymentPayload`, which echoes
the entry you picked in `accepted`:

```json
{ "x402Version": 2, "resource": { … }, "accepted": { <the accepts entry you picked> }, "payload": { … } }
```

Doing it by hand is miserable — use the client
instead:

```bash
PRIVATE_KEY=0x... npm run client        # runs examples/agent-client.ts
```

Under the hood it retries:

```
GET /slots?service=consult-30
PAYMENT-SIGNATURE: eyJ4NDAyVmVyc2lvbiI6Miwi...
```

## 4. 200 + artifact + settlement receipt

```
HTTP/1.1 200 OK
PAYMENT-RESPONSE: eyJzdWNjZXNzIjp0cnVlLCJ0cmFuc2FjdGlvbiI6IjB4YWJjLi4uIiwibmV0d29yayI6ImVpcDE1NTo4NDUzMiJ9
Content-Type: application/json

{ "provider": {...}, "services": [ { "serviceId": "consult-30", "openSlots": 139, "slots": [...] } ] }
```

`PAYMENT-RESPONSE` base64-decodes to the facilitator's settlement result —
`{ success, transaction, network, payer }`. The `network` field (CAIP-2) tells
you which rail actually settled. That is your on-chain receipt.

Settlement runs *after* the handler succeeds: if the slot was taken in the
meantime you get `409 SLOT_TAKEN` and no money moves. If settlement itself fails
after the booking was stored, the booking is removed again and you get a 402
instead of the confirmation.

## 5. Booking and cancelling

```bash
# paid ($0.01 refundable hold) — via the client, or any x402 library.
# returns: appointmentId, time, meetingLink, cancelToken, ics (base64), signature

# free cancel with the cancelToken from the booking artifact:
curl -s -X POST http://localhost:4022/cancel/apt_XXXX \
  -H 'content-type: application/json' \
  -d '{"cancelToken":"YOUR_TOKEN"}' | jq

# free lookup:
curl -s "http://localhost:4022/appointments/apt_XXXX?cancelToken=YOUR_TOKEN" | jq
```

## 6. Save the calendar invite

```bash
jq -r .ics confirmation.json | base64 -d > appointment.ics
```
