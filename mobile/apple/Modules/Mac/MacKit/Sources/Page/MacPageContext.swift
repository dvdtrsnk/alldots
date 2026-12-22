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
    /// Whether the page is the one in front in its window. A page behind another tab stays alive and follows its data.
    @Published public var isActive = true
    /// Whether the place has a page to go back to, for a panel at the side, whose header has the back button.
    @Published public var canGoBack = false
    /// What the page lists, in the order it shows, for going from one thing to the next in the peek beside it.
    @Published public private(set) var order: [MacDestination] = []
    /// The steps to the next (1) and the previous (-1) thing of `order` the page in the peek can take.
    @Published public var steps: Set<Int> = []
    @Published public private(set) var commands: [MacCommand] = []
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
        if self.destination != destination { self.destination = destination }
    }

    public var displayTitle: String { title ?? destination.kindTitle }

    public var displayIcon: MacPageIcon { icon ?? destination.kindIcon }

    public func describe(title: String?, icon: MacPageIcon?) {
        // The name of its kind is no title of its own, and a stored one would outlive a change of the language.
        let title = title == destination.kindTitle ? nil : title
        if self.title != title { self.title = title }
        if let icon, self.icon != icon { self.icon = icon }
    }

    public func setSubject(_ subject: SempTarget?) {
        if self.subject != subject { self.subject = subject }
    }

    public func setOrder(_ order: [MacDestination]) {
        if self.order != order { self.order = order }
    }

    public func setCommands(_ commands: [MacCommand]) {
        // The closures of the commands reach the page through its state, so only what the menu shows is compared.
        guard commands.map(\.face) != self.commands.map(\.face) else { return }
        self.commands = commands
    }
}

// MARK: - Environment
extension EnvironmentValues {

    @Entry public var macPageContext: MacPageContext?
    @Entry public var macPagePlacement = MacPagePlacement.tab
    /// Whether the page is in front in its window. Clocks and playback of a page behind another tab can rest.
    @Entry public var macPageIsActive = true
}
