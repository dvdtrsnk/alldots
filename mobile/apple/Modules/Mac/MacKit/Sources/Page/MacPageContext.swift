import Combine
import CoreKit
import SwiftUI

/// Where a page is shown.
public enum MacPagePlacement: Hashable, Sendable {

    case tab
    /// The panel at the side of the current page.
    case peek
    /// The Semp panel.
    case panel
    /// Inside another page, which has the header.
    case embedded
    /// A window without tabs, such as the editor of a message.
    case window
}

/// What a page tells the place it is shown in: its title and icon, which the tab and the history show, and its
/// commands, which the menu bar shows. The shell makes one for each page; the page writes to it with `.macPage` and
/// `.macCommands`.
@MainActor
public final class MacPageContext: ObservableObject {

    // MARK: - Properties
    /// What the page shows, which the tab restores after a relaunch and "open as page" opens. A page with a list beside
    /// its content moves it with `move(to:)`.
    @Published public private(set) var destination: MacDestination
    public let placement: MacPagePlacement

    // MARK: - Published Properties
    /// The page's title, nil until the page knows it; `displayTitle` then names the kind of the page.
    @Published public private(set) var title: String?
    @Published public private(set) var icon: MacPageIcon?
    /// Whether the page moved to another thing since it told `title`.
    private var isTitleOfAnother = false
    /// Whether the page is the one in front in its window. A page behind another tab stays alive and follows its data.
    @Published public var isActive = true
    /// Whether the place has a page to go back to, for a panel at the side, whose header has the back button.
    @Published public var canGoBack = false
    /// What the page lists, in the order it shows, for going from one thing to the next in the peek beside it.
    @Published public private(set) var order: [MacDestination] = []
    /// The steps to the next (1) and the previous (-1) thing of `order` the page in the peek can take.
    @Published public var steps: Set<Int> = []
    /// Whether a panel of the shell (the search, the quick create panel) floats over the page: its keys and its
    /// commands rest meanwhile.
    @Published public var isCovered = false
    @Published public private(set) var commands: [MacCommand] = []
    /// The deletion of the project the page shows or lists that is running, see `deleteProject`.
    var projectDeletion: Task<Void, Never>?
    /// Cancels it when the page leaves the screen.
    var projectDeletionLeft: AnyCancellable?
    /// The view the commands act on.
    private var commandsOwner: UUID?
    /// What the page is about, for Semp.
    @Published public private(set) var subject: SempTarget?

    // MARK: - Init
    /// `title` and `icon` are what the page was called when it was last shown, for a page restored from a relaunch.
    public init(
        destination: MacDestination,
        placement: MacPagePlacement,
        title: String? = nil,
        icon: MacPageIcon? = nil
    ) {
        self.destination = destination
        self.placement = placement
        self.title = title
        self.icon = icon
    }

    // MARK: - Methods
    /// The page shows another thing of its own kind from now on, such as the next conversation of a list. It is no step
    /// of the history, and the view of the page stays.
    public func move(to destination: MacDestination) {
        guard self.destination != destination else { return }
        self.destination = destination
        isTitleOfAnother = true
    }

    public var displayTitle: String { title ?? destination.kindTitle }

    /// A project has its own color also before its page has told it.
    public var displayIcon: MacPageIcon {
        MacProjectColors.shared.icon(for: destination) ?? icon ?? destination.kindIcon
    }

    /// A page that does not know its title yet gives nil, and is called what it was called until it does.
    public func describe(title: String?, icon: MacPageIcon?) {
        if title != nil || isTitleOfAnother {
            // The name of its kind is no title of its own, and a stored one would outlive a change of the language.
            let title = title == destination.kindTitle ? nil : title
            if self.title != title { self.title = title }
            isTitleOfAnother = false
        }
        if let icon, self.icon != icon { self.icon = icon }
    }

    /// Drops the title kept of the page, which is then called after its kind until it tells one.
    public func forgetTitle() {
        if title != nil { title = nil }
    }

    public func setSubject(_ subject: SempTarget?) {
        if self.subject != subject { self.subject = subject }
    }

    public func setOrder(_ order: [MacDestination]) {
        if self.order != order { self.order = order }
    }

    /// Takes the commands of the view `owner`. The closures of one view reach it through its state, so only what the
    /// menu shows is compared; a view the page was made anew with replaces them always.
    public func setCommands(_ commands: [MacCommand], owner: UUID) {
        guard owner != commandsOwner || commands.map(\.face) != self.commands.map(\.face) else { return }
        commandsOwner = owner
        self.commands = commands
    }

    /// The view `owner` is gone. Its commands would keep it and its models alive and act on nothing the person sees.
    public func removeCommands(owner: UUID) {
        guard owner == commandsOwner else { return }
        commandsOwner = nil
        if !commands.isEmpty { commands = [] }
    }
}

// MARK: - Environment
extension EnvironmentValues {

    @Entry public var macPageContext: MacPageContext?
    @Entry public var macPagePlacement = MacPagePlacement.tab
    /// Whether the page is in front in its window. Clocks and playback of a page behind another tab can rest.
    @Entry public var macPageIsActive = true
    /// See `MacPageContext.isCovered`.
    @Entry public var macPageIsCovered = false
}
