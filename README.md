# connect.trewe.me

connect.trewe.me is the sign-in relay for AI SEO Storefront, a WooCommerce plugin by Trewe. It lets a store connect Google Search Console or Pinterest with one click. It holds Trewe's client secrets for both, which can't live in a public plugin, and swaps a one-time code or a refresh token for an access token. It has no database and never sees Search Console or Pinterest data: the store calls Google and Pinterest directly.

## What it receives, keeps and logs

| Endpoint | Receives | Keeps | Logs |
|---|---|---|---|
| `/google/authorize` | The store's wp-admin address, a one-time state, a PKCE challenge | Nothing | Nothing |
| `/google/callback` | Google's one-time code, the relay's own ticket, and the cookie its confirm page set | Nothing | Nothing |
| `/google/token` | The code with the verifier and ticket, or a refresh token | Nothing | Nothing |
| `/pinterest/authorize` | The same as Google's | Nothing | Nothing |
| `/pinterest/callback` | Pinterest's one-time code, the relay's own ticket, and the cookie its confirm page set | Nothing | Nothing |
| `/pinterest/token` | The sealed code with the verifier, or a refresh token | Nothing | Nothing |

Logging is off in `wrangler.toml` (`[observability] enabled = false`) and the code prints nothing. Cloudflare's request counts remain.

## Endpoints

### `GET /google/authorize`

Query: `return`, `state`, `code_challenge`.

- `return` must be an `https` URL (or `http` when the host is `localhost` or `127.0.0.1`) with no username, password or fragment, whose path ends in `/wp-admin/admin.php`, at most 2048 characters. Its query string may hold anything.
- `state` is 16 to 128 characters of `[A-Za-z0-9_-]`. `code_challenge` is 43 characters of base64url.
- Anything else gets a 400 page.

The relay signs a ticket (base64url of `{ "r": return, "s": state, "c": code_challenge, "b": the cookie's value, "e": now + 600 }`, a dot, and base64url of its HMAC-SHA256 under `TICKET_KEY`) and answers with a page that has no scripts: "Connect **example.com** to Google Search Console?", with **Continue to Google** and **Cancel**. The page shows the host the browser will really go to, so a link crafted to connect someone's Search Console to a stranger's site is visible before anything happens. The page also sets a random cookie for 10 minutes, and the ticket names it, so the callback works only in the browser that saw the page. Without that, someone could send a merchant the Continue link alone.

- **Continue** goes to `https://accounts.google.com/o/oauth2/v2/auth` with `client_id`, `redirect_uri`, `response_type=code`, `scope=openid email https://www.googleapis.com/auth/webmasters.readonly`, `access_type=offline`, `prompt=consent select_account`, `include_granted_scopes=true`, `state=<ticket>`, `code_challenge`, `code_challenge_method=S256` and `nonce` (the same value as `code_challenge`).
- **Cancel** goes to `return` with `trewe_google_error=access_denied` and `trewe_google_state` added.

### `GET /google/callback`

Query from Google: `code` and `state`, or `error` and `state`. `state` is the ticket.

- A ticket with a bad signature, or past its expiry, gets a 400 page: "This link has expired". The relay never redirects to an address it didn't sign. That limits redirect abuse without removing it: anyone can get a ticket for any https address ending in `/wp-admin/admin.php`, good for 10 minutes. What stops a crafted connect is the confirm page, which names the host, and its cookie.
- A browser without the ticket's cookie gets a 400 page: "This sign-in didn't start in this browser". The cookie is deleted once used.
- `trewe_google_` parameters already in the return URL are dropped, so the store reads only the relay's own.
- Otherwise it redirects (302) to the ticket's `return` with `trewe_google_code`, `trewe_google_state` and `trewe_google_ticket` added, or `trewe_google_error` and `trewe_google_state`. An `error` that isn't a plain OAuth error code becomes `access_denied`.

### `POST /google/token`

Called by the store's server, with a JSON body:

- `{ "grant": "code", "code": "...", "code_verifier": "...", "ticket": "..." }`
- `{ "grant": "refresh", "refresh_token": "..." }`

For a code grant the relay checks two things, so a code copied from a store's access log can't be exchanged, whether or not Google checks PKCE too:

1. Before calling Google: the ticket's signature, and that `base64url(SHA-256(code_verifier))` equals the ticket's challenge. If either fails, the answer is a 400 and Google is never called.
2. After: that the ID token's `nonce` equals the ticket's challenge, which proves the code came from this ticket's flow. A code paired with a ticket and verifier someone minted for themselves fails here, and the answer is a 400 with no tokens. The tokens aren't revoked, because revoking one token of a grant can revoke the account owner's other tokens.

The relay adds `client_id`, `client_secret` and (code grant only) `redirect_uri`, posts to `https://oauth2.googleapis.com/token`, and answers with only these fields:

