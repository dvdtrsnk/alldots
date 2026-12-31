import CoreKit

/// The screen models of one shared space, scripted, which remember what was asked of them: a test sees from which
/// factory a screen of the space got its model.
@MainActor
final class RecordingSpaceModels: SpaceScreenModelFactory {

    // MARK: - Properties
    /// The overview of the space; a test scripts the rows it raises.
    let overview: ScriptedOverviewScreenModel
    /// The way to each subpage of the space; any other item has none.
    var pagePaths: [String: [NoteEditorPathStep]] = [:]
    func pagePath(itemId: String) async -> [NoteEditorPathStep]? { pagePaths[itemId] ?? [] }
    private(set) var overviews = 0
    private(set) var tasks: [TasksStart] = []
    private(set) var itemDetails: [String] = []
    /// The kind of each item whose details were asked for, in order.
    private(set) var itemDetailKinds: [ItemKind] = []
    /// The model of each Podrobnosti asked for, in order; a test raises what they tell.
    private(set) var itemDetailsModels: [ScriptedItemDetailsScreenModel] = []
    private(set) var collections: [CollectionTarget] = []
    private(set) var items: [String] = []
    /// The model of each item page asked for, in order; a test publishes what they show.
    private(set) var itemModels: [ScriptedItemScreenModel] = []
    private(set) var notes: [NoteEditorSource] = []
    private(set) var memberPickers: [[String]] = []
    private(set) var recordings = 0
    private(set) var recorders: [String?] = []
    /// What the page of an event shows; a test scripts a page the server refused.
    var meetingState = MeetingState(phase: .content, title: "Space meeting", inSpace: true)
    /// The event of each page asked for, in order.
    private(set) var meetings: [String] = []
    private(set) var transcripts: [String] = []
    /// The project of each agent page asked for, in order.
    private(set) var projectAgents: [String] = []
    private(set) var runs: [String] = []
    /// The project of each mail list and the thread of each conversation asked for, in order.
    private(set) var projectMail: [String] = []
    private(set) var projectMailThreads: [String] = []

    // MARK: - Init
    init(overview: ScriptedOverviewScreenModel = ScriptedOverviewScreenModel(state: .loading)) {
        self.overview = overview
    }

    // MARK: - Protocol conformance
    func makeOverview() -> any OverviewScreenModel {
        overviews += 1
        return overview
    }

    func makeTasks(start: TasksStart) -> any TasksScreenModel {
        tasks.append(start)
        return ScriptedTasksScreenModel(state: TasksState(inSpace: true))
    }

    func makeItemDetails(kind: ItemKind, itemId: String) -> any ItemDetailsScreenModel {
        itemDetails.append(itemId)
        itemDetailKinds.append(kind)
        let model = ScriptedItemDetailsScreenModel(state: ItemDetailsState(kind: kind, inSpace: true))
        itemDetailsModels.append(model)
        return model
    }

    func makeCollection(target: CollectionTarget) -> any CollectionScreenModel {
        collections.append(target)
        return ScriptedCollectionScreenModel(state: CollectionState(inSpace: true))
    }

    func makeItem(itemId: String, databaseKey: String?) -> any ItemScreenModel {
        items.append(itemId)
        let model = ScriptedItemScreenModel(state: ItemState(inSpace: true))
        itemModels.append(model)
        return model
    }

    func makeNoteEditor(source: NoteEditorSource) -> any NoteEditorScreenModel {
        notes.append(source)
        return ScriptedNoteEditorScreenModel(state: NoteEditorState(phase: .loading, maxIndent: 5))
    }

    func makeRecordings() -> any RecordingsScreenModel {
        recordings += 1
        return ScriptedRecordingsScreenModel(state: RecordingsState())
    }

    func makeRecorder(eventId: String?) -> any RecorderScreenModel {
        recorders.append(eventId)
        return ScriptedRecorderScreenModel(state: RecorderState())
    }

    func makeTranscript(transcriptId: String) -> any TranscriptScreenModel {
        transcripts.append(transcriptId)
        return ScriptedTranscriptScreenModel(state: TranscriptState(inSpace: true))
    }

    func makeMeeting(eventId: String) -> any MeetingScreenModel {
        meetings.append(eventId)
        return ScriptedMeetingScreenModel(state: meetingState)
    }

    func makeSempProjectAgent(projectId: String) -> any SempProjectAgentScreenModel {
        projectAgents.append(projectId)
        return ScriptedSempProjectAgentScreenModel(state: SempProjectAgentState(phase: .ready, inSpace: true))
    }

    func makeSempRun(runId: String, messageId: String?) -> any SempRunScreenModel {
        runs.append(runId)
        return ScriptedSempRunScreenModel(state: SempRunState(inSpace: true, phase: .loading))
    }

    func makeProjectMail(projectId: String) -> any ProjectMailScreenModel {
        projectMail.append(projectId)
        return ScriptedProjectMailScreenModel(state: ProjectMailState())
    }

    func makeProjectMailThread(threadId: String) -> any ProjectMailThreadScreenModel {
        projectMailThreads.append(threadId)
        return ScriptedProjectMailThreadScreenModel(state: ProjectMailThreadState())
    }

    func makeMemberPicker(chosen: [String]) -> any MemberPickerScreenModel {
        memberPickers.append(chosen)
        return ScriptedMemberPickerScreenModel(state: MemberPickerState())
    }
}
