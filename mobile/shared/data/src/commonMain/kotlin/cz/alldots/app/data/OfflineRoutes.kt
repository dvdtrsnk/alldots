package cz.alldots.app.data

import cz.alldots.app.domain.ChangeKind
import io.ktor.http.HttpMethod

/**
 * The reads of the offline set: the requests whose answers [OfflineLayer] keeps on the device
 * (docs/adr/2026-12-16-mobile-a-change-makes-stale-only-the-kept-answers-it-can-affect.md). The mailboxes and the
 * counts of the mail filters are among them, so the mail screen opens without a connection over the thread lists the
 * device keeps for it. Of a space, the list, the conversations and the message contents of its projects' mail are kept
 * too, and never those of the person's own. Files, mail threads, search, the runs and projects of Semp, the account's
 * sessions and AI usage details, and the session are not, so their reads always go to the server.
 */
internal object OfflineRoutes {
    private val keptGets: List<Regex> = listOf(
        "/api/schema",
        "/api/databases",
        "/api/items/[^/]+",
        "/api/items/[^/]+/related",
        "/api/items/[^/]+/page",
        "/api/items/[^/]+/returned-pages",
        "/api/calendar/timeline",
        "/api/calendar/agenda",
        "/api/badge-counts",
        "/api/notification-preferences",
        "/api/app-modules",
        "/api/journal/periods/[^/]+/[^/]+",
        "/api/overview",
        "/api/sleep/nights",
        "/api/inbox/cards",
        "/api/inbox/cards/count",
        "/api/inbox-types",
        "/api/account/summary",
        "/api/transcripts",
        "/api/transcripts/[^/]+",
        "/api/mail/mailboxes",
        "/api/mail/threads/facets",
        "/api/trash/items",
        "/api/trash/databases",
        "/api/events/[^/]+/bindings",
        "/api/events/[^/]+/tasks",
        "/api/events/[^/]+/transcript-action-items",
        "/api/approval-requests",
        "/api/approval-requests/count",
        "/api/approval-requests/[^/]+",
        "/api/semp-status/summary",
        "/api/ai-usage/summary",
        "/api/spaces",
        "/api/spaces/[^/]+/members",
        "/api/space-invitations",
        "/api/shared-projects/places",
        "/api/shared-projects/copies",
        "/api/projects/[^/]+/personal-links",
    ).map(::route)

    /** Kept for a request of a space only: the same paths name the person's own mail, whose text never is. */
    private val keptSpaceGets: List<Regex> = listOf(
        "/api/mail/threads",
        "/api/mail/threads/[^/]+",
        "/api/mail/messages/[^/]+/content",
    ).map(::route)

    private val keptPosts: List<Regex> = listOf(
        "/api/databases/[^/]+/query",
        "/api/databases/[^/]+/facets",
    ).map(::route)

    /** Whether the answer of [method] on [path] (without its query) of the tenant of [space] is in the offline set. */
    fun keeps(method: HttpMethod, path: String, space: String? = null): Boolean {
        val route = path.substringBefore('?')
        return when (method) {
            HttpMethod.Get -> keptGets.any { it.matches(route) } ||
                (space != null && keptSpaceGets.any { it.matches(route) })
            HttpMethod.Post -> keptPosts.any { it.matches(route) }
            else -> false
        }
    }

    /** Whether a successful [method] on [path] switches an app module, which closes or reopens databases. */
    fun switchesAppModule(method: HttpMethod, path: String): Boolean =
        method == HttpMethod.Patch && path.substringBefore('?') == "/api/app-modules"

    /**
     * Whether a successful [method] on [path] may have changed a kept answer: every request a screen announces
     * ([AuthenticatedApi.announces]) and the saving of a page's text, which the diary's period answer shows. The
     * history upload of a mailbox changes nothing kept, and it runs every few seconds while it lasts.
     */
    fun changesKept(method: HttpMethod, path: String): Boolean {
        val route = path.substringBefore('?')
        val savesPageText = method != HttpMethod.Get && method != HttpMethod.Head &&
            (route.endsWith("/page.md") || route.endsWith("/doc"))
        return AuthenticatedApi.announces(method, path) || savesPageText
    }
}

