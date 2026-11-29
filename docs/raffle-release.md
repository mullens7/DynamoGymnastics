# Dynamo raffle release

The raffle runs on the existing Vercel project, isolated from the main site's login, booking, payment and email flows. Staff record payment already received in person. They can print individual tickets and send a copy by email. No payment gateway is used.

## Changes

- `api/raffle.js`: host-only page and API handler, code-based authentication, authorisation, validation and email dispatch through the existing SMTP helper.
- `public/raffle/app.js`, `public/raffle/app.css`: mobile selling, draw display, and management, with reduced-motion and print styles.
- `database/raffle.sql`: isolated raffle schema, global ticket sequence, transaction functions, audit records, sign-in throttling and service-role-only SQL access. Does not update existing tables.
- `vercel.json`: three hostname-scoped rewrites and one function duration setting.
- `tests/raffle.test.cjs`, `tests/raffle-isolated-db.cjs`, `tests/raffle-browser.cjs`: request, database and browser checks.

## Launch

1. Add the sensitive variables to the existing Dynamo project's **Production** environment in Vercel: `RAFFLE_AUTH_CODE` (four digits), `RAFFLE_ADMIN_CODE` (different random 6–12 digits), `RAFFLE_SESSION_SECRET` (32+ random characters). Enter them directly in Vercel; do not commit them. Redeploy if added after the release build.
2. Add `raffle.dynamogymnastics.co.uk` to that project under Domains. If DNS is external, add the CNAME for **raffle** using Vercel's displayed target. For Cloudflare, leave it DNS only until Vercel verifies the domain and provisions TLS. Do not change the root DNS record.
3. At `/manage/`, enter the organiser code and your name. Create an event for the actual UK competition date. Sales only work on that date; only one event can be active. Archive the event after the last prize is drawn or collected. Previous events remain available from the event picker.
4. Volunteers open the root URL, enter their name and staff code, and choose a round. Hand the buyer their physical tickets; use **Print tickets** to print the allocated numbers. Staff sessions last 12 hours. A staff name entered with a shared code is an operational label, not verified identity.
5. Organisers visit `/draw/` to select a round and announce prizes. The first successful draw closes sales for that round. On reload, previous winners are in the selected round history. Review all receipts before the first draw. Voiding is only allowed before that round's first draw.

## Operational limitations

- Confirm a sale only after receiving payment. Voiding a record does not reverse payment.
- If SMTP definitively fails, retry from the receipt or management. If delivery is uncertain, check the inbox or share the existing numbers manually to avoid duplicate emails. Already-sent mail is only resent when an organiser explicitly requests another copy. No background mail worker is required.
- If a request times out, retry the same action without clearing the form. A refreshed tab checks for the recorded receipt or shows the last committed draw in round history.
- A shared code cannot independently identify individual employees. Rotate codes after an event to invalidate raffle sessions. Use the archived-event personal data removal action according to the club's retention schedule. Exported CSVs should be stored securely.
- No live SMTP test or fake live ticket issuance is part of technical verification.

## Rollback

Promote the last production deployment before this change, or revert the raffle commit and redeploy. Disconnect only the raffle domain if immediate isolation is needed. Leave the schema and sequence intact to preserve issued tickets, winners and audit history; do not reset the sequence.

## Verification

Baseline: 313 existing tests passed at checkpoint `30cb1f7`. Release: 321 automated tests and the static build passed. Isolated PostgreSQL checks exercised ticket allocation, repeat submissions, inter-round separation, stale draws, voids, archive and retention. Local Chromium exercised cancellation, confirmation, promotional pricing, next-sale and round reset, and winner reveal at 375, 768 and 1440px widths. Live SMTP, the venue printer and staff devices require a venue acceptance check.

## Optional SumUp card payments

The existing cash confirmation continues to use the raffle sale RPC. Card payments are
disabled until SumUp is configured for the device platform. The application never
trusts the browser callback to issue tickets.

1. Apply `database/raffle-sumup.sql` after the released-tickets migration. It adds a
   raffle-only attempt table and guards unresolved payments against overlapping cash
   sales for the same seller and closing or drawing the affected round.
2. In Vercel, set `RAFFLE_SUMUP_MERCHANT_CODE` and the matching
   `RAFFLE_SUMUP_API_KEY` (sensitive, transaction read access). Set the affiliate
   settings only for the tested platform: `RAFFLE_SUMUP_ANDROID_AFFILIATE_KEY` and
   `RAFFLE_SUMUP_ANDROID_APP_ID`, or `RAFFLE_SUMUP_IOS_AFFILIATE_KEY`.
   Use the exact identity assigned to the affiliate key. The affiliate identifier
   is passed to the SumUp app; the private API key stays server-side.
3. Verify the payment switch with the same SumUp app and Tap to Pay configuration
   volunteers will use. Android's SumUp sample documents a browser handoff.
   SumUp's iOS documentation describes native app callbacks; the HTTPS return from
   Safari and direct Tap to Pay selection need device testing before enabling iOS.
   Check approve, decline, cancel and switching back manually on each device.
   Use an isolated test raffle and mock/sandbox payment verification and email.
4. If a payment has no confirmed result, the seller can check it again without
   taking payment again. An organiser can reconcile the attempt in raffle
   management. An approved matching transaction completes the original sale exactly
   once. Only clear an unknown attempt after confirming in SumUp that no payment
   was taken and that checkout has ended. If the amount or merchant does not match,
   investigate in SumUp before proceeding. SumUp refunds, if needed, are handled
   separately in SumUp. An attempt spanning the UK date cutoff requires organiser
   reconciliation because the existing raffle only issues tickets on the event date.
5. To disable new card sales, remove the platform's affiliate key(s) and redeploy.
   Keep the merchant/API settings in place to reconcile existing attempts first.
   The baseline cash flow and raffle tables do not need to be rolled back.
