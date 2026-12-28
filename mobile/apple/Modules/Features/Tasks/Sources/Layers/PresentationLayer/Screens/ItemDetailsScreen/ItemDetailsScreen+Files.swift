import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Hosts and files
extension ItemDetailsScreen {

    var hostSection: some View {
        Section {
            ForEach(state.hostEvents) { event in
                Label {
                    Text(inEventText(event.title))
                } icon: {
                    Image(systemName: "calendar")
                }
            }
        } footer: {
            Text("details.inEvent.hint", bundle: .module)
        }
    }

    var filesSection: some View {
        Section {
            ForEach(state.files) { file in
                HStack(spacing: Theme.Spacing.small) {
                    Image(systemName: "doc").foregroundStyle(Theme.Colors.secondaryText)
                    Text(file.title)
                    Spacer()
                    if controls.canEditRelations {
                        Button { viewModel.send(.removeFile(file.id)) } label: {
                            Image(systemName: "minus.circle").foregroundStyle(Theme.Colors.destructive)
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel(removeFileLabel(file.title))
                    }
                }
            }
        } header: {
            Text("details.files", bundle: .module)
        }
    }

    private func inEventText(_ title: String) -> String {
        String(format: String(localized: "details.inEvent", bundle: .module), locale: .current, title)
    }

    private func removeFileLabel(_ name: String) -> String {
        String(format: String(localized: "details.removeFile", bundle: .module), locale: .current, name)
    }
}
