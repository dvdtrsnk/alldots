import CoreKit
import DesignSystem
import SwiftUI

/// The filter button of the Tasks navigation bar: a menu with the project to narrow the list to (and, once one is
/// chosen, the switch that leaves out its subprojects), the flagged tasks only, the tasks of habits only and, while
/// a filter is on, a way to clear them. The symbol is filled while a filter narrows the list.
struct TasksFilterMenu: View {

    // MARK: - Dependencies
    let state: TasksState
    let send: (TasksAction) -> Void

    // MARK: - Body
    var body: some View {
        Menu {
            Menu {
                Picker(selection: project) {
                    Text(allTitle).tag(String?.none)
                    ForEach(state.projectOptions) { option in
                        Text(Self.optionTitle(option)).tag(String?.some(option.id))
                    }
                } label: {
                    Text("tasks.filter.project", bundle: .module)
                }
                .pickerStyle(.inline)
            } label: {
                Label { Text("tasks.filter.project", bundle: .module) } icon: { Image(systemName: "folder") }
            }
            .accessibilityIdentifier(TasksIdentifiers.filterProject)
            if state.projectId != nil {
                Toggle(isOn: Self.ownItemsOnly(of: state, send: send)) {
                    Text("tasks.filter.onlyThis", bundle: .module)
                }
                .accessibilityIdentifier(TasksIdentifiers.filterOnlyThis)
            }
            Toggle(isOn: flagged) {
                Label { Text("tasks.filter.flagged", bundle: .module) } icon: { Image(systemName: "flag") }
            }
            .accessibilityIdentifier(TasksIdentifiers.filterFlagged)
            if state.habitsEnabled && !state.inSpace {
                Toggle(isOn: habits) {
                    Label { Text("tasks.filter.habits", bundle: .module) } icon: { Image(systemName: "flame") }
                }
                .accessibilityIdentifier(TasksIdentifiers.filterHabits)
            }
            if state.filterActive {
                Button(role: .destructive) { send(.clearFilters) } label: {
                    Label { Text("tasks.clearFilters", bundle: .module) } icon: { Image(systemName: "xmark.circle") }
                }
                .accessibilityIdentifier(TasksIdentifiers.filterClear)
            }
        } label: {
            Image(systemName: state.filterActive
                ? "line.3.horizontal.decrease.circle.fill"
                : "line.3.horizontal.decrease.circle")
        }
        .accessibilityLabel(Text("tasks.filter.add", bundle: .module))
        .accessibilityIdentifier(TasksIdentifiers.filter)
    }
}

// MARK: - State
private extension TasksFilterMenu {

    var allTitle: String { String(localized: "tasks.filter.all", bundle: .module) }

    var project: Binding<String?> {
        Binding(get: { state.projectId }, set: { send(.setProject($0)) })
    }

    var flagged: Binding<Bool> {
        Binding(get: { state.flaggedOnly }, set: { send(.setFlaggedOnly($0)) })
    }

    var habits: Binding<Bool> {
        Binding(get: { state.habitsOnly }, set: { send(.setHabitsOnly($0)) })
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