/**
 * The writes of the offline set that wait in the queue
 * (docs/adr/2026-12-16-mobile-the-device-answers-a-write-at-once-and-the-server-decides.md). [template] names the route
 * without its ids, as a recorded failure shows it; [createsId] tells that the write creates something whose id the
 * device makes up until the server answers; [shownAtOnce] tells that the answers of the offline set show the write
 * from the queue ([QueuedWriteProjection]), so it is queued and answered at once even with a connection; [keyed] tells
 * that the write carries an `Idempotency-Key` made on the device, so a repeat after a lost answer does nothing more
 * on the server. Every other
 * write goes to the server as before, and so does
 * `POST /api/calendar/items/:id/duplicate`, which the server cannot recognize when it is sent twice. An Inbox capture
 * (`POST /api/inbox/items`) is not queued here: it waits in the [CaptureOutbox]
 * (docs/adr/2026-11-27-inbox-captures-wait-in-a-device-outbox-that-outlives-the-session.md).
 */
internal enum class QueuedRoute(
    val method: HttpMethod,
    pattern: String,
    val template: String,
    val createsId: Boolean = false,
    val shownAtOnce: Boolean = false,
    val change: ChangeKind = ChangeKind.OTHER,
    val keyed: Boolean = false,
) {
    CREATE_ITEM(
        HttpMethod.Post,
        "/api/databases/[^/]+/items",
        "POST /api/databases/:id/items",
        createsId = true,
        shownAtOnce = true,
        change = ChangeKind.CREATED,
    ),
    PATCH_ITEM(
        HttpMethod.Patch,
        "/api/items/[^/]+",
        "PATCH /api/items/:id",
        shownAtOnce = true,
        change = ChangeKind.CHANGED,
    ),
    SET_PERSONAL(
        HttpMethod.Put,
        "/api/items/[^/]+/personal",
        "PUT /api/items/:id/personal",
        shownAtOnce = true,
        change = ChangeKind.CHANGED,
    ),
    DELETE_ITEM(
        HttpMethod.Delete,
        "/api/items/[^/]+",
        "DELETE /api/items/:id",
        shownAtOnce = true,
        change = ChangeKind.DELETED,
    ),
    SET_RELATION(
        HttpMethod.Put,
        "/api/items/[^/]+/relations/[^/]+",
        "PUT /api/items/:id/relations/:key",
        shownAtOnce = true,
    ),
    ADD_RELATION(
        HttpMethod.Put,
        "/api/items/[^/]+/relations/[^/]+/[^/]+",
        "PUT /api/items/:id/relations/:key/:target",
        shownAtOnce = true,
    ),
    REMOVE_RELATION(
        HttpMethod.Delete,
        "/api/items/[^/]+/relations/[^/]+/[^/]+",
        "DELETE /api/items/:id/relations/:key/:target",
        shownAtOnce = true,
    ),
    VALUE_LINK(HttpMethod.Post, "/api/items/[^/]+/links/[^/]+/[^/]+", "POST /api/items/:id/links/:key/:action"),
    OCCURRENCE(
        HttpMethod.Post,
        "/api/(events|tasks)/series/[^/]+/occurrences/[^/]+",
        "POST /api/:family/series/:id/occurrences/:date",
        createsId = true,
        shownAtOnce = true,
    ),
    SET_TASK_RECURRENCE(HttpMethod.Put, "/api/tasks/[^/]+/recurrence", "PUT /api/tasks/:id/recurrence"),
    CLEAR_TASK_RECURRENCE(HttpMethod.Delete, "/api/tasks/[^/]+/recurrence", "DELETE /api/tasks/:id/recurrence"),
    HOST_EVENT(HttpMethod.Put, "/api/tasks/[^/]+/host-events/[^/]+", "PUT /api/tasks/:id/host-events/:event"),
    COMPLETE_IN_EVENT(
        HttpMethod.Put,
        "/api/tasks/[^/]+/completed-in-event/[^/]+",
        "PUT /api/tasks/:id/completed-in-event/:event",
    ),
    PULL_FROM_EVENTS(HttpMethod.Delete, "/api/tasks/[^/]+/host-events", "DELETE /api/tasks/:id/host-events"),
    TASK_DAY_TIME(HttpMethod.Put, "/api/tasks/[^/]+/day-time/[^/]+", "PUT /api/tasks/:id/day-time/:day"),
    SHARED_PLACE(
        HttpMethod.Put,
        "/api/shared-projects/[^/]+/place",
        "PUT /api/shared-projects/:id/place",
        shownAtOnce = true,
        change = ChangeKind.CHANGED,
    ),
    INVITATION_ANSWER(
        HttpMethod.Post,
        "/api/calendar/invitations/[^/]+/respond",
        "POST /api/calendar/invitations/:id/respond",
        shownAtOnce = true,
    ),
    EVENT_ATTENDANCE_ANSWER(
        HttpMethod.Post,
        "/api/calendar/events/[^/]+/attendance/respond",
        "POST /api/calendar/events/:id/attendance/respond",
    ),
    EVENT_INVITEES(
        HttpMethod.Post,
        "/api/calendar/events/[^/]+/attendance/invitees",
        "POST /api/calendar/events/:id/attendance/invitees",
    ),
    PERIOD_PAGE(
        HttpMethod.Put,
        "/api/journal/periods/[^/]+/[^/]+/doc",
        "PUT /api/journal/periods/:type/:period/doc",
        createsId = true,
    ),
    SLEEP_NIGHT(HttpMethod.Put, "/api/sleep/nights/[^/]+", "PUT /api/sleep/nights/:night", change = ChangeKind.CHANGED),
    NOTIFICATION_PREFERENCES(
        HttpMethod.Patch,
        "/api/notification-preferences",
        "PATCH /api/notification-preferences",
        shownAtOnce = true,
        change = ChangeKind.CHANGED,
    ),
    ACCOUNT_PROFILE(
        HttpMethod.Patch,
        "/api/account/profile",
        "PATCH /api/account/profile",
        change = ChangeKind.CHANGED,
    ),
    PAGE_TITLE(
        HttpMethod.Patch,
        "/api/items/[^/]+/page/title",
        "PATCH /api/items/:id/page/title",
        change = ChangeKind.CHANGED,
    ),
    PAGE_SUBPAGES(
        HttpMethod.Post,
        "/api/items/[^/]+/page/subpages",
        "POST /api/items/:id/page/subpages",
        keyed = true,
        change = ChangeKind.CREATED,
    ),
    PAGE_DUPLICATE(
        HttpMethod.Post,
        "/api/items/[^/]+/page/duplicate",
        "POST /api/items/:id/page/duplicate",
        keyed = true,
        change = ChangeKind.CREATED,
    ),
    OPTION_UPDATE(
        HttpMethod.Patch,
        "/api/properties/[^/]+/options/[^/]+",
        "PATCH /api/properties/:id/options/:key",
        shownAtOnce = true,
        change = ChangeKind.CHANGED,
    ),
    OPTION_REMOVE(
        HttpMethod.Delete,
        "/api/properties/[^/]+/options/[^/]+",
        "DELETE /api/properties/:id/options/:key",
        shownAtOnce = true,
        change = ChangeKind.DELETED,
    ),
    TASK_SKIP(
        HttpMethod.Post,
        "/api/tasks/[^/]+/recurrence/skip",
        "POST /api/tasks/:id/recurrence/skip",
        keyed = true,
        change = ChangeKind.CHANGED,
    ),
    SERIES_END(
        HttpMethod.Post,
        "/api/events/series/[^/]+/end",
        "POST /api/events/series/:id/end",
        keyed = true,
        change = ChangeKind.DELETED,
    ),
    TRANSCRIPT_SPEAKER(
        HttpMethod.Put,
        "/api/transcripts/[^/]+/speakers/[^/]+",
        "PUT /api/transcripts/:id/speakers/:speaker",
        change = ChangeKind.CHANGED,
    ),
    ACTION_ITEM_STATE(
        HttpMethod.Put,
        "/api/transcripts/[^/]+/action-items/[^/]+/state",
        "PUT /api/transcripts/:id/action-items/:item/state",
        change = ChangeKind.CHANGED,
    ),
    ACTION_ITEM_TASK(
        HttpMethod.Post,
        "/api/transcripts/[^/]+/action-items/[^/]+/task",
        "POST /api/transcripts/:id/action-items/:item/task",
        keyed = true,
        change = ChangeKind.CREATED,
    ),
    ACTION_ITEM_TASK_REMOVE(
        HttpMethod.Delete,
        "/api/transcripts/[^/]+/action-items/[^/]+/task",
        "DELETE /api/transcripts/:id/action-items/:item/task",
        change = ChangeKind.DELETED,
    ),
    INBOX_ITEM_EDIT(
        HttpMethod.Patch,
        "/api/inbox/items/[^/]+",
        "PATCH /api/inbox/items/:id",
        change = ChangeKind.CHANGED,
    ),
    INBOX_ITEM_DELETE(
        HttpMethod.Delete,
        "/api/inbox/items/[^/]+",
        "DELETE /api/inbox/items/:id",
        change = ChangeKind.DELETED,
    ),
    INBOX_ITEM_TYPE(
        HttpMethod.Put,
        "/api/inbox/items/[^/]+/type",
        "PUT /api/inbox/items/:id/type",
        keyed = true,
        change = ChangeKind.CHANGED,
    ),
    PROPOSAL_CONFIRM(
        HttpMethod.Post,
        "/api/proposals/[^/]+/confirm",
        "POST /api/proposals/:id/confirm",
        keyed = true,
        shownAtOnce = true,
        change = ChangeKind.CHANGED,
    ),
    PROPOSAL_REJECT(
        HttpMethod.Post,
        "/api/proposals/[^/]+/reject",
        "POST /api/proposals/:id/reject",
        keyed = true,
        shownAtOnce = true,
        change = ChangeKind.DELETED,
    ),
    PROPOSAL_REOPEN(HttpMethod.Post, "/api/proposals/[^/]+/reopen", "POST /api/proposals/:id/reopen", keyed = true),
    PROPOSAL_RECOMPUTE(
        HttpMethod.Post,
        "/api/proposals/[^/]+/recompute",
        "POST /api/proposals/:id/recompute",
        keyed = true,
    ),
    APPROVAL_DECISION(
        HttpMethod.Patch,
        "/api/approval-requests/[^/]+",
        "PATCH /api/approval-requests/:id",
        keyed = true,
        shownAtOnce = true,
        change = ChangeKind.CHANGED,
    ),
    ;

    private val regex = route(pattern)

    /**
     * Whether a write of this route with [body] may wait on the device: a confirmation that carries a credential is
     * sent at once, so the credential is never written to the queue.
     */
    fun accepts(body: String?): Boolean =
        this != PROPOSAL_CONFIRM || parseJsonObject(body)?.containsKey("credential") != true

    companion object {
        /** The queued route of [method] on [path] (without its query), or `null` for a write that is not queued. */
        fun of(method: HttpMethod, path: String): QueuedRoute? {
            val route = path.substringBefore('?')
            return entries.firstOrNull { it.method == method && it.regex.matches(route) }
        }
    }
}

private fun route(pattern: String) = Regex("^$pattern$")
