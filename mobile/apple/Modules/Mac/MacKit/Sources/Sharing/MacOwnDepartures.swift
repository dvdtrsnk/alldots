/// The shared projects the person is leaving or ending with the trash by their own act, so that the app does not tell
/// them that the project is no longer available.
@MainActor
public final class MacOwnDepartures {

    public static let shared = MacOwnDepartures()

    // MARK: - Properties
    private var projects: Set<String> = []

    // MARK: - Init
    init() {}

    // MARK: - Methods
    /// Called before the request is sent.
    public func begin(_ projectId: String) { projects.insert(projectId) }

    /// The request was refused.
    public func cancel(_ projectId: String) { projects.remove(projectId) }

    /// Whether the person asked for `projectId` to go, which is then forgotten.
    public func take(_ projectId: String) -> Bool { projects.remove(projectId) != nil }

    public func clear() { projects = [] }
}
