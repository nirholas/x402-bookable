/**
 * Full agent flow against x402-bookable:
 *   1. read the free service catalogue + manifest
 *   2. pay $0.001 for open slots
 *   3. pay $0.01 (refundable hold) to book the first open time
 *   4. print the confirmation artifact + settlement receipt
 *   5. cancel for free with the cancelToken (refund ledger entry comes back)
 *
 * Usage:
 *   PRIVATE_KEY=0x... BASE_URL=http://localhost:4022 npx tsx examples/agent-client.ts
 *
 * The wallet needs Base Sepolia USDC — faucet: https://faucet.circle.com
 *
 * ── Which rail? ────────────────────────────────────────────────────────────
 * Every 402 from this server (x402 v2) carries BOTH rails in `accepts`, in the
 * base64 `PAYMENT-REQUIRED` header and in the JSON body:
 *   [0] network "eip155:84532" (Base Sepolia) | "eip155:8453" (Base)
 *       USDC via EIP-3009 transferWithAuthorization
 *   [1] network "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1" (Devnet) | "solana:5eykt4Us…" (mainnet)
 *       USDC via SPL transferChecked
 * The official `@x402/fetch` client (used below) signs for whichever rail it
 * has a signer registered for and retries with `PAYMENT-SIGNATURE`. The Solana
 * alternative is at the bottom of this file.
 */
import { decodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:4022";
const pk = process.env.PRIVATE_KEY;
if (!pk) {
  console.error("Set PRIVATE_KEY to a funded Base Sepolia key (https://faucet.circle.com)");
  process.exit(1);
}

const account = privateKeyToAccount(pk as `0x${string}`);
const client = new x402Client().register("eip155:*", new ExactEvmScheme(account));
const payFetch = wrapFetchWithPayment(fetch, client);

function receipt(res: Response): unknown {
  const header = res.headers.get("PAYMENT-RESPONSE");
  return header ? decodePaymentResponseHeader(header) : null;
}

// 1. free discovery
const manifest = await fetch(`${BASE_URL}/.well-known/x402`).then((r) => r.json());
console.log("Manifest:", manifest.name, "-", manifest.description);
console.log("Rails:", manifest.payment.rails.map((r: { network: string }) => r.network).join(" | "), "\n");

const catalogue = await fetch(`${BASE_URL}/services`).then((r) => r.json());
const service = catalogue.services[0];
console.log(`Provider: ${catalogue.provider.name}`);
console.log(`Service:  ${service.id} — ${service.name} (${service.durationMinutes}min, ${service.mode})\n`);

// 2. paid slots
const slotsRes = await payFetch(`${BASE_URL}/slots?service=${service.id}&days=7`);
if (!slotsRes.ok) throw new Error(`slots failed: ${slotsRes.status} ${await slotsRes.text()}`);
const slots = await slotsRes.json();
const offered = slots.services[0];
console.log(`Open slots for ${offered.name}: ${offered.openSlots}. Paid receipt:`);
console.log(receipt(slotsRes), "\n");

const slot = offered.slots[0];
if (!slot) throw new Error("no open slots — widen the search window");
console.log(`Booking ${slot.date} ${slot.time}–${slot.endsAt}...`);

// 3. paid booking (refundable hold)
const bookRes = await payFetch(`${BASE_URL}/appointments`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-payer-address": account.address },
  body: JSON.stringify({
    service: service.id,
    date: slot.date,
    time: slot.time,
    name: "Agent Ada",
    email: "agent@example.com",
    notes: "booked autonomously via x402",
  }),
});
if (!bookRes.ok) throw new Error(`booking failed: ${bookRes.status} ${await bookRes.text()}`);
const confirmation = await bookRes.json();

// 4. the purchased artifact
console.log("\n=== CONFIRMATION ARTIFACT ===");
console.log(
  JSON.stringify({ ...confirmation, ics: `${confirmation.ics.slice(0, 40)}...` }, null, 2),
);
console.log("\nPAYMENT-RESPONSE settlement receipt:");
console.log(receipt(bookRes));
console.log("\nICS invite decodes to:\n");
console.log(
  Buffer.from(confirmation.ics, "base64").toString("utf8").split("\r\n").slice(0, 8).join("\n"),
  "...",
);

// 5. free cancel with the cancelToken — refund ledger entry in the response
const cancelRes = await fetch(`${BASE_URL}/cancel/${confirmation.appointmentId}`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ cancelToken: confirmation.cancelToken }),
});
const cancellation = await cancelRes.json();
console.log("\n=== CANCELLATION + REFUND LEDGER ===");
console.log(JSON.stringify(cancellation, null, 2));

// ─────────────────────────────────────────────────────────────────────────────
// Paying on the SOLANA rail instead
// ─────────────────────────────────────────────────────────────────────────────
//
// The same 402 also carries a Solana entry, for example on Devnet:
//
//   { scheme: "exact",
//     network: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
//     amount: "1000",                                             // 0.001 USDC, 6dp
//     asset: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",      // USDC mint
//     payTo: "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW",
//     extra: { feePayer: "<the facilitator's fee payer>" } }
//
// Register the official SVM scheme next to (or instead of) the EVM one; the
// client picks whichever rail it has a signer for. The facilitator's fee payer
// covers the SOL network fee, so the buyer needs USDC only. One facilitator
// verifies and settles both rails.
//
//   import { ExactSvmScheme } from "@x402/svm/exact/client";
//   import { createKeyPairSignerFromBytes } from "@solana/kit";
//   import { base58 } from "@scure/base";
//
//   const signer = await createKeyPairSignerFromBytes(base58.decode(process.env.SOLANA_PRIVATE_KEY!));
//   const client = new x402Client().register("solana:*", new ExactSvmScheme(signer));
//   const payFetch = wrapFetchWithPayment(fetch, client);
//
// Browser clients can reuse the checkout helper this server mounts at
// `POST /api/x402-checkout?action=prepare` (build the transaction) and
// `?action=encode` (wrap the signed transaction into the payment header).
// The 200 body and the `PAYMENT-RESPONSE` receipt are identical in shape on
// both rails — only `network` and the transaction identifier differ.
//
// ── Raw dual-rail 402, for reference ────────────────────────────────────────
//
//   $ curl -s http://localhost:4022/slots | jq '.accepts[] | {network, payTo, asset}'
//   { "network": "eip155:84532",
//     "payTo": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402",
//     "asset": "0x036CbD53842c5426634e7929541eC2318f3dCF7e" }
//   { "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
//     "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW",
//     "asset": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU" }
