# Nexuus mail flow (Power Automate)

Nexuus never connects to Outlook. This flow copies new mail into a folder, and
Nexuus reads that folder on this machine.

## Import

1. In the app, **Settings → Mail → Connect** opens Power Automate and signs you
   in with your work account.
2. **In Power Automate, open My flows**, choose **Import**, then **Import
   Package**, and pick `nexuus-mail-flow.zip` (saved from the same card). There
   is no direct link to the import dialog; the bare `/import` path lands on a
   Microsoft error page.
3. Bind the two connections the import asks for: **Office 365 Outlook** and
   **OneDrive for Business**.
4. Point the flow's `Create file` folder at the folder you chose in Nexuus
   (default `/Nexuus Mail`), save it, and run it once.
5. In Nexuus, choose that synced folder. The Inbox fills on the next check.

## What the flow does

- Trigger: a new email arrives in Inbox.
- Action: **Export email (V2)** keeps the message as an `.eml`.
- Action: **Create file** writes it to OneDrive for Business.

The export is the full message, body included: the OneDrive copy is governed by
your organisation's data-loss rules. Nexuus parses headers only and never
stores a body.

## Limitations

- The package is a template the Chief reviews before merge; tenant policy can
  block the Outlook or OneDrive connector, and Files On-Demand can delay files.
- The flow is yours: it runs in your tenant, not inside Nexuus.
