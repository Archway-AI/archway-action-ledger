# Action Ledger design

Action Ledger follows the shared [Archway app design guide](https://github.com/Archway-AI/archway-ui/blob/main/DESIGN.md).

## Today, 27 December 2026

The cockpit uses the standalone frame. Until the account is verified, show loading, sign-in or recovery without the workspace menu. Its email and optional social sign-in establish a human session. The API supports Console bearer authentication, but the cockpit has no Console sign-in or frame provider. Organization membership comes from the session. Use the account menu or search for “switch organization”, “change organization”, “switch org” or “change org” to see other memberships. Both paths ask before leaving unsaved edits. When names match, the header, account menu, key notices and pause confirmations show the organization’s short name first. Long account choices wrap. The app has no global store selector.

An Activity link that requires organization selection stays on Activity. Signing in again from Activity asks for a verified membership without carrying over identifiers from the previous account. Other entry links still default to Approvals.

The Approvals count covers the distinct requests loaded for approval and unknown results. Alerts have a separate count. Search and Filter narrow only the loaded pending rows. The app reports no attention items to Console. Approval grants the calling agent permission to run the specific action once. An unknown result stays unresolved until a person checks it.

When the browser cannot read or save preferences, the cockpit starts with the system theme. A theme choice still applies while the frame stays open. Account checks and organization selection continue independently.

## Where it is in the code

- `apps/cockpit/src/components/cockpit-frame.tsx` owns navigation, account, organization and pause notices.
- `apps/cockpit/src/components/search.ts` searches records from the existing list endpoints.
- `apps/cockpit/src/app/requests/page.tsx` owns decisions and reconciliation.
- The rules, stops and agents routes share the organization controls response. The original controls route forwards query parameters to the stops page. The keys fragment opens Agents and keys. Known agents come from keys, loaded requests and active stops. A targeted pause uses the exact agent ID.
- Settings links to approval roles and the existing receipt and feedback exports. A single receipt download contains only that event. Use the complete export to check the chain.

## When Console provides a frame

Only show stores named by the request. Report a request to Console only when no other app owns it. Keep standalone sign-in available. Check an existing session before showing the form, preserve sign-in errors and return signed-in visitors to Approvals or the required organization choice.

## Run locally

Run `pnpm --filter ./apps/cockpit dev` and open port 4111.

## The design for this app

- An outcome that could not be confirmed is shown as unknown, never as done or failed.
- The button names everything it does.

Change this file in the same pull request when the design changes.

## Reviewing a list

The empty API keys table names the selected agent scope. Only owners and administrators see creation guidance when the whole organization has no keys. Each agent’s Recent work link opens Activity in the selected organization. It filters the latest 100 actions by agent ID, even when two agents have the same name. Changing the Activity type keeps the agent selected. Remove the agent filter or choose Clear search and filters to see other agents. Changing organizations clears the agent filter.

Keep the action identifier and description visible alongside the risk and spending limit on phone and desktop rule lists.

Filter opens a menu beside Search. Remove the selected filter to see all loaded rows again. Long names show their full text on hover or focus. Review next is the primary queue action. Decline uses the primary button once the reason form is open and keeps a separate confirmation. Escape in search leaves the panel open. Elsewhere in the list it checks the panel for unsaved changes.

A failed receipt check names the sequence in both views and marks the affected row. A new key shows its effective agent even with the technical fields closed. The organization pause has its own Resume agents action. Other active stops remain individually visible below the roster.

Full approval queues preview four requests, one alert and one unknown result. Show more reveals the remaining loaded rows in each group. Search still checks all loaded pending requests. On a phone, request and receipt details keep the shared menu above Back.

Activity groups share one heading row. Phones show authorization filters above Search. Larger screens keep them under More. Rows show the newest loaded feedback signal and reason before the row action. Notes stay in Your view. Review opens the feedback panel, where How and previous feedback remain visible. Viewers can read prior feedback and open its receipt. If editing access changes to view only, the unsaved draft remains visible and protected when leaving. While feedback is saving, keep the submitted choices and note visible and disable editing and Cancel. If saving fails, keep the draft so the reviewer can correct it. For a failed action, Save feedback records the review without retrying the work. Approvals labels the failed action’s outcome Result. Completed rows link to a matching completion event in the latest 200 receipts or the open action. Decided requests show Checked only when the latest event matches a verified receipt. Active stops includes the organization stop even when it is the only one.

Activity places each group heading above a separate card. Working and Done describe executing and successful actions. Paired panel buttons sit together at the right. Capped lists keep counts inside their cards. Receipt paging errors appear above the list with Try again. On phones, a pause shows its reason and Resume agents below its status.

On phones, Create a key and Your view keep the shared bar above Back. The key form keeps its draft guard and opens the one-time key in a dialog after creation. Activity uses the same headings during loading as it does for results. Empty verified ledgers keep the checked count and omit the paging line.

Stop switches places the source of the agent list above the roster. Other pages show up to two pause notices, always including the newest stop and any organization pause. A count links to the remaining reasons and controls on Stop switches. Back restores focus only to the button that opened the record.

Activity filters Agents and People by the actor on linked events in the latest 200 receipts. An action can appear in both when an agent proposes it and a person decides. The listed agent remains the proposer. The other filters still describe authorization and alerts. On phones, Filter expands above the list and decision confirmations appear above the queue so warnings stay readable.

An expired request on a phone groups its status, summary and target above the history. Completed and failed receipts show the linked outcome summary when the organization, action, payload and completion state agree.

Agents and People compare the latest 100 actions with the latest 200 receipts. Flag receipts linked to actions outside the list and scope empty searches to loaded actions. Failed actions show their date and time after one day. Receipt details identify result text from the request separately from the receipt check.

Activity shows Done today only when every completed row has a matching success receipt dated today. Created is the request time. If refreshing stop switches fails, the summary and confirmations identify the last known state.

Search shows which records were available. A connection or server failure in one source leaves the other groups searchable, with a link to open the missing section. When the approval queue or organization controls have not loaded or a refresh failed, identify the unavailable lists and omit their stale records. An empty queue that loaded successfully needs no warning. Permission and sign-in errors from the search requests still stop the lookup. The pause confirmation repeats the selected agent name and keeps its ID under For developers.
