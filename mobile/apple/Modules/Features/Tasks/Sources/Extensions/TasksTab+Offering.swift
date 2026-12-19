import CoreKit

// MARK: - Offering
extension TasksTab {

    /// The tabs the Tasks screen offers: "Assigned to me" is a list of a space, so a personal list leaves it out.
    static func offered(inSpace: Bool) -> [TasksTab] {
        allCases.filter { $0 != .assignedToMe || inSpace }
    }
}
