# Content Desk

Content Desk is a working publishing workflow for bilingual instructions and announcements. An editor prepares a page and opens a protected preview. A reviewer confirms the exact revision. A publisher releases it to the public site or restores a previously published version. The browser shows the result only after the server confirms the change.

[Open the live English case and demo](https://work.matiushkin.com/en/projects/content-desk) · [Polski: opis i działająca aplikacja](https://work.matiushkin.com/projects/content-desk)

![Reviewer compares the public and submitted versions in a synthetic workspace](public/cases/content-desk/review-en.png)

The saved revision changes the navigation order and the page copy in Polish and English. [Zrzut polskiego interfejsu](public/cases/content-desk/review-pl.png)

## Try the workflow

1. Create a demo workspace and open the one-time access panel. Use the three generated keys to log in as editor, reviewer and publisher in separate browser contexts.
2. Update the draft, add a PNG with alt text and compare the protected preview with the unchanged public page.
3. Submit the draft and, as reviewer, open **Compare revisions** to see saved changes against the publication. Return the draft with a note, correct it and resubmit. Approve the new revision and publish it. Open the public page in both languages.
4. Publish a second revision and roll back. The audit history retains the publication and rollback. Export a JSON backup as publisher and restore it into a fresh workspace. The restored workspace issues its own access keys.

Use synthetic content. Workspaces expire 24 hours after creation. The demo scopes access with temporary anonymous-workspace keys, supports a bounded PNG library, and tracks edits and review decisions in D1. Restored audit events are marked imported, and a pending approval from the backup must be reviewed again.

## Run locally

There are no account or credential requirements for the local emulator. Use Node.js 24 LTS and npm.

```sh
npm ci
npm run db:local
npm run dev
```

Open [English](http://127.0.0.1:4208/en/content-desk) or [Polski](http://127.0.0.1:4208/content-desk). The all-zero database identifier in `wrangler.jsonc` is a local placeholder.

## Verify

```sh
npm test
npx playwright install chromium
npm run test:e2e
npm run build
```

The API tests exercise the Worker with the D1 SQL against SQLite. The browser suite uses the real local Worker and D1, separate role sessions, protected previews and media, concurrent-write protection, public rendering, rollback and restore.

The React workspace, content model, rendering, storage and API modules are shared with the Work project. This standalone repository adds a small local router, Worker configuration and local verification harness. It is an engineering reference with synthetic data. Corporate identity integration, a client deployment, formal accessibility certification and production capacity require separate verification.

Copyright © 2026 Ivan Matiushkin. Original source and material are published for inspection. All rights reserved. Browser dependency notices are in [public/licenses](public/licenses/).