| Field | Code grant | Refresh grant |
|---|---|---|
| `access_token`, `expires_in`, `scope` | yes | yes |
| `refresh_token` | yes | no |
| `email` (from the ID token's claims) | yes | no |

Errors:

- 400 `{ "error": "<Google's error code>" }` when Google refuses, for example `invalid_grant`.
- 400 `{ "error": "invalid_request" }` for a body of the wrong shape, a failed ticket check, or an ID token whose `nonce` doesn't match.
- 502 `{ "error": "upstream" }` when Google is unreachable, answers 5xx, or answers something that isn't a token.
- 400 `{ "error": "invalid_request" }` for a body over 16 KB.
- 429 `{ "error": "rate_limited" }` over 30 requests a minute from one IP.
- 503 `{ "error": "not_configured" }` when a variable or secret is missing.
- 405 for any method but `POST`.

No response or error contains a token, a code or the secret.

### Pinterest

`/pinterest/authorize`, `/pinterest/callback` and `/pinterest/token` work as Google's do, with `trewe_pinterest_` parameters and these differences:

- **The code is sealed.** Pinterest documents no PKCE and no ID token, so nothing on its side ties a code to the store that asked. The relay encrypts the code (AES-GCM, with a key made from `TICKET_KEY`) together with the store's challenge and the ticket's expiry, and the store gets only that, as `trewe_pinterest_code`. `/pinterest/token` opens it only with the matching verifier, so a code copied from a store's access log is useless. There is no `trewe_pinterest_ticket`.
- **Permissions:** `user_accounts:read`, `pins:read` and `boards:read`. With `claim=1`, also `user_accounts:write`, to claim the store's website. The confirm page says which.
- **Token request:** `{ "grant": "code", "code": "<sealed>", "code_verifier": "..." }` or `{ "grant": "refresh", "refresh_token": "..." }`.
- **Token answer:** `access_token`, `refresh_token`, `expires_in`, `refresh_token_expires_in` and `scope`, for both grants. Refreshing gives a new refresh token: keep the newest.
- **Refusals** (Pinterest's 400, 401 or 403) are a 400 `{ "error": "refused", "code": <Pinterest's number> }`. Pinterest doesn't document which numbers mean a dead token, and a wrong app secret is refused too, so a store shouldn't disconnect because of one.
- Too many requests at Pinterest is a 429 `{ "error": "rate_limited" }`.
- Without the Pinterest app's ID or secret, `/pinterest/` answers 503 and `/google/` works as usual.

### Everything else

`GET /` is a one-line page linking here. Other paths are a 404. The `authorize` and `token` paths are rate-limited per IP to 30 requests a minute. While a variable or secret of a service is missing, every path of that service answers 503. An unexpected error answers 500 with no details.

## Develop

```sh
npm install
npm test              # includes the logging-stays-off guards
npm run typecheck
npm run check:config  # validates wrangler.toml without deploying
```

CI runs the same three as separate checks (`test`, `typecheck`, `config`) on GitHub's standard runners, which are free for public repositories.

To run it locally, `cp .dev.vars.example .dev.vars`, fill in the ID and secret of a separate dev OAuth client and a `TICKET_KEY` from `openssl rand -base64 32`, then `npm run dev`. The relay listens on `http://localhost:8787`, and `http://localhost:8787/google/callback` must be a redirect URI on that dev client.

A dev store points AI SEO Storefront at it with a mu-plugin:

```php
<?php
// Local only. Browser goes to localhost; PHP in Docker reaches the host.
add_filter( 'trewe_ai_storefront_google_relay_url', fn( $url, $context ) => 'server' === $context ? 'http://host.docker.internal:8787' : 'http://localhost:8787', 10, 2 );
```

## Deploy

Needs runbook steps 1 to 5: trewe.me Active on Cloudflare, and the OAuth client's ID and secret.

1. `npx wrangler login`, then `npx wrangler whoami` to confirm the login reaches the Trewe LLC account, which `wrangler.toml` names.
2. Set `GOOGLE_CLIENT_ID` in `wrangler.toml` and merge that through a pull request (`main` is protected).
3. From `main`: `npm run check:config`, then `npm run deploy`. The output lists the custom domain `connect.trewe.me`, whose DNS record and certificate the deploy creates. Until step 4 every `/google/` path answers 503 "not set up yet", which is harmless.
4. Add the secrets. Each takes effect at once, with no redeploy:

   ```sh
   npx wrangler secret put GOOGLE_CLIENT_SECRET          # paste it at the prompt, never in a file or commit
   openssl rand -base64 32 | npx wrangler secret put TICKET_KEY   # nobody needs to see this one
   ```

5. Check it:
   - `curl -s https://connect.trewe.me/` prints the one line naming the relay.
   - `curl -s -X POST https://connect.trewe.me/google/token -d '{}'` prints `{"error":"invalid_request"}`; `not_configured` means a secret or the client ID is missing.
   - This checks that Google accepts the client secret, without signing in. `invalid_grant` means it does. `invalid_client` means the secret is wrong:

   ```sh
   curl -s -X POST https://connect.trewe.me/google/token -H 'content-type: application/json' -d '{"grant":"refresh","refresh_token":"not-a-real-token"}'
   ```

   - This link shows the confirm page naming saltwarp.shop, and Continue opens Google's consent screen for AI SEO Storefront:

   ```
   https://connect.trewe.me/google/authorize?return=https%3A%2F%2Fsaltwarp.shop%2Fwp-admin%2Fadmin.php&state=abcdefghijklmnopqrstuvwxyz012345&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM
   ```

If the deploy rejects the `[[ratelimits]]` block on the free plan, delete it and add a WAF rate-limiting rule instead (Security › WAF › Rate limiting rules): URI path `/google/token`, 30 requests per 1 minute per IP, action Block.

Rotating `TICKET_KEY` only breaks connects started in the last 10 minutes. Rotating the client secret: add a second secret in Google Cloud Console, `wrangler secret put GOOGLE_CLIENT_SECRET` with it, then delete the old one in Google.

## Setup runbook

In this order. Piero does these. Steps 1 to 6 are needed before the relay can be deployed and tested; steps 8 and 9 only before Google's review.

1. **Cloudflare DNS.** trewe.me is registered with Cloudflare and uses its DNS, on the Free plan, in the Trewe LLC account (since 1 January 2027). The website is a Cloudflare Worker too, so its records are managed by that Worker. Delete any `connect` record you made by hand, since the deploy creates it. Leave Bot Fight Mode off: it can challenge the store servers that call `/google/token`, and the Free plan can't exempt them.
2. **Email.** trewe.me's mail is on Google Workspace: `admin@trewe.me` is the user and `support@trewe.me` an alternate address, so mail to both lands in that mailbox. Google's messages about the review go there. (Until 12 December 2026, Cloudflare Email Routing forwarded them instead.)
3. **The Google organization** for trewe.me. It began as Cloud Identity Free, and Workspace was added to the same account. To set one up from nothing: verify the domain with a TXT record in Cloudflare, create `admin@trewe.me` with two-factor sign-in, and sign in to Google Cloud Console as that user so the organization exists. Confirm it under IAM & Admin → Manage resources before step 4; a project made earlier lands outside the organization.
4. **Google Cloud project "AI SEO Storefront"** in the organization; no billing account is needed. Turn on the Google Search Console API. In Google Auth Platform:
   - **Branding:** app name "Trewe AI SEO Storefront" (what the consent screen shows; the homepage should match); user support email `admin@trewe.me` (the list offers only the signed-in account and Google Groups it manages, so `support@trewe.me` needs a group in admin.google.com first); homepage `https://trewe.me/ai-storefront`; privacy policy `https://trewe.me/privacy`; authorized domain `trewe.me`; developer contact `admin@trewe.me`.
   - **Audience:** External, not Internal (Internal lets only trewe.me accounts sign in), published ("In production") since 22 December 2026, so any Google account can sign in.
   - **Data access:** `openid`, `https://www.googleapis.com/auth/userinfo.email`, `https://www.googleapis.com/auth/webmasters.readonly` (full addresses: the manual entry box refuses the `…/auth/` shorthand the table shows; `webmasters.readonly` is listed only once the Search Console API is on).
5. **OAuth client**, type Web application, with the redirect URI `https://connect.trewe.me/google/callback`. Never add a local one here: use a separate dev client. Save the client secret in a password manager when it's shown: Google shows it once. The client ID isn't secret; it goes in `wrangler.toml`.
6. **Deploy** as in [Deploy](#deploy).
7. **A Google-verified test property,** for example saltwarp.shop, verified through #262's Webmaster tools card. The dev store points at it with a local mu-plugin setting `trewe_ai_storefront_google_site_url`.
8. **Before review: verify trewe.me in Search Console** as `admin@trewe.me` (a Domain property, with a TXT record in Cloudflare). Google's review checks the authorized domain's ownership.
9. **Before review: trewe.me pages.** A homepage that says what AI SEO Storefront is, and a privacy policy that covers the Google data and includes Google's Limited Use statement: "AI SEO Storefront's use and transfer of information received from Google APIs will adhere to the Google API Services User Data Policy, including the Limited Use requirements."
10. **Review.** Only the branding is reviewed. Google lists all three scopes as non-sensitive, so there's no data access review and no demo video.

11. **Pinterest app.** With Trewe's Pinterest business account, at <https://developers.pinterest.com/apps/>, create an app and ask for trial access. Add the redirect address `https://connect.trewe.me/pinterest/callback`, exactly. Put the app ID in `wrangler.toml` (`PINTEREST_APP_ID`), merge, deploy, then `npx wrangler secret put PINTEREST_APP_SECRET`. On trial access all stores share 1,000 requests a day. Standard access needs a privacy policy link and a video of the sign-in and the report.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
