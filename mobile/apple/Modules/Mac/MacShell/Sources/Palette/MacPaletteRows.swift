import CoreKit
import Foundation
import MacKit

/// One line of the search panel.
struct MacPaletteRow: Identifiable {

    // MARK: - Choice
    enum Choice {

        case page(MacDestination)
        /// Searches for the text again.
        case search(String)
        case result(SearchGroupType, SearchResult)
        case command(@MainActor () -> Void)
    }

    // MARK: - Properties
    let id: String
    let icon: MacPageIcon
    let title: String
    var subtitle: String?
    var snippet: String?
    /// The result is the root of a shared project.
    var isShared = false
    /// The keys of a command in the menu bar.
    var hint: String?
    let choice: Choice
}

/// A group of lines under a heading.
struct MacPaletteSection: Identifiable {

    let id: String
    let title: String
    /// How many there are when the section shows fewer.
    var count: String?
    let rows: [MacPaletteRow]
}

// MARK: - Results
extension MacPaletteRow {

    @MainActor
    init(_ result: SearchResult, type: SearchGroupType, subtitle: SearchSubtitle) {
        // The name of the shared project a result is in, but not of the project the result itself is.
        let project = result.spaceId != nil && !result.isShared ? result.spaceName : nil
        let text = subtitle.text(for: result.subtitle, in: project)
        self.init(
            id: "result.\(type).\(result.key)",
            icon: result.itemId.flatMap(MacProjectColors.shared.icon(of:)) ?? type.icon,
            title: result.title,
            subtitle: text.isEmpty ? nil : text,
            snippet: result.snippet.flatMap { $0.isEmpty ? nil : $0 },
            isShared: result.isShared,
            choice: .result(type, result)
        )
    }
}

// MARK: - Kind
extension SearchGroupType {

    /// The kinds with the colors the iPhone app's search gives them.
    var icon: MacPageIcon {
        switch self {
        case .task: MacPageIcon(symbol: "checkmark.circle", hex: "#007AFF")
        case .event: MacPageIcon(symbol: "calendar", hex: "#FF3B30")
        case .project: .project(color: nil)
        case .contact: MacPageIcon(symbol: "person", hex: "#30B0C7")
        case .journal: MacPageIcon(symbol: "book", hex: "#FF9500")
        case .file: MacPageIcon(symbol: "doc", hex: "#8E8E93")
        case .mail: MacPageIcon(symbol: "envelope", hex: "#1C6ED6")
        case .chat: MacPageIcon(symbol: "bubble.left", hex: "#5856D6")
        }
    }

    var title: String {
        switch self {
        case .task: String(localized: "search.scope.task", bundle: .module)
        case .event: String(localized: "search.scope.event", bundle: .module)
        case .project: String(localized: "search.scope.project", bundle: .module)
        case .contact: String(localized: "search.scope.contact", bundle: .module)
        case .journal: String(localized: "search.scope.journal", bundle: .module)
        case .file: String(localized: "search.scope.file", bundle: .module)
        case .mail: String(localized: "search.scope.mail", bundle: .module)
        case .chat: String(localized: "search.scope.chat", bundle: .module)
        }
    }
}

// MARK: - Opening
extension MacDestination {

    /// The page of a search result; nil for one that names nothing to open. Diary and chats open only the person's
    /// own, those of a shared project are never theirs to open. A conversation of a shared project's mail opens in the
    /// page of that project's mail, so `projectOfSpace` names the project the space holds.
    init?(_ effect: SearchEffect, projectOfSpace: (String) -> String? = { _ in nil }) {
        guard case .openResult(let type, let itemId, let threadId, let databaseKey, let page, let spaceId) = effect
        else { return nil }
        switch type {
        case .task, .event, .project, .contact, .file:
            guard let itemId else { return nil }
            self = .item(id: itemId, databaseKey: databaseKey ?? type.databaseKey, spaceId: spaceId)
        case .journal:
            guard spaceId == nil else { return nil }
            self = .journal(page)
        case .mail:
            guard let threadId else { return nil }
            guard let spaceId else {
                self = .mailThread(id: threadId)
                return
            }
            guard let projectId = projectOfSpace(spaceId) else { return nil }
            self = .projectMail(projectId: projectId, spaceId: spaceId, thread: threadId)
        case .chat:
            guard spaceId == nil, let threadId = threadId ?? itemId else { return nil }
            self = .semp(.thread(id: threadId))
        }
    }
}

// MARK: - Database
private extension SearchGroupType {

    var databaseKey: String? {
        switch self {
        case .task: "tasks"
        case .event: "events"
        case .project: "projects"
        case .file: "files"
        case .contact, .journal, .mail, .chat: nil
        }
    }
}

/// Matches what the person types against titles, without regard to case and accents.
struct MacPaletteQuery {

    // MARK: - Properties
    let words: [String]
    var isEmpty: Bool { words.isEmpty }

    // MARK: - Init
    init(_ text: String) {
        words = Self.fold(text).split { $0.isWhitespace }.map(String.init)
    }

    // MARK: - Methods
    /// Whether every typed word starts a word of `title`.
    func matches(_ title: String) -> Bool {
        let parts = Self.fold(title).split { !$0.isLetter && !$0.isNumber }
        return !isEmpty && words.allSatisfy { word in parts.contains { $0.hasPrefix(word) } }
    }

    /// `text` with the typed words emphasised.
    func emphasised(_ text: String) -> AttributedString {
        var result = AttributedString(text)
        for word in words where word.count > 1 {
            var start = text.startIndex
            while let found = text.range(
                of: word, options: [.caseInsensitive, .diacriticInsensitive], range: start..<text.endIndex
            ) {
                if let range = Range(found, in: result) {
                    result[range].inlinePresentationIntent = .stronglyEmphasized
                }
                start = found.upperBound
            }
        }
        return result
    }

    private static func fold(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: .current)
    }
}
