@preconcurrency internal import SharedSDK

/// Creates the screen models of one shared space from the Kotlin `SpaceContentSDK`, which keeps the space's data apart
/// from every other tenant's.
@MainActor
public final class SharedSpaceScreenModelFactory {

    // MARK: - Dependencies
    let space: SharedSDK.SpaceContentSDK

    // MARK: - Init
    init(_ space: SharedSDK.SpaceContentSDK) {
        self.space = space
    }
}

// MARK: - Protocol conformance
extension SharedSpaceScreenModelFactory: SpaceScreenModelFactory {

    public func makeOverview() -> any OverviewScreenModel {
        SharedOverviewScreenModel(space.overviewViewModel())
    }

    public func makeTasks(start: TasksStart) -> any TasksScreenModel {
        SharedTasksScreenModel(
            space.tasksViewModel(today: { IsoDay.today() }, start: SharedTasksScreenModel.start(start))
        )
    }

    public func makeItemDetails(kind: ItemKind, itemId: String) -> any ItemDetailsScreenModel {
        SharedItemDetailsScreenModel(space.itemDetailsViewModel(kind: kind.shared, itemId: itemId))
    }

    public func makeCollection(target: CollectionTarget) -> any CollectionScreenModel {
        SharedCollectionScreenModel(
            space.collections.collectionViewModel(target: SharedCollectionScreenModel.target(target))
        )
    }

    public func makeItem(itemId: String, databaseKey: String?) -> any ItemScreenModel {
        SharedItemScreenModel(space.collections.itemViewModel(itemId: itemId, databaseKeyHint: databaseKey))
    }

    public func makeMemberPicker(chosen: [String]) -> any MemberPickerScreenModel {
        SharedMemberPickerScreenModel(space.memberPickerViewModel(chosen: chosen))
    }

    public func makeRecordings() -> any RecordingsScreenModel {
        SharedRecordingsScreenModel(space.recordingsViewModel())
    }

    public func makeRecorder(eventId: String?) -> any RecorderScreenModel {
        SharedRecorderScreenModel(space.recorderViewModel(eventId: eventId))
    }

    public func makeTranscript(transcriptId: String) -> any TranscriptScreenModel {
        SharedTranscriptScreenModel(space.transcriptViewModel(transcriptId: transcriptId))
    }

    public func makeMeeting(eventId: String) -> any MeetingScreenModel {
        SharedMeetingScreenModel(space.meetingViewModel(eventId: eventId))
    }

    public func makeSempProjectAgent(projectId: String) -> any SempProjectAgentScreenModel {
        SharedSempProjectAgentScreenModel(space.projectAgentViewModel(projectId: projectId))
    }

    public func makeSempRun(runId: String, messageId: String?) -> any SempRunScreenModel {
        SharedSempRunScreenModel(space.runViewModel(runId: runId, messageId: messageId))
    }

    public func makeProjectMail(projectId: String) -> any ProjectMailScreenModel {
        SharedProjectMailScreenModel(space.projectMailViewModel(projectId: projectId))
    }

    public func makeProjectMailThread(threadId: String) -> any ProjectMailThreadScreenModel {
        SharedProjectMailThreadScreenModel(space.projectMailThreadViewModel(
            threadId: threadId, showsHtml: SharedScreenModelFactory.isMac
        ))
    }

    public func pagePath(itemId: String) async -> [NoteEditorPathStep] {
        // Only a cancelled read throws.
        let path = try? await space.noteEditor.pagePath(itemId: itemId)
        return path?.map(NoteEditorPathStep.init) ?? []
    }

    public func makeNoteEditor(source: NoteEditorSource) -> any NoteEditorScreenModel {
        SharedNoteEditorScreenModel(
            space.noteEditor.noteEditorViewModel(source: SharedNoteEditorScreenModel.source(source))
        )
    }
}
