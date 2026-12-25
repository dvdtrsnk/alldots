import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Tasks of shared projects
extension TasksScreen {

    /// The line that names the shared projects whose tasks could not be read.
    @ViewBuilder var spaceSections: some View {
        if !viewModel.state.unavailableProjects.isEmpty {
            Section { unavailableProjectsNotice }
        }
    }

    var unavailableProjectsNotice: some View {
        let format = String(localized: "tasks.unavailableProjects", bundle: .module)
        let names = viewModel.state.unavailableProjects.formatted(.list(type: .and))
        return Label(String(format: format, locale: .current, names), systemImage: "exclamationmark.triangle")
            .font(.footnote)
            .foregroundStyle(Theme.Colors.secondaryText)
            .accessibilityIdentifier(TasksIdentifiers.unavailableProjects)
    }
}
