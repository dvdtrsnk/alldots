package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind

/** One event of a day as the Journal lists it. [projectColor] is the `#RRGGBB` of its project, when it has one. */
data class JournalEvent(
    val id: String,
    val title: String,
    val timeFrom: ClockTime?,
    val timeTo: ClockTime?,
    val allDay: Boolean,
    val place: String?,
    val projectName: String?,
    val projectColor: String?,
    val hasTranscript: Boolean,
    /** The tenant that holds the event. */
    val tenant: Tenant = Tenant.Personal,
)

data class JournalBirthday(val id: String, val personName: String)

/** The item a processed Inbox item made, which a tap on the Inbox item opens; [databaseKey] is its database's key. */
data class JournalInboxTarget(
    val itemId: String,
    val databaseKey: String?,
    val tenant: Tenant = Tenant.Personal,
)

/**
 * One Inbox item captured on a day. [status] and [processing] are the backend's canonical keys; the app writes the
 * words for them. [attachments] are its files in the order the item lists them. [target] is what its confirmed
 * processing made, while that still exists.
 */
data class JournalInboxEntry(
    val id: String,
    val time: String?,
    val text: String?,
    val typeEmoji: String?,
    val status: String?,
    val processing: String?,
    val attachments: List<InboxAttachment>,
    val typeId: String? = null,
    val target: JournalInboxTarget? = null,
)

/** A week's page inside a day or a month: [week] is its ISO number, [itemId] and [markdown] are `null` until written. */
data class JournalWeekPage(
    val period: String,
    val week: Int,
    val from: CalendarDay,
    val to: CalendarDay,
    val itemId: String?,
    val markdown: String?
)

/** A quarter's page inside a year: [quarter] is 1 to 4, [itemId] and [markdown] are `null` until written. */
data class JournalQuarterPage(
    val period: String,
    val quarter: Int,
    val from: CalendarDay,
    val to: CalendarDay,
    val itemId: String?,
    val markdown: String?
)

/** What the API answers for one period: its own page, and for a day, a month or a year the pieces the screen shows. */
data class JournalPeriodPage(
    val period: JournalPeriod,
    val from: CalendarDay,
    val to: CalendarDay,
    val today: CalendarDay,
    val itemId: String?,
    val markdown: String?,
    val weeks: List<JournalWeekPage>,
    val quarters: List<JournalQuarterPage>,
    val inbox: List<JournalInboxEntry>,
    val events: List<JournalEvent>,
    val birthdays: List<JournalBirthday>,
    /** The names of the shared projects whose events of the day could not be read. */
    val unavailableProjects: List<String> = emptyList(),
)

/**
 * The Markdown of a page and the version token ([etag], quoted as the server sent it) a replacement must quote.
 * [onServer] is what the server held when it was last read: another text only while a change waits on the device.
 */
data class PageDocument(val markdown: String, val etag: String, val onServer: String = markdown)

/**
 * The answer to replacing a page (docs/adr/2026-11-23-note-edits-merge-three-ways-and-wait-on-the-device.md):
 * - [Saved]: the server holds the Markdown written, at the version [Saved.etag].
 * - [Merged]: the change was merged three ways with what changed elsewhere meanwhile, and the page holds
 *   [Merged.markdown] now, on the server or, until it can be reached, on the device; the next change is written
 *   against [Merged.etag].
 * - [Kept]: the device holds the Markdown written and sends it once the server can be reached.
 * - [Refused]: the server refused the write for [Refused.kind], and the device holds the Markdown written, or its merge
 *   with another text the device held; the next change is edited from the Markdown written.
 * - [Conflict]: the page changed meanwhile and the change could not be merged.
 */
sealed interface PageWrite {
    data class Saved(val etag: String) : PageWrite
    data class Merged(val etag: String, val markdown: String) : PageWrite
    data object Kept : PageWrite
    data class Refused(val kind: FailureKind) : PageWrite
    data object Conflict : PageWrite
}
