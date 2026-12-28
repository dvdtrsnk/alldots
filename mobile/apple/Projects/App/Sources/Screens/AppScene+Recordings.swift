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
        case .recordings(let tab, let space):
            recordingsView(tab: tab, space: space, composition: composition)
        case .transcript(let recordingId, let tab, let space):
            transcriptView(recordingId: recordingId, tab: tab, space: space, composition: composition)
        case .pending, .profile, .space, .tasks, .details, .collection, .collectionItem, .itemSheet, .sleepPlan,
             .sleepNight, .calendars, .invitations, .newItem, .notes, .inbox, .mailList, .mailThread, .mailFolders,
             .mailCompose, .projectMail, .projectMailThread, .projectMailSignals, .sempProjectAgent, .sempSpaceRun,
             .sempStatus, .appBlockingSettings,
             .calendarAgenda, .habits, .projectSharing:
            EmptyView()
        }
    }
}

// MARK: - Recordings of a space
private extension AppScene {

    /// The recordings of the shared space `space`, or the person's own when it is nil; a space's models come from the
    /// space, so none is made over the person's own data.
    @ViewBuilder
    static func recordingsView(tab: AppTab, space: String?, composition: AppComposition) -> some View {
        if let space {
            RecordingsScreenFactory.recordings(
                makeModel: { composition.models.makeSpace(spaceId: space).makeRecordings() },
                makeRecorder: { composition.models.makeSpace(spaceId: space).makeRecorder(eventId: nil) },
                router: composition.recordingsRouter(in: tab, space: space)
            )
        } else {
            RecordingsScreenFactory.recordings(
                makeModel: { composition.models.makeRecordings() },
                makeRecorder: { composition.models.makeRecorder(eventId: nil) },
                router: composition.recordingsRouter(in: tab)
            )
        }
    }

    /// The transcript of a recording of the shared space `space`, or of the person's own when it is nil.
    @ViewBuilder
    static func transcriptView(
        recordingId: String,
        tab: AppTab,
        space: String?,
        composition: AppComposition
    ) -> some View {
        if let space {
            RecordingsScreenFactory.transcript(
                makeModel: { composition.models.makeSpace(spaceId: space).makeTranscript(transcriptId: recordingId) },
                router: composition.recordingsRouter(in: tab, space: space)
            )
        } else {
            RecordingsScreenFactory.transcript(
                makeModel: { composition.models.makeTranscript(transcriptId: recordingId) },
                router: composition.recordingsRouter(in: tab)
            )
        }
    }
}

// MARK: - Podrobnosti
extension AppScene {

    /// The Podrobnosti sheet of a task, or the sheet of an event, which switches between its Podrobnosti and its page,
    /// also for an event of a shared space. An event whose sheet knows no stack has no page to open, so it shows only
    /// its Podrobnosti.
    @MainActor
    static func detailsView(_ target: ItemDetailsTarget, composition: AppComposition) -> some View {
        // Opened from the calendar, the sheet grows out of the item's block there and shrinks back into it.
        detailsContent(target, composition: composition)
            .itemZoomDestination(target.tab == .calendar ? target.id : nil)
    }

    @MainActor
    @ViewBuilder
    private static func detailsContent(_ target: ItemDetailsTarget, composition: AppComposition) -> some View {
        if target.kind == .event, let tab = target.tab {
            EventSheet(target: target, tab: tab, composition: composition)
        } else if let space = target.space {
            // A task of a shared space opens as its Podrobnosti. The invitee picker has nothing to open from, for a
            // space keeps the invitations of its events personal.
            TasksScreenFactory.details(
                kind: target.kind,
                itemId: target.id,
                makeModel: { composition.models(in: space).makeItemDetails(kind: target.kind, itemId: target.id) },
                makeNote: { composition.models(in: space).makeNoteEditor(source: $0) },
                pickers: ItemDetailsPickers(
                    invitees: { composition.makeInviteePicker(in: space, invitesByMail: $0) },
                    members: { composition.makeMemberPicker(in: space, chosen: $0) }
                ),
                router: target.tab.map { composition.itemDetailsRouter(in: $0, space: space) }
            )
        } else {
            TasksScreenFactory.details(
                kind: target.kind,
                itemId: target.id,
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
