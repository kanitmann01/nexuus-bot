# Release and install rules

## Hard requirement: no admin, no IT

Nexuus Bot must install and update with no admin rights and no IT involvement.

- Everything lives in the user's own space: a per-user install location, user data under the home folder, no elevation prompt at any point.
- No drag-to-Applications disk image as the install path, no installer that lets the user pick a system folder, and no system package that needs sudo.
- No service, launch daemon, startup entry, machine-wide registry key or firewall rule.
- Updates download and apply silently in the background as the same user, with the previous version kept for rollback.

Release, packaging or updater work that breaks this is wrong even when CI is green: stop and report it instead of merging.
