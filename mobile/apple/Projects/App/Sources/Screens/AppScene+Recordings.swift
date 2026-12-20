import CoreKit
import DesignSystem
import RecordingsFeature
import SwiftUI
import TasksFeature

// MARK: - Recordings
extension AppScene {

    /// The views of the recordings and of the transcript of a recording.
    @ViewBuilder
    static func recordingsDestinationView(_ destination: AppDestination, composition: AppComposition) -> some View {
        switch destination {
        case .recordings(let tab):
            RecordingsScreenFactory.recordings(
                makeModel: { composition.models.makeRecordings() },
                makeRecorder: { composition.models.makeRecorder(eventId: nil) },
                router: composition.recordingsRouter(in: tab)
            )
        case .transcript(let recordingId, let tab):
            RecordingsScreenFactory.transcript(
                makeModel: { composition.models.makeTranscript(transcriptId: recordingId) },
                router: composition.recordingsRouter(in: tab)
            )
        case .pending, .profile, .space, .tasks, .details, .collection, .collectionItem, .itemSheet, .sleepPlan,
             .sleepNight, .calendars, .invitations, .newItem, .notes, .inbox, .mailList, .mailThread, .mailFolders,
             .mailCompose, .projectMailSignals, .sempProjectAgent, .sempStatus, .appBlockingSettings, .calendarAgenda,
             .habits:
            EmptyView()
        }
    }
}

// MARK: - Podrobnosti
extension AppScene {

    /// The Podrobnosti sheet of a task, or the sheet of an event, which switches between its Podrobnosti and its page.
    /// An event whose sheet knows no stack has no page to open, so it shows only its Podrobnosti.
    @MainActor
    static func detailsView(_ target: ItemDetailsTarget, composition: AppComposition) -> some View {
        // Opened from the calendar, the sheet grows out of the item's block there and shrinks back into it.
        detailsContent(target, composition: composition)
            .itemZoomDestination(target.tab == .calendar ? target.id : nil)
    }

    @MainActor
    @ViewBuilder
    private static func detailsContent(_ target: ItemDetailsTarget, composition: AppComposition) -> some View {
        if let space = target.space {
            // An item of a shared space opens as its Podrobnosti alone, an event too: a space event has no page and no
            // invitees, so the invitee picker has nothing to open from.
            TasksScreenFactory.details(
                makeModel: { composition.models(in: space).makeItemDetails(kind: target.kind, itemId: target.id) },
                makeNote: { composition.models(in: space).makeNoteEditor(source: $0) },
                pickers: ItemDetailsPickers(
                    invitees: { _ in ScriptedInviteePickerScreenModel(state: InviteePickerState()) },
                    members: { composition.makeMemberPicker(in: space, chosen: $0) }
                ),
                router: target.tab.map { composition.itemDetailsRouter(in: $0, space: space) }
            )
        } else if target.kind == .event, let tab = target.tab {
            EventSheet(target: target, tab: tab, composition: composition)
        } else {
            TasksScreenFactory.details(
                makeModel: { composition.models.makeItemDetails(kind: target.kind, itemId: target.id) },
                makeNote: { composition.models.makeNoteEditor(source: $0) },
                pickers: ItemDetailsPickers(
                    invitees: { composition.models.makeInviteePicker(invitesByMail: $0) },
                    members: { composition.makeMemberPicker(in: nil, chosen: $0) }
                ),
                router: target.tab.map { composition.itemDetailsRouter(in: $0) }
            )
        }
    }
}
