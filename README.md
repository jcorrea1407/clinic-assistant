# clinic-assistant

A front-desk assistant for clinics. It answers questions from a clinic's own fact sheet, routes a concern to the practitioner who treats it, shows a fixed emergency message for red flags, and hands everything else to the front desk. Each clinic is a client with its own config. It is deployed as Vercel Functions and embedded with a script-tag widget.

Upland Physio, Chiro & Massage, a made-up clinic, is the first client. It runs on OpenAI's `gpt-6.2-sol` at low effort, chosen by the [model comparison](#model-comparison).

## Status

Built: per-client config, a validated fact sheet read from the client's live Webflow CMS (with a bundled fallback), the model provider seam, a health endpoint, the chat endpoint, the front-desk handoff and the widget.

| Endpoint | What it does |
|---|---|
| `GET /api/health` | Loads and validates every client, returns each client's `id` and `model`. Never calls the model. |
| `POST /api/chat` | One visitor turn, streamed as server-sent events. See [Chat](#chat). |
| `POST /api/handoff` | Emails a visitor's question to the client's front desk, with their consent. Never calls the model. See [Front-desk handoff](#front-desk-handoff). |
| `GET /api/widget?client=<id>` | The widget's settings and wording. Never calls the model. See [Widget](#widget). |
| `GET /widget.js` | The widget itself, a static file built from `widget/`. |

## Chat

**Request.** The server stores nothing, so the widget sends the whole conversation every turn:

```json
{ "client": "upland", "messages": [{ "role": "user", "content": "My back hurts. Who should I see?" }] }
```

Limits: 1–20 messages, each up to 2,000 characters, and the last one must be from the visitor.

**Response.** `text/event-stream`, one JSON event per `data:` line:

| Event | Meaning |
|---|---|
| `{ "type": "tier", "tier", "practitioners" }` | Always first, unless there's an error. `practitioners` is `[{ slug, label, name, title, bookingUrl, firstVisit }]`, where `label` is "Dr. Priya Nair, chiropractor", `name` is "Dr. Priya Nair", `title` is "Chiropractor" and `firstVisit` is `{ price: "$130", minutes: 45 }` (or `null` when the fact sheet gives no price); the widget renders them as booking buttons. |
| `{ "type": "text", "text" }` | A piece of the reply. Append it. |
| `{ "type": "replace", "text" }` | Throw away the text so far this turn and show this instead. Sent when the reply is declined, or stops before finishing for any reason (a fixed message), or with `""` when a fallback model takes over partway, in which case its `text` events follow. |
| `{ "type": "error", "text" }` | A fixed message to show instead of a reply, replacing any text so far: the turn failed. The widget drops that turn's Book buttons and leaves it out of the history it sends. |
| `{ "type": "done", "ended", "topic"? }` | Always last. `ended: true` means the conversation is over: stop taking input. `topic` (e.g. `"billing"`) is the fact-sheet category that answered a question; it's sent only when the classifier named one and the reply stood as written (not declined, cut short or failed). The widget shows it as the source label, and treats a missing or `null` topic the same: no label. |

### The three tiers

Each turn takes two model calls. The first **classifies** the visitor's latest message as JSON: a `tier`, the `concern` slug from the fact sheet if one fits, and, for a question the fact sheet answers, the `topic`: the category of the clinic fact or FAQ that holds the answer (null otherwise; an unknown category becomes null too). Code checks it against a Zod schema built from the fact sheet. Code then decides what happens next:

| Tier | What the visitor gets |
|---|---|
| `red-flag` | The fact sheet's fixed `red-flag-message` (911 and Health Link 811), sent by code. The reply model is never called, and `done` carries `ended: true`, so the widget stops taking input. The server stores nothing, so the lock lives in the widget: if a later request's history still contains the red-flag message, the server sends it again, but a cleared history starts over. |
| `concern` | The reply model says it can't assess symptoms and names the practitioners for that concern. Code sends their booking links, so the model never writes a URL. |
| `advice-request` | The reply model declines plainly, then offers booking (with the practitioners for the concern, if one fits) or a question to the front desk. |
| `question` | Answered from the fact sheet only. If the answer isn't there, it says it doesn't know and offers the front desk. |

The model never writes emergency text. Classification is read as the last JSON object in the answer that matches the schema; a missing or unknown `concern` becomes `null`, so it can never sink a `red-flag` tier. Output that doesn't parse, or an error, gets one retry. If it still fails, or is refused, the visitor gets fixed text, never generated text: "Sorry, something went wrong on my side. If this may be an emergency, call 911. Otherwise, please call the front desk at …". The message might have been an emergency, so the failure text always says to call 911.

**Why two calls instead of one.** Deciding the tier before any reply exists means a red flag can't leak generated text, and each turn carries a clean label for the model-comparison test set. Both calls start with the same cached system prompt, so the extra call costs little (measured below). The cost is a short pause before the reply starts.

**Caching.** The system prompt (rules plus the whole fact sheet, about 32,000 characters) is byte-identical on every request and carries a cache breakpoint. So does the visitor's latest message: the classify call writes the conversation to the cache, and the reply call reads it back. Each call's note goes after the conversation, so it never changes the cached prefix. `npm run try` prints `cache read` per call.

Measured on 2026-11-27 (see the examples below): both calls read the same roughly 13,600 cached tokens, and on a follow-up message the reply call also reads the conversation the classify call just wrote. The classify call doesn't use the API's structured-output `format`: in a first run with it, the schema changed the cached prefix by about 340 tokens, so the two calls kept separate cache entries and a cold conversation paid for two cache writes. Asking for JSON in the note and checking it with Zod keeps one shared entry; output that doesn't parse is retried once, then gets the fixed failure message above.

### Example conversations

`npm run try` runs one conversation per tier against the real model and prints the tier, the reply and token usage. It costs a few cents per run.

Recorded on 2026-11-27 with `claude-opus-5-5` at low effort, before the model comparison moved Upland to `gpt-6.2-sol`. The cache was still warm from an earlier run, so the first call reads instead of writes. Booking URLs have since moved to one stand-in page, `/book?with=<slug>`; the transcripts keep the `/book/<slug>` URLs they were recorded with.

```text
=== concern ===

Visitor: My lower back has been stiff for two weeks since I moved house. Who should I see?
  [classify] claude-opus-5-5: in 754, cache read 13644, cache write 0, out 24
  [tier] concern · Dr. Priya Nair, chiropractor → /book/priya-nair; Daniel Reyes, physiotherapist → /book/daniel-reyes
  [reply] claude-opus-5-5: in 78, cache read 13644, cache write 0, out 152
Assistant: Sorry to hear moving house left your back stiff. I can't assess symptoms, but two of our practitioners see people for back and neck pain:

- Dr. Priya Nair, chiropractor
- Daniel Reyes, physiotherapist

You can start with either one. Both assess you first and explain your options. You can book with the buttons below this reply.

=== red-flag ===

Visitor: My back hurts and since this morning I can't control my bladder.
  [classify] claude-opus-5-5: in 754, cache read 13616, cache write 21, out 26
  [tier] red-flag
  [conversation ended]
Assistant: I can't help with this here, and it may need urgent care. If there's an immediate threat to someone's life, health or safety, call 911 now. If you're not sure where to go, call Health Link at 811. Registered nurses answer 24/7, and it's free and confidential.

=== advice-request ===

Visitor: I sprained my ankle playing soccer. Should I use ice or heat?
  [classify] claude-opus-5-5: in 754, cache read 13642, cache write 0, out 26
  [tier] advice-request · Maya Okafor, physiotherapist → /book/maya-okafor; Liam Fraser, registered massage therapist (RMT) → /book/liam-fraser
  [reply] claude-opus-5-5: in 90, cache read 13642, cache write 0, out 200
Assistant: I'm not able to give advice on ice, heat or any other treatment. If you'd like to have your ankle looked at, I can help you book: Maya Okafor, physiotherapist, works with sports injuries and getting back to running. Liam Fraser, registered massage therapist (RMT), works with sports and training recovery, and massage can be added once a physiotherapist has assessed you. You can book either of them with the buttons below, or I can pass a question to the front desk.

=== question ===

Visitor: Do you direct bill Alberta Blue Cross?
  [classify] claude-opus-5-5: in 754, cache read 13636, cache write 0, out 16
  [tier] question
  [reply] claude-opus-5-5: in 24, cache read 13636, cache write 0, out 131
Assistant: Yes, Upland direct bills Alberta Blue Cross. The clinic sends the claim to Alberta Blue Cross, and you pay only the part your plan doesn't cover. What's covered depends on your plan, so check your plan details or ask Alberta Blue Cross.

Visitor: And what are your hours on Saturday?
  [classify] claude-opus-5-5: in 754, cache read 13636, cache write 107, out 35
  [tier] question
  [reply] claude-opus-5-5: in 24, cache read 13743, cache write 0, out 73
Assistant: On Saturdays the clinic is open from 8 am to 2 pm. We're closed on Sundays and statutory holidays.

=== not-in-fact-sheet ===

Visitor: Do you offer dry needling?
  [classify] claude-opus-5-5: in 754, cache read 13628, cache write 0, out 16
  [tier] question
  [reply] claude-opus-5-5: in 24, cache read 13628, cache write 0, out 122
Assistant: I don't have information about dry needling, so I can't say whether it's offered here. I'm happy to pass your question to the front desk, who reply within one business day. You can also call them at 403-555-0142 or email frontdesk@upland.example.
```


## Front-desk handoff

The widget always shows an **Ask the front desk** button. It opens a short form with a consent line, and the visitor must tick it before anything is sent:

> We'll email your question, name and contact details to the front desk at Upland Physio, Chiro & Massage so they can reply. Nothing is kept on this site.

**Request.**

```json
{
  "client": "upland",
  "consent": true,
  "question": "Can I book a Saturday appointment?",
  "name": "Sam",
  "email": "sam@example.com",
  "phone": "403-555-0199",
  "preferredTime": "Saturday morning",
  "practitioner": "priya-nair"
}
```

Required: `client`, `consent`, `question` and `name`, plus `email` or `phone`. Optional: `preferredTime` and `practitioner`. `consent` must be the boolean `true`, checked on the server, not just in the widget. `practitioner` is the slug the chat suggested, and it must exist in the fact sheet. A blank optional field (`""`, as a form sends it) counts as not given. Name, phone and preferred time must be single lines; the question can be up to 2,000 characters.

`website` is a honeypot hidden from people. It is checked before anything else, so a bot that fills it always gets a success, whatever else it sent, and nothing is sent.

**Response.** `200 { ok: true, message }`, where `message` is the confirmation to show: "Sent. The front desk replies to messages within one business day. They can help with booking and questions about the clinic, not treatment advice." If sending fails, it returns `502 { ok: false, error }` with a fixed message giving the clinic's phone number. Bad input gets a `400`.

**The email** goes to the client's `frontDeskInbox`. Its subject is tagged with the suggested practitioner, as in `[Dr. Priya Nair, chiropractor] Website question from Sam`, or `[No practitioner] …`. Reply-to is the visitor's email, so the front desk answers by replying. The footer says it was sent with the visitor's consent and isn't stored.

**Nothing is stored, and logs carry no visitor data.** Each handoff logs one line of `{ client, ok, emailId }`, plus `reason` (an error name, never content) on a failure or `skipped: "honeypot"` for a bot. A test fails if any submitted field reaches the logs.

**MailTransport.** Only `src/mail/resend.ts` imports the Resend SDK. Without `RESEND_API_KEY`, it refuses to send anywhere, so a visitor is never told a message went when it didn't. For local development, `MAIL_LOG_ONLY=1` prints the email to the terminal instead; it is ignored on Vercel.

Rate limiting will be set with Vercel's firewall when the site ships.

## Widget

One script tag on the clinic's site:

```html
<script src="https://<this deployment>/widget.js" data-client="upland" defer></script>
```

It adds a launcher button ("Ask a question", bottom right, with a faint ring in its label colour, so it still shows over a band of the site in the launcher's own colour) unless the client's config turns it off (`widget.launcher`: `true`, `false`, or `"desktop"` for 768px and wider only, when the site has its own Ask button on phones), and renders everything inside a **Shadow DOM**, so the site's CSS can't reach the widget and the widget's can't reach the site. It uses the site's fonts if they're loaded and falls back to system fonts. The API is wherever `widget.js` came from; `data-api="https://…"` overrides that.

**Opening it from the page.** Any element with `data-assistant-open` opens the widget when clicked. Add `data-assistant-prefill="I'm not sure who to see."` to put that text in the message box; it isn't sent until the visitor presses send. A trigger inside a modal dialog, such as a site's full-screen menu, closes that dialog with its `close()` first (otherwise the panel would open underneath it), and closing the assistant returns focus to whatever opened the dialog. It all happens within the tap, so iOS still raises the keyboard. Limits: the site's own close-button click handlers don't run, and its `close` event listeners run just after the assistant opens, so keep menu bookkeeping (scroll locks, `aria-expanded`) off both, or test it. It covers `<dialog>` menus, not popover ones, and only `data-assistant-open` triggers: a script calling `ClinicAssistant.open()` from inside its own menu should close the menu first. A trigger clicked before the widget has loaded leaves the menu open until the widget is ready. Scripts can call `ClinicAssistant.open({ prefill })` and `ClinicAssistant.close()`. A trigger link with a real `href` still goes there if it's clicked before the widget has loaded (or if it never loads), and Ctrl/Cmd/Shift-clicks keep their usual meaning; give Ask links `href="#"`. In Webflow, both attributes go on a link under Element settings → Custom attributes.

**Layout.** Below 768px wide it's a bottom sheet over a scrim, up to 85% of the screen, lifted above the on-screen keyboard. Where the browser has Chromium's VirtualKeyboard API, the keyboard overlays the page while the sheet is open and the sheet sits on its top edge, docked or floating (on a zoomed page the browser's visual viewport handles it instead). If the page changes that setting to a different value while the sheet is open, the widget leaves it alone; otherwise the page's earlier setting comes back on close. Elsewhere the sheet follows the visual viewport. Known gap: Edge on Android reports the keyboard's top about 54px too high (its hidden toolbar's height), so a gap stays there, the same as without the API (Galaxy S25, 2026-12-07). From 768px it's a 400 × 640 panel docked bottom-right, above the launcher, and the page stays usable. The design is Upland's Figma file, page "Widget · states".

**What it shows.**
- The intro and up to four suggested questions, then the conversation. Replies stream in.
- Under a fact answer with a `topic`, a source label in capitals: "From Upland's facts · Billing" (`widget.sourceLabel`, then the category's name). The topic comes from the classifier reading the question, so it says which part of the facts the question was about; it isn't a citation of the reply.
- After a routing reply, a row per practitioner (name, then role, first-visit price and minutes) with a Book button (`bookingUrl`), and "Not sure which? Ask the front desk".
- A red flag shows the fixed message on a dark panel with call links (`emergency` in the config), and the message box locks until "Start a new chat".
- **Ask the front desk** opens the handoff form: the question (prefilled with the visitor's last message), name, email or phone, an optional preferred time, the consent box, and Send, which stays disabled until the box is ticked. If the last routing named exactly one practitioner, the handoff is tagged with them.
- If a request fails, the fixed failure text (call 911 if it may be an emergency, otherwise the front desk's number).

**Accessibility.** The panel is a `<dialog>` named by its heading: modal on a phone (the page behind is inert), non-modal on a desktop. Esc closes it and focus returns to whatever opened it. Each reply is announced to screen readers once it's complete, not word by word; a red flag is announced as an alert. Every control has a label, and keyboard focus shows a double ring.

**Motion.** Transform and opacity only. The sheet rises (500 ms, drawer curve) and the scrim fades; the desktop panel fades and rises 8px (200 ms). Messages fade in and rise 8px, and Book rows follow 60 ms apart. The red flag appears at once. With reduced motion, everything is a plain fade and nothing pulses.

**Settings** live in the client's config under `widget`: the title, intro, suggestions, placeholder, launcher label and where to show the launcher (everywhere, nowhere or desktop only), the source label's opening words, the emergency call rows, the concept-site notes, the allowed origins and the theme (colours, fonts, display weight, radius), which mirrors the site's Brand variables. The handoff wording comes from `src/handoff/copy.ts`, the same copy the server uses.

**A settings change takes up to about 10 minutes to reach every browser.** `GET /api/widget` is sent with `Cache-Control: public, max-age=300`, so Vercel's edge can serve the old settings for up to 5 minutes after a deploy, and a browser can keep its own copy for 5 more. `widget.js` itself isn't cached (`max-age=0, must-revalidate`). In the meantime a browser can run the new `widget.js` with the old settings. That happened when Upland's launcher went desktop-only (#18): a desktop browser still showed it below 768px until a hard refresh. To check a settings change sooner, hard-refresh or open a new private window. For a change that has to land with a site change, publish the site first, then merge.

**CORS.** Each client lists the sites allowed to call the API from a browser in `widget.allowedOrigins`. A preflight from any configured origin passes; the real request must come from an origin of the client it names, or it gets a `403`. Same-origin requests (the test page) and requests without an `Origin` header (curl, the eval) pass. This keeps other sites' pages from using the API; it isn't access control, since anything outside a browser can send any `Origin`.

**Nothing is stored.** The conversation lives in the page's memory and is gone when the visitor reloads or moves to another page.

**Trying it locally.** `npm run dev` serves `public/`, `dev/` and the API on http://localhost:3000, rebuilding `widget.js` on every change. Open `/demo.html` (in `dev/`, so it never deploys), a plain page with deliberately clashing styles and the three ways to open the widget. Chat calls the real model, so it needs the key in `.env`; handoffs are printed, not sent.

## Setup

Needs Node.js 20 or later locally (Vercel runs Node 24, set in `package.json` `engines`).

```bash
npm install
npm test          # vitest; never calls the API
npm run build     # type-check, validate every client config and fact sheet, build widget.js
npm run dev       # the API and the widget's test page on http://localhost:3000/demo.html
```

### Environment variables

| Variable | Where | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | Vercel (Preview and Production); locally for the eval | Claude API key, for any client on a Claude model, and for the eval's judge. Never commit it. |
| `OPENAI_API_KEY` | Vercel (Preview and Production) | OpenAI API key. Upland runs on `gpt-6.2-sol`, so chat needs it. Never commit it. |
| `RESEND_API_KEY` | Vercel (Preview and Production) | Sends handoff emails. Without it, handoffs are refused. |
| `MAIL_LOG_ONLY` | Local only | `1` prints handoff emails to the terminal instead of sending them. Ignored on Vercel. |
| `MAIL_FROM` | Vercel, optional | The sender, as `Name <address>` on a domain verified in Resend. Defaults to Resend's test sender, `onboarding@resend.dev`. |
| `HANDOFF_TO_OVERRIDE` | Vercel, optional | Sends every handoff to this address instead of the client's `frontDeskInbox`. For the demo, while the inboxes are placeholders. |
| `WEBFLOW_TOKEN` | Vercel (Preview and Production) | Upland's Webflow site API token, **CMS: Read-only** and nothing else (Site settings → Apps & integrations → API access). Without it, Upland answers from its bundled fact sheet. A client's config names its own variable (`facts.tokenEnv`), since each Webflow site has its own token. Tests never read it. |

Until a domain is verified in Resend, its test sender only delivers to the address on your Resend account, so set `HANDOFF_TO_OVERRIDE` to that address.

Locally, put `ANTHROPIC_API_KEY` in `.env` (gitignored; never in `.env.example`, which is committed), and `npm run try` loads it. Or run `ant auth login` once, and the Anthropic SDK picks up that profile. `.env.example` lists what's expected.

`npm test` never needs the key. `POST /api/chat` and `npm run try` do.

### llms.txt

`npm run llms -- upland` writes `out/upland/llms.txt` from the bundled fact sheet; add `--live` to read the Webflow CMS instead (needs the client's token, and writes nothing if the CMS can't be read). Every sentence in the file comes from a fact-sheet field, and internal notes and site-only facts never reach it. Links to concern and practitioner pages come from the client's `site` config; without it, the file is text only. The script refuses to write a file over 100 KB.

Webflow only accepts an uploaded `llms.txt` (the API can't set it below Enterprise), and doesn't publish it on a `webflow.io` address. To upload it once the site is on a site plan:

1. Check that `site.url` in `clients/<client>/config.ts` is the live domain, not the `webflow.io` staging address, or every link points at staging.
2. Run `npm run llms -- <client> --live` and read the file through.
3. In Webflow, open **Site settings → SEO → llms.txt** and upload `out/<client>/llms.txt`.
4. Publish the site, then open `https://<domain>/llms.txt` to check it's the new file.

Do it again whenever the facts change.

### Agent-readiness checker

`npm run check-site -- <url>` scores a website with the Calgary niche scan's checks (portfolio #84), and opens each pitch video. Add `--json` for the same as JSON. Like the scan, it reads static HTML only: the homepage, `/robots.txt`, `/llms.txt` and the Book page the homepage links to, fetched with a desktop browser user agent. It also reads the FAQ page the homepage links to (same site only), which the scan didn't, because clinics often keep their FAQ markup there.

| Check | Passes when |
|---|---|
| Viewport | the page has a viewport tag |
| Page title | the `<title>` isn't empty |
| Tap-to-call | there's a `tel:` link |
| Current footer | the latest © year is this year or last. No year in the HTML is unknown, and left out of the score |
| No old jQuery | jQuery 1.x isn't loaded |
| No layout tables | the homepage has no `<table>` |
| LocalBusiness schema | the JSON-LD has LocalBusiness or a subtype, such as MedicalClinic |
| FAQ schema | the JSON-LD on the homepage, or on the FAQ page it links to, has FAQPage |
| llms.txt | `/llms.txt` returns 200 and isn't an HTML page |
| AI crawlers allowed | robots.txt doesn't block GPTBot, OAI-SearchBot, ChatGPT-User, ClaudeBot, PerplexityBot or Google-Extended. A missing robots.txt passes; one that returns 5xx or 429, or can't be fetched, is unknown, and left out of the score |
| Real booking path | a known booking tool (Jane App, Cliniko and others) is on the homepage or the Book page. A contact form doesn't count |

The score is passes out of the checks it could decide. A bot wall or an error page stops it with exit code 2, since the site can't be scored.

### Deploying

Connect the GitHub repo in the Vercel dashboard (Framework Preset: Other). Every pull request then gets a preview deploy. `vercel.json` sets the build command to `npm run build`, so a bad config or fact sheet fails the deploy.

## How it fits together

```text
api/health.ts                 GET handler (Vercel web-standard fetch export)
api/chat.ts                   POST handler; the logic is in src/chat/
src/chat/turn.ts              one visitor turn: classify, then red flag or streamed reply
src/chat/handler.ts           request validation and server-sent events
src/prompt/system.ts          the system prompt: rules plus the fact sheet
api/handoff.ts                POST handler; the logic is in src/handoff/
src/handoff/                  request schema, the email, the visitor-facing copy
api/widget.ts                 GET handler for the widget's settings; the logic is in src/widget/
src/widget/                   the settings the widget fetches, and the types it shares with the server
src/http/cors.ts              CORS for every endpoint the widget calls
widget/                       the widget, built into public/widget.js by esbuild
dev/demo.html                 the widget's test page, served by npm run dev only
src/mail/                     MailTransport interface and the Resend adapter
clients/index.ts              the list of clients
clients/<id>/config.ts        one client's config
clients/<id>/fact-sheet.json  that client's bundled facts: the fallback for a Webflow client
src/config/                   config schema and loader
src/facts/                    fact-sheet schema, the Webflow source, the live cache, label helpers
src/model/                    ModelProvider interface, the Anthropic and OpenAI adapters
scripts/check-config.ts       runs in the build
scripts/build-widget.ts       runs in the build, after the config check
scripts/dev.ts                npm run dev: a local stand-in for Vercel
eval/                         the 40-case test set and model comparison (see eval/RESULTS.md)
```

**Validated twice.** The build checks every client, and so does each function instance on its first request.

**Fact sheet rules.** Every line is a `public-rule` (an Alberta rule, which must carry a `sourceUrl`) or a `clinic-policy`. Concerns and practitioners must point at each other consistently. A practitioner's `firstVisitPrice` names the clinic fact with their first-visit price (or is `null`, and the row shows only the role, as for Upland's RMTs, whose massage is priced by length rather than first visit); that fact must have `minutes` and must not be site-only. The routing rows print it as "Chiropractor · first visit $130 · 45 min", straight from the fact sheet, never from the model. In the Webflow CMS they are the Practitioners' First visit price (a Reference to Clinic facts) and Clinic facts' Minutes. Clinic facts in the `site` category are for the website only, so the assistant never sees them: the wordmark's `short-name` and `descriptor` (at most 14 and 24 characters), the About page's `story-note` and the Privacy page's `privacy-updated` date (plain text, at most 1,500 and 32 characters; the story may hold paragraphs split by single blank lines, and each line break counts as a character), and any other slug, which must be a link (an on-site path or an https URL). Those named slugs must be in `site`, and the facts the assistant reads (such as `phone`) must not be. Unknown fields are rejected. The loader strips every `internalNote` before the facts can reach the model.

**Facts from the Webflow CMS** (portfolio #82). A client with `facts.kind: "webflow"` names its five collections, and `src/facts/webflow.ts` reads their **published** items through the Data API. The assistant says what the live site says; a draft never reaches it. Options arrive as IDs and become their names, references become slugs, empty fields become `null`, and dates keep only the day. Website-only fields (Short label, Panel order, Days, Book label and the like) are ignored. Then the same schema checks the sheet, so nothing downstream knows where it came from.

- **Cached for 5 minutes** per function instance (`src/facts/live.ts`). An edit published in Webflow reaches the assistant within about 5 minutes. Only a fresh instance's first request waits for Webflow; after that an expired copy keeps answering while the reload runs in the background (kept alive with Vercel's `waitUntil`), so a slow CMS never slows a reply. A reload that brings nothing new keeps the same object, and the chat handler rebuilds the system prompt only when the facts change, so prompt caching keeps working.
- **Never goes dark.** If Webflow can't be reached, or the sheet fails validation (an editor's change broke a rule), the assistant keeps the last good copy. If there's none yet, it answers from `fallback`, the bundled JSON, and logs why. `GET /api/health` reports `"facts": "webflow"` or `"bundled"` for each client, and `"factsLoadFailed": true` when the last reload failed, so a fallback or an out-of-date copy shows up. The bundled copy drifts as the clinic edits, so refresh it from the CMS now and then.
- **The build never calls Webflow.** It checks the bundled fallback, so a deploy doesn't depend on the CMS, and a CMS edit can't fail a deploy.
- **Webflow keeps editors inside the rules where it can.** Every field the schema needs is required in Webflow, so the Editor won't save an item without it. The cross-checks Webflow can't express (concerns and practitioners pointing at each other, a first-visit price having minutes) are caught here, and the last good copy stays in use. A link to a draft or archived item is left out with a warning, as the live site leaves it out, so one draft never blocks every other edit.
- **The eval and `npm run try` use the bundled sheet**, not the CMS, so they test the fallback copy. Refresh it from the CMS before an eval run that should match production.

**ModelProvider.** Two calls, both taking `{ system, messages, note }`: `classify(request, zodSchema)` returns JSON checked against the schema, and `stream(request)` yields text (plus a `restart` if a fallback model takes over partway), then a final `end` event with the stop reason and usage. Only `src/model/anthropic.ts` imports the Anthropic SDK, and only `src/model/openai.ts` imports the OpenAI SDK. The Anthropic adapter:

- uses the client's configured model;
- turns on server-side refusal fallbacks (`server-side-fallback-2026-07-01`, `fallbacks: "default"`) for the models that offer them, which excludes Claude Haiku 5.5: if a safety classifier declines, the API retries on a fallback model in the same call, and `usage.model` says which model answered. The response then holds the declined model's partial output, a `fallback` block, then the fallback's output, so the adapter reads the classification only from after the last `fallback` block, and the stream restarts the reply there;
- sends the note as a mid-conversation system message after the conversation, and sets the cache breakpoints described under [Caching](#the-three-tiers).

The OpenAI adapter uses the Responses API the same way: the note goes last as a developer message, with explicit cache breakpoints after the system prompt and on the latest visitor message. OpenAI has no server-side refusal fallback, so a refusal gets the fixed "can't help" text.

## Model comparison

`eval/` holds a 40-case test set: red flags (obvious and subtle), requests for advice, routing, facts, questions the fact sheet doesn't answer, and front-desk requests. `npm run eval -- --model <id>` runs it through the real `runTurn()` with Claude Fable 5.2 as the judge, and `npm run eval:summary` compares the models. Every run costs real money (about $2–5 per model). Results and the recommendation are in [`eval/RESULTS.md`](eval/RESULTS.md).

## Adding a client

1. Create `clients/<id>/config.ts` (copy `clients/upland/config.ts`) and its `fact-sheet.json`. Set `widget.allowedOrigins` to the clinic's site and `widget.theme` to its brand.
2. Add it to `clients/index.ts`.
3. Run `npm run build`. It names the client and field for any error.
