import Combine
import CoreKit

/// The colors of the projects this run of the app has seen, so that a project has its own color wherever it is named:
/// on its tab, in the path above a page, in the search. Whoever reads projects tells them here, and whoever shows one
/// follows the changes. Nothing is kept beyond the run.
@MainActor
public final class MacProjectColors: ObservableObject {

    // MARK: - Properties
    public static let shared = MacProjectColors()
    @Published private var colors: [String: String?] = [:]

    // MARK: - Init
    init() {}

    // MARK: - Methods
    /// Remembers `color` of each project by its id; nil is a project without a color.
    public func remember(_ projects: [String: String?]) {
        let known = colors.merging(projects) { $1 }
        if known != colors { colors = known }
    }

    /// The icon of the project `id`; nil when it was not seen yet.
    public func icon(of id: String) -> MacPageIcon? { colors[id].map { .project(color: $0) } }

    /// The icon of `destination` when it is a project that was seen.
    public func icon(for destination: MacDestination?) -> MacPageIcon? {
        destination?.projectId.flatMap(icon(of:))
    }

    func forget() { colors = [:] }
}

// MARK: - Icon of a project
extension MacPageIcon {

    /// A project in its own `color`, and in gray when it has none or it is not known.
    public static func project(color: String?) -> MacPageIcon { MacPageIcon(symbol: "folder", hex: color ?? "#8E8E93") }
}

// MARK: - Project of a page
extension MacDestination {

    /// The project whose page this is.
    public var projectId: String? {
        if case .collectionItem(let id, "projects") = self { id } else { nil }
    }
}
