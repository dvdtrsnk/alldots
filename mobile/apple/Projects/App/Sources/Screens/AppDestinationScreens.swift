import AccountFeature
import CalendarFeature
import CollectionsFeature
import CoreKit
import DesignSystem
import InboxFeature
import JournalFeature
import NotesFeature
import OverviewFeature
import SempFeature
import SharingFeature
import SleepFeature
import SwiftUI
import TasksFeature

// Concrete views for destinations of `AppScene.destinationView`: opaque helper functions inside its large
// conditional-content tree crash the Swift 6.4 compiler while it emits a reabstraction thunk.

/// The calendars sheet: which calendars show, their colours and notifications.
struct CalendarsSheet: View {

    let composition: AppComposition

    var body: some View {
        NavigationStack {
            CalendarScreenFactory.calendars(
                makeModel: { composition.models.makeCalendarList() },
                router: composition.calendarRouter
            )
        }
    }
}

/// The invitations sheet.
struct InvitationsSheet: View {

    let composition: AppComposition

    var body: some View {
        NavigationStack {
            CalendarScreenFactory.invitations(makeModel: { composition.models.makeInvitations() })
        }
    }
}

/// The new item sheet, opened for the day `day`, starting at `startMinutes` when it is given.
struct NewItemSheet: View {

    let day: String
    let startMinutes: Int?
    let composition: AppComposition

    var body: some View {
        NavigationStack {
            CalendarScreenFactory.newItem(
                day: day,
                startMinutes: startMinutes,
                people: NewItemPeople(
                    title: TasksScreenFactory.assigneesLabel,
                    summary: { TasksScreenFactory.newTaskAssignees($0) },
                    picker: { spaceId, chosen, confirmed in
                        AnyView(TasksScreenFactory.memberPicker(
                            makeModel: { makeMembers(spaceId: spaceId, chosen: chosen) },
                            confirmed: confirmed
                        ))
                    }
                ),
                makeModel: { composition.models.makeNewItem(day: $0) }
            )
        }
        .onDisappear { composition.calendarRouter.newItemSheetClosed() }
    }

    /// The people of a shared task are picked in the tenant of its project.
    func makeMembers(spaceId: String, chosen: [String]) -> any MemberPickerScreenModel {
        composition.models.makeSpace(spaceId: spaceId).makeMemberPicker(chosen: chosen)
    }
}

/// The Tasks screen, started as `start` says, on the stack of `tab`; `space` is the shared space whose tasks it shows.
/// The tasks of one project are read from the merged list of every tenant, whichever tenant the project is in.
struct TasksDestination: View {

    let start: TasksStart
    let tab: AppTab
    let space: String?
    let composition: AppComposition

    var body: some View {
        let tenant = start.projectId == nil ? space : nil
        TasksScreenFactory.tasks(
            makeModel: { composition.models(in: tenant).makeTasks(start: start) },
            makeMembers: makeMembers,
            router: composition.tasksRouter(in: tab, space: tenant)
        )
    }

    /// The people of a row are picked in the tenant of the row; the merged list has none of its own.
    func makeMembers(spaceId: String, chosen: [String]) -> any MemberPickerScreenModel {
        composition.models.makeSpace(spaceId: spaceId).makeMemberPicker(chosen: chosen)
    }
}

/// A collection of any database, narrowed by `target`, on the stack of `tab`; `space` is the shared space it is of.
struct CollectionDestination: View {

    let target: CollectionTarget
    let tab: AppTab
    let space: String?
    let composition: AppComposition

    var body: some View {
        CollectionsScreenFactory.collection(
            target,
            makeModel: { composition.models(in: space).makeCollection(target: $0) },
            router: composition.collectionsRouter(in: tab, space: space)
        )
    }
}

/// The page of notes of an item, on the stack of `tab`.
struct NotesDestination: View {

    let itemId: String
    let tab: AppTab
    /// The titles of the pages above a subpage, outermost first; empty for a page of its own.
    let trail: [String]
    let focusTitle: Bool
    /// The shared space the page belongs to, nil for a page of the person's own.
    let space: String?
    let composition: AppComposition

    var body: some View {
        // A subpage's title is its block in the parent page, which renaming changes.
        NotesScreenFactory.page(
            trail: trail,
            focusTitle: focusTitle,
            makeModel: {
                composition.models(in: space)
                    .makeNoteEditor(source: .page(itemId: itemId, titleEditable: !trail.isEmpty))
            },
            router: composition.notesRouter(in: tab, space: space)
        )
    }
}

