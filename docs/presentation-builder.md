# Presentation Builder: local briefing prototype

Open **Agents → Presentation Builder**. Give the briefing a title, name the audience and
choose a purpose. Find evidence in the connected workbook, calendar, or both; nothing reads
until you choose. Select up to four records or occurrences, then build the outline.

The opening names the audience and proposed next step, the evidence slides show only the
selected facts, and the closing returns to what the audience needs to decide or do. Edit the
opening title, optional context and next step in Nexuus. The preview and the PDF use the
same light 16:9 template. The PDF has live internal citations (S1, S2, …) to a source record:
basename, mapped sheet if relevant and record position, or calendar occurrence date/time.
A record position counts the usable records in the workbook read; it is not an Excel row
number. Amounts and dates are shown as read, never estimated or assigned a currency. The
preview shows excerpts as such, and demo records visibly label the resulting slides.
Long evidence is spread across pages rather than reduced to unreadable text.

Review the current wording and its sources, then **Save PDF locally** to a new filename.
Changes to the wording remove the review check. A selected source that changed or was
replaced requires a fresh evidence read. A paused workbook is not read, and resuming it
does not restore earlier selections. Cancel leaves no file. An existing file is never
replaced. The confirmation and local file write aren't available to Ask, plugins or the
background loop. Activity records the read and export outcome, not the content or destination.

Use **Save draft locally** to keep one unfinished briefing per desk profile, even before
choosing sources. It saves the words you enter: title, audience, purpose, optional context
and next step. It does not save selected records, source facts or paths, default suggested
wording, or the review check. **Restore saved draft** starts an unreviewed plan: choose
fresh sources and review again before saving a PDF. **Discard saved draft** removes the
saved copy without changing your working text.

## Boundary

- Main reuses the Desk's configured, validated local readers. It does not change the sources
  or advance workbook history. The picker shows up to ten current workbook records and ten
  upcoming calendar occurrences. Storage paths, sheet fields outside the confirmed mapping,
  unselected records, calendar IDs and contact data do not go into the PDF.
- In-progress selections and unsaved edits are in memory. Edit and review again to export a
  new revision; leaving the view discards unsaved work. The printable window is isolated
  and scriptless, has no preload or network access, uses system fonts and writes no HTML to disk.
- The connected sources and the owner-authored framing are reviewed locally. No model, external
  research, uploads, automatically sent output, automatic source choice, remote template loading
  or learned memory is involved. Existing unrelated Desk behaviors are not changed.
- The [Agent Desk presentation tool](https://github.com/kanitmann01/agent-desk/blob/main/src/nexuusbot/presentations/tools.py)
  separates outline, creation, inspection and preview. This port takes that sequence into the
  desktop review flow. It is not a full port of its PPTX writer, template packs, research/data
  integrations or history. Export here is a finished, selectable-text PDF, not an editable
  PowerPoint deck; PDF revisions are edited in Nexuus before saving.

## Verification

`corepack pnpm dist:dir` then `corepack pnpm exec playwright test --retries=0 e2e/presentation.spec.ts`
uses a disposable profile, synthetic workbook/calendar files, a loopback provider that receives
no requests, and fixed native dialog answers. The proof journeys cover review after edit,
real file creation, internal PDF destinations, cancellation, source changes during Save, and no
overwrite of a prior export, plus pagination with long labels. The integrated fixture is not
owner-data or Windows/macOS proof.
