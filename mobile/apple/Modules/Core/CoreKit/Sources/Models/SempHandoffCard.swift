import Foundation

/// Whether the work Semp handed off was finished or failed.
public enum SempHandoffState: Equatable, Sendable {

    case done
    case failed
}

/// How the work Semp handed off to a space ended. The names are the ones the server knew then. `result` is the Markdown
/// a finished run answered and `errorCode` the server's closed code of why a run failed. `canOpenRun` is false once the
/// person no longer has the space.
public struct SempHandoffCard: Equatable, Sendable {

    public let state: SempHandoffState
    public let spaceId: String
    public let spaceName: String?
    public let projectName: String?
    public let runId: String
    public let result: String?
    public let errorCode: String?
    public let canOpenRun: Bool

    public init(
        state: SempHandoffState,
        spaceId: String,
        spaceName: String?,
        projectName: String?,
        runId: String,
        result: String? = nil,
        errorCode: String? = nil,
        canOpenRun: Bool = true
    ) {
        self.state = state
        self.spaceId = spaceId
        self.spaceName = spaceName
        self.projectName = projectName
        self.runId = runId
        self.result = result
        self.errorCode = errorCode
        self.canOpenRun = canOpenRun
    }
}
