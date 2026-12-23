# Action Ledger design

This app follows the [Archway app design guide](https://github.com/Archway-AI/archway-ui/blob/main/DESIGN.md). Read that first. This file holds only what is true for Action Ledger.

## Today, 22 December 2026

- Every page is in the shared frame, with `console="none"`. It has no Archway button to other apps, because there is no sign-in from Console yet.
- A person in several organizations picks one above the page. The frame can only offer that with an answer from Console.
- The menu shows no number beside Approvals yet.
- People sign in with an email and password or with Google. There is no sign-in from Console.
- A person without an organization sees ordinary empty pages, without a next step.
- The button on a request says "Approve".
- Nothing here reports requests to Console yet.

## Where it is in the code

| Part                     | Path                                            |
| ------------------------ | ----------------------------------------------- |
| Frame                    | `apps/cockpit/src/components/cockpit-frame.tsx` |
| Where it wraps the pages | `apps/cockpit/src/app/layout.tsx`               |
| Requests                 | `apps/cockpit/src/app/requests/page.tsx`        |

## The design for this app

What the shared design asks of this app and not of every app. It is not a list of what exists. That is under Today.

- A store is optional.
- An approval shows the exact change, the reason, and any message that goes out with it. The button names everything it does, not only "Approve".
- It reports a request to Console only when the request belongs to no Archway app. Otherwise the app that owns the work reports it.
- An outcome that could not be confirmed is shown as unknown, never as done or failed.
- It also runs without Console. Then it passes `console="none"` and keeps its own sign-in.

## Look at it

`pnpm --filter ./apps/cockpit dev`, then open port 4101.

Change this file in the same pull request as the screens.
