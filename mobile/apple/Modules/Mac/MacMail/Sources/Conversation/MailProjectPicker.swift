import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The choice of the shared project a conversation is added to: the open projects the person can write to, each by its
/// path and found by typing. A click asks the model, which asks the person before anything is added.
struct MailProjectPicker: View {

    // MARK: - Dependencies
    let picker: MailSpacePicker
    let links: [MailSpaceProjectView]
    let isWriting: Bool
    let send: (MailThreadAction) -> Void

    // MARK: - State
    @State private var search = ""
    @FocusState private var isSearching: Bool

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            MacSearchField(text: $search, prompt: mailText("mail.space.picker.search"))
                .focused($isSearching)
                .macInitialFocus($isSearching)
                .accessibilityIdentifier(MacMailIdentifiers.spacePickerSearch)
                .padding(MacMetrics.Spacing.small)
            content
            if let failure = picker.failure {
                Text(verbatim: failure.message)
                    .font(MacTypography.caption)
                    .foregroundStyle(Theme.Colors.destructive)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, MacMetrics.Spacing.medium)
                    .accessibilityIdentifier(MacMailIdentifiers.spaceFailure)
            }
            Divider()
            Text("mail.space.picker.footer", bundle: .module)
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(MacMetrics.Spacing.medium)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacMailIdentifiers.spacePicker)
    }
}

// MARK: - Subviews
private extension MailProjectPicker {

    @ViewBuilder var content: some View {
        switch picker.projectsPhase {
        case .idle, .loading:
            ProgressView().controlSize(.small).frame(maxWidth: .infinity).frame(height: 96)
        case .failed:
            VStack(spacing: 8) {
                Text("mail.space.picker.failed", bundle: .module).foregroundStyle(.secondary)
                Button { send(.space(.retryProjects)) } label: { Text("mail.space.picker.retry", bundle: .module) }
                    .macButton(.second())
                    .accessibilityIdentifier(MacMailIdentifiers.spacePickerRetry)
            }
            .font(MacTypography.body)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 20)
        case .ready: list
        }
    }

    var list: some View {
        let projects = picker.projects.filter { ProjectPath.matches($0.path, search: search) }
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 1) {
                ForEach(projects) { row($0) }
                if projects.isEmpty {
                    Text(picker.projects.isEmpty ? "mail.space.picker.empty" : "mail.space.picker.noMatch",
                         bundle: .module)
                        .foregroundStyle(.secondary)
                        .padding(8)
                }
            }
            .font(MacTypography.body)
            .padding([.horizontal, .bottom], 6)
        }
        .frame(height: min(CGFloat(projects.count) * 29 + 40, 300))
    }

    func row(_ project: ProjectRef) -> some View {
        let isLinked = links.contains {
            $0.project.projectId == project.id && $0.project.spaceId == project.spaceId
        }
        return Button {
            if let spaceId = project.spaceId { send(.space(.link(spaceId: spaceId, projectId: project.id))) }
        } label: {
            HStack(spacing: 4) {
                Text(verbatim: ProjectPath.text(project.path)).lineLimit(1)
                if project.isShared { SharedProjectMark().fixedSize() }
                Spacer(minLength: 4)
                if isLinked {
                    Image(systemName: "checkmark")
                        .foregroundStyle(Theme.Colors.appAccent)
                        .accessibilityHidden(true)
                }
            }
            .padding(.horizontal, 8)
            .frame(height: 28)
            .macRow()
        }
        .buttonStyle(.plain)
        .disabled(isLinked || isWriting)
        .accessibilityAddTraits(isLinked ? .isSelected : [])
        .accessibilityIdentifier(MacMailIdentifiers.spacePickerProjectPrefix + project.id)
    }
}

// MARK: - Preview
#Preview("Projects") {
    MailProjectPicker(
        picker: MailSpacePicker(
            projects: [ProjectRef(id: "p1", title: "Cottage", spaceId: "s1", isShared: true)], projectsPhase: .ready
        ),
        links: [],
        isWriting: false,
        send: { _ in }
    )
    .frame(width: 340)
}
