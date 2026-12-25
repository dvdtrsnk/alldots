import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Assignees
extension ItemDetailsScreen {

    /// Who the task of a space is assigned to. An editor opens the member picker from the row; a member who can only
    /// read sees the names and has no way to the picker.
    var assigneesSection: some View {
        Section {
            if controls.canAssign {
                Button { showingMembers = true } label: { assigneesRow }
                    .listRowButton()
                    .accessibilityHint(Text("member.assignees.edit", bundle: .module))
                    .accessibilityIdentifier(TasksIdentifiers.assigneesRow)
            } else {
                assigneesRow.accessibilityIdentifier(TasksIdentifiers.assigneesRow)
            }
        }
    }

    private var assigneesRow: some View {
        LabeledContent {
            VStack(alignment: .trailing, spacing: 2) {
                if state.assignees.isEmpty {
                    Text("member.assignees.none", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
                } else {
                    ForEach(state.assignees, id: \.userId) { member in
                        Text(MemberFormatting.label(member))
                            .accessibilityIdentifier(TasksIdentifiers.assigneeNamePrefix + member.userId)
                    }
                }
            }
            .multilineTextAlignment(.trailing)
        } label: {
            rowLabel("member.assignees.title", symbol: "person.crop.circle.badge.checkmark", tint: .teal)
        }
    }

    /// The picker of whom to assign, as a sheet over the Podrobnosti; what it confirms is sent as the new assignees,
    /// with the ones it opened with.
    var memberPicker: some View {
        let opened = state.assignees.map(\.userId)
        return NavigationStack {
            MemberPickerScreen(
                viewModel: MemberPickerViewModel(model: makeMembers(opened)) { userIds in
                    viewModel.send(.setAssignees(userIds, shown: opened))
                }
            )
        }
    }
}

// MARK: - Attribution
extension ItemDetailsScreen {

    /// "Created by <name>" and "Last changed by <name>"; a line is left out where nobody holds the member.
    @ViewBuilder
    func attributionSection(_ attribution: Attribution) -> some View {
        let created = MemberFormatting.createdBy(attribution)
        let changed = MemberFormatting.lastChangedBy(attribution)
        if created != nil || changed != nil {
            Section {
                if let created {
                    Text(created).accessibilityIdentifier(TasksIdentifiers.createdByRow)
                }
                if let changed {
                    Text(changed).accessibilityIdentifier(TasksIdentifiers.lastChangedByRow)
                }
            }
            .font(.footnote)
            .foregroundStyle(Theme.Colors.secondaryText)
        }
    }
}

// MARK: - Preview
#Preview("Space task") {
    ItemDetailsScreen(
        viewModel: ItemDetailsViewModel(model: ScriptedItemDetailsScreenModel(state: .previewSpaceTask)),
        makeNote: ItemDetailsState.previewNote,
        makeInvitees: ItemDetailsState.previewInvitees,
        makeMembers: ItemDetailsState.previewMembers
    )
}
