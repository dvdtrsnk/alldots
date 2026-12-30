import CoreKit
import SwiftUI

/// What the shell does for a page: it opens other pages, moves in the history of the tab, shows Semp and the quick
/// create panel. The shell implements it once for each place a page can be in (a tab, the peek, the Semp panel), so
/// `.current` always means the place the page is in; from the Semp panel it means the tab beside it.
@MainActor
public protocol MacNavigating: AnyObject {

    func open(_ destination: MacDestination, _ disposition: MacDisposition)
    /// Opens what a panel at the side shows as a page and closes the panel: in the tab under the peek, in a new one
    /// from the Semp panel, or where `disposition` says when it is given.
    func openAsPage(_ destination: MacDestination, _ disposition: MacDisposition?)
    /// Shows `destination` as the page of the tab in front, with no panel over it.
    func showPage(_ destination: MacDestination)
    func goBack()
    func goForward()
    /// Shows the thing `steps` after the page's own in the list of the page beside the peek, before it for a negative
    /// number.
    func step(_ steps: Int)
    /// The page no longer has anything to show (its item was deleted, its app module was switched off): the place goes
    /// back to the page before it, or closes.
    func leave()
    /// Closes the panel at the side the page is in; from a tab, the peek, if one is open.
    func closePeek()
    /// Opens the Semp panel on `place` (nil keeps what it shows) with `objects` attached to the next message.
    func showSemp(_ place: MacSempPlace?, about objects: [SempTarget])
    /// Shows the Semp panel, or closes it when it is open.
    func toggleSemp()
    /// Opens the panel that creates `what`.
    func create(_ what: MacQuickCreate)
    /// Closes the quick create panel, for its content; a page has none to close.
    func endCreate()
    /// Whether the quick create panel holds something besides the text in its fields, as a file: the person is asked
    /// before it goes, as the shell does by itself for text.
    func holdsDraft(_ holds: Bool)
    /// The page in the peek of the window, nil while it is closed. A list shows the row it moves to there as well.
    var peeked: MacDestination? { get }
    /// Opens the sharing sheet of the project `projectId` over the window.
    func showSharing(projectId: String)
    /// Opens the project `id` of the tenant `spaceId`, another than the person's own.
    func openSharedProject(id: String, spaceId: String, name: String?)
}

// MARK: - Defaults
extension MacNavigating {

    public func showPage(_ destination: MacDestination) {
        closePeek()
        open(destination, .current)
    }

    public func openAsPage(_ destination: MacDestination, _ disposition: MacDisposition?) {
        closePeek()
        open(destination, disposition ?? .current)
    }

    public func step(_ steps: Int) {}

    public func holdsDraft(_ holds: Bool) {}

    public var peeked: MacDestination? { nil }

    public func toggleSemp() { showSemp(nil, about: []) }

    public func showSharing(projectId: String) {}

    public func openSharedProject(id: String, spaceId: String, name: String?) {}
}

/// How a page reaches the shell: `@Environment(\.macNavigator) private var navigator`. Without a shell (a preview, a
/// test of a view) it does nothing.
@MainActor
public struct MacNavigator {

    // MARK: - Properties
    private weak var target: (any MacNavigating)?

    // MARK: - Init
    /// A navigator that does nothing.
    public nonisolated init() {}

    public init(_ target: any MacNavigating) {
        self.target = target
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

    /// Follows a link in a text or a chat to `destination`: without a modifier key of the click that asks otherwise,
    /// it is the page of the tab in front.
    public func visit(_ destination: MacDestination) {
        if let asked = MacDisposition.requested {
            open(destination, asked)
        } else {
            showPage(destination)
        }
    }

    /// See `MacNavigating.showPage(_:)`.
    public func showPage(_ destination: MacDestination) { target?.showPage(destination) }

    /// See `MacNavigating.openAsPage(_:_:)`.
    func openAsPage(_ destination: MacDestination, _ disposition: MacDisposition?) {
        target?.openAsPage(destination, disposition)
    }

    // MARK: - History
    public func goBack() { target?.goBack() }

    public func goForward() { target?.goForward() }

    func step(_ steps: Int) { target?.step(steps) }

    /// See `MacNavigating.leave()`.
    public func leave() { target?.leave() }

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

    /// See `MacNavigating.holdsDraft(_:)`.
    public func holdsDraft(_ holds: Bool) { target?.holdsDraft(holds) }

    // MARK: - Sharing
    /// See `MacNavigating.showSharing(projectId:)`.
    public func showSharing(projectId: String) { target?.showSharing(projectId: projectId) }

    /// See `MacNavigating.openSharedProject(id:spaceId:name:)`.
    public func openSharedProject(id: String, spaceId: String, name: String?) {
        target?.openSharedProject(id: id, spaceId: spaceId, name: name)
    }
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
    /// A project, under `parentId` when one is given (MacCollections); `spaceId` is the tenant of the parent.
    case project(parentId: String? = nil, spaceId: String? = nil)
    /// A capture for the Inbox (MacInbox).
    case capture
    /// A message (MacMail).
    case mail(MailComposeStart = .new)
    /// A recording with the microphone, of the event `eventId` or of none (MacRecordings).
    case recording(eventId: String? = nil)
}
