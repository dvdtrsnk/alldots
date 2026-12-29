/// The title of a new task of an event while it is typed.
public struct MeetingTaskDraft: Equatable, Sendable {

    public var text = ""

    public init() {}

    /// Empties the field and hands over what to add; nil for an empty title.
    public mutating func send() -> String? {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        defer { text = "" }
        return text
    }

    /// Puts a title that was refused back, unless another one is typed by now; nil when the task was added.
    public mutating func takeBack(_ refused: String?) {
        if text.isEmpty, let refused { text = refused }
    }
}
