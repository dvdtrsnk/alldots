import MacKit

/// The conversations a page has open, one of them in front. The others stay alive behind it, so a message on its way
/// goes out, a failed one waits with its retry, and a draft and the place in the text are there on the way back.
struct SempOpenChats: Equatable {

    // MARK: - Chat
    struct Chat: Equatable, Identifiable {

        let id: Int
        /// What the conversation was opened on.
        let place: MacSempPlace
        var face = SempThreadFace()

        /// Where the conversation is now: a new chat is a thread once its first message is there.
        var currentPlace: MacSempPlace {
            guard case .thread(let start, _, _, _, _) = place, start != .item, let threadId = face.threadId else {
                return place
            }
            return .thread(id: threadId, title: face.title)
        }
    }

    // MARK: - Properties
    /// How many conversations stay open, besides those with something unsent.
    static let limit = 5
    /// In the order they were last in front, the one in front at the end.
    private(set) var chats: [Chat]
    private var made = 1

    var front: Chat { chats[chats.count - 1] }

    // MARK: - Init
    init(_ place: MacSempPlace) {
        chats = [Chat(id: 0, place: place)]
    }

    // MARK: - Methods
    /// Brings the conversation of `place` to the front, opening it when it is not open yet.
    mutating func show(_ place: MacSempPlace) {
        if let index = chats.lastIndex(where: { $0.shows(place) }) {
            chats.append(chats.remove(at: index))
        } else {
            chats.append(Chat(id: made, place: place))
            made += 1
        }
        trim()
    }

    /// Takes what the conversation `id` says of itself.
    mutating func describe(_ id: Int, _ face: SempThreadFace) {
        guard let index = chats.firstIndex(where: { $0.id == id }) else { return }
        chats[index].face = face
    }

    // MARK: - Private
    private mutating func trim() {
        while chats.count > Self.limit, let index = chats.dropLast().firstIndex(where: { !$0.face.hasUnsent }) {
            chats.remove(at: index)
        }
    }
}

// MARK: - Matching
private extension SempOpenChats.Chat {

    func shows(_ other: MacSempPlace) -> Bool {
        // A new chat with a first message is not new any more, also while the message is on its way or failed.
        if other == .new { return place == .new && face.threadId == nil && !face.hasEntries }
        if case .thread(.existing, let threadId?, _, _, _) = other, threadId == face.threadId { return true }
        return place == other
    }
}
