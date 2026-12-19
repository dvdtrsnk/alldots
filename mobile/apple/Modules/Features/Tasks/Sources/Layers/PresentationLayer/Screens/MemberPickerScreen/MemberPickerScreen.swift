import CoreKit
import DesignSystem
import SwiftUI

/// Assign to: the active members of a space, the ones assigned marked with a check. A former member who is still
/// assigned is listed, marked as former, so that the person can take them off; a former member who is not assigned is
/// not offered. Done hands the chosen members to the screen that opened the picker and closes it.
struct MemberPickerScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: MemberPickerViewModel

    // MARK: - State
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - Init
    init(viewModel: @autoclosure @escaping () -> MemberPickerViewModel) {
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        content
            .navigationTitle(Text("member.picker.title", bundle: .module))
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Text("member.picker.cancel", bundle: .module) }
                        .accessibilityIdentifier(TasksIdentifiers.memberPickerCancel)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button { viewModel.send(.confirm) } label: { Text("member.picker.done", bundle: .module) }
                        .disabled(viewModel.state.phase != .content)
                        .accessibilityIdentifier(TasksIdentifiers.memberPickerDone)
                }
            }
            .onChange(of: viewModel.confirmed) { _, confirmed in
                if confirmed { dismiss() }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(TasksIdentifiers.memberPickerScreen)
            .task { await viewModel.observe() }
    }
}

// MARK: - Subviews
private extension MemberPickerScreen {

    @ViewBuilder var content: some View {
        switch viewModel.state.phase {
        case .loading:
            StatusView(.loading)
        case .error:
            StatusView(.failure(
                message: Text(FailureKind.message(for: viewModel.state.failure)),
                retry: { viewModel.send(.retry) }
            ))
        case .content:
            list
        }
    }

    @ViewBuilder var list: some View {
        if viewModel.state.rows.isEmpty {
            StatusView(.empty(
                message: Text("member.picker.empty", bundle: .module),
                systemImage: "person.2"
            ))
        } else {
            List {
                ForEach(viewModel.state.rows) { row in
                    Button { viewModel.send(.toggle(userId: row.member.userId)) } label: { rowLabel(row) }
                        .listRowButton()
                        .accessibilityAddTraits(row.chosen ? .isSelected : [])
                        .accessibilityIdentifier(TasksIdentifiers.memberPickerRowPrefix + row.member.userId)
                }
            }
            .groupedListStyle()
        }
    }

    func rowLabel(_ row: MemberPickerRow) -> some View {
        HStack(spacing: Theme.Spacing.small) {
            VStack(alignment: .leading, spacing: 2) {
                Text(row.member.name)
                if row.member.former {
                    Text("member.picker.former", bundle: .module)
                        .font(.footnote)
                        .foregroundStyle(Theme.Colors.secondaryText)
                }
            }
            Spacer(minLength: 0)
            if row.chosen {
                Image(systemName: "checkmark").foregroundStyle(Theme.Colors.accent)
            }
        }
    }
}

// MARK: - Preview
#Preview("Members") {
    NavigationStack {
        MemberPickerScreen(viewModel: MemberPickerViewModel(
            model: ScriptedMemberPickerScreenModel(state: .previewMembers),
            onConfirmed: { _ in }
        ))
    }
}

// MARK: - Preview state
extension MemberPickerState {

    /// Two active members, one of them assigned, and a former member who still is.
    static var previewMembers: MemberPickerState {
        MemberPickerState(phase: .content, rows: [
            MemberPickerRow(member: MemberView(userId: "u1", name: "Eva Nováková", former: false), chosen: true),
            MemberPickerRow(member: MemberView(userId: "u2", name: "Karel Zlatý", former: false), chosen: false),
            MemberPickerRow(member: MemberView(userId: "u3", name: "petr@x.test", former: true), chosen: true)
        ])
    }
}
