import SwiftUI

/// One step of the path above a page, outermost first: a project over its subproject, a page over its subpage.
public struct MacCrumb: Hashable, Sendable {

    // MARK: - Properties
    public let title: String
    public let icon: MacPageIcon?
    /// The page a click on the step opens; nil for a step that is only named.
    public let destination: MacDestination?

    // MARK: - Init
    public init(_ title: String, icon: MacPageIcon? = nil, destination: MacDestination? = nil) {
        self.title = title
        self.icon = icon
        self.destination = destination
    }
}
