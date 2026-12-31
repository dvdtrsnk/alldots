import CoreKit
import NavigatorUI

/// Every screen the app pushes or presents. `AppScene` provides their views, because the features that render
/// them know neither each other nor the navigation library.
enum AppDestination: Hashable {

    /// A screen a later wave of the app builds, shown as a notice that names it by `title`.
    case pending(title: String)
    /// The profile and settings of the account, presented as a sheet; it opens on `opening`, pushed over the profile.
    case profile(opening: [ProfileSheetPage] = [])
    /// The overview of the shared space `spaceId`, called `name`, on the stack of `tab`. The screens it opens carry the
    /// space, so that their models come from the space and never from the person's own data.
    case space(spaceId: String, name: String, tab: AppTab)
    /// The Tasks screen, started as `start` says, on the stack of `tab`; `space` is the shared space whose tasks it
    /// shows, nil for the person's own.
    case tasks(TasksStart, tab: AppTab, space: String? = nil)
    /// The Podrobnosti sheet of a task, or the sheet of an event with its Podrobnosti and its page; it is presented
    /// over the stack that asked for it.
    case details(ItemDetailsTarget)
    /// A collection of any database (Projects, People, Companies, Events, Files), narrowed by its target, on the
    /// stack of `tab`.
    case collection(CollectionTarget, tab: AppTab, space: String? = nil)
    /// The detail of an item of any database on the stack of `tab`; `databaseKey` is its database's canonical key, if
    /// the caller knows it.
    case collectionItem(itemId: String, databaseKey: String?, tab: AppTab, space: String? = nil)
    /// The detail of an item presented as a sheet over the stack of `tab`, for the databases whose items the design
    /// opens in place (companies, files, books, films, recipes, health records); what it opens goes onto that stack.
    case itemSheet(itemId: String, databaseKey: String?, tab: AppTab, space: String? = nil)
    /// The sleep plan sheet; `night` is the evening (`YYYY-MM-DD`) whose ring it shows, or nil.
    case sleepPlan(night: String?)
    /// The sheet of one night (`YYYY-MM-DD`), which opens on that night.
    case sleepNight(night: String)
    /// The calendars sheet: which calendars show, their colours and notifications.
    case calendars
    /// The invitations sheet.
    case invitations
    /// The sheet of a project's sharing, presented over the stack of `tab`.
    case projectSharing(projectId: String, tab: AppTab)
    /// The new item sheet, opened for the day `YYYY-MM-DD`, starting at `startMinutes` of the day when it is given.
    case newItem(day: String, startMinutes: Int? = nil)
    /// The page of notes of an item (a project or a subpage), on the stack of `tab`. A subpage has the
    /// titles of the pages above it in `trail`, outermost first; `focusTitle` when it was just made from an empty
    /// block.
    case notes(itemId: String, tab: AppTab, trail: [String] = [], focusTitle: Bool = false, space: String? = nil)
    /// The Inbox, on the stack of `tab`.
    case inbox(tab: AppTab)

    // MARK: - Mail
    /// A thread list on the stack of `tab`: all mail, a project, the mail linked to a project of a space, a folder or a
    /// mailbox.
    case mailList(MailListStart, title: String?, tab: AppTab)
    case mailThread(threadId: String, tab: AppTab)
    case mailFolders(tab: AppTab)
    /// The conversations of the shared project `projectId` of the space `space`, on the stack of `tab`.
    case projectMail(projectId: String, tab: AppTab, space: String)
    /// One conversation of a shared project's mail, by its thread or its Threads item, on the stack of `tab`.
    case projectMailThread(threadId: String, tab: AppTab, space: String)
    /// The editor of a message, presented as a sheet.
    case mailCompose(MailComposeStart)
    /// The mail signals of a project: which people, domains and keywords mark its threads.
    case projectMailSignals(projectId: String, tab: AppTab)
    /// The agent of a project, on the stack of `tab`: its instructions, tools, automatic tasks and runs; `space` is the
    /// shared space the project belongs to, nil for a project of the person's own.
    case sempProjectAgent(projectId: String, tab: AppTab, space: String? = nil)
    /// One run of an agent of the shared space `space`, on the stack of `tab`. A run of the person's own opens in the
    /// chat.
    case sempSpaceRun(runId: String, messageId: String?, tab: AppTab, space: String)
    /// The health of Semp. The profile reaches it from its problems count.
    case sempStatus
    /// The settings of App blocking. The Overview row and the module row of the app modules page reach it.
    case appBlockingSettings

