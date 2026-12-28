# Corrections of sp-390f5223-6fda-4579-8d45-54a7fdacbdbe

## The button that copies an attachment, and the word for members (2026-12-28)

Question: the tile of an attachment has no menu to put the copy entries into, and the button that holds them needs words no table lists. And the last criterion forbids every word for the members of a space, while three texts of the sharing sheet and its messages use one. Agreed by the controller, compared with commit f52a969acb7bd05ffbecd542cc339292973b2574 of `bb/shared-spaces-12-20-pr`.

- **A button with a menu of its own** (chosen), `mail.space.copy.menu`: "Copy to a shared project", "Zkopírovat do sdíleného projektu". *A context menu of the tile* is rejected: nothing would show that a file can be copied. *A button per project* is rejected: the tile is too narrow for several.
- **The search looks for a space** (chosen). `sharing.calendar` and `sharing.calendar.detail` (MacSharing) and `sharing.refusal.alreadyShared` (MacKit) speak of the members of a shared project, whom the person knows, and none of the three has the word space or prostor in en or cs. They are the only texts the search finds in the catalogs of the Mac at that commit. *Rewriting the three here* is rejected: they are right, and their catalogs are not in *Touches*. *Taking members out of the search* is rejected: a text about the members of a space would no longer be seen.

Exact changes:

- ````` per usable link an entry in the menu of the tile, `mail.space.copy` with the title, ````` became ````` with at least one usable link a button `person.2` with the tooltip and the words for VoiceOver `mail.space.copy.menu`, whose menu has per usable link an entry, `mail.space.copy` with the title, `````
- ````` | `mail.space.copy` | Copy to %@ | Zkopírovat do projektu %@ | ````` became ````` | `mail.space.copy.menu` | Copy to a shared project | Zkopírovat do sdíleného projektu |⏎| `mail.space.copy` | Copy to %@ | Zkopírovat do projektu %@ | `````
- ````` finds nothing that means a space or its members. ````` became ````` finds nothing that means a space. The members of a shared project may stay where a text means them, as in `sharing.calendar`, `sharing.calendar.detail` and `sharing.refusal.alreadyShared`. `````

Actor: claude-delegated-by-david, in thr_i2njp3g943 for the controller thr_47nas5ebvw. Model: claude-opus-5-6. Date: 2026-12-28.
