import CoreKit
import DesignSystem
import SwiftUI

/// The filters of the Tasks list: a project (with the switch that leaves out its subprojects) and flagged tasks only,
/// each option with the number of tasks it leaves. Filters combine.
struct TasksFilterSheet: View {

    // MARK: - Dependencies
    let state: TasksState
    let send: (TasksAction) -> Void

    // MARK: - State
    @Environment(\.dismiss)
    private var dismiss
    @State private var expanded = false

    /// The choice of the sheet: its title, what is chosen, the options and what picking one does.
    fileprivate struct Choice {
        let title: LocalizedStringKey
        let selected: String?
        let options: [TaskFilterOption]
        let allCount: Int
        let pick: (String?) -> Void
    }

    // MARK: - Body
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    choice(
                        Choice(
                            title: "tasks.filter.project",
                            selected: state.projectId,
                            options: state.projectOptions,
                            allCount: state.projectAllCount,
                            pick: { send(.setProject($0)) }
                        )
                    )
                    if state.projectId != nil {
                        Toggle(isOn: ownItemsOnly) { Text("tasks.filter.onlyThis", bundle: .module) }
                            .accessibilityIdentifier(TasksIdentifiers.filterOnlyThis)
                    }
                    Toggle(isOn: flagged) { Text("tasks.filter.flagged", bundle: .module) }
                } footer: {
                    Text("tasks.filter.hint", bundle: .module)
                }
            }
            .navigationTitle(Text("tasks.filter.title", bundle: .module))
            .inlineNavigationTitle()
            .toolbar {
                PlainToolbarItem(placement: .cancellationAction) {
                    Button { send(.clearFilters) } label: { Text("tasks.filter.clear", bundle: .module) }
                        .disabled(!state.filterActive)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button { dismiss() } label: { Text("tasks.filter.done", bundle: .module) }
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TasksIdentifiers.filterSheet)
    }
}

// MARK: - Subviews
private extension TasksFilterSheet {

    var flagged: Binding<Bool> {
        Binding(get: { state.flaggedOnly }, set: { send(.setFlaggedOnly($0)) })
    }

    /// On for "Only this project": the chosen project stands for itself and not for the projects below it.
    var ownItemsOnly: Binding<Bool> {
        Self.ownItemsOnly(of: state, send: send)
    }

    func choice(_ choice: Choice) -> some View {
        DisclosureGroup(
            isExpanded: $expanded,
            content: {
                optionRow(title: allTitle, color: nil, count: choice.allCount, isOn: choice.selected == nil) {
                    choice.pick(nil)
                    expanded = false
                }
                ForEach(choice.options) { option in
                    let isOn = choice.selected == option.id
                    let title = ProjectPath.text(option.path)
                    optionRow(title: title, color: option.color, count: option.count, isOn: isOn) {
                        choice.pick(option.id)
                        expanded = false
                    }
                    .accessibilityLabel(Text(option.path.joined(separator: ", ")))
                    .accessibilityValue(Text(verbatim: String(option.count)))
                }
            },
            label: {
                HStack {
                    Text(choice.title, bundle: .module)
                    Spacer()
                    Text(selectedTitle(of: choice))
                        .foregroundStyle(choice.selected == nil ? Theme.Colors.secondaryText : Theme.Colors.accent)
                }
            }
        )
    }

    var allTitle: String { String(localized: "tasks.filter.all", bundle: .module) }

    /// The path of the chosen option, or "All" when none is chosen.
    func selectedTitle(of choice: Choice) -> String {
        choice.options.first { $0.id == choice.selected }.map { ProjectPath.text($0.path) } ?? allTitle
    }

    func optionRow(title: String, color: String?, count: Int, isOn: Bool, pick: @escaping () -> Void) -> some View {
        Button(action: pick) {
            HStack {
                Circle().fill(Color(hex: color) ?? Color.clear).frame(width: 10, height: 10)
                Text(title).foregroundStyle(Color.primary)
                Spacer()
                Text("\(count)").foregroundStyle(Theme.Colors.secondaryText)
                if isOn { Image(systemName: "checkmark").foregroundStyle(Theme.Colors.accent) }
            }
        }
        .accessibilityAddTraits(isOn ? .isSelected : [])
        .listRowButton()
    }
}

// MARK: - Switch
extension TasksFilterSheet {

    /// The binding of the switch for `state`: what it shows, and the action that its being turned on or off sends.
    static func ownItemsOnly(of state: TasksState, send: @escaping (TasksAction) -> Void) -> Binding<Bool> {
        OnlyThisProjectSwitch.binding(includeSubprojects: state.includeSubprojects) {
            send(.setIncludeSubprojects($0))
        }
    }
}

// MARK: - Preview
#Preview {
    TasksFilterSheet(
        state: TasksState(
            phase: .content,
            projectId: "ios",
            filterActive: true,
            projectOptions: [
                TaskFilterOption(id: "ios", title: "Alldots iOS", color: "#007AFF", count: 2),
                TaskFilterOption(id: "bath", title: "Koupelna", color: "#AF52DE", count: 3)
            ],
            projectAllCount: 5
        ),
        send: { _ in }
    )
}
