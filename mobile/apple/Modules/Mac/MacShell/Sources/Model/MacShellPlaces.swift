import CoreKit
import MacKit

/// The places of the app that the menu bar and the search lead to: the rows of the sidebar and the ones it has no row
/// for.
@MainActor
public enum MacShellPlaces {

    /// A place with the name and the icon its row has.
    public struct Place: Identifiable {

        public let id: String
        public let title: String
        public let icon: MacPageIcon
        public let destination: MacDestination
    }

    static func all(_ content: OverviewContent?) -> [Place] {
        let areas = MacSidebarItem.areas(content) + [
            MacSidebarItem("sleep", .sleep()),
            MacSidebarItem("allProjects", .allProjects)
        ]
        // The collection of the tasks is called as the area of the tasks, which is the place meant.
        let names = Set(areas.map(\.title))
        let collections = MacSidebarItem.collections(content).filter { !names.contains($0.title) }
        let rows = areas + collections + [MacSidebarItem("trash", .trash), MacSidebarItem("settings", .settings())]
        return rows.map(Place.init)
    }

    /// The areas in the order of the sidebar, for the Go menu.
    public static func areas(_ shell: MacShellModel?) -> [Place] {
        let areas = MacSidebarItem.areas(shell?.content).filter { $0.id != "appBlocking" && $0.id != "finance" }
        let others = [MacSidebarItem("allProjects", .allProjects), MacSidebarItem("sleep", .sleep())]
        return (areas + others).map(Place.init)
    }
}

// MARK: - Row
private extension MacShellPlaces.Place {

    init(_ item: MacSidebarItem) {
        self.init(id: item.id, title: item.title, icon: item.icon, destination: item.destination)
    }
}
