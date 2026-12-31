# Forma Studio

A private, image-only workspace for turning a creative brief into a reviewed still image with the official fal Agent SDK.

## Version 1

- **Start with a brief.** Sign in to the private workspace, then write a prompt or adapt one of six examples. FLUX Schnell is the default. You can change the model and framing before sending.
- **Review before generating.** Check the proposed image, then approve the plan. If fal asks for a separate cost decision, the app explains what that approval covers.
- **Keep the result.** Expand or download the image in the chat. The cost panel shows the reported generation subtotal. Media links can expire.
- **Return without starting over.** Search full prompts and titles, then reopen a conversation in the same browser and check its status. Reconnecting uses the existing request to avoid a duplicate submission.

## Version 2 in priority order

1. **Reference editing.** Keep the product intact while changing its background.
2. **Synced history.** Use a personal account to continue a draft on another device.
3. **Model comparisons and spending caps.** Compare quality within a budget.
4. **Saved recipes.** Reuse a campaign’s lighting, framing and style.
5. **Asset management.** Find an approved image among earlier drafts.
6. **Shared workspaces.** Collect feedback on a draft before publishing.
7. **Video editing.** Turn a product still into a short campaign clip.
8. **Audio generation.** Add a soundtrack to a clip.
9. **3D generation.** Explore a product from new angles.

## Workspace

![Forma Studio desktop composer with six editable examples](docs/desktop.png)

<details>
<summary>Mobile workspace</summary>

<img src="docs/mobile.png" width="320" alt="Phone layout with a model picker and format selector" />

</details>

[One-page product write-up](docs/Forma-Studio-Write-up.pdf) · [Markdown](docs/Forma-Studio-Write-up.md)

## Run locally

Use Node.js 24 LTS (tested on 24.24.0) and npm. Run `npm ci` in the project directory. On a fresh install copy `.env.example` to `.env.local`. Preserve any existing file and database.

