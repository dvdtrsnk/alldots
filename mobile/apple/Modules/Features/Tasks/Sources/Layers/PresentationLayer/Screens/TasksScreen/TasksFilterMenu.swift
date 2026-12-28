import CoreKit
import DesignSystem
import SwiftUI

/// The filter button of the Tasks navigation bar: a menu with the project to narrow the list to (and, once one is
/// chosen, the switch that leaves out its subprojects), the flagged tasks only, the tasks of habits only and, while
/// a filter is on, a way to clear them. The symbol is filled while a filter narrows the list.
enum TasksFilterMenu {

    // MARK: - Item
    /// The filter button of the bar, with the menu that sets the filters.
    @MainActor
    static func item(state: TasksState, send: @escaping (TasksAction) -> Void) -> BarItem {
        .menu(
            id: TasksIdentifiers.filter,
            label: String(localized: "tasks.filter.add", bundle: .module),
            systemImage: state.filterActive
                ? "line.3.horizontal.decrease.circle.fill"
                : "line.3.horizontal.decrease.circle",
            entries: entries(state: state, send: send)
        )
    }
}

// MARK: - Entries
private extension TasksFilterMenu {

    @MainActor
    static func entries(state: TasksState, send: @escaping (TasksAction) -> Void) -> [BarMenuEntry] {
        var entries: [BarMenuEntry] = [
            .group(
                String(localized: "tasks.filter.project", bundle: .module),
                id: TasksIdentifiers.filterProject,
                systemImage: "folder",
                entries: projectChoices(state: state, send: send)
            )
        ]
        if state.projectId != nil {
            let onlyThis = ownItemsOnly(of: state, send: send)
            entries.append(.action(
                String(localized: "tasks.filter.onlyThis", bundle: .module),
                id: TasksIdentifiers.filterOnlyThis,
                isSelected: onlyThis.wrappedValue
            ) { onlyThis.wrappedValue.toggle() })
        }
        entries.append(.action(
            String(localized: "tasks.filter.flagged", bundle: .module),
            id: TasksIdentifiers.filterFlagged,
            systemImage: "flag",
            isSelected: state.flaggedOnly
        ) { send(.setFlaggedOnly(!state.flaggedOnly)) })
        if state.offersAssignedToMe {
            entries.append(.action(
                String(localized: "tasks.filter.assignedToMe", bundle: .module),
                id: TasksIdentifiers.filterAssignedToMe,
                systemImage: "person.crop.circle",
                isSelected: state.assignedToMeOnly
            ) { send(.setAssignedToMeOnly(!state.assignedToMeOnly)) })
        }
        if state.habitsEnabled {
            entries.append(.action(
                String(localized: "tasks.filter.habits", bundle: .module),
                id: TasksIdentifiers.filterHabits,
                systemImage: "flame",
                isSelected: state.habitsOnly
            ) { send(.setHabitsOnly(!state.habitsOnly)) })
        }
        if state.filterActive {
            entries.append(.action(
                String(localized: "tasks.clearFilters", bundle: .module),
                id: TasksIdentifiers.filterClear,
                systemImage: "xmark.circle",
                isDestructive: true
            ) { send(.clearFilters) })
        }
        return entries
    }

    @MainActor
    static func projectChoices(state: TasksState, send: @escaping (TasksAction) -> Void) -> [BarMenuEntry] {
        let all = BarMenuEntry.action(
            String(localized: "tasks.filter.all", bundle: .module),
            id: "all",
            isSelected: state.projectId == nil
        ) { send(.setProject(nil)) }
        let options = state.projectOptions.map { option in
            BarMenuEntry.action(
                optionTitle(option),
                id: option.id,
                // A menu draws no view behind a title, so the image marks a shared project.
                systemImage: option.isShared ? "person.2.fill" : nil,
                isSelected: state.projectId == option.id,
                accessibilityLabel: option.isShared
                    ? "\(optionTitle(option)), \(String(localized: "project.shared", bundle: .module))"
                    : nil
            ) { send(.setProject(option.id)) }
        }
        return [all] + options
    }

    /// The path of the project with the number of tasks that choosing it leaves.
    static func optionTitle(_ option: TaskFilterOption) -> String {
        "\(ProjectPath.text(option.path)) (\(option.count))"
    }
}

// MARK: - Switch
extension TasksFilterMenu {

    /// The binding of the switch for `state`: what it shows, and the action that its being turned on or off sends.
    static func ownItemsOnly(of state: TasksState, send: @escaping (TasksAction) -> Void) -> Binding<Bool> {
        OnlyThisProjectSwitch.binding(includeSubprojects: state.includeSubprojects) {
            send(.setIncludeSubprojects($0))
        }
    }
}
