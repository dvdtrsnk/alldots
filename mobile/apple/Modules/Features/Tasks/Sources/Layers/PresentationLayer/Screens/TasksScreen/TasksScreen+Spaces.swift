import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Tasks of shared spaces
extension TasksScreen {

    /// The tasks each shared space holds in the member's day, a section per space below the personal ones, and the
    /// line that names the spaces that did not answer.
    @ViewBuilder var spaceSections: some View {
        if !viewModel.state.unavailableSpaces.isEmpty {
            Section { unavailableSpacesNotice }
        }
        ForEach(viewModel.state.spaceGroups) { group in
            Section {
                ForEach(group.rows) { spaceRowView($0, in: group) }
            } header: {
                spaceHeader(group)
            }
        }
    }

    func spaceHeader(_ group: SpaceTaskGroup) -> some View {
        Label(group.spaceName, systemImage: "person.2")
            .font(.title3.bold())
            .foregroundStyle(Color.primary)
            .textCase(nil)
            .padding(.top, Theme.Spacing.small)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier(TasksIdentifiers.spaceSectionPrefix + group.spaceId)
    }

    /// A task of a space: it is ticked off, skipped and flagged in its space as the member's role allows, and a tap
    /// opens its Podrobnosti in the space.
    func spaceRowView(_ row: TaskRow, in group: SpaceTaskGroup) -> some View {
        TaskRowView(
            row: row,
            whenText: WorkFormatting.whenText(for: row, in: .today, today: IsoDay.today()),
            repeatText: WorkFormatting.repeatText(for: row),
            toggle: { checked(.toggleDone(taskId: row.id)) },
            skip: { checked(.skip(taskId: row.id)) },
            beginEdit: { checked(.openDetails(taskId: row.id)) }
        )
        .taskRowActions(row) { action in
            commit()
            viewModel.send(action)
        }
        .environment(\.spaceControls, SpaceControls(inSpace: true, readOnly: group.readOnly))
    }

    var unavailableSpacesNotice: some View {
        let format = String(localized: "tasks.unavailableSpaces", bundle: .module)
        let names = viewModel.state.unavailableSpaces.formatted(.list(type: .and))
        return Label(String(format: format, locale: .current, names), systemImage: "exclamationmark.triangle")
            .font(.footnote)
            .foregroundStyle(Theme.Colors.secondaryText)
            .accessibilityIdentifier(TasksIdentifiers.unavailableSpaces)
    }
}
