# Nexuus mail template: setup

The nexuus-bot template saves each new Outlook email, and each email you send, as an `.eml` file in the OneDrive folder `Nexuus Mail` (two flows in the one package, both writing to that folder). Nexuus Bot reads only that folder, on the user's computer. It matches what nexuus-bot already reads: `.eml` files, headers only, default folder `%OneDriveCommercial%\Nexuus Mail`. The Sent Items flow matters because Nexuus can only tell "you never replied" from an observed outbound copy; without it, waiting-on-you cards stay off.

Files: `nexuus-mail-flow.zip` is the importable package. `package/` is its source. `python3 build.py` rebuilds and checks it.

## Kanit: create the shareable template once

Pick one. The first is the only one that gives "click a link, it lands in my Power Automate, I sign in".

**A. Link to people in your own tenant (Send a copy).** [Learn](https://learn.microsoft.com/en-us/power-automate/create-team-flows)
1. make.powerautomate.com → My flows → Import → Import Package (Legacy) → upload `nexuus-mail-flow.zip`. Pick both flows' rows, choose **Create as new** for each, set the connections to your own Outlook and OneDrive. Import.
2. Turn both flows on. Send yourself an email and reply to it. Confirm `.eml` files appear in OneDrive `Nexuus Mail` for both. Send a copy needs at least one successful run since the last edit.
3. Open the flow → **Send a copy**. Set the title and description. In "Send to", add an Entra / Microsoft 365 group that holds the intended users. Send.
4. Each recipient gets an email with a "create my flow" button, and the flow also shows under Templates → Shared with me. Their copy uses their own connections.
5. Put the link from that email into `POWER_AUTOMATE_TEMPLATE_URL` in `src/shared/mail.ts`. Open one recipient's copy first and check it works for someone else in the group.

Limits: same tenant only, and recipients must be named users or groups. A copy can't be taken back.

**B. Package file (works in any tenant, no link).** Ship `nexuus-mail-flow.zip` as the app already does. The user does the Import step above. [Learn](https://learn.microsoft.com/en-us/power-automate/export-import-flow-non-solution)

**C. Public gallery link (any tenant).** Submit the package through Partner Center. Microsoft reviews it and lists it in the public gallery. It needs a Seller account and takes days. [Learn](https://learn.microsoft.com/en-us/power-automate/publish-a-template)

Solution export is not needed. It needs a Dataverse environment and gives no link.

## End user, after clicking the button

1. Sign in to Power Automate with the work account.
2. **With a template link:** choose Create my flow for both flows. **With the zip:** My flows → Import → Import Package (Legacy) → upload the zip → Create as new for both flows (Nexuus mail sync and Nexuus sent mail sync).
3. Choose your own **Office 365 Outlook** and **OneDrive for Business** connections. Sign in if asked.
4. Save and turn both flows on.
5. In Nexuus, check the mail folder is the synced `Nexuus Mail` folder. New mail appears within the next check (up to 15 minutes).

## What the flows do

- Incoming flow trigger: When a new email arrives (V3), Inbox, no attachments fetched.
- Sent items flow trigger: When a new email arrives (V3), SentItems, no attachments fetched.
- Export email (V2): the message as `.eml` (same format from both flows).
- Create file (OneDrive for Business): `/Nexuus Mail/<yyyyMMdd-HHmmss>-<guid>.eml` (same folder from both flows).
- The `.eml` holds the full message, body and attachments. Nexuus reads headers only, but the OneDrive copy is governed by the user's organisation.
