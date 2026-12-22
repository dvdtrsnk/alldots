import CoreKit
import SwiftUI

/// What the shell does for a page: it opens other pages, moves in the history of the tab, shows Semp and the quick
/// create panel. The shell implements it once for each place a page can be in (a tab, the peek, the Semp panel), so
/// `.current` always means the place the page is in; from the Semp panel it means the tab beside it.
@MainActor
public protocol MacNavigating: AnyObject {

    func open(_ destination: MacDestination, _ disposition: MacDisposition)
    func goBack()
    func goForward()
    /// The page no longer has anything to show (its item was deleted, its app module was switched off): the place goes
    /// back to the page before it, or closes.
    func leave()
    /// The same for `page`, which can also be behind another one or in a tab behind: only that page goes.
    func leave(_ page: MacPageContext)
    /// Closes the panel at the side the page is in; from a tab, the peek, if one is open.
    func closePeek()
    /// Opens the Semp panel on `place` (nil keeps what it shows) with `objects` attached to the next message.
    func showSemp(_ place: MacSempPlace?, about objects: [SempTarget])
    /// Shows the Semp panel, or closes it when it is open.
    func toggleSemp()
    /// Opens the panel that creates `what`.
    func create(_ what: MacQuickCreate)
    /// Closes the quick create panel.
    func endCreate()
    /// The page in the peek of the window, nil while it is closed. A list shows the row it moves to there as well.
    var peeked: MacDestination? { get }
}

// MARK: - Defaults
extension MacNavigating {

    public var peeked: MacDestination? { nil }

    public func toggleSemp() { showSemp(nil, about: []) }

    public func leave(_ page: MacPageContext) { leave() }
}

/// How a page reaches the shell: `@Environment(\.macNavigator) private var navigator`. Without a shell (a preview, a
/// test of a view) it does nothing.
@MainActor
public struct MacNavigator {

    // MARK: - Properties
    private weak var target: (any MacNavigating)?
    private weak var page: MacPageContext?

    // MARK: - Init
    /// A navigator that does nothing.
    public nonisolated init() {}

    /// `page` is the page that has the navigator, the one `leave()` is about.
    public init(_ target: any MacNavigating, page: MacPageContext? = nil) {
        self.target = target
        self.page = page
    }

    /// Whether the place it leads to still exists; its window can have been closed.
    public var isConnected: Bool { target != nil }

    // MARK: - Opening
    /// Opens `destination` where `disposition` says, `.current` when it says nothing.
    public func open(_ destination: MacDestination, _ disposition: MacDisposition = .current) {
        target?.open(destination, disposition)
    }

    /// Follows a link to `destination` that was just clicked: the modifier keys of the click decide where it opens, and
    /// without them its `naturalDisposition` or, when given, `plain`.
    public func follow(_ destination: MacDestination, plain: MacDisposition? = nil) {
        open(destination, MacDisposition.requested ?? plain ?? destination.naturalDisposition)
    }

    // MARK: - History
    public func goBack() { target?.goBack() }

    public func goForward() { target?.goForward() }

    /// See `MacNavigating.leave()`.
    public func leave() {
        if let page { target?.leave(page) } else { target?.leave() }
    }

    public func closePeek() { target?.closePeek() }

    /// See `MacNavigating.peeked`.
    public var peeked: MacDestination? { target?.peeked }

    // MARK: - Panels
    /// Opens the Semp panel, on `place` when one is given, with `objects` attached to the next message.
    public func showSemp(_ place: MacSempPlace? = nil, about objects: [SempTarget] = []) {
        target?.showSemp(place, about: objects)
    }

    public func toggleSemp() { target?.toggleSemp() }

    public func create(_ what: MacQuickCreate) { target?.create(what) }

    public func endCreate() { target?.endCreate() }
}

// MARK: - Environment
extension EnvironmentValues {

    @Entry public var macNavigator = MacNavigator()
}

/// What the quick create panel makes. The area that owns the thing provides the panel's content
/// (`MacAreaPages.quickCreate(_:models:)`), which closes it with `MacNavigator.endCreate()`.
public enum MacQuickCreate: Hashable, Sendable {

    /// A task (MacTasks), in the project `projectId` when one is given.
    case task(projectId: String? = nil)
    /// An event on `day` (`YYYY-MM-DD`, nil is today) that starts at `startMinutes` of it (MacCalendar).
    case event(day: String? = nil, startMinutes: Int? = nil)
    /// A project, under `parentId` when one is given (MacCollections).
    case project(parentId: String? = nil)
    /// A capture for the Inbox (MacInbox).
    case capture
    /// A message (MacMail).
    case mail(MailComposeStart = .new)
    /// A recording with the microphone, of the event `eventId` or of none (MacRecordings).
    case recording(eventId: String? = nil)
}
