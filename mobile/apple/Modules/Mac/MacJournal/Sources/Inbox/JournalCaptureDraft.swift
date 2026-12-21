import Combine

/// What the person is writing into today's Inbox and what is told about it. It outlives the page of today, which is
/// made again when the person turns away and back.
@MainActor
final class JournalCaptureDraft: ObservableObject {

    // MARK: - Notice
    enum Notice: Equatable {

        /// Several files were dropped at once; a capture takes one.
        case oneFile
        /// A file or a picture whose bytes could not be read.
        case unreadable
    }

    // MARK: - Published Properties
    @Published var text = ""
    @Published var notice: Notice?
}