1. Set `FAL_KEY` to a server-side [fal key](https://fal.ai/dashboard/keys) with AGENT access.
2. Run `npm run setup:reviewer` once. It writes `FORMA_REVIEWER_LOGIN`, `FORMA_REVIEWER_PASSWORD` and `FORMA_REVIEWER_HASH` to the ignored local file. Sign in with the ID and password. Only the ID and scrypt hash are required by the server. Keep the password in a private password manager.
3. Run `npm run check:fal` for a read-only reasoning model check. It does not verify credits or image model access.
4. Run `npm run dev` and open [the local workspace](http://127.0.0.1:3000). For production, run `npm run build` followed by `npm start` on the same machine.

## Reviewer workflow

For a hosted review, open the HTTPS link and use the reviewer credentials sent privately with the submission. For local testing, use the credentials created during setup.

Choose a visual example or write a brief. Selecting an example is local. Sending a brief contacts fal. [Model runs use fal credits](https://fal.ai/docs/documentation/agent/access-and-pricing). For a sample brief, try “Photograph a matte black perfume bottle on a reflective surface in soft golden light.”

- Check the model, requested format and single image before starting. When fal holds the queued step, **Approve 1 image** sends the decision through `responses.answer`.
- If fal requests a generation cost decision, review the warning. **Approve generation cost** and a second confirmation permit one `runs.answer` for the existing operation. Dismissing the dialog sends nothing. If a separate cost decision is not required, the initial approval can start a paid run.
- **Check generation status** and **Reconnect** read the existing response. After an uncertain result check fal activity before creating a new brief. A lost acknowledgement still consumes the reservation. Download images before their links expire.

**Cost boundary.** fal does not expose complete approval-group membership or final image parameters. A single approval could release additional generations. The one-image setting and plan limit cannot guarantee the final bill. The [reported generation subtotal](https://fal.ai/docs/documentation/agent/sdk/media) excludes unpriced requests and LLM usage.

## Design and safeguards

Next.js App Router, strict TypeScript, React, Tailwind CSS and Lucide provide the interface. Node routes authenticate the reviewer, check the origin and stream newline-delimited JSON. The official `@fal-ai/client` Agent SDK handles planning, approvals and results. Server checks bind each decision to the owner, response, conversation, current plan, pinned endpoint and single step. A changed plan, conflicting operation or reused approval blocks execution.

| Task | Endpoint policy |
| --- | --- |
| Text to image | `fal-ai/flux/schnell`, `fal-ai/flux/dev`, `google/nano-banana-2.1`, `openai/gpt-image-2` |
| Reference editing (deferred) | Only `google/nano-banana-2.1/edit` and `openai/gpt-image-2/edit` are allowlisted. Execution stays blocked because the SDK cannot verify one output. The hosted API also rejects uploads and reference edits. |

SQLite stores sessions, rate counters, ownership and one-time decisions. Each review token expires after ten minutes. Sessions expire after four hours. Conversation history and result links stay in the browser. Signing out revokes the session and clears this workspace’s saved conversations from the current browser. Download any images you need first. Use a private profile on shared devices.

## Hosting a private review

**Server configuration**

| Name | Purpose |
| --- | --- |
| `FAL_KEY` | Server-only fal key with Agent access. |
| `FORMA_REVIEWER_LOGIN` | Reviewer ID. |
| `FORMA_REVIEWER_HASH` | Password hash from the setup command. Keep the original value intact. |
| `FORMA_REVIEWER_PASSWORD` | Local setup output only. The hosted server needs the hash, so keep the plaintext password private. |
| `FORMA_ORIGIN` | Exact HTTPS origin of the hosted app. |
| `FORMA_DATA_DIR` | Absolute path to a persistent directory used by SQLite. |
| `PORT` | Required for hosted startup. Railway supplies this at runtime. |
| `FORMA_DAILY_LIMIT` | Rolling 24-hour plan allowance for the installation. Default 1. Set 0 to block new approvals. |

Keep credentials, local environment files, database files and logs out of version control. Include only placeholder values in `.env.example`. Share the reviewer ID and password privately. Never share the fal key.

Run one Node process with persistent local storage. Set `FORMA_DATA_DIR` to a private absolute directory outside the public tree. Preserve the database and WAL across restarts. Local development defaults to `.forma`. A new database loses ownership and usage records. Multiple workers do not share transient review tokens. A restart may require rechecking a held response or preparing a fresh unsubmitted draft.

Set `FORMA_ORIGIN` to the exact public HTTPS origin without a trailing slash. Preserve Host and Origin through the proxy. This enables a Secure, HttpOnly, SameSite=Strict host cookie. Supply only server-side secrets. Keep the local supervised launchers disabled. Set `FORMA_DAILY_LIMIT` to 1 for a single evaluation or 0 to block new paid approvals. The rolling 24-hour limit counts reserved plans across the installation. Planning has separate rate limits. The plan limit is not a provider spending cap.

### Railway setup

1. Start with an empty project on [Railway Free](https://docs.railway.com/pricing/free-plan). Check the workspace allowance and outbound access before relying on it. An idle service can take time to wake up. The fal account is billed separately.
2. Add one empty service and attach a [persistent volume](https://docs.railway.com/volumes/reference) at `/data`. Use a single replica. Keep the volume when redeploying.
3. Under **Settings → Networking → Public Networking**, choose [Generate Domain](https://docs.railway.com/networking/public-networking). Let Railway route to its assigned port. If choosing a fixed target port, set the matching `PORT` variable.
4. Under **Variables**, set `FORMA_ORIGIN` to the HTTPS address without a trailing slash. Set `FORMA_DATA_DIR=/data` and `FORMA_DAILY_LIMIT=1`. Add `FAL_KEY`, `FORMA_REVIEWER_LOGIN` and `FORMA_REVIEWER_HASH` privately. Preserve the full hash including its separator. Do not upload an environment file or add the plaintext password.
5. Connect the repository's main branch as the service source, with the project root as the build context. Railway detects the [Dockerfile](https://docs.railway.com/builds/dockerfiles). Leave build and start overrides empty. Use `/api/health` as the health check path. Apply the changes and check the deploy log. If the domain was unavailable before connecting the source, generate it now, set the exact origin and redeploy.
6. The image runs the same launcher as `npm run start:hosted`. It validates the variables, checks for the Railway mount, opens SQLite, and binds to `0.0.0.0` on the given port. The container drops root privileges before opening the database. Local `npm start` and `npm run dev` stay on loopback.

**Before sharing the link** open `/api/health` and look for `{"ok":true}`. This checks SQLite readiness only. From a shell inside the running service, `npm run check:fal` makes one read-only Agent model listing. If the account cannot reach fal, check outbound restrictions. Use a private browser to verify the login screen, sign in and reload. Confirm the session survives a service restart with the same volume. Check sign-out. Avoid sending a brief during these checks since planning can use credits.

Keep HTTP streaming enabled and allow long responses through any additional proxy. A static site or an ephemeral filesystem would lose server state. After the review, stop the service and remove its secrets. The elevated access required to manage the deployment should stay with the owner.

## Verification

**Live, supervised.** The local FLUX Schnell test requested one 512 × 512 image. The live diagnostic showed one completed generation operation, one image, zero pending inputs and no errors. The image remained visible after refresh. The reported generation subtotal was 3,000,000 nanoUSD ($0.003). This covers the supervised run only. The other models and the normal hosted workflow have not been tested live.

**Automated, isolated.** Run `npm test`, `npm run typecheck`, `npm run lint` and `npm run build`. Install Chromium with `npx playwright install chromium` or set `PW_CHANNEL=chrome` for installed Chrome. For a standalone Chromium binary set `PW_EXECUTABLE_PATH` to its full path. Run `npm run test:e2e`. Browser tests use temporary databases and simulated fal responses for reviewer sign-in, both approval paths, duplicate protection, download, refresh, cancellation, failures and mobile layout. No live generation is required.