    /// The habits, on the stack of `tab`: the tracked task series with their streaks and days.
    case habits(tab: AppTab)
    /// The recordings, on the stack of `tab`: the list and the recorder of a recording without an event; `space` is the
    /// shared space whose recordings they are, nil for the person's own.
    case recordings(tab: AppTab, space: String? = nil)
    /// The transcript of the recording `recordingId`, on the stack of `tab`; `space` is the shared space it belongs to,
    /// nil for the person's own.
    case transcript(recordingId: String, tab: AppTab, space: String? = nil)

    /// The calendar as a list from `day` (`YYYY-MM-DD`) on, on the Calendar tab's stack.
    case calendarAgenda(day: String, searching: Bool = false)
}

// MARK: - Presentation
extension AppDestination {

    /// Whether the destination is presented as a sheet over a stack, which covers the Semp bubble of the scene.
    var presentsAsSheet: Bool {
        switch self {
        case .profile, .details, .sleepPlan, .sleepNight, .calendars, .invitations, .newItem,
             .mailCompose, .itemSheet, .projectSharing: true
        case .pending, .space, .tasks, .collection, .collectionItem, .notes, .inbox, .mailList,
             .mailThread, .mailFolders, .projectMail, .projectMailThread, .projectMailSignals, .sempProjectAgent,
             .sempSpaceRun,
             .sempStatus, .appBlockingSettings, .habits, .recordings, .transcript, .calendarAgenda: false
        }
    }
}

// MARK: - Space
extension AppDestination {

    /// The shared space the destination belongs to, or nil for a screen of the person's own data alone. The list of the
    /// mail linked to a project of a space belongs to that space. When the person loses the space, a stack that holds
    /// one of its destinations closes once one is in front (`NavigationContext.closeLostSpaces()`).
    var space: String? {
        switch self {
        case .space(let spaceId, _, _): spaceId
        case .tasks(_, _, let space), .collection(_, _, let space), .collectionItem(_, _, _, let space),
             .itemSheet(_, _, _, let space), .notes(_, _, _, _, let space), .recordings(_, let space),
             .transcript(_, _, let space), .sempProjectAgent(_, _, let space): space
        case .sempSpaceRun(_, _, _, let space), .projectMail(_, _, let space), .projectMailThread(_, _, let space):
            space
        case .details(let target): target.space
        case .mailList(let start, _, _): start.spaceProject?.spaceId
        case .pending, .profile, .sleepPlan, .sleepNight, .calendars, .invitations, .newItem, .inbox,
             .mailThread, .mailFolders, .mailCompose, .projectMailSignals, .sempStatus,
             .appBlockingSettings, .habits, .calendarAgenda, .projectSharing: nil
        }
    }
}

// MARK: - Item
extension AppDestination {

    /// The item the destination is the page or the sheet of, nil for a screen of no single item.
    var itemId: String? {
        switch self {
        case .details(let target): target.id
        case .collectionItem(let itemId, _, _, _), .itemSheet(let itemId, _, _, _), .notes(let itemId, _, _, _, _):
            itemId
        case .projectMailThread(let threadId, _, _): threadId
        case .pending, .profile, .space, .tasks, .collection, .sleepPlan, .sleepNight, .calendars, .invitations,
             .projectSharing, .newItem, .inbox, .mailList, .mailThread, .mailFolders, .projectMail, .mailCompose,
             .projectMailSignals, .sempProjectAgent, .sempSpaceRun, .sempStatus, .appBlockingSettings, .habits,
             .recordings, .transcript, .calendarAgenda: nil
        }
    }
}

// MARK: - NavigationProvidedDestination
extension AppDestination: NavigationProvidedDestination {}
