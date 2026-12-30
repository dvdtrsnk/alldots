# Handover: no recording is lost and no mail stays when something leaves a shared project

Repository-Issue: sp-4a347fd9-ddb0-417a-87fb-cedca2eb148b

## Delivered behavior

- **`RecorderViewModel`**: a page question answered "not found" no longer stops the upload. An item id goes with the file; when that upload is "not found" or refused, or the event is a day of a repeating event, the recording becomes the person's own (handed over in a space, uploaded once without the event in the own tenant). A page had before is asked about again only when its upload is refused.
- The rule of what is sent where is `RecordingUpload` in `:shared:domain`.
- A screen of a space closed with the microphone open stops, keeps and hands over the take.
- **`KeptTake.handOver`** answers whether the note was written; `handOverLater` makes `RecordingOutbox` remember the take in the process and try again each round, whatever the role.
- **`SyncTenants.followSpaces`** reads the changes of each listed space that keeps mail, all at once, and drops the mail a connect would drop.
- ADR: `docs/adr/2026-12-30-mobile-a-recording-outlives-an-event-that-moved-or-went.md`.

## Known limits

- A retry of a file that is to be handed over, when its screen closes while the upload is under way and the server takes it, ends in the space and in the person's own recordings.
- A hand-over the disk refused is forgotten when the app ends before one succeeds.
- A take whose space cannot keep it (full disk, signed out) is deleted with its screen.
