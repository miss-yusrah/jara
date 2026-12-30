# Partner airtime API

Lets a partner app sell Nigerian airtime that its users pay for with G$ from their **own wallet**, through
Jara's `JaraPartnerPay` contract. First partner: GoodBuild (goodbuildit.xyz), for the cash-out sheet of its 28-day build.

Buyers become Jara users: a delivered order is recorded on the Jara account of the buyer's GoodDollar-verified
wallet, opening one (marked `joined_via = <partner>`) if they don't have one yet. They sign in to it on Jara with
that same wallet, like anyone returning to Jara, and can finish setting up daily claims there. A buyer whose wallet
isn't GoodDollar-verified still gets the airtime, but no account.

Code: `contracts/src/JaraPartnerPay.sol` (payments), `src/lib/partner-airtime.ts` (all logic), `src/app/api/partner/airtime/{quote,confirm,[id]}/route.ts`
(HTTP), `src/lib/db.ts` (`partner_orders` table), `src/app/api/cron/auto-pay/route.ts` (resumes orders every
minute), `tests/partner-airtime.test.cjs`.

## Turn it on
0. Deploy `JaraPartnerPay` once: `node --require ./tests/register.cjs scripts/deploy-partner-pay.cjs` (preview), then
   with `--yes`. It saves `PARTNER_PAY_CONTRACT`. Register the address with GoodDollar with Jara's other contracts.
1. Make a key for the partner and send it to them privately: `KEY=$(openssl rand -hex 32)`.
2. Add `PARTNER_KEYS=goodbuild:<printf %s "$KEY" | shasum -a 256>` to `.env.production.local`. Several partners: comma-separated.
3. Optional: `PARTNER_DAILY_NGN` (default ₦200,000 across all of a partner's orders per Lagos day).
4. Restart. With `PARTNER_KEYS` empty, every partner call returns 401.

It uses the same bill provider, money mode and `MAX_BILL_NGN` as every Jara bill. If bills are off
(`billPurchaseProblem`), quotes return 503 and paid orders are refunded.

## Flow
All calls send `Authorization: Bearer <partner key>`, server to server (never from a browser).

1. `POST /api/partner/airtime/quote` with `{ "phone": "08031234567", "network": "mtn" (optional, detected), "amountNgn": 500, "payer": "0x…" }`
   → `201 { id, status: "quoted", gd, gdWei, payer, payContract, orderRef, calls, expiresAt, … }`. The quote lasts 15 minutes.
2. The person's wallet (`payer`) sends the two `calls`, in order, each `{ to, data }` with no value:
   `approve(payContract, gdWei)` on the G$ token, then `JaraPartnerPay.pay(orderRef, gdWei)`. The G$ goes straight to
   Jara's treasury. (`orderRef` is `keccak256` of the order id.) Send them from the payer's own wallet; the network fee
   is paid by that wallet.
3. `POST /api/partner/airtime/confirm` with `{ "id", "txHash" }` (the hash of the `pay` call). Jara reads that
   transaction on Celo and checks: it succeeded, and it holds `JaraPartnerPay` `Paid` events for this order's
   `orderRef` from `payer` adding up to at least `gdWei`. A plain G$ transfer to the treasury never counts. Then it buys
   the airtime. Safe to repeat with the same hash.
   `409` "not on Celo yet" means retry in a few seconds.
4. `GET /api/partner/airtime/:id` for the status: `quoted → paid → submitted → done`, or `refund_pending → refunded`, or `expired` (never paid).

## Safety (same rules as `payBill` in `src/lib/bills.ts`)
- The provider reference is saved before the purchase is sent. A provider error or timeout stays `submitted`
  and is re-checked by reference; Jara never buys twice and never guesses a refund. `not_found` is left for an operator,
  unless the provider first refused the purchase because Jara's own account was out of money or restricted: that was never bought, so it is refunded at once.
- Only a provider's confirmed failure, a payment that arrived after the quote expired, or bills being switched off
  refunds the G$, always to the paying wallet, through `sendGdFromTreasury` with the durable id `partner-refund:<order id>`.
- Keys are compared by SHA-256 with `timingSafeEqual`; per-partner rate limits (quote/confirm 120, status 600 per 10 min);
  per-partner daily naira cap; the order binds the paying wallet at quote time; phone numbers are masked in responses.
- Jara never holds the partner user's keys and never pulls funds: the person sends the G$ themselves.
- A payment is tied to one order on-chain (`Paid(orderRef, payer, amount)`), so no other G$ movement (an old bill,
  a transfer for something else) can be passed off as an order's payment. `JaraPartnerPay` marks each order paid once
  per payer, so nobody else can block a buyer by paying their order first.
- A payment that arrives after the quote ran out, even after the order shows `expired`, is still matched to its order and refunded.

## Not done
Data bundles and electricity (the same pattern fits: add `kind` and a plan code), and webhooks back to the partner
(partners poll the status route for now).
