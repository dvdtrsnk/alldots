import CoreKit

/// The screen models of one shared space for a test or a preview. A test scripts the ones it is about by setting the
/// closure of their name; every other one is the real, signed-out model over a session kept in memory.
///
///     models.space = { spaceId in
///         let space = ScriptedSpaceScreenModelFactory(spaceId)
///         space.item = { _, _ in ScriptedItemScreenModel(state: .content) }
///         return space
///     }
@MainActor
public final class ScriptedSpaceScreenModelFactory: SpaceScreenModelFactory {

    // MARK: - Scripts
    public var overview: (@MainActor () -> any OverviewScreenModel)?
    public var tasks: (@MainActor (TasksStart) -> any TasksScreenModel)?
    public var itemDetails: (@MainActor (ItemKind, String) -> any ItemDetailsScreenModel)?
    public var collection: (@MainActor (CollectionTarget) -> any CollectionScreenModel)?
    public var item: (@MainActor (String, String?) -> any ItemScreenModel)?
    public var noteEditor: (@MainActor (NoteEditorSource) -> any NoteEditorScreenModel)?
    public var sempProjectAgent: (@MainActor (String) -> any SempProjectAgentScreenModel)?
    public var sempRun: (@MainActor (String, String?) -> any SempRunScreenModel)?
    public var memberPicker: (@MainActor ([String]) -> any MemberPickerScreenModel)?
    public var recordings: (@MainActor () -> any RecordingsScreenModel)?
    public var recorder: (@MainActor (String?) -> any RecorderScreenModel)?
    public var transcript: (@MainActor (String) -> any TranscriptScreenModel)?
    public var meeting: (@MainActor (String) -> any MeetingScreenModel)?
    public var projectMail: (@MainActor (String) -> any ProjectMailScreenModel)?
    public var projectMailThread: (@MainActor (String) -> any ProjectMailThreadScreenModel)?

    // MARK: - Properties
    public let spaceId: String
    private lazy var real = SharedScreenModelFactory(
        sessionStore: .memory,
        deviceServices: SharedDeviceNotifications(sessionStore: .memory).deviceServices
    ).makeSpace(spaceId: spaceId)

    // MARK: - Init
    public init(_ spaceId: String) {
        self.spaceId = spaceId
    }

    // MARK: - SpaceScreenModelFactory
    public func makeOverview() -> any OverviewScreenModel { overview?() ?? real.makeOverview() }

    public func makeTasks(start: TasksStart) -> any TasksScreenModel { tasks?(start) ?? real.makeTasks(start: start) }

    public func makeItemDetails(kind: ItemKind, itemId: String) -> any ItemDetailsScreenModel {
        itemDetails?(kind, itemId) ?? real.makeItemDetails(kind: kind, itemId: itemId)
    }

    public func makeCollection(target: CollectionTarget) -> any CollectionScreenModel {
        collection?(target) ?? real.makeCollection(target: target)
    }

    public func makeItem(itemId: String, databaseKey: String?) -> any ItemScreenModel {
        item?(itemId, databaseKey) ?? real.makeItem(itemId: itemId, databaseKey: databaseKey)
    }

    public func makeNoteEditor(source: NoteEditorSource) -> any NoteEditorScreenModel {
        noteEditor?(source) ?? real.makeNoteEditor(source: source)
    }

    public func makeSempProjectAgent(projectId: String) -> any SempProjectAgentScreenModel {
        sempProjectAgent?(projectId) ?? real.makeSempProjectAgent(projectId: projectId)
    }

    public func makeSempRun(runId: String, messageId: String?) -> any SempRunScreenModel {
        sempRun?(runId, messageId) ?? real.makeSempRun(runId: runId, messageId: messageId)
    }

    public func makeMemberPicker(chosen: [String]) -> any MemberPickerScreenModel {
        memberPicker?(chosen) ?? real.makeMemberPicker(chosen: chosen)
    }

    public func makeRecordings() -> any RecordingsScreenModel { recordings?() ?? real.makeRecordings() }

    public func makeRecorder(eventId: String?) -> any RecorderScreenModel {
        recorder?(eventId) ?? real.makeRecorder(eventId: eventId)
    }

    public func makeTranscript(transcriptId: String) -> any TranscriptScreenModel {
        transcript?(transcriptId) ?? real.makeTranscript(transcriptId: transcriptId)
    }

    public func makeMeeting(eventId: String) -> any MeetingScreenModel {
        meeting?(eventId) ?? real.makeMeeting(eventId: eventId)
    }

    public func makeProjectMail(projectId: String) -> any ProjectMailScreenModel {
        projectMail?(projectId) ?? real.makeProjectMail(projectId: projectId)
    }

    public func makeProjectMailThread(threadId: String) -> any ProjectMailThreadScreenModel {
        projectMailThread?(threadId) ?? real.makeProjectMailThread(threadId: threadId)
    }
}