/// The overview of a shared space, on the stack of `tab`, titled with the space's `name`. Its rows open the tasks, the
/// projects and the collections of that space only.
struct SpaceDestination: View {

    let spaceId: String
    let name: String
    let tab: AppTab
    let composition: AppComposition

    var body: some View {
        OverviewScreenFactory.overview(
            title: name,
            makeModel: { composition.models(in: spaceId).makeOverview() },
            // A space's overview has no search: the screen never asks for the model.
            makeSearch: { ScriptedSearchScreenModel(state: SearchState()) },
            router: composition.overviewRouter(inSpace: spaceId, tab: tab)
        )
    }
}

/// The Inbox, on the stack of `tab`.
struct InboxDestination: View {

    let tab: AppTab
    let composition: AppComposition

    var body: some View {
        InboxScreenFactory.inbox(
            makeModel: { composition.models.makeInbox() },
            makeNote: { composition.models.makeNoteEditor(source: $0) },
            router: composition.inboxRouter(in: tab)
        )
    }
}

/// The sleep sheets: the plan and one night (`sleepPlan` and `sleepNight`). Their wake settings are a page pushed on
/// the sheet's own stack. A night opened from the calendar grows out of its band there.
struct SleepDestination: View {

    let destination: AppDestination
    let composition: AppComposition

    var body: some View {
        switch destination {
        case .sleepPlan(let night):
            SleepScreenFactory.plan(
                makeModel: { composition.models.makeSleep(night: night, startOnNight: false) },
                makeWakeSettings: { composition.models.makeWakeSettings() }
            )
        case .sleepNight(let night):
            SleepScreenFactory.night(
                makeModel: { composition.models.makeSleep(night: night, startOnNight: true) },
                makeWakeSettings: { composition.models.makeWakeSettings() }
            )
            .itemZoomDestination(ItemZoomID.sleep(night: night))
        case .pending, .profile, .space, .tasks, .details, .collection, .collectionItem, .itemSheet, .calendars,
             .invitations, .newItem, .notes, .inbox, .mailList, .mailThread, .mailFolders, .mailCompose,
             .projectMail, .projectMailThread, .projectMailSignals, .sempProjectAgent, .sempSpaceRun, .sempStatus,
             .appBlockingSettings, .recordings,
             .transcript, .calendarAgenda, .habits, .projectSharing:
            EmptyView()
        }
    }
}

/// The destinations of the app's own screens: the notice for a screen that is not built, the profile and Semp.
struct ShellDestination: View {

    let destination: AppDestination
    let composition: AppComposition

    var body: some View {
        switch destination {
        case .pending(let title):
            PendingScreen(title: title)
        case .profile(let opening):
            ProfileSheet(
                opening: opening,
                models: composition.models,
                navigation: composition.navigation,
                notifications: composition.notifications
            )
        case .sempProjectAgent(let projectId, let tab, let space):
            SempScreenFactory.projectAgent(
                makeModel: { composition.models(in: space).makeSempProjectAgent(projectId: projectId) },
                router: composition.sempRouter(in: tab, space: space)
            )
        case .sempSpaceRun(let runId, let messageId, let tab, let space):
            SempScreenFactory.run(
                makeModel: { composition.models(in: space).makeSempRun(runId: runId, messageId: messageId) },
                router: composition.sempRouter(in: tab, space: space)
            )
        case .sempStatus:
            SempScreenFactory.status(
                makeModel: { composition.models.makeSempStatus() },
                router: composition.sempRouter
            )
        case .appBlockingSettings:
            AccountScreenFactory.appBlockingSettings(
                recognisedApps: AppBlockingCatalog.bundled.entries.count,
                shortcutFile: { AppBlockingShortcutFile.staged($0) },
                makeModel: { composition.models.makeAppBlockingSettings() }
            )
        case .projectSharing(let projectId, let tab):
            SharingScreenFactory.sharing(
                makeModel: { composition.models.makeProjectSharing(projectId: projectId) },
                router: AppSharingRouter(context: composition.navigation, tab: tab, projectId: projectId)
            )
        case .space, .tasks, .details, .collection, .collectionItem, .itemSheet, .sleepPlan, .sleepNight, .calendars,
             .invitations, .newItem, .notes, .inbox, .mailList, .mailThread, .mailFolders, .mailCompose,
             .projectMail, .projectMailThread, .projectMailSignals, .recordings, .transcript, .calendarAgenda, .habits:
            EmptyView()
        }
    }
}
