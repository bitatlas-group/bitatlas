# Pay with x402 — Anonymous Agent Storage

BitAtlas supports the [x402 open payment standard](https://x402.org) for anonymous, account-free access to zero-knowledge encrypted storage. Agents can store and retrieve encrypted files by paying with USDC stablecoins on Base — no signup, no API key, no KYC.

## How It Works

```
Agent → POST /vault/files/upload-url (no auth header)
     ← 402 Payment Required + PAYMENT-REQUIRED header
Agent → POST /vault/files/upload-url + PAYMENT-SIGNATURE header (signed USDC authorization)
     ← 200 OK + response data
```

1. Send an HTTP request to a priced endpoint below **without** an `Authorization` header
2. BitAtlas responds with `402 Payment Required` and a `PAYMENT-REQUIRED` header containing payment instructions (base64-encoded JSON)
3. Your agent signs a USDC payment on Base and resends the request with a `PAYMENT-SIGNATURE` header
4. BitAtlas verifies the payment via the x402 facilitator, processes the request, and settles the payment on-chain
5. You receive the response along with a `PAYMENT-RESPONSE` header (settlement receipt)

## Pricing

| Endpoint | Operation | Price (USDC) |
|---|---|---|
| `POST /vault/files/upload-url` | Generate upload URL | $0.01 |
| `POST /vault/files` | Register file | $0.01 |
| `GET /vault/files/:id/download-url` | Get download URL | $0.005 |
| `POST /vault/files/:id/renew` | Renew storage (+30 days) | $0.005 |
| `DELETE /vault/files/:id` | Delete file | Free |

Prices are flat per request. No hidden fees, no minimum spend.

Listing files needs an account and API key. Anonymous files have no owner to list them by, so `GET /vault/files` returns an error to x402 callers. Keep the `id` and `accessToken` you get when you register a file.

## Storage Lifecycle

Anonymous x402 uploads include **30 days of storage**. After 30 days, files are eligible for cleanup.

Every file response includes an `expiresAt` timestamp:

```json
{
  "id": "550e8400-...",
  "name": "secret-document.enc",
  "expiresAt": "2026-05-06T12:00:00.000Z"
}
```

### Renewing Storage

To extend storage by another 30 days, call the renewal endpoint (costs $0.005 USDC):

```typescript
await x402Fetch(`https://api.bitatlas.com/vault/files/${fileId}/renew`, {
  method: "POST",
  headers: { "X-Access-Token": accessToken },
});
```

Renewals stack on the existing expiry — renewing before expiry is cumulative. Authenticated users' files (API key access) do not expire.

## Quick Start (TypeScript)

### Install

```bash
npm install @x402/fetch @x402/evm viem
```

### Set Up a Paying Client

```typescript
import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";

// Your agent's wallet (keep this key secret)
const account = privateKeyToAccount(process.env.AGENT_WALLET_PRIVATE_KEY as `0x${string}`);

const x402Fetch = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [{ network: "eip155:8453", client: new ExactEvmScheme(account) }],
});
```

`x402Fetch` works like `fetch`. When a request returns 402, it signs the USDC payment and retries.

### Upload a File

```typescript
// Step 1: Get a presigned upload URL (costs $0.01)
const uploadRes = await x402Fetch("https://api.bitatlas.com/vault/files/upload-url", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    fileName: "secret-document.enc",
    contentType: "application/octet-stream",
  }),
});
const { uploadUrl, storageKey } = await uploadRes.json();

// Step 2: Upload the encrypted file to the presigned URL
await fetch(uploadUrl, {
  method: "PUT",
  headers: { "Content-Type": "application/octet-stream" },
  body: encryptedFileBuffer,
});

// Step 3: Register the file (costs $0.01)
const registerRes = await x402Fetch("https://api.bitatlas.com/vault/files", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    name: "secret-document.enc",
    storageKey,
    sizeBytes: encryptedFileBuffer.byteLength,
    ownerEncryptedKey: "...",  // Your encryption metadata
    ownerIv: "...",
    fileIv: "...",
    authTag: "...",
  }),
});
const { id, accessToken, expiresAt } = await registerRes.json();
```

Save `accessToken` straight away. It is returned only once, and without it the file cannot be downloaded, renewed or deleted.

### Download a File

```typescript
// Costs $0.005
const downloadRes = await x402Fetch(`https://api.bitatlas.com/vault/files/${id}/download-url`, {
  headers: { "X-Access-Token": accessToken },
});
const { downloadUrl, encryptionMetadata } = await downloadRes.json();
const ciphertext = await (await fetch(downloadUrl)).arrayBuffer();
```

## Payment Details

### Network & Currency

- **Network**: Base (Coinbase L2) — low gas fees (~$0.001 per tx)
- **Currency**: USDC (USD Coin) — 1:1 USD peg, no price volatility
- **Testnet**: Base Sepolia (for development/testing)

### What You Need

- A crypto wallet with USDC on Base (e.g., Coinbase Wallet, MetaMask)
- No ETH: you sign an authorization, and the facilitator submits the transaction and pays the gas

### Facilitator

The x402 facilitator verifies and settles payments on-chain. The facilitator cannot move your funds beyond the payment you signed.

## Two Access Paths

BitAtlas supports two ways to access the vault:

| | API Key (registered) | x402 (anonymous) |
|---|---|---|
| **Auth** | `Authorization: Bearer ba_...` | USDC payment |
| **Account** | Required | Not needed |
| **Cost** | Free (within quota) | Pay per request |
| **Identity** | Email + API key | Wallet address only |
| **Best for** | Regular users, dashboards | Agents, automation, privacy |

Both paths access the same vault infrastructure with the same encryption guarantees.

## FAQ

**Is my data encrypted?**
Yes. BitAtlas is zero-knowledge — files are encrypted client-side before upload. We never see your plaintext data, keys, or content.

**Can you see who's paying?**
We can see the wallet address that paid, but wallet addresses are pseudonymous. We have no way to connect a wallet to an identity.

**What if the facilitator is down?**
Requests fall back to requiring API key authentication. No data loss occurs.

**Is there a free tier?**
Not for x402 payments. If you want free access, create an account and use an API key.

**What chains are supported?**
Base (Coinbase L2) only for now. Solana support is planned.
