import CoreKit
import DesignSystem
import SwiftUI

/// The top of a project's conversation: the subject, the projects it is in, each opening its project, and who added it.
struct ProjectMailThreadHeader: View {

    // MARK: - Dependencies
    let state: ProjectMailThreadState
    let openProject: (String) -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            Text(verbatim: state.subject)
                .font(.title2.weight(.bold))
                .accessibilityAddTraits(.isHeader)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: Theme.Spacing.small) {
                    ForEach(state.projects) { project in
                        Button { openProject(project.id) } label: {
                            MailTag(text: Text(verbatim: project.name), symbol: "folder")
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier(MailIdentifiers.projectChipPrefix + project.id)
                    }
                }
            }
            if !state.addedBy.isEmpty {
                Text(verbatim: ProjectMailText.addedBy(state.addedBy))
                    .font(.footnote)
                    .foregroundStyle(Theme.Colors.secondaryText)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, Theme.Spacing.small)
    }
}
