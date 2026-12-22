@preconcurrency internal import SharedSDK

// MARK: - Search
extension ProjectPath {

    /// Whether a picker that already holds its projects shows the one with the names `path` for the text `search`: by
    /// its own name and by any name above it, ignoring case. A blank text finds every project.
    public static func matches(_ path: [String], search: String) -> Bool {
        SharedSDK.ProjectPathSearch.shared.matches(path: path, search: search)
    }
}
