/// The messages the person sent before, which ↑ brings back into the field one by one and ↓ leaves again. What was being
/// written waits at the end of them.
struct SempRecall: Equatable {

    // MARK: - Properties
    /// How many messages back the field is; 0 is what the person was writing.
    private(set) var depth = 0
    private var draft = ""

    var isActive: Bool { depth > 0 }

    // MARK: - Methods
    /// The message before the one shown, from `sent` (oldest first), or nil when there is none.
    mutating func previous(in sent: [String], writing text: String) -> String? {
        guard depth < sent.count else { return nil }
        if depth == 0 { draft = text }
        depth += 1
        return sent[sent.count - depth]
    }

    /// The message after the one shown, at the end what was being written, or nil when that is shown already.
    mutating func next(in sent: [String]) -> String? {
        guard depth > 0 else { return nil }
        depth -= 1
        return depth == 0 || depth > sent.count ? draft : sent[sent.count - depth]
    }

    /// Goes back to what was being written, or nil when that is shown already.
    mutating func leave() -> String? {
        guard depth > 0 else { return nil }
        depth = 0
        return draft
    }

    /// The text is the person's own from now on: they changed or sent it.
    mutating func settle() { self = SempRecall() }
}
