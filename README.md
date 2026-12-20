# Document Forge

Document Forge turns a BRD or FRD, plus optional context files, into a delivery package. The package holds a checked requirement set, design and specification documents, a backlog, test cases, a runnable automation project, a Jira import or push, and a live test progress dashboard. Every item traces back to the source sentence that justifies it, and a person approves every stage before the next one starts.

> **Internal delivery use only. Use synthetic or scrubbed data only.** Do not upload documents that contain real member, patient, customer or employee data. Personal details are masked at intake, but that masking is a safety net, not permission. Generated content must be reviewed by a person before it is used.

## Contents

- [Requirements](#requirements)
- [Install and start](#install-and-start)
- [What the start banner shows](#what-the-start-banner-shows)
- [First sign-in and roles](#first-sign-in-and-roles)
- [Reaching it from another device](#reaching-it-from-another-device)
- [Reaching it from outside the network (optional tunnel)](#reaching-it-from-outside-the-network-optional-tunnel)
- [Changing the port](#changing-the-port)
- [Finding your way around](#finding-your-way-around)
- [The sample project, fully offline](#the-sample-project-fully-offline)
- [Choosing a model provider](#choosing-a-model-provider)
- [The eleven stages](#the-eleven-stages)
- [The quality gate](#the-quality-gate)
- [Sharing packs and bringing replies back](#sharing-packs-and-bringing-replies-back)
- [Plan: sprints, dates, critical path and stakeholders](#plan-sprints-dates-critical-path-and-stakeholders)
- [Documents produced](#documents-produced)
- [Removing items](#removing-items)
- [Jira](#jira)
- [The automation project](#the-automation-project)
- [Getting test results in](#getting-test-results-in)
- [When the BRD changes (version 2)](#when-the-brd-changes-version-2)
- [Decisions from meetings](#decisions-from-meetings)
- [Traceability and the review package](#traceability-and-the-review-package)
- [Review gates](#review-gates)
- [Objectives: delivery against the business objectives](#objectives-delivery-against-the-business-objectives)
- [Questions: the open-question queue, with age](#questions-the-open-question-queue-with-age)
- [Who waits on whom: the dependency map and slip alerts](#who-waits-on-whom-the-dependency-map-and-slip-alerts)
- [Process flows, draw.io and Visio](#process-flows-drawio-and-visio)
- [Data, backup and reset](#data-backup-and-reset)
- [Running the tests](#running-the-tests)
- [Test packs](#test-packs)
- [Troubleshooting](#troubleshooting)
- [Folder map](#folder-map)
- [Words the app uses](#words-the-app-uses)

## Requirements

- Windows 10 or Windows 11.
- Node.js 24 or later. Check your version:

```powershell
node -v
```

- Optional, for live model runs: the Claude command-line tool (`claude`), installed and signed in on the same computer. This is the default way the app reaches a live model. Without it, the app still runs: it replays recorded model output or drafts with built-in rules.
- Optional: an Anthropic API key (selectable instead of the command-line tool), or an OpenAI-compatible or Azure OpenAI endpoint and key.

No database server and no Docker are needed. An internet connection is needed once, for the first start, which installs packages and builds the web app. After that, the app runs, and the shipped sample loads and replays, with no internet connection.

## Install and start

Open PowerShell in the project folder and run:

```powershell
.\start.cmd
```

This is the only command you need. On the first run it checks that Node 24 or later is installed, runs `npm install`, and builds the web app into `web\dist`. Later runs skip both steps and start the server straight away. The server listens on port **4850** by default, on every network adapter (it binds `0.0.0.0`), and prints the addresses to open, including a QR code for phones and tablets.

`start.cmd` calls `start.ps1` with the execution policy bypassed for that one script, so you do not need to change your PowerShell execution policy.

To stop the server, press **Ctrl+C** in that window.

## What the start banner shows

When the server is ready it prints a banner like this (addresses and passwords here are examples):

```
  Document Forge 0.1.0
  Internal delivery use only. Generated content must be reviewed by a person before it is used.

  This computer:  http://localhost:4850
  On your network: http://192.168.1.50:4850   (Wi-Fi)
                   http://172.26.144.1:4850   (vEthernet (Default Switch), virtual adapter)

  Scan to open http://192.168.1.50:4850 on a phone or tablet on the same network:

  (a QR code drawn in block characters)

  First run: four accounts were created. Their passwords are shown once here and saved in
  C:\...\delivery-forge\data\first-run-credentials.txt
    admin      ••••••••••••••
    author     ••••••••••••••
    reviewer   ••••••••••••••
    viewer     ••••••••••••••
  Each account must choose a new password at its first sign-in. The file is deleted when the admin does.
  Feature areas loaded: core, intake, pipeline, documents, plan, jira, automation, results, governance, sample.

  Press Ctrl+C to stop.
```

- **This computer** is the address to use on the machine running the server.
- **On your network** lists every network address. Real Wi-Fi and Ethernet adapters come first. Virtual adapters (WSL, Hyper-V, VPN) are marked "virtual adapter"; teammates usually cannot reach those.
- **The QR code** opens the first network address. Scan it with a phone or tablet on the same network.
- **First run** appears only on the very first start with an empty data folder. Passwords are never printed again. Later starts say where the first-run file is, only while it still exists.
- **Feature areas loaded** lists the parts of the app that started. If a part failed, a line says "Some features did not load" with the names, and the error is printed above the banner.

## First sign-in and roles

On the first start, four accounts are created: `admin`, `author`, `reviewer` and `viewer`. Each gets a random 14-character password. The passwords are printed once in the banner and saved in:

```
data\first-run-credentials.txt
```

Sign in as `admin`. Each first-run account must choose a new password at its first sign-in: until it does, the app shows only the **Choose a new password** form. When the admin account changes its password, `first-run-credentials.txt` is deleted. If the other three accounts have not signed in by then, reset their passwords in **Settings > Users** (or disable them and add your own accounts).

**Changing a password:** anyone can change their own password from the account menu (top right) with **Change password**. At least 10 characters, and different from the current one. Your other signed-in sessions are signed out; the one you are using stays. An admin can also set anyone's password (`PATCH /api/users/<id>` with `password`), which signs that person out everywhere.

Passwords are changed through `POST /api/auth/password` with the current and the new password; the account menu uses the same call. From PowerShell, signed in as that person (replace the server address, username and passwords):

```powershell
$s = New-Object Microsoft.PowerShell.Commands.WebRequestSession; Invoke-RestMethod -Method Post -Uri http://localhost:4850/api/auth/login -WebSession $s -ContentType 'application/json' -Body '{"username":"admin","password":"<current password>"}' | Out-Null; Invoke-RestMethod -Method Post -Uri http://localhost:4850/api/auth/password -WebSession $s -ContentType 'application/json' -Body '{"current":"<current password>","next":"<new password, at least 10 characters>"}'
```

**Demo password:** if the environment variable `FORGE_DEMO_PASSWORD` is set when the server starts for the very first time, all four accounts get that password instead of random ones and are not asked to change it. It has no effect once accounts exist, and accounts in an existing data folder are never forced to change. Use it for demos and tests only.

**Data folders created before the forced change:** starting the app never forces an existing account to change its password, because people and scripts may rely on it. Instead, while any account still uses a first-run password, admins see an amber notice at the top of every page, linking to **Settings > Users** (on that page, its own list stands in for the notice). **Settings > Users** shows an admin the notice "These accounts still use their first-run passwords: ..." for every first-run account whose password still matches `first-run-credentials.txt` or `FORGE_DEMO_PASSWORD`, or (when that file is gone) has no password change in the audit log. **Require a change at next sign-in** next to each one makes that person choose a new password before anything else opens; it is admin only and is recorded in the audit log (`user.require-password-change`).

**Hiding the banner for now:** start the server with the environment variable `FORGE_HIDE_FIRST_RUN_BANNER` set to `1` (PowerShell: `$env:FORGE_HIDE_FIRST_RUN_BANNER = '1'; npm start`). Only the banner is hidden; **Settings > Users** still lists the accounts, and the passwords are unchanged. Start without the variable to bring the banner back.

```powershell
$env:FORGE_DEMO_PASSWORD = 'choose-a-demo-password'
```

```powershell
.\start.cmd
```

### Sign-in and session protection

The app binds to every network adapter and may also be published through a tunnel (for example Cloudflare) at an HTTPS address, so treat it as reachable from the internet. Sign-in is required everywhere: the browser shell loads, but every API call that reads or changes data needs a signed-in session. The only exceptions are sign-in and sign-out, a reduced `/api/system` answer (below) and the results upload, which needs the project's ingest token instead.

- **Failed sign-ins are slowed, not locked out.** After three failures for one username, each further attempt waits 1, 2, 4 ... up to 30 seconds before the password is checked. After ten failures from one address, attempts from that address wait the same way. If more than 60 sign-ins fail in a minute across everyone, every attempt waits 2 more seconds. A correct password always works; it may only wait. Counts are forgotten after 15 quiet minutes, and are kept in memory, so a restart clears them.
- **Every failed sign-in is in the audit log** (action `auth.fail`) with the username as typed (cut to 64 characters) and the address. Passwords are never logged. Past 100 failures a minute, one entry says a flood started and the rest are slowed but not logged one by one. Only admins see failed sign-ins and refused results uploads. For everyone else the audit log leaves those entries out and replaces any network address in an entry with "(address hidden)".
- **The address** is the network address of the caller. When the request comes from this computer itself (the tunnel), the `CF-Connecting-IP` header the tunnel adds is used instead. The header is ignored from any other address.
- **Unknown usernames** take the same time as known ones, and the password check runs off the main thread so a burst of attempts does not stall the app. One address can have at most 4 sign-in attempts in progress (waiting included), and at most 32 password checks run at once in total; more are refused with "Too many sign-in attempts are running at once".
- **Sessions** last 12 hours of inactivity and end 7 days after sign-in however active they are. Changing or resetting a password ends that person's other sessions.
- **Browser protections:** every response carries a Content-Security-Policy (scripts only from the app itself, no framing by other sites), `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. An API call that changes something is refused when the browser says it came from another website. When the tunnel tells the app the browser used HTTPS (`X-Forwarded-Proto: https` from this computer), the session cookie is marked `Secure` and `Strict-Transport-Security` is sent.
- **Signed out, `/api/system` answers with the app name and the internal-use notice only.** The version, port, network addresses and QR code are shown after sign-in.
- **No caching of API answers:** every `/api/` response, exports and downloads included, carries `Cache-Control: no-store`, so project data is not kept in a browser or proxy cache.
- **Results upload token:** `POST /api/ingest/<project key>` with the `x-forge-token` header. Only a SHA-256 fingerprint of the token is stored; the token itself is shown once, when it is issued (an author or admin presses **Issue upload token**; opening the page never issues one) or rotated by an admin. Tokens stored in plain text by earlier builds are converted to fingerprints when the server starts and keep working. Wrong tokens go through the same slow-down as failed sign-ins (per project key and per address) and every refused or unreadable upload is in the audit log (`ingest.fail`), without the token.
- **Audit log:** besides changes, it records who viewed the stakeholder register (counts only, never names), refused results uploads, and for question answers only their length, never their words.

### What each role can do

| Action | admin | author | reviewer | viewer |
|---|---|---|---|---|
| Read every project, item, document, trace and dashboard | yes | yes | yes | yes |
| Create projects, load the sample, upload documents, run stages, edit, remove and restore items, edit documents, delete a source document or snapshot, approve a change ripple | yes | yes | no | no |
| Approve or send back a stage, answer questions, Jira connection test and dry run, preview a Jira rollback, upload, enter or delete test results, raise defects | yes | yes | yes | no |
| Push to Jira, save the Jira field mapping, choose which parent Jira gets for an item with two parents | yes | yes | no | no |
| Confirm a Jira rollback (so the author who pushed is not the only one deciding) | yes | no | yes | no |
| Review gates: confirm, dismiss or add a review. Objectives: confirm, dismiss, add or remove a link between a requirement and an objective, read build status from Jira | yes | yes | yes | no |
| Who waits on whom: confirm, dismiss or reopen a suggested link, add or remove a link, change the date of an added delivery, acknowledge an alert, read dates and status from Jira | yes | yes | yes | no |
| Who waits on whom: save the plan as the baseline, add a link to the backlog. Questions: set the follow-up time | yes | yes | no | no |
| Review gates: set a lead time, switch a review type on or off. Objectives: confirm an objective, mark one as not an objective, add one. Traceability: build a review package | yes | yes | no | no |
| See the results ingest token | yes | yes | no | no |
| Rotate the ingest token, delete a project | yes | no | no | no |
| Users, model provider and keys, Jira site and token, run the evaluation set | yes | no | no | no |

The last active admin cannot be disabled or demoted.

## Reaching it from another device

Teammates open the **On your network** address from the banner, for example `http://192.168.1.50:4850` (on the build computer it is `http://192.168.1.242:4850`). Three things must be true.

### 1. Both devices are on the same network

The other device must be on the same Wi-Fi or office network. Guest Wi-Fi and some office networks isolate devices from each other; on those, nothing below will help. A phone on mobile data cannot reach the server.

To find this computer's address yourself, run:

```powershell
ipconfig
```

Look under your Wi-Fi or Ethernet adapter for **IPv4 Address**, for example `192.168.1.50`. Ignore adapters named vEthernet, WSL or VPN.

### 2. Windows Firewall allows the port

Open PowerShell **as administrator** (right-click PowerShell, Run as administrator) and run:

```powershell
New-NetFirewallRule -DisplayName "Document Forge" -Direction Inbound -Protocol TCP -LocalPort 4850 -Action Allow -Profile Private
```

If you start the server on another port, put that port in `-LocalPort` instead.

The owner of the computer runs this as administrator; Document Forge never changes firewall settings itself. On the build computer this rule has not been applied yet and its Wi-Fi network profile is Public. (Windows does list older program-wide allow rules for `node.exe` there.) A second device signing in has not been tried.

### 3. The network is Private, not Public

The rule above only applies on networks Windows treats as **Private**. Check the profile of your current network:

```powershell
Get-NetConnectionProfile
```

Look at **NetworkCategory**. If it says `Public`, the rule does not apply. Either mark the network as Private in Windows Settings (Network and internet > your Wi-Fi > Network profile type: Private), or, as administrator:

```powershell
Set-NetConnectionProfile -InterfaceAlias "Wi-Fi" -NetworkCategory Private
```

Replace `Wi-Fi` with the **InterfaceAlias** that `Get-NetConnectionProfile` showed. Only do this on a network you trust, such as your office or home network. Do not add the Public profile to the rule on networks like cafés or airports: anyone on that network could reach the sign-in page.

To remove the rule later, as administrator:

```powershell
Remove-NetFirewallRule -DisplayName "Document Forge"
```

The connection is plain HTTP. Passwords and documents cross the local network unencrypted, so use it on trusted networks only.

## Reaching it from outside the network (optional tunnel)

The app does not serve HTTPS itself. To reach it from outside the local network, publish it through a named Cloudflare tunnel that you have already created with `cloudflared` and pointed at a hostname of your own. With the server running, in a second PowerShell window:

```powershell
cloudflared tunnel run --url http://localhost:4850 <tunnel name>
```

People then open the tunnel's HTTPS address. Sign-in is required on every route, exactly as on the LAN. When the tunnel tells the app the browser used HTTPS, the session cookie is marked `Secure` and `Strict-Transport-Security` is sent; the caller's address in the audit log comes from the `CF-Connecting-IP` header the tunnel adds (see [Sign-in and session protection](#sign-in-and-session-protection)). Stop the tunnel with **Ctrl+C** to take the outside address down.

For trace links in Jira descriptions to point at the outside address, set it on the Jira screen (Document Forge address) or start the server with `FORGE_PUBLIC_URL` set to it.

## Changing the port

Pass a port to the start script:

```powershell
.\start.cmd -Port 4860
```

Or set it for the current PowerShell window, then start:

```powershell
$env:FORGE_PORT = '4860'
```

```powershell
npm start
```

The start script passes the port through `FORGE_PORT` because PowerShell can drop the `--` that `npm start -- --port 4860` needs. Remember to change the firewall rule to the new port.

## Finding your way around

The app uses a navy colour scheme with a faint checkered grid behind the page. Dark is the default; the sun and moon button in the top bar switches to the light theme, which keeps the same grid.

- **Stage list (left rail).** The eleven stages in order, each with its state. `[` collapses it. `Alt+1` to `Alt+9`, `Alt+0` and `Alt+-` go to stages 1 to 11.
- **Next button.** At the bottom of each stage, once it is approved (or on a stage with no approval step), a **Next: <n>. <stage>** button goes to the next stage. `Alt+N` does the same.
- **Back button.** The top bar shows **Back to <page>** on every page. It returns to the page you came from, not just the stage before. `Alt+Left` does the same.
- **Trace strip.** Select an item and press `T` (or `Enter`) to open its trace under the work: source sentence, requirement, story, component, test, Jira issue and result. `X` makes it taller and shows every card in full, `Shift+X` shows it full screen, and dragging its top edge resizes it. `Esc` clears it.
- **Source panel.** The cited sentences on the right. `]` folds it; drag its edge, or use the arrow keys on it, to resize.
- **Command palette.** `Ctrl+K` goes to any stage, finds any item and runs the actions the current page offers.
- **Waiting for a person.** The amber badge in the top bar counts open questions, answers to confirm and approvals waiting, for example "16 answers to confirm" or "25 answers needed" when some questions are still open. Choosing it opens the list, grouped by kind, each item a link.
- **Automation file list.** On the Automation stage the file list is wider and can be resized: drag its edge, or use the Left and Right arrows on it; double-click for the default width.
- `?` lists every shortcut.

**Storyboard.** **Play the storyboard** (on Governance > Agent cards, on your home page, or `#/p/<KEY>/storyboard`) shows the project as a film strip: a title frame, then one frame per stage with the role that owns it, the agent beside them, what went in and what came out (counted from the project), up to three real examples with their ids, and the human gate with who passed it and when (from the approvals in the audit log). A stage that has not run says "Not run yet" and shows what it will do, taken from its agent card, never invented figures. **Play** moves on every 6 seconds and holds while you point at or focus a frame; the arrow keys, Page Up/Down, Home and End step, and Space plays or pauses. With reduced motion set in the system, it does not play by itself. **Download slides (PowerPoint)** and **Download PDF** give the same frames as a 12-slide 16:9 deck (each download is recorded in the audit log as `storyboard.export`). Any signed-in role can open and download it; the API is `GET /api/projects/<KEY>/storyboard` and `.../storyboard/export?format=pptx|pdf` (contract in `shared/storyboard.ts`). `storyboard-example.pptx` and `storyboard-example.pdf` in this folder are exports of the VEEF project.

**Your home page (role home).** **Home**, at the top of the left rail, asks which role you play on the project. The roles come from the project itself (the agent cards and the roles questions are addressed to), never people's names, and each shows how many things wait on it. Once chosen, the page leads with **Waiting on you**: approvals at your gates, questions addressed or re-addressed to you, assumptions to confirm, conflicts, changed specification sections, tests needing a confirmed value and stories to split, urgent ones first (an item that holds go-live, or a gate the next stage waits on), each with why it is yours and a link to act. Below it: the agent that works beside you and what it drafted, and what happened recently. The browser remembers your role per person and per project; from then on, opening the project lands on your home page instead of the stage that needs attention. **Forget my role** (under **Change role**) restores the usual landing. The API is `GET /api/projects/<KEY>/home/roles` and `GET /api/projects/<KEY>/home?role=<role>`.

## The sample project, fully offline

The sample is a synthetic project, **Harborview Eligibility File Intake** (key `HEFI`), in `samples\eligibility-intake`. Every organisation, system, person and number in it is invented. It contains a BRD (version 1, and a version 2 for the change demo), a requirements and capability workbook, a prior-generation technical specification used as the template, new and legacy file layouts, a current-state draw.io flow, kickoff notes, a companion guide excerpt, and 12 recorded test runs.

1. Sign in as `admin` or `author`.
2. On the projects page, choose **Load the sample project**. This reads every sample file through the same intake as an upload.
3. Check the provider: **Settings > Model provider**. On a new install the active provider is already **Recorded replay (offline)**.
4. Open the project. Confirm the Intake gate, then run and approve each stage in turn through Documents (Understand, Quality gate, Design, Backlog, Test cases, Documents). Plan, Jira, Automation and Test progress have no model step; they open once Documents is approved.
5. On **Test progress**, use **Load the next run** or **Load all** to load the 12 recorded test runs. These buttons appear only on the sample project, and the server refuses to load the recorded runs into any other project.

In replay mode no model is called and nothing leaves the computer. Each model step is served from a recorded output when one matches; when none matches, the built-in rule engine drafts it, and every such item is labelled "Drafted by built-in rules, not a model" in the app.

The recorded model outputs for the sample ship with the app in `samples\eligibility-intake\recordings\` (57 recorded model calls). With them, every model stage of the sample replays fully offline: each step is matched to its recording by the exact request, so the sample gives the same result on every computer and nothing is drafted by the built-in rules. The integration test (`npx vitest run tests/integration`) checks this on every run.

You can also drive the whole sample from the command line, with the server running. This loads the sample, runs and approves every stage with the replay provider, and loads the recorded test results:

```powershell
node scripts/drive.ts --base http://localhost:4850 --user admin --password '<admin password>' --project HEFI --provider mock --load-sample --results
```

Add `--expect-replay` to make the script fail if any step had to be drafted by the built-in rules instead of replayed. Add `--v2` to also upload BRD version 2, approve the ripple and regenerate only what went stale.

## Choosing a model provider

An admin chooses the provider in **Settings > Model provider**, under "Which model drafts the stages". There are three.

| Provider | What it uses | When to use it |
|---|---|---|
| **Recorded replay (offline)** | Recorded outputs, then the built-in rules. No model, no network. | Demos, training, tests. This is the active provider on a new install. |
| **Claude** | By default, the `claude` command already signed in on this computer (no key stored in the app). An admin can switch "How to reach Claude" to **API key** and store an Anthropic API key. | Live runs on real (scrubbed) documents. This is the default for live calls. |
| **OpenAI-compatible or Azure OpenAI** | Any endpoint that speaks the OpenAI chat completions API, or Azure OpenAI (deployment name and API version). Base URL, model and key are set in Settings. | An enterprise endpoint, for example an Azure OpenAI deployment approved by your organisation, or a Copilot-style gateway that exposes an OpenAI-compatible API. |

To run live with Claude, an admin must select **Claude** as the active provider. Under **How to reach Claude**, **Signed-in claude command (default)** uses the `claude` command already signed in on this computer, and **API key** calls the Anthropic API with a key stored in the app instead. Check it is ready on the same page: it shows "Uses the signed-in Claude CLI ... No API key is needed." when the `claude` command answers.

The model badge in the top bar says which provider is active: **Replay · recorded outputs** in replay, **Claude (local CLI) · live, opus** when Claude runs through the command-line tool (the model name is the one set in Settings), and **Claude (Anthropic API) · live, ...** with the API key transport. It turns red with "not reachable" when the provider does not answer.

Every live result is recorded, so a project processed live can later be replayed offline. Replay matches a recording by the exact request (task, prompt version, instructions and payload); a step with no exact match falls back to the built-in rules and is labelled so.

### Where keys are stored

- API keys and the Jira token are stored in the database encrypted with AES-256-GCM. Stakeholder names, roles and organisations read from documents are encrypted with the same key. The key is the file `data\secret.key`, unless the environment variable `FORGE_SECRET_KEY` is set (see below).
- **On Windows, file permissions do not protect `secret.key`:** the app asks for owner-only access when it creates the file, but Windows ignores that, so anyone who can read the `data` folder can read the key next to the database it unlocks. Keep the key outside the data folder by setting `FORGE_SECRET_KEY` to it (32 bytes as base64), or keep the data folder on an encrypted volume (BitLocker) under your own user profile. To move an existing key into the variable, run `[Convert]::ToBase64String([IO.File]::ReadAllBytes('data\secret.key'))`, set `FORGE_SECRET_KEY` to the result for the account that runs the server, start the server once to check it, then delete `data\secret.key` and keep the value in your password manager. If the variable is set and differs from an existing `secret.key`, the server refuses to start instead of making the stored secrets unreadable.
- Keys are write-only: the browser can see whether a key is stored, never its value.
- The server's request log records method, path, status, time and user only. It never logs request bodies, cookies, headers or query strings.
- If `ANTHROPIC_API_KEY` is set in the environment, the Claude API transport uses it when no key is stored in the app. The OpenAI-compatible provider reads its key only from Settings.
- Without `FORGE_SECRET_KEY`, anyone who can read the `data` folder can decrypt the stored secrets. Keep the project folder under your own user profile.

### What leaves the computer

With replay, nothing. With a live provider, only the text of each step's prompt: the stage instructions, and the **scrubbed** source sentences and graph items the step needs. Sentences are scrubbed at intake: social security numbers, phone numbers, email addresses, dates of birth, member and subscriber ids, medical record numbers, NPIs, street addresses, labelled names, account numbers and IP addresses are masked. The original uploaded file is not kept: it is read, scrubbed and discarded, and only its size and SHA-256 fingerprint are stored. Nothing in the app re-reads or downloads it. (Folders under `data\uploads\` from earlier builds can be deleted.) The scrub report is shown on the Intake screen. Meeting transcripts are scrubbed the same way, and their speaker labels are replaced by role placeholders before anything is stored; the decision trail sends only those scrubbed sentences (see [Decisions from meetings](#decisions-from-meetings)). Text that people type into the app (answers to questions, edited or added requirements) is not scrubbed and can be included in later prompts as typed, so do not type personal data. Pattern-based masking can miss things: it catches identifiers, dates, phones, e-mails and labelled names ("Patient: ...", "Member Jane Doe", "Dr. ..."), but an unlabelled name in running text ("Call Maria Gonzalez") may remain. The Intake screen says so. Check before running a live model, which is why the data rule above still applies.

**Staff and stakeholder names (scrub profiles).** Each document version records the scrub profile it was scrubbed with. Profile 2, used for every upload since this was added, also removes the names of staff and business stakeholders: everyone the stakeholder reader finds in the file before scrubbing (authors, owners, approvers, attendees, sponsors, and names in sign-off and revision tables), plus everyone already found in the project's other documents, is replaced everywhere in the stored text by a role placeholder such as `[Staff: Enrollment Operations Manager]` (or `[Staff: Person 3]` when no role is stated), including variants such as "G. Whitlow", "Mr Whitlow" and the first name or surname on its own. Names after Owner, Author, Approver, Reviewer, Attendee, Prepared by and Sponsor labels are removed too. Names in running text are removed as well: a name followed by a role in brackets ("<first name> <surname> (QA lead)"), and a two or three word name after call, contact, ask, email, cc, per, with, from, by or to when a role, a comma or the end of the clause follows. Organisation, system and glossary names are left alone, including any name the document defines with a short form in brackets. Each version records how many staff names were replaced. If the stakeholder reader fails on a version, the version says that staff names were not removed and asks for the file to be uploaded again; a version with no scrub profile recorded is labelled "staff names not removed".

The limits, stated plainly: a name in a pattern not listed above, such as "Escalate to <name> if", is not caught; a name found only in running text is not remembered for the project's other documents; and there is no action to remove staff names from an existing version other than uploading the file again. The real names stay only in the encrypted stakeholder table on this computer, shown on **Plan > Stakeholders** to signed-in users; they are never sent to a model or written to logs or the audit log. Documents uploaded before profile 2 keep their stored text (generated items cite it), so their staff names were sent to the model as written: the source panel and **Plan > Stakeholders** say so for each such document, and uploading the file again as a new version applies profile 2. **The shipped sample is pinned to profile 1** and is labelled "This is the shipped synthetic sample. It is pinned to the earlier scrub rules so its recorded model calls replay offline; its names are invented." It is synthetic, and its recorded model calls were made with profile 1 text and are replayed by exact match, so changing its text would stop offline replay.

## The eleven stages

The stages run in order. Each one is locked until the previous gate is approved.

| # | Stage | Uses a model | What it produces | Gate |
|---|---|---|---|---|
| 1 | Intake | no | Parsed documents, type detection, outline, sentences, scrub report | "This is what I read" confirmed |
| 2 | Understand | yes | Atomic requirements with type, priority, capability and citations | Requirement set approved |
| 3 | Quality gate | yes | Scores, conflicts, duplicates, gap analysis, questions addressed to named roles | Blocking questions answered or accepted as assumptions |
| 4 | Design | yes | Capability map, components, interfaces, data elements, mappings, future-state flows, risks, glossary | Design approved |
| 5 | Backlog | yes | Epics, features, stories, sub-tasks, acceptance criteria, estimates, dependencies, INVEST check | Backlog approved |
| 6 | Test cases | yes | Positive, negative, boundary and non-functional cases | Test set approved |
| 7 | Documents | yes, for the technical specification | 31 document types rendered from the graph | Each document can be marked reviewed |
| 8 | Plan | no | Sprint plan, release plan, committed dates and the gap, critical path, RAID, RACI, stakeholders | none |
| 9 | Jira | no | CSV and Excel export, dry run, push, rollback | Confirm after a dry run |
| 10 | Automation | no | A downloadable, runnable test project | none |
| 11 | Test progress | no | Results dashboard and the readiness verdict | none |

Anything not supported by a source sentence is marked as an assumption and shown in amber until a person confirms it.

The Understand stage reads every uploaded document that states requirements. When an FRD is uploaded beside the BRD, each functional requirement is extracted as a requirement in its own right, with its own id (for example `FR-101`) and its own source sentence, even where it refines a business requirement; where the numbers or wording differ, the quality gate raises the difference.

**Watch it split (Backlog).** Choose **Watch it split** on the Backlog screen (or **See the work** on a requirement in Understand, or open `#/p/<KEY>/backlog/split/REQ-001`) to see one requirement on top and the stories behind it as cards, each with its parent chain and five readiness lights in words as well as colour: estimated, acceptance criteria (1 to 6 is green, more than 6 amber), INVEST, questions (red for an open blocking question behind it, amber when it only rests on an assumption) and tests. A line under the requirement says how it splits, and a hint appears when one story carries the whole requirement. An author or admin can regroup the work there: **Split** moves the acceptance criteria you tick to a new story under the same parent, with the same requirements and components (tests stay where they are and the toast names the ones to relink; **Undo** merges it back); dragging one card onto another, or **Merge into…**, merges two stories after showing the merged card (the second story is removed, restorable from Governance > Removed items, but its links stay with the first); **Move under…** puts a story under another feature. Each change is one entry in the audit log and nothing is regenerated by a model. The **Standard names / Epic as feature / This project's names** switch relabels the crumbs and shows, under **In Jira**, how each level reaches Jira with the project's mapping; it only previews, and **Use these names for the project** saves the level names (labels only, not the backlog) after a confirm. The API is under `/api/projects/<KEY>/split` (contract in `shared/split.ts`).

## The quality gate

The Quality gate scores every requirement, lists conflicts and duplicates, and writes questions addressed to the role that can answer them.

- **Answer, or accept as an assumption.** A reviewer, author or admin can save an answer or **Accept as assumption**. Accepting a blocking question without saying what value is assumed is allowed but counted: the stage and the readiness verdict show "N blocking questions accepted without a stated assumption" in amber, and the question can be accepted again with the assumed value written down.
- **Scores are held when the trace is wrong.** When a requirement's own issues include a wrong trace or a conflict, it is in an open conflict with another requirement, or it traces to a source id that was removed from the documents, its displayed score is held at 60 at most, with the reason and the model's own score beside it. The summary says how many were held.
- **Questions to roles nobody named.** A question addressed to a role that does not appear in any uploaded document is flagged ("This role is not named in the documents", with the closest named role when there is one). A reviewer, author or admin can send it to another role. The role chosen by the gate is kept beside the new one, and the change is in the audit log.

### Suggested assumptions

A question that has no answer, or that was accepted as an assumption without saying what is assumed, shows two aids in its form, in the trace panel and on the Quality gate:

- **What the requirements say now.** The requirements that raised the question, each with **Use this**, which puts that requirement in the box as editable text.
- **Draft a suggestion.** The model drafts a working assumption and a one-line reason. **Draft for all** on the Open questions tab does this for every such question, one after another, and can be stopped.

A suggestion is never used on its own. It is kept beside the question and changes no count, amber mark or document until a person presses **Approve and record** (or **Edit first**, then records it). The person who approves is recorded as having accepted it, the question stays on record for its role to confirm, and the audit log notes that a suggestion was drafted and by which model, never its words. A suggestion is dropped when the question is answered or removed. If the model finds nothing in the requirements to base an assumption on, it says so and the question waits for a real answer.

Only the question, why it matters, the role it is addressed to and the statements of the requirements that raised it are sent to the model. No source sentences, no existing answers and none of the question's people fields (who answered, who re-addressed) are sent; a requirement statement is sent as written. **Draft again** also sends the earlier suggestion, so the model offers a different reading. With the offline mock selected nothing can be drafted, and the app says so.

## Sharing packs and bringing replies back

**Share** (in the left menu, under the stages) turns what the Quality gate found into short documents for the people who must answer. It is not a stage and has no approval step. It opens once the Quality gate has questions; before that it says there is nothing to share yet. On the Open questions tab of the Quality gate, **Prepare pack** beside a role's **Copy message** opens Share with that role picked.

There are six kinds of pack, each for one role, party or the document's author:

- **Everything for one person** (shown first, and usually the one to send): one document for a role with all its open questions, working assumptions to confirm and decisions, each in its own section and reply table, under one reply-by date. **Prepare pack** on the Quality gate opens this one. The kinds below stay available when you want to send only one part.
- **Open questions**: the role's unanswered questions, each with why it matters and what the requirements say now. They write an answer per question.
- **Working assumptions to confirm**: questions accepted as an assumption, for the role to tick Confirm or Correct.
- **Decisions**: two requirements that disagree or say the same thing twice, for the owner to choose A, B or Neither.
- **Requirement wording**: requirements scored low with a proposed rewrite, for the author to Accept or Correct.
- **Interfaces with another party or team**: for one system owner, organisation or team at the other end of an interface, each interface with them, what the team assumes about it, and the questions for them.

**The same question is not sent twice.** A question can be on offer to more than one person: a role's own pack and the pack for the party at the other end of an interface often share questions. Once an item is in a saved pack that is not closed, the Prepare tab says so beside every other offer that holds it ("3 already in VEEF-PK-006"), and a new pack leaves it out: in the review its row starts unticked with a note naming the pack. Tick it again to send it a second time. When everything on offer is already out, the review keeps all rows ticked and says so. Closing or deleting the earlier pack puts its items back on offer. Which pack gets an item is simply whichever you save first.

**Review and edit before saving.** **Review pack** opens the pack exactly as it will be sent, laid out like the Intake document preview: the sections on the left, a search box, and the page. Click any wording to change it in place: the title, what we need from you, each reply step, every paragraph and every table cell that is not protected. A changed piece is marked *edited* and has **Restore generated wording**. Item references, the empty answer spaces and the tick choices are locked, because that is how the reply is matched back. Untick a row to leave that item out. Set the reply-by date (five working days ahead unless you change it), the sender's role and an optional line from the sender. Nothing is saved or downloaded until you press **Save pack** or **Save and download Word / PDF**; leaving with unsaved changes asks first. A saved pack's **Preview and edit** opens the same page (read only for viewers) and saves the changes to the same reference.

**Sending is up to you.** The app never sends email. From the packs list, download the pack as Word, PDF or Excel, **Copy email** (subject and body), **Open in mail app** (your mail app opens with the email filled in; attach the file by hand, a mail link cannot carry one) or download a ready **.eml** file. A pack names roles and parties, never people, and holds only the items it lists.

**Bringing a reply back.** **Import reply** takes the returned Word or Excel file (up to 10 MB) or the reply email pasted as text (up to 200 KB). The returned text is treated as data only: it is never sent to a model and nothing in it is run. Answers are matched by their reference: in a file by the reference column of the reply table (rows can be reordered or deleted; ticks in Word check boxes, ☒, [x], struck-out choices and the like are read); in pasted text by a reference at the start of a line ("Q-02: …"), so a numbered line alone is not taken as an answer. Text that matches no item is listed for you to place by hand.

Nothing is recorded until you review the rows. Each row shows the item, what is on record now and what came back, and says when the item was answered, reworded or removed since the pack was made. Rows with a warning, an existing answer or a blank reply start unticked. Enter who replied (a name or a role) and press **Record selected answers**: a question is answered with the reply and a note of the pack reference, recorded under your name (who replied is kept with the reply record on this machine, not in the answer text, so it never appears in a generated document); an assumption is confirmed with the assumed value or replaced with the correction; a wording change replaces the requirement's statement (author or admin only). An answer given in the app after the pack was made is never replaced unless you tick **Replace the answer on record**. The PDF is a fillable form: each answer box can be typed into and each choice picked from a small list in Adobe Reader, a browser or Preview, then saved and sent back, and a filled PDF is imported the same way as Word or Excel. A PDF that was printed, scanned or flattened has no form fields left, so paste its answers as text instead. A decision on a conflict is recorded as the answer to the question that conflict raised. A decision with no such question, and a confirmation about an interface, are shown for you to act on but not recorded: settle those in Understand or Design. A reviewer, author or admin can prepare packs and record replies; a viewer can read and download them.

## Plan: sprints, dates, critical path and stakeholders

Plan has no model step and no approval. It is computed from the approved backlog every time it opens, and **Sprint settings** changes the sprint length, capacity, velocity and start date (a new project starts sprints on the first Monday after the day it is created).

- **Sprints.** Stories are placed in dependency order. Ready work comes first: a story waiting on an open question or an unsettled conflict (or on a story that is) is sequenced after ready work. A story that needs a delivery from another party on a stated date starts no earlier than the first sprint after that date. Cutover work goes in the last sprint, and stories that retire or switch off the old route, or whose acceptance needs time after go-live, sit in an **after go-live** lane in hypercare instead of a sprint.
- **Calendar.** Working days are Monday to Friday, less US federal public holidays on their observed dates and a year-end break from 24 December to 1 January. A sprint with holidays is planned to proportionally fewer points, and integration testing, acceptance testing and go-live skip the same days.
- **Committed dates and the gap.** Dates the source documents commit to (for example a cutover deadline or a retirement date) are listed with the sentence and document they come from and whether the plan meets them. When the plan misses one, a paragraph states the gap in weeks and the options. The API returns these as `targets` and `gap` on `GET /api/projects/<KEY>/plan`.
- **Dependencies (the critical path view).** The critical path is the heaviest chain of linked stories in which every story has zero slack and that ends in the last build sprint: the chain that sets go-live. Only when no linked story has zero slack does the screen fall back to "the longest chain" and say how much slack its first story has. The view draws the chain as a lane you can step along or play with **Play the path**, ranks the other chains below it, shows each story's slack (how many sprints it could slip, with everything waiting on it, before the last build sprint moves), and states what sets go-live: "Go-live on <date> is set by STO-nnn (title) in sprint N, which waits on STO-nnn." Every story card has a what-if: slip it or pull it in and see what moves, whether go-live moves, and which sprints would go over capacity. A what-if is never saved. The Plan screen, the Dependencies view and the Sprint Plan and Release Plan documents all use the same analysis (`shared/depgraph.ts`), so they name the same chain and the same slack; the `criticalPath` field of `GET /api/projects/<KEY>/plan` comes from the same analysis.
- **Long poles (what holds go-live).** Plan > Long poles ranks the open blocking questions (open, or only accepted as an assumption) and the dated deliveries from other parties that stories in a sprint wait on, by how much schedule each one holds: least slack first, then most points waiting. Each card says who the question is for, how many stories and points wait on it, and the latest date it can be answered (or arrive) without moving go-live. Its "Answered by" slider steps through sprint starts; the sprint track and the go-live line show where go-live lands, red with "+N sprints" when it moves, with the stories that move and any sprint pushed over capacity. **Copy summary** copies one sentence for a status email. Sprints, not days: every figure comes from the planner and the same what-if as the Dependencies view (`shared/depgraph.ts`), worked out on the server (`GET /api/projects/<KEY>/plan/long-poles`, contract in `shared/longpole.ts`), and nothing is saved. Blocking questions that no story in a sprint rests on are listed under "Not on the plan" with the reason.
- **Stakeholders.** The people and roles named in every uploaded document (sign-off and revision tables, attendee lists, authors, owners and approvers), each with where they are mentioned. Names are captured at intake, before scrubbing, and stored encrypted on this computer; see [What leaves the computer](#what-leaves-the-computer). For a project whose documents were uploaded before names were captured, **Read names again from a file** on this tab takes the original files and fills the table (author or admin; only names and roles are kept). The same can be done from PowerShell with the server running:

```powershell
node scripts/backfill-stakeholders.ts --base http://localhost:4850 --user admin --password '<admin password>' --project HEFI --sample
```

Use `--dir <folder of the original files>` instead of `--sample` for another project. Names are never printed.

## Documents produced

Every document is a view of the project graph, so an edit to an item shows up in every document that uses it. Each document can be edited block by block (edits are kept and marked "edited"), saved as a version, compared with earlier versions and exported. There are 31:

- **Specification (6):** Technical Specification; Non-Functional Requirements; Security and Privacy Assessment; Glossary; Gap Analysis; Open Questions Log.
- **Design (8):** High-Level Design; Low-Level Design; Interface Control Document; Data Dictionary; Source-to-Target Mapping; Process Flows; Component Inventory; Dependency Map.
- **Planning (5):** Work Breakdown Structure; Sprint Plan; Release Plan; RAID Log; RACI Matrix.
- **Testing (4):** Test Strategy; Test Plan and Test Cases; Requirements Traceability Matrix; User Acceptance Test Plan.
- **Release (4):** Operations Runbook; Cutover and Rollback Plan; Release Notes; Training and Change Plan.
- **Scrum (4):** Definition of Ready and Done; Scrum Events; Status Report; Stakeholder Update.

The Technical Specification is built from the template: when a `spec-template` document (the prior-generation spec) is uploaded, its headings become the outline, and each section is tagged **Carried**, **Changed** or **New** against it. Without a template a built-in outline is used.

**Compare generations.** From the specification card in the document library, or the bar above the open specification, **Compare generations** shows each section twice: the current generation (the template's own text for that section) underneath and the next generation (the drafted section) on top, with one handle across the whole list to slide between them (drag it, or use the arrow keys on the slider). Each next-generation section keeps the tag and change note it was drafted with, lists under **Why it moved** the requirements it rests on with the source sentence each came from, and shows the open or only-assumed questions behind it as amber chips. A section the template does not have says so, and template sections nothing was drafted for are listed as dropped. **Side by side** shows the two generations in columns instead (always, on a narrow screen). Beside it, **Changes only** lists the changed, new and dropped sections with a **Copy** button each and **Copy all changes**, which put plain text on the clipboard ready to paste into Word. Without a spec template there is no current generation; the view says so and still shows the next generation and the changes list. It reads `GET /api/projects/:key/generations/tech-spec` (contract in `shared/generations.ts`); nothing is sent to a model.

**Refresh documents.** On the Documents screen, a banner says how many documents changed since their last saved version, and **Refresh documents** opens a page in three parts. *What will change* compares every document with its last saved version and lists the changed ones with counts (added, changed, removed) and the reasons, each a link to the item: an edited item, an answered question, an accepted flow change, an approved change ripple, a stage approved again, or a person's edit in the document. When most documents were never saved, it leads with **Save a starting version of every document**. When a drafted Technical Specification section was written before an item it draws on changed (a requirement it derives from or cites, a question one of those requirements raised, or a flow they feed), that section comes first: **Mark for re-drafting** marks only those sections out of date with the reason, then the Documents stage is run for the marked sections only and approved as usual. A section a person edited is not overwritten; its re-draft is offered as a proposal. Meeting notes or a companion guide uploaded after the Quality gate was approved are listed as new input: reopen and run the Quality gate, then refresh. *Create new versions* saves a new version of every changed document in one step, with an optional note; it waits while a needed re-draft is open unless **Save without waiting for the re-draft** is ticked, and it never runs or approves a stage itself. *Changes by document* lists each refresh (latest first) and, for each document, "v3 → v4", the reasons and every change with its section, a green, amber or red mark and the before and after text, with filters, **Expand all**, and the **change report** as Word, PDF or Markdown. The day in the Status Report and Stakeholder Update headings is ignored when comparing, so a new day alone is not a change; a sprint or due date passing is, and is listed as "The calendar moved on". Viewers can read everything here; authors and admins create versions.

All 31 documents were rebuilt after two rounds of independent review. What that means for a reader:

- **Plain language and real ids.** Sentences are written for the business reader, and every item is named by its real id (`REQ-008`, `STO-091`, `TC-0225`), so a reader can find it in the app.
- **Amber for what is not settled.** Conflicts and open questions are drawn as amber boxes in the app, Word and PDF, never stated as fact.
- **Documents agree.** Facts that several documents state (which requirements are security or privacy requirements, which data elements hold personal or health data, which systems are built, where a data element comes from and goes to, the working position of a question) come from one shared source (`server\src\docs\facts.ts`), so the specification, the NFR document and the security assessment cannot disagree.
- **Reference results are never shown as verified.** One rule, shared by the dashboard and every document, decides what a result is evidence of. The sample's shipped results are a reference run, and results that went through the generated reference validator are kept apart; neither is a run of the delivered system. While only the reference run exists, the documents say so (for the sample: "Reference run: 240 of 245 executed, 236 passed; no real run recorded yet.") and show individual cases as "Not run (reference result: passed)", never as verified.
- **Contradicted drafted text is corrected.** In the Technical Specification, a drafted sentence that the current requirements contradict is replaced when the document is rendered, and each replacement is listed in "Appendix F: Changes to the Drafted Text". Stored text and human edits are never changed.
- **Amber rows have a legend.** In PDF exports, a table with amber rows carries a line under it saying what amber means.

Export formats:

- **Word (.docx)** for every document: title page, a contents page with page numbers and links, and "Page X of Y" footers.
- **PDF** for every document: contents pages with the real page number of each heading, each entry linked, and PDF bookmarks for every heading.
- **Markdown** for every document: a linked contents list at the top.
- **Excel (.xlsx)** for the tabular documents (Data Dictionary, Source-to-Target Mapping, Requirements Traceability Matrix, Work Breakdown Structure, Component Inventory, RAID Log, RACI Matrix, Sprint Plan, Test Plan and Test Cases, User Acceptance Test Plan, Open Questions Log, Glossary): one sheet per table with filters, plus an **About** sheet that indexes the sheets. Some sheets carry extra columns that are too long for a page.
- **draw.io** for Process Flows, with the swimlanes kept.
- **Whole package (.zip)**: on the Documents screen, **Download the whole package (.zip)**. It holds every document as Word and Markdown, Excel for the tabular ones, the flows as draw.io (all flows in one file and one file per flow), and an `INDEX.md` that lists every file with a one-line description. PDF is not in the package; download each document's PDF from its own page.

Layout of Word and PDF:

- **US Letter by default.** Set `FORGE_PAGE_SIZE` to `a4` before starting the server for A4: `$env:FORGE_PAGE_SIZE = 'a4'`.
- **Wide tables on landscape pages.** A table marked wide, or with more than 8 columns, goes on a landscape page with the heading and short lead-in before it. A column with a unit (days, hours, points, %) shows "5 days" in Word, PDF and Markdown and stays a number in Excel.
- **Diagrams as pictures.** Mermaid diagrams are drawn as pictures fitted to one page, and a heading or short paragraph is never left alone on the page before a diagram. Drawing uses a headless Chromium through Playwright; when it is not installed, or a diagram takes too long, the export falls back to the diagram's step table or its source in an appendix rather than failing. `FORGE_DIAGRAMS=off` turns drawing off.
- **Short documents are compact.** The Status Report and the Stakeholder Update get a title block on page one instead of a cover and contents page, so the status report fits on one page; its overall status box is drawn in red, amber or green.

Export speed: the first Word export of the largest sample document (the HEFI Test Plan and Test Cases) took 17 to 30 seconds when measured, and a full package download for VEEF took 50 seconds. Word layout runs in worker threads so a large export does not hold up other requests. `FORGE_EXPORT_WORKERS` sets how many (0 to 8; 0 lays out in the main thread; by default one fewer than the processor count, at most 4). Exports are cached by content, so the second download of an unchanged document is immediate. `FORGE_DOCX_ESTIMATE_LIMIT` (a number of paragraphs and table rows) skips the page-number estimate above that size; Word then fills the contents page numbers when the file is opened.

## Removing items

Anything in the graph can be removed: a requirement, story, test, risk, question and so on. Remove is soft. The item keeps its id and history, and **Restore** puts it back with the status it had.

- **See what else goes first.** Before removing, the app lists the items linked below it. Items that would be left with no other parent, requirement or story (for example the stories and tests that exist only for that requirement) are ticked. You can untick any of them. Items that keep another link stay.
- **What counts.** A removed item drops out of every count, the dashboard, the plan, the documents and the Jira export. A child you kept shows "parent removed". The **Removed** list shows who removed what, when, why and what went with it.
- **Re-running a stage.** When you run a stage again, an item the model proposes that matches a removed one stays removed. Its id is never reused, and nothing new is hung under it. The run summary says how many stayed removed.
- **Jira.** Removing an item never deletes anything in Jira. If a removed item was already pushed, the Jira check names its key so you can remove it in Jira or use Jira rollback.
- **Other things you can delete.** A saved test run (reviewers, authors and admins; the dashboard recomputes), a saved document snapshot, and a source document with all its versions. A source document cannot be deleted while a live item cites it, and the primary BRD or FRD cannot be deleted while live requirements exist. Remove those items first.
- **Accounts.** Accounts are disabled, not deleted, so the audit log keeps who did what. An admin cannot disable their own account or the last active admin.
- **Audit.** Every remove, restore and delete is in the audit log with who, which ids and the reason. Document text and names are not logged.

## Jira

Document Forge targets **Jira Cloud**. There are two routes: import a CSV file yourself, or push through the REST API.

### Route 1: CSV import (no API token needed)

1. On the **Jira** stage, check the summary, then choose **Download CSV** (or **Download Excel**, which adds an import guide sheet and a hierarchy check sheet).
2. In Jira, open the target project. Check it has the work types the file uses (by default Epic, Story, Sub-task, and Test if tests are included).
3. Open **Settings (cog) > System > External System Import > CSV**. Project admins can also use **Import work items** from the project's create menu.
4. Upload the CSV file. It is UTF-8 with a comma delimiter. Choose the existing project as the destination.
5. On the field mapping step, map **Issue ID** to **Work item ID** and **Parent** to **Parent**. This keeps the hierarchy: every parent row comes before its children. Map every **Labels** column to Labels.
6. Map **Story Points** to whichever field your project has ("Story Points" or, in team-managed projects, "Story point estimate"). Leave **Sprint** unmapped unless sprints with those names already exist.
7. If the file has test rows, map the column **Outward issue link (Tests)** to an issue link: in Jira Cloud choose **Map to a link type**, then **tests**; in Data Center choose the link type **Tests**. It holds the Issue ID of the story the test checks, so each test is linked to its story. The link type must already exist (an admin adds it under Issue linking); if your site has no Tests link type, choose **relates to**. This column has not yet been tried on a real Jira importer; check the first import by hand.
8. Run the importer's validation, then import. Keep the import log: it lists the key Jira gave each Issue ID.
9. Compare the result with the "Hierarchy check" sheet in the Excel file.

How the hierarchy is written: the parent epic is not imported by default (its epics carry a `parent-epic-<id>` label). Features become Story-level items labelled `feature`, and their stories sit under the epic with a `feature-<id>` label, because Jira does not nest a story under a story. A Test is a standard work type, so it cannot be a child of a Story: test rows have no Parent and are linked to their story through the issue link column instead, with the label `tests-<story id>` kept as a fallback. Sub-tasks whose title is shared by another sub-task in the file name their parent story in the Jira summary, for example "Unit test (STO-014 Validate header)"; the backlog item keeps its own title. Importing the same file twice creates the issues and the links twice. The Excel import guide repeats these notes for your project.

Before you download, the **Check** step lists every warning, grouped, with the item ids as links. The banner turns amber ("Passes with N warnings") when there are any. Jira allows one parent per issue, so for an item with two parents in the backlog the check says which parent the file uses and why (the parent linked first, or the one a person chose). An author or an admin can pick the other parent; the choice changes only what is sent to Jira, never the backlog, and the next download and dry run use it.

### Route 2: REST push

1. An admin opens **Settings > Jira** and enters the **Jira site** (for example `https://your-team.atlassian.net`), the **Account email** and the **Jira API token** (create one in your Atlassian account settings). The token is stored encrypted and is write-only. The site must start with `https://`. Plain http is refused because the API token would travel unencrypted; the only exception is a site on this computer (`localhost`, `127.0.0.1` or `[::1]`), such as the bundled fake Jira. The audit log records the old and new site address, and only that the email or token changed, never their values.
2. Optional: for test steps in **Xray Cloud**, store the Xray client id and secret; for **Zephyr Scale Cloud**, store the Zephyr Scale API token.
3. On the Jira stage, use **Test the connection**. It checks the credentials, the project and the work types. Opening the **Push to Jira** tab does not test the connection by itself; it shows the last result from this browser tab, or "Not tested yet".
4. Review the **Field mapping** (work type per level, custom field ids for story points and acceptance criteria) and choose **Save mapping**.
5. Choose **Run a dry run**. Nothing is written to Jira. It lists every item as create, update or skip, with warnings.
6. Choose **Push N changes to Jira** and confirm. Only authors and admins can push. A dry run expires after 30 minutes; run it again if it has.
7. **Re-pushing is safe.** Every pushed issue carries the label `forge-<KEY>` and a `forge` issue property. Items unchanged since the last push are skipped, changed ones are updated, and only new ones are created. If the local link table is lost, the next dry run finds the issues again by label.
8. **Test links.** A test case is created as its own issue and linked to its story with a **Tests** link (or **Relates** if the site has no Tests type), the test being the issue that "tests" the story. A re-push does not add the link again.
9. **Rollback.** **Roll back the last push** deletes the issues that push created (children first), removes the test-to-story links it made, and restores the fields it changed. Anyone who can run a dry run can preview it; only a **reviewer or an admin** can confirm it, so the author who pushed is not the only one deciding. A push that wrote nothing (every item already matched) does not count as the last push. It never deletes sub-tasks someone else added. Zephyr Scale has no delete endpoint, so its test cases are listed for you to archive by hand.
10. **Audit.** Connection tests (who, when, the result), dry runs, refused dry runs (who, when, and why, for example the role or a missing token), pushes, refused pushes, rollback previews and rollbacks are recorded in the audit log. Tokens are never written there.

### Try it safely with the bundled fake Jira

The fake Jira is a small local server that behaves like Jira Cloud for the calls Document Forge makes. It is strict where Jira is strict, so it catches what real Jira would reject. It listens on `127.0.0.1` only, so it must run on the same computer as Document Forge.

Its default projects are `FRG` and `DEMO`. The sample project's Jira key is `HEFI`, so start it with that project (in a second PowerShell window, from the project folder):

```powershell
node --disable-warning=ExperimentalWarning server/src/jira/fake-server.ts --project HEFI
```

`npm run fake-jira` also works but creates only `FRG` and `DEMO`; then set the project key in the Jira field mapping to `FRG`.

Then, in **Settings > Jira**, use site `http://127.0.0.1:4899`, any email, and the API token `fake-token`. The fake keeps everything in memory: stop it and its issues are gone. Its own pages `http://127.0.0.1:4899/__state` (everything it holds) and `POST /__reset` help when checking a push.

**Not verified against a real Jira site.** The REST push, re-push and rollback were built from Atlassian's published API specification and verified against the bundled fake Jira only (connection test, mapping, dry run, confirm, idempotent re-push and rollback). No real Jira credentials were available, so no dry run has been made against a real site. Xray and Zephyr Scale were tested against local fakes only. Data Center and Server editions are not supported.

## The automation project

The **Automation** stage generates a test project from the graph: Playwright tests (file, API and UI), Cucumber features (one per capability), a reference validator built from the data dictionary, seeded test data generators, a push script and a CI workflow.

**Which tests are complete.** A file test is marked complete only when the rule it exercises is the one its title and expected result name, the outcome it asserts (accepted or rejected, and the reason) agrees with the expected result, and its generated data really exercises the boundary named (a stated record count is generated in full). Every other test is still generated, as a skipped test that says what it needs: a sample file, a confirmed value, an endpoint or page selectors. Manual tests are listed, not scripted. A test whose outcome depends on a value still marked to be confirmed, or that rests on an open conflict, is generated as "Scripted, needs a confirmed expected value". A complete test that can only assert accept or reject, because the reject reason is still to be confirmed, carries "Reject reason not asserted: to be confirmed". In the sample this gives 16 complete tests out of 245 (11 of them without the reject reason asserted) and 11 that need a confirmed expected value. The stage list, the Automation screen and the dashboard use the same count. The generated project for the sample was installed and run: Playwright 16 passed and 162 skipped, Cucumber 16 of 16 scenarios passed.

1. Choose **Download project (.zip)** and unzip it to a folder of your own.
2. In that folder, install and run (Node 22.18 or later):

```powershell
npm install
```

```powershell
npm run test:file
```

```powershell
npm test
```

`npm run test:file` runs the file tests against the reference validator, so they pass before the real system exists. `npm run test:bdd` runs the Cucumber file scenarios. API tests are skipped until you set `BASE_URL`; UI tests stay `test.fixme` until selectors are filled in (`TODO: selector` in the page objects) and need `npx playwright install chromium`. The generated `README.md` and `AUTOMATION-STATUS.md` list every test case and what it still needs. To test the real intake, replace the body of `sut()` in `src/sut.ts` and set `FORGE_SUT_MODE=system` (or `DEFAULT_SUT_MODE` in `src/sut.ts`). Until then, pushed results are marked as reference validator runs: the dashboard lists them but leaves them out of the readiness verdict.

3. Push the results back to Document Forge (see the next section for the token):

```powershell
$env:FORGE_URL = 'http://192.168.1.50:4850'
```

```powershell
$env:FORGE_TOKEN = '<ingest token>'
```

```powershell
npm run report:push
```

Reports are written to `reports\playwright.json`, `reports\junit.xml` and `reports\cucumber.json`. The push script sends Playwright JSON (or JUnit if there is no JSON) and Cucumber JSON.

## Getting test results in

Results are matched to test cases by a `TC-nnnn` id in the test title, tag or class name. Accepted formats: JUnit XML, Playwright JSON and Cucumber JSON, up to 25 MB per report.

1. **Upload.** On **Test progress**, choose **Record results**, then upload one or more report files. Reviewers, authors and admins can do this. Manual and UAT results can be entered on the same screen.
2. **Watched folder.** Copy report files into `data\inbox\<PROJECT KEY>\`, for example `data\inbox\HEFI\`. The folder is created when the project's upload token is issued; for a project whose token was issued by an earlier build, create it by hand. The server checks it every 5 seconds. Ingested files move to `processed\`; files that cannot be read move to `failed\` with an `.error.txt` beside them.
3. **POST with a token.** Each project can have one ingest token. On **Test progress > Record results**, in the **Automatic delivery** section, an admin or author presses **Issue upload token**; the token is shown that once, so copy it straight into the pipeline's secret store. Opening the page never issues a token. Only admins can replace it (**Rotate token**). Send the report as the request body with the header `x-forge-token`:

```powershell
Invoke-RestMethod -Method Post -Uri 'http://192.168.1.50:4850/api/ingest/HEFI?label=Nightly%20run' -Headers @{ 'x-forge-token' = '<ingest token>' } -ContentType 'application/xml' -InFile '.\reports\junit.xml'
```

Use `-ContentType 'application/json'` for Playwright or Cucumber JSON. The optional query parameters are `label` and `ranAt` (an ISO date and time). A wrong token and an unknown project key give the same "missing or wrong" answer.

**Reference run.** The sample's shipped results are labelled as a reference run. The progress screen says: "These results are the shipped reference run of the sample, not a run against your system. They show how the dashboard works and are not evidence for sign-off." The verdict starts "Reference run:" and can never be "ready" on reference results. The first real run uploaded for planned tests replaces the reference run in the figures.

The dashboard shows execution over time, results by capability and by requirement, flaky and blocked tests, defects and orphans, and the readiness verdict: one sentence answering "Can we ship?", with each exit criterion (tests executed, pass rate, open critical and high defects, must-have coverage, flaky tests, blocking questions accepted without a stated assumption) and its evidence. A failed test with no defect logged counts as an open defect of its priority until a defect is raised or it passes. The thresholds are shown under the verdict; an admin or author changes them with **Exit criteria > Change** (percentages from 0 to 100, counts of 0 or more). Each changed value is written to the audit log with its old and new value, and the verdict is worked out again at once.

A requirement whose tests all pass but which is in an open conflict, or rests on an open question, shows **Passing, but unconfirmed** in amber, on the dashboard and in the coverage map. It does not count as proven for must-have coverage until the question is answered or the conflict settled.

**Test wall.** For a screen in the team room, choose **Test wall** at the top of **Test progress** (or open `#/p/<KEY>/progress/wall`). Every test case is one small square, grouped by capability and coloured by its latest result: green passed, red failed, amber blocked, grey not run, half green and half red flaky, a hollow square skipped. A pass that rests only on the shipped reference run of the sample, or on the reference validator, is drawn hatched and never green. The verdict at the top is the dashboard's own sentence, so the two screens never disagree. Below it, the change line says what moved since the results day before the latest one, for example "Since 14 Dec: 12 more passed, 2 newly failed.", and a ring marks each square that changed. Choose a square to see its last run, the failure or blocking message, and its stories and requirements. **Full screen** hides the rest of the app and, with **Cycle** on, moves to the next capability group every 8 seconds (it holds while you point at the squares; Escape leaves). The wall checks for new results every 15 seconds while it is on screen, and squares that changed turn over to their new colour. Any signed-in role can open it.

## When the BRD changes (version 2)

1. Open **Change** for the project. Choose **Choose a file** and upload the new version of the primary document. For the sample, choose **Use the sample's version 2** (shown only on the sample project). (You can also upload a new version from Intake with **New version**.)
2. The new version is compared sentence by sentence with the current one. A **ripple** is proposed: which requirements were added, changed or removed, and every item downstream that goes stale (stories, tests, documents, linked Jira issues), each with the path that made it stale.
3. Nothing changes until an author or admin chooses **Approve the ripple** (or **Dismiss**).
4. After approval, **Regenerate only what is stale** re-runs only the affected stages, in order, for the stale items only. You review and approve each stage before the next one runs. Items a person has edited are never overwritten: the regenerated version is shown side by side with the human one for someone to accept or dismiss.
5. Once every affected stage has been regenerated and approved, the ripple shows **Applied**, with the time. The Change screen then shows **What was regenerated** (what each stage's run did), the live text of each changed requirement as it reads now, and a **Check by hand** list: items the regeneration did not change but that may no longer read true. These are found by fixed checks: an item whose source was removed, a figure that does not match the new version, an item that still states the old value, plus parents of changed items, components shared with unchanged stories, questions a person already answered, and existing stories that may overlap a new or reworded requirement. Open each one and confirm it.

### Bringing in another document

The same steps work for every other intake document, not only a new BRD. On **Change**, choose **Bring in another document** and drop a file (meeting notes or a transcript, an FRD or requirements sheet, a companion guide, a file layout, a current-state flow or a spec template), or choose **Use a document already uploaded**. The app suggests what the file is and which existing document it is a new version of; you can change both. The file goes through the normal intake upload (type detection, names of people removed before anything is stored).

The app then works out what the document can change and opens the change, with one step after another:

- **A new version of a BRD, FRD or requirements sheet**: the ripple, shown on the change, then **Regenerate only what is stale**.
- **Meeting notes or a transcript**: the meeting is read for the decision trail straight away (the model only with a live provider), and its proposals are shown on the change to accept or dismiss there.
- **A document a stage reads**: a step to reopen, run and approve each stage that reads it. Understand reads a new FRD or requirements sheet; the Quality gate reads companion guides and meeting notes; Design reads requirements sheets, file layouts, current-state flows and companion guides; Documents reads the spec template (a new Technical Specification generation).
- **Always last: Refresh documents**, which saves a new version of every document that changed, the Technical Specification included, with the changes listed document by document.

Each step shows its real state, read from the project: a step done elsewhere in the app (a stage approved on its own screen, a proposal accepted on the decision trail) shows done on the change. Opening a change never changes anything. **Affected documents** lists the documents the change reaches; those marked *expected* are the documents built from a stage that has yet to run, until the refresh can show the real list. Every change is listed in the **Change history** with the ripples.

## Decisions from meetings

Upload a meeting transcript on **Intake**: a Teams or Zoom `.vtt` or `.srt` file, or a `.docx` or `.txt` made of "Name: words" turns. It is detected as **Meeting notes**. Cue numbers and timings are removed, but each sentence keeps who said it and when. Speaker labels are captured as staff names before scrubbing and replaced everywhere in the stored text by `[Staff: <role>]` when the person's role is known from the project's documents, otherwise by a numbered `[Speaker 1]`, `[Speaker 2]` that stays the same for that person across the project's meetings. Then open **Decisions** in the left rail (Intake links to it once a meeting is uploaded) and choose **Read meetings**. The decision trail proposes, each with the sentences that support it, the speaker placeholder and time, a confidence and how it was found: answers to open questions, changed requirement values (shown as a before and after), assumptions confirmed, and points the meeting left open as new questions for a named role. It aims to be precise rather than plentiful: a sentence must say it was settled ("we agreed", "decided", "confirmed", "going with"), a changed value must be in the same kind of unit as the requirement's, and a question reopened later in the same meeting is not answered. Nothing changes until an author or admin chooses **Accept** (the text can be edited first) or **Dismiss** (with an optional reason); a proposal is never made twice and a dismissed one never returns. Accepting goes through the same steps as answering a question or editing a requirement by hand, so the audit log records it, an edited requirement whose wording a person has changed since is refused, and **Documents changed: refresh them** links to **Documents > Refresh documents**. Any role can read the trail. A meeting uploaded before staff names were removed, and the pinned sample, are listed but not read: upload the file again so staff names are removed first.

What leaves the computer: with replay, nothing; the built-in reader runs on this computer and matches sentences by shared words, numbers and units. With a live provider, one model call per meeting (task `decisions@1`) sends the scrubbed meeting sentences with speaker placeholders and times only, the project's questions with the role each is addressed to, and the requirements that share words with the meeting. No speaker name, file name or user name is sent.

## Traceability and the review package

**Traceability**, in the left rail, shows every requirement with the sentence it came from, the stories that build it, the test cases that prove it and its current status, and lists what is missing. It is worked out from the project each time it opens; nothing is typed in and nothing is kept up by hand.

- **What is missing.** Five counts, each a button that filters the page: requirements with no story, requirements with no test, stories with no test, stories that trace to no requirement, and tests that verify no requirement. A story with no test of its own whose requirement is covered by a test is counted and marked as such. A count is "Not known yet" until the stage that would fill it has run.
- **Matrix, Stories, Holes, Review packages.** The matrix has one row per requirement; select a row and press `Enter` or `T` for its whole chain. `#/p/<KEY>/traceability?item=REQ-012` opens the page at that row.
- **What is counted.** Requirements in scope. Won't-have requirements, stated assumptions and obligations on other parties are listed in "Left out of the counts, and why", so the first figure is lower than the number of requirements on other screens (on the sample: 105 counted, 10 listed apart, 7 Won't have, 122 in all).
- **Tested** means every test of the requirement passed in a real run and the value it checks is agreed (the same rule as the RTM document's "Verified"). **Accepted** means every acceptance (UAT) test of the requirement passed in a real run. **No data** means none of the requirement's own tests (or acceptance tests) has a real result; it is never shown as 0. The sample's shipped reference run and reference validator results are set aside and never counted. Accepted can be ahead of Tested, because Tested also needs the expected value to be agreed.
- **Build review package** (author or admin) downloads a dated zip for an auditor: `Traceability-matrix.xlsx` (matrix, stories, holes, what is left out, approvals, definitions), a review in Word and PDF (totals, holes with reasons, definitions, stage approvals, source documents with version and SHA-256, and what changed since the previous package), `audit-log.csv` (the project's audit entries, without failed sign-ins or network addresses, whoever builds it) and `manifest.json` with the SHA-256 of every file. Each package is recorded (number, date, counts, the manifest's hash) and listed under **Review packages**; the zip itself is not kept. Building one is in the audit log.

How this differs from what was already there: the coverage map on **Test cases > Coverage** is a heat map by capability and counts the sample's reference run when there is no real run; the **RTM** document is a document, by requirement only. Traceability is live, also reads from the story side, counts real results only, and produces the dated, hashed package. All three take the stories and tests of a requirement from the same code, so those counts agree.

API: `GET /api/projects/<KEY>/trace-links` (the shared links every figure below is counted from), `GET /api/projects/<KEY>/trace-matrix`, `POST /api/projects/<KEY>/trace-matrix/packages`.

## Review gates

**Plan > Review gates** lists the reviews by other teams that the work will need (compliance, privacy, security, legal, database and vendor), why, and the latest date each request must go in.

- **Suggestions, with the words that caused them.** Built-in word lists are matched against each requirement, its source sentence and its stories (title, description, acceptance criteria). Every suggestion quotes the sentence with the trigger words marked. No model is used. A suggestion counts as a request only after a reviewer, author or admin presses **Confirm**; **Dismiss** asks for a reason; **Add a review** records one the rules missed. If the text of a story changes after a decision, the row returns to "Suggested" with a note, and the page says how many need checking again.
- **Lead times are yours to set.** They are not in the source documents. Every review type starts at 10 working days, the same number on purpose, as a **placeholder**. Until an author or admin saves a number for a type (under **Lead times**), that number and every date worked out from it are marked "placeholder" on the page, in the CSV and in the copied summary. Saving a number, even the same one, confirms it. 0 to 250 working days.
- **Dates.** A review is taken to be needed before the sprint that builds the story starts. **Request by** is that sprint's start date moved back by the lead time in the plan's working days (Monday to Friday, less US federal public holidays and 24 December to 1 January). A story that is not in a sprint has no date. A date already behind us says so.
- A review type can be switched off for a project; the page then says how many confirmed items are hidden. New review types cannot be added in this version.
- **Copy summary** and **Export CSV** take the list elsewhere. The app sends no email, writes nothing to Jira, and does not know whether a request was sent.

API: `GET /api/projects/<KEY>/gates`, `GET .../gates/export.csv`, `PUT .../gates/types/<id>`, `POST .../gates/flags`, `POST .../gates/flags/bulk-confirm`.

## Objectives: delivery against the business objectives

**Objectives**, in the left rail, reports how far each objective stated in the BRD has got, in the BRD's own words.

- **Finding objectives.** The current version of every BRD and FRD is read for a section headed Objectives, Goals, Business outcomes or Success criteria; each table row, list item or sentence under it is offered as an objective with its source sentence, and its measure when the table has one. No model is used. Each is a suggestion until an author or admin confirms it is an objective, or marks it as not one (with a reason). An author or admin can add one by hand; it is labelled as added by a person.
- **Tying requirements to objectives.** A requirement whose own source row names the objective's id is tied to it ("Stated in the source"). Others are suggested by the words they share, shown beside each suggestion as a strong or weak match. A suggestion is **never counted** until a reviewer, author or admin confirms it. A requirement tied to no objective is listed under **Requirements tied to no objective**.
- **The figures**, for the requirements tied to one confirmed objective (Won't-have and removed requirements are left out):
  - **In the backlog**: at least one story builds the requirement.
  - **Built**: every story of the requirement has a Jira issue that was in a Done status when Jira was last read. Not built: at least one story was in another status. Otherwise no data. Build status comes only from **Read build status from Jira** (reviewer, author or admin), which reads the status of the issues this project pushed and changes nothing in Jira. This read has been tested against the bundled fake Jira and a stand-in only, not a real Jira site.
  - **Tested** and **Accepted**: as defined under [Traceability](#traceability-and-the-review-package), from the same shared links.
  - Each figure is given as counts ("4 of 9 built, 2 not built, 3 no data"), never as a percentage, and reads **No data** when there is none; it is never shown as 0. An objective with no requirement tied to it shows no figures.
  - Every figure is a button that lists the requirements behind it, with their stories, tests and Jira keys.
- **Still open** lists, per objective, the requirements with no story, no test, tests failing or not run, an open question or conflict behind them, or not built.
- **Export** (Word, PDF or Excel) carries the same figures, the definitions, the requirements tied to nothing, and the decisions people made (objectives marked as not an objective, stated links removed, each with its reason).
- Decisions are kept by the objective's own id (such as OBJ-1) or by its wording, so they survive a new version of the BRD; a card says when the wording changed.

API: `GET /api/projects/<KEY>/objectives`, `GET .../objectives/export?format=docx|pdf|xlsx`, `POST .../objectives`, `POST .../objectives/<id>/decide`, `POST .../objectives/<id>/links`, `POST .../objectives/<id>/links/bulk-confirm`, `POST .../objectives/jira-status/read`.

## Questions: the open-question queue, with age

**Questions**, in the left rail, lists every question the project is waiting on, for the person who has to answer: who is asked, since when, whether anyone has actually asked them yet, and which stories wait for the answer. It is worked out from the project each time it opens. Nothing is typed in, no model is used, and the page records nothing itself except the follow-up time.

- **Whose questions?** Choose a role, or all roles. The page starts on the role you chose on your home page. `#/p/<KEY>/questions?role=<role>` opens one role's questions; `?view=role|section|list` groups them by role, by the section of the source document they came from, or in one list; `?item=Q-07` opens at one question.
- **Age, and what the data can prove.** The clock starts on the day the question was written in this project (by the quality gate, or added by a person). That is not the day the matter first came up in the business, and the page says so. Age is counted in **working days** of the plan's calendar (Monday to Friday, less US federal public holidays and 24 December to 1 January), with the start date beside every figure; a question raised today is 0. Dates are days of the server's local calendar.
  - **Re-addressed:** the age keeps running, and a second figure, "with this role since", starts on the day it was handed over.
  - **Accepted as an assumption:** not settled, so the clock keeps running, shown as "Assumption to confirm".
  - **Answered:** the clock stops and the question leaves the list. No time-to-answer figure is shown anywhere.
  - **Reopened** (an answer was removed): a new spell starts that day, with a note of when it was first raised.
  - **Written again under a new id** by a later run of the quality gate: it starts from that day, because the app cannot prove it is the same matter. The page says when the quality gate last ran again.
  - **Not recorded:** when the change history of a question has a gap, or its creation date is unreadable, the date reads "Not recorded" and the age "Not known". It is never guessed and never shown as 0.
- **Asked, or never asked.** Each question shows the share pack it is in, when that pack was prepared and last exported, and its reply-by date. Only a pack addressed to the question's current role counts. The app sends nothing, so it says "prepared" and "exported", never "sent". A question in no pack says "Not in a pack yet. The owner may not have seen it."
- **What it holds up.** The stories the plan holds back for the answer: the same rule, the same stories, the same slack and the same latest safe answer date as **Plan > Long poles**, taken from one shared calculation. Only a blocking question that is open or only assumed holds work. Other questions say "Not blocking: no work is held" and how many stories they relate to. Documents may also call a question blocking when it touches a must-have requirement; this page uses the plan's rule only.
- **Follow-up time is yours to set.** No time to answer was agreed in the source documents, so none is implied. "Follow up after 5 working days" is a **placeholder** until an author or admin saves a number (1 to 60), and it is marked as a placeholder on the page, in the CSV and in the copied summary until then. It compares the time with the current role, so a role that has just been handed a question starts at 0. The mark reads "Follow up", not "late".
- **Roles and sections, never people.** Questions are grouped by role or by source section, and roles are listed alphabetically. There is no figure, ranking or average per person, and names of people the project knows are replaced by their role. An old question can mean its owner has too much to answer, or was never asked. It is not a measure of a person.
- **Answer** opens the same answer box as the trace strip (reviewer, author or admin); **Prepare a pack for this role** opens Share. **Copy summary** and **Export CSV** take the list elsewhere.
- Your home page shows one line for the chosen role ("3 questions wait on this role. The oldest has been open 12 working days.") that opens this page.

How this differs from what was already there: the **Quality gate** lists questions by requirement for the analyst; **Share** prepares packs; **Home** lists what waits on a role without dates; **Long poles** covers only blocking questions behind planned stories. Questions is the one list for the answerer, adds age and "asked or not", and links to each of the others instead of repeating them.

API: `GET /api/projects/<KEY>/question-queue`, `PUT .../question-queue/follow-up`, `GET .../question-queue/export.csv?role=`, and `GET /api/projects/<KEY>/question-holds` (the shared calculation of which questions hold which stories).

## Who waits on whom: the dependency map and slip alerts

**Plan > Who waits on whom** (`#/p/<KEY>/plan?tab=waits`) is one picture of what waits on what: stories on stories, stories on other organisations, systems and roles, on their dated deliveries, and on unanswered questions. Each link says where it comes from. When something that other work waits on moves later than the saved plan, the page shows an alert and writes the message; a person sends it. No model is used.

- **What a party is.** The documents name systems, roles and outside organisations. They do not say which team builds which story, so the map shows what waits on what, grouped **by epic** or **by system**, never teams and never people.
- **Where each link comes from**, in words and with a shape:
  - **Stated in the source:** a source sentence, or a requirement taken from one, says so (a dated delivery, a dependency in the RAID log that cites a sentence, an obligation on another party). The sentence is quoted.
  - **Drafted by a stage:** the backlog stage's dependencies between stories. No source sentence states them.
  - **Held by a question:** the story's requirement raised a blocking question that is open or only assumed (the plan's rule, the same as Long poles and Questions).
  - **Suggested:** worked out by a rule (the components two stories build depend on each other across systems; a story's interface has another party at one end; a requirement's sentence names another requirement with words such as "depends on" or "after"). A suggestion is **never counted and never raises an alert** until a reviewer, author or admin confirms it; **Dismiss** asks for a reason. If the text behind a decision changes, the link returns to "Suggested" with a note.
  - **Added by a person:** a link to a story, to an organisation, system or role (never a person's name), or to a delivery with a date, with a reason.
- **The plan does not read this map.** Slack, the critical path and go-live come only from the plan, so they always equal **Plan > Dependencies** and **Long poles**. A link confirmed or added here is counted in the map and its alerts but does not reorder sprints. Where such a link has its waiting story in the same sprint as, or earlier than, what it waits on, the page says so, and an author or admin can **Add to the backlog** to make it a dependency the plan uses. One pair of stories is counted once.
- **The baseline.** Nothing is compared until an author or admin presses **Save the plan as the baseline**. Opening the page never saves one, and the first visit says there is nothing to compare with yet. The newest baseline is the one compared with.
- **What a slip is.** Alerts are only about items that other work waits on:
  - a story now in a sprint that **ends later** than its sprint in the baseline (or no longer in a sprint), when that matters to a story waiting on it: the waiting story also moved later, is now in the same sprint or an earlier one, or the moved story has no slack left;
  - a dated delivery whose date is later than in the baseline;
  - a blocking question that now holds a story it did not hold in the baseline, or whose latest safe answer date has passed;
  - after **Read dates and status from Jira** (reviewer, author or admin; one read when the button is pressed, never in the background, nothing written to Jira): a due date later than at the baseline, a due date after the story's sprint, or a story not Done after its sprint ended;
  - the sprint calendar itself changed (one alert for the plan, saying how many waited-on stories now end later and earlier; each story that ends later and matters to a waiting story still gets its own alert, so a later start date can raise many at once).
  A story nothing waits on never raises an alert. A move that leaves every waiting story unaffected is listed under "Moved, but nothing that waits on it is affected". Moves to an earlier date and suggestions never alert.
- **An alert says** what moved, from when to when, who waits (the stories, with their epic and system), whether go-live moved and how much slack is left, and what to do next. **Copy message** copies the same text. The app sends no email and no chat message.
- **Acknowledge** (reviewer, author or admin) is recorded in the audit log with the role. An acknowledgement stands while the item stays where it was acknowledged and the same work waits on it; the alert opens again when it moves to another sprint or date, or when the set of work waiting on it changes. A story that moves away and comes back to exactly the same sprint cannot be told apart from one that never moved.
- **Where alerts show.** A count on the tab, a count beside **Plan** in the left rail, and a line on your home page. The page reloads after a change made in the same browser tab and has a **Reload** button; it does not watch for other people's changes.
- **In short.** Under the baseline, at most three sentences: what has moved since the plan was saved, what the most work waits on, and what to do next.
- **Overview and List.** The **Overview** is the waiting board. It has no boxes and no arrows:
  - **What holds up the most work:** one row for each thing that work waits on (a question, a story, a dated delivery, an organisation, system or role), the one with the most stories waiting first, with its full title and a bar. The count is the stories that wait on it directly through counted links, the same figure the List gives for that item. Rows are never summed by the role a question is addressed to, and a role or organisation named in a row is where the work waits, not who is at fault. The first 8 rows show; **Show 20 more** adds the rest.
  - **What each epic is waiting for** (or each system, with **By system**): one card for each epic, with one line for each thing its stories wait on: answers to questions, a role, organisation or system, stories in another epic. Each bar is the share of the card's stories that wait on it; one story can wait on more than one thing, so the lines do not add up. A card also says how many of its stories wait on other stories in the same epic, how many wait on nothing, how many alerts are inside, and how many suggestions it has (never in a bar or a count).
  - Opening a row, a line or a card title leads to the items and to the sentence behind each link; Escape goes back up. Everything is a button, so the keyboard and a screen reader reach all of it.
  The **List** holds the same links as a table with filters. **Export CSV** has one row per link.

How this differs from what was already there: **Plan > Dependencies** analyses story-to-story dependencies (chains, critical path, slack, what-if) and stays the only source of those figures; **Long poles** ranks questions and dated deliveries by the schedule they hold; the **Dependency Map** document is a printed view. This page adds the other kinds of waiting, the evidence behind each link, suggestions, the saved baseline and the alerts.

Not verified: the Jira read against a real Jira site (tested with a stand-in only), and a screen reader.

API (under `/api/projects/<KEY>/wait-map`): `GET /`, `GET /alerts`, `GET /baselines`, `POST /baselines`, `POST /links`, `POST /links/add`, `POST /links/bulk-confirm`, `PUT /links/<id>/date`, `POST /alerts/ack`, `POST /jira/read`, `GET /export.csv`.

## Process flows, draw.io and Visio

Future-state flows are exported as draw.io files: **Download draw.io** on the Design screen, the draw.io format of Process Flows, or the whole package zip.

**Impact pins.** On the Design screen each future-state flow carries numbered pins: the stories, components, interfaces, mappings, open questions and risks that come from the requirements behind the flow, sorted into four trays (Business, Technical, Config, IRAD). Steps have no links of their own (the design stage links requirements to the whole flow), so a pin on a step is only a suggestion: the item shares rare words with the step's label, sits in the step's lane (a component's system, an interface's source or target, a question's role), or is the same kind of work (receive, validate, transform, load, acknowledge, error handling). An item goes on a step only when one step clearly beats the others; otherwise it stays on pin 0, the whole flow. Each item says why it sits where it does. A pin is amber when an item on it has no source sentence behind it. A reviewer, author or admin can move an item to another step, to the whole flow, or set it aside as not about this flow, and reset it to the suggestion; each move is recorded in the audit log by item id. If the flow is redrawn and the chosen step is gone, the item goes back to its suggestion. To get the pins in draw.io, add `&pins=1` to the Process Flows draw.io export (`/api/projects/<key>/documents/process-flows/export?format=drawio&pins=1`): each pinned step gets a numbered circle with the items as its tooltip, pin 0 sits beside the flow's title, and the four trays are listed under the flow. Without `pins=1` the file is the same as before.

**Change a flow by typing (talk to the diagram).** Under each future-state flow on Design > Flows, an author or admin types the change in plain words ("Add a check for duplicate files after the file is received, in the Gateway lane", "drop the manual review step") and presses **Propose**. The flow is redrawn as a proposal: added steps green, removed steps red and dashed, changed steps amber, with one line per change (untick any you do not want), anything not understood in amber, steps the change would cut off, the documents that would change and source sentences that use the new wording. Nothing changes until someone presses **Accept**; the flow is then saved as a human edit (audit action `flow.edit`) and the Process Flows and High-Level Design documents, the draw.io export and the impact pins show the new version. Only five kinds of change exist: add a step, move a step to another lane, send a step somewhere else, rename a step and remove a step (its predecessors are joined to its successors). With a model connected, the model reads the request (task `flowedit`, sent only the flow's steps and the request, never names of people); with the offline mock, or when no model answers, a plain-words reader handles "rename X to Y", "add X after Y in the Z lane", "add X between Y and Z", "move X to the Z lane", "send X to Y" / "X goes to Y instead of Z" and "remove X". The proposal says which one read it. A proposal made before the flow last changed cannot be accepted; make it again. The offline preview (`VITE_MOCK=1`) cannot make proposals.

To get a Visio file:

1. Open the `.drawio` file in the draw.io desktop app or at diagrams.net.
2. Choose **File > Export as > VSDX**.
3. Open the `.vsdx` file in Visio.

Document Forge does not write `.vsdx` itself. Do not rely on Visio opening `.drawio` files directly; use the export above.

Intake reads `.drawio` and `.vsdx` files as source documents: shape text and connectors, and for draw.io files the swimlane each shape sits in. Generated flows are exported to draw.io with their lanes. The drawing's exact positions are not kept. For a project whose diagrams were uploaded before lanes were kept, read the lanes again with the server running (author or admin; nothing is sent to a model):

```powershell
$s = New-Object Microsoft.PowerShell.Commands.WebRequestSession; Invoke-RestMethod -Method Post -Uri http://localhost:4850/api/auth/login -WebSession $s -ContentType 'application/json' -Body '{"username":"admin","password":"<admin password>"}' | Out-Null; Invoke-RestMethod -Method Post -Uri http://localhost:4850/api/projects/HEFI/flows/reread -WebSession $s
```

With no files attached it uses the diagram files that older versions kept under `data\uploads\`; otherwise attach the original `.drawio` or `.vsdx` files in the form field `files`.

## Data, backup and reset

Everything lives in the `data` folder in the project folder, unless you start the server with `--data <folder>` or set `FORGE_DATA_DIR`:

| Path | What it is |
|---|---|
| `data\forge.db` | The database: users, projects, the graph, documents, runs, recordings, Jira links, results, audit log |
| `data\secret.key` | The 32-byte key that encrypts stored API keys, the Jira token and stakeholder names (not created when `FORGE_SECRET_KEY` is set) |
| `data\first-run-credentials.txt` | First-run passwords. Delete it once the passwords are changed. |
| `data\uploads\` | Only in data folders from earlier builds, which kept original uploads here. Current builds do not keep uploaded files; the folder can be deleted once any old diagrams have had their lanes read again (see [Process flows](#process-flows-drawio-and-visio)). |
| `data\inbox\` | The watched folders for test reports |

**Backup:** stop the server, then copy the whole `data` folder. Always keep `forge.db` and `secret.key` together (or, with `FORGE_SECRET_KEY`, keep the variable's value safe): without the key, stored secrets cannot be decrypted and must be entered again.

**Reset:** stop the server and rename or delete the `data` folder. The next start creates an empty database, a new `secret.key` and four new accounts. To reload only the sample, load it again; the server also accepts a reset that deletes and reloads the sample project.

## Running the tests

Unit tests (Vitest; no server, no model and no internet needed). 1,601 tests in 128 files pass; with no file filter this run also includes the 6 integration tests below:

```powershell
npx vitest run
```

`npm test` runs the same command.

Integration tests only: the sample is loaded and every model stage is replayed from its 57 recordings by exact request match, with nothing drafted by the built-in rules. 6 tests pass:

```powershell
npx vitest run tests/integration
```

Type check of the server code:

```powershell
npm run typecheck
```

End-to-end browser tests (Playwright). Build the web app first; the tests start their own server on port 4878 with a temporary data folder. Set `FORGE_WEB_DIST` to another build folder to test a build without touching `web\dist`. 81 tests pass:

```powershell
npm run build
```

```powershell
npm run e2e -- --trace off
```

The end-to-end run needs a Playwright Chromium. If it is missing, install it with `npx playwright install chromium`. The Playwright suites inside generated automation projects are skipped when `BASE_URL` is not set; they are not part of these runs.

## Test packs

`test-docs\` holds three more synthetic VA community dental payer packs. The payer details, systems, file names and figures in them are invented. Each has a README and an answer key (`ANSWER-KEY.md`) that are never uploaded.

| Folder | Project on the build computer | Notes |
|---|---|---|
| `01-eligibility-enrollment-feed` | `VEEF`, VCDP Eligibility Enrollment Feed | Has a BRD version 2 for the change flow |
| `02-claims-encounter-outbound-feed` | `VCEF`, VCDP Claims Encounter Outbound Feed | |
| `03-provider-network-directory-feed` | `VPDF`, VCDP Provider Directory Feed | BRD as PDF, current-state flow as draw.io |

Each pack was processed end to end with live model calls through the Claude command-line tool, using `scripts\run-pack.ts`. That script uploads the files, then runs **and approves every gate automatically**. In those runs no person reviewed any gate: treat their output as an unreviewed draft. With the server running:

```powershell
node scripts/run-pack.ts --base http://localhost:4850 --user admin --password '<admin password>' --key VEEF --name "VCDP Eligibility Feed" --dir test-docs/01-eligibility-enrollment-feed --file BRD-eligibility-feed-modernization-v1.docx=brd --file FRD-eligibility-feed-v1.docx=frd --v2-file BRD-eligibility-feed-modernization-v2.docx
```

Add one `--file name=type` for each further file. `--provider mock` replays instead of calling the model, and `--through <stage>` stops early.

## Troubleshooting

**"Port 4850 is already in use."** Another program, or another copy of Document Forge, is using the port. Find it:

```powershell
Get-NetTCPConnection -LocalPort 4850 -State Listen
```

The `OwningProcess` column is the process id. Stop that program, or start Document Forge on another port (see [Changing the port](#changing-the-port)).

**Claude is not available, or "not logged in".** Check the command answers:

```powershell
claude --version
```

If it is not found, install it with `npm install -g @anthropic-ai/claude-code`. If it says you are not signed in, run `claude login` in PowerShell on this computer, as the same Windows user that runs the server. **Settings > Model provider** shows the result of the same check. When a model step fails, the app offers replay, built-in rules or the settings page instead of stopping.

**A second device cannot connect.**
1. Open the address on the server computer itself first. If that fails, the server is not running.
2. Check the device is on the same network, not guest Wi-Fi or mobile data.
3. Check the address is the Wi-Fi or Ethernet one from the banner, not a virtual adapter.
4. Check the firewall rule exists and the network profile is Private (see [Reaching it from another device](#reaching-it-from-another-device)).
5. Type `http://`, not `https://`. The app does not serve HTTPS.

**Jira is unreachable.** Use **Test the connection** on the Jira stage; it says which step failed. Check the site address starts with `https://`, the email is the one the token belongs to, and the token has not been revoked. Behind a company proxy, the server may not be able to reach Atlassian: the Jira client uses Node's built-in `fetch` and sets no proxy of its own, and this has not been tried behind a proxy. For the fake Jira, check it is running and the site is `http://127.0.0.1:4899`.

**"The web app has not been built yet."** Stop the server, then:

```powershell
npm run build
```

## Folder map

| Folder | What it holds |
|---|---|
| `server\src\index.ts` | Entry point and the start banner |
| `server\src\app.ts`, `db\`, `auth\` | The web server, database, accounts, sessions and encryption |
| `server\src\routes\` | The HTTP API, one file per area |
| `server\src\intake\`, `scrub\` | Reading documents, swimlanes, and masking personal data (scrub profiles) |
| `server\src\stakeholders\` | Reading people and roles from documents before scrubbing, the encrypted stakeholder table, reading names again |
| `server\src\providers\` | Claude, OpenAI-compatible and Azure, and recorded replay |
| `server\src\pipeline\`, `evals\` | The stages, the built-in rules, change ripples, and the evaluation set |
| `server\src\graph\` | Trace and coverage |
| `shared\tracelinks.ts`, `server\src\tracelinks\` | The shared links (requirement to source sentence, stories, tests, tested, accepted, holes) that Traceability, Review gates and Objectives all count from |
| `shared\holds.ts`, `server\src\holds\` | Which questions hold which stories, with slack and latest safe answer date: the one calculation Questions, Who waits on whom, Long poles and Home agree on |
| `server\src\questionqueue\`, `waitmap\` | The question clock, queue and export; the map's link rules, parties, baseline, slips, messages and the Jira due-date read |
| `server\src\tracematrix\`, `gates\`, `objectives\` | The review package; review rules, dates and decisions; objectives, links, figures, the Jira status read and the report |
| `server\src\docs\`, `export\` | The 31 documents, the shared facts they state (`facts.ts`), and Word, PDF, Markdown, Excel and draw.io export |
| `server\src\plan\` | The sprint planner, the holiday calendar, committed dates from the sources |
| `server\src\jira\` | Jira export, push, rollback, Xray and Zephyr Scale, the fake Jira, and research notes (`RESEARCH.md`) |
| `server\src\automation\`, `results\` | The generated automation project, report ingestion and the dashboard |
| `shared\types.ts` | Types shared by server and web |
| `shared\depgraph.ts` | The dependency analysis (chains, slack, critical path) that both the server and the Dependencies view run |
| `web\` | The browser app (React and Vite); see `web\README.md` |
| `samples\` | The Harborview sample project; see `samples\README.md` |
| `test-docs\` | Three more synthetic test packs with answer keys |
| `scripts\` | `drive.ts` (drive a project through the pipeline), `run-pack.ts` (run a test pack, approving every gate), `backfill-stakeholders.ts`, `export-recordings.ts`, `check-package.ts` |
| `tests\` | End-to-end, integration and web navigation tests (unit tests sit beside the code) |
| `docs\` | Demo script, backlog of cuts, and the brief for contributors |
| `data\` | Created on first start; not in source control |

## Words the app uses

| Word | What it means here |
|---|---|
| **Ripple** | What happens when a new version of the BRD is uploaded: the app compares it sentence by sentence with the previous version, finds the requirements that changed, and follows the links from them to every design item, story, test and document that depends on them. The ripple shows that list before anything is changed. |
| **Stale** | An item, or a document, built from a requirement that has since changed. It is kept as it was and marked "stale: source changed" until it is regenerated or a person confirms it still holds. |
| **Replay** | Running a model step from a recorded output instead of calling a model. The top bar then shows **Replay · recorded outputs**: no model is called, nothing leaves the computer and the result is the same every time. |
| **Scrubbed text** | The text of a source document after personal data (names with a label, member ids, dates of birth, phone numbers and so on) has been replaced by placeholders at intake. Only scrubbed text is shown, stored and sent to a model. |
| **INVEST** | A check on every story: Independent (depends on two other stories at most), Negotiable (describes an outcome, not an implementation), Valuable (says who benefits, "so that"), Estimable (has an estimate), Small (8 points or less; larger stories are split before sprint planning) and Testable (at least two acceptance criteria). |
| **Waiting for a person** | The amber badge in the top bar, for example "16 answers to confirm": open questions, questions accepted as an assumption, requirements resting on an assumption, and stages waiting for approval. Choosing it opens the list, each item a link. |
| **Reference run** | The results shipped with the sample (and, kept apart, results from the generated reference validator): not a run of the delivered system. Labelled "Reference run" on the dashboard and in documents, never counted as verified, and replaced by the first real run. |
| **Hole** | On Traceability: a link that should exist and does not: a requirement with no story or no test, a story with no test or no requirement, a test that verifies no requirement. |
| **Review package** | The dated zip built on Traceability for an auditor: the matrix, the review, the audit log and a manifest with a SHA-256 for every file. |
| **No data** | Nothing has been recorded that could answer the question (no real test result, no status read from Jira). Shown in words, never as 0 or 0%. |
| **Review gate** | A review by a team outside the sprint (compliance, privacy, security, legal, database, vendor) that must be asked for ahead of the sprint that needs it. |
| **Lead time, placeholder** | How many working days a review team needs. Not in the source documents: the starting 10 days is a placeholder, marked as such until an author or admin saves a number. |
| **Request by** | The latest date to ask for a review: the start of the sprint that builds the story, moved back by the lead time in working days. |
| **Objective** | A business objective stated in the BRD or FRD, kept in its own words with its source sentence. |
| **Stated link, suggested link, confirmed link** | How a requirement is tied to an objective: named in the source itself; proposed by shared words and not counted; or confirmed by a person and counted. |
| **Built, Tested, Accepted** | Built: every story's Jira issue was Done at the last read. Tested: every test passed in a real run and its expected value is agreed. Accepted: every acceptance (UAT) test passed in a real run. |
| **Open since, with this role since** | On Questions: the day the current open spell of a question started (the day it was written in the project, or the day an answer was removed), and the day it reached the role it waits on now. Counted in working days of the plan's calendar. "Not recorded" when the history cannot prove a date. |
| **Follow-up time, placeholder** | On Questions: after how many working days with a role a question is marked "Follow up". Not agreed anywhere in the sources: the starting 5 days is a placeholder, marked as such until an author or admin saves a number. It is not a service level. |
| **Holds up** | A story is held by a question when its requirement raised a blocking question that is open or only accepted as an assumption: the plan's rule, used alike by the planner, Long poles, Questions and Who waits on whom. |
| **Baseline** | On Who waits on whom: the plan as a person saved it (each story's sprint, delivery dates, question holds, go-live). Slips are measured against the newest baseline. Never saved by opening a page. |
| **Slip, slip alert** | Something other work waits on that now comes later than in the baseline: a story in a sprint that ends later, a delivery with a later date, a question that newly holds a story. Shown in the app with a message to copy; the app sends nothing. |
| **Stated, drafted, suggested, added** | Where a link on Who waits on whom comes from: stated in a source sentence; drafted by the backlog stage with no sentence behind it; suggested by a rule and not counted until a person confirms it; or added by a person with a reason. |
| **Party** | On Who waits on whom: an outside organisation, a system or a role that work waits on. Never a team and never a person: the documents name neither. |
| **Critical path** | The heaviest chain of stories that wait on each other in which every story has zero slack and that ends in the last build sprint: a slip on any of them moves go-live. Only when no linked story has zero slack does the app show "the longest chain" instead. |
| **Rests on an assumption** | A requirement, or a story or test made from it, whose rule depends on a blocking question that is still open or was only accepted as an assumption, or on two requirements that conflict. Its tests can pass and it still shows "Not ready" until the question is answered. |
