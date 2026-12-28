import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The projects a recording can be given: "no project" first, then the ones the person may write to, each by its path,
/// found by typing. A click asks the model, which closes the list and moves the recording or asks first.
struct TranscriptProjectList: View {

    // MARK: - Dependencies
    let picker: TranscriptProjectPicker
    let currentId: String?
    let send: (TranscriptProjectAction) -> Void

    // MARK: - State
    @State private var search = ""
    @FocusState private var isSearching: Bool

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            MacSearchField(text: $search, prompt: String(localized: "transcript.project.search", bundle: .module))
                .focused($isSearching)
                .macInitialFocus($isSearching)
                .accessibilityIdentifier(MacRecordingsIdentifiers.projectSearch)
                .padding(MacMetrics.Spacing.small)
            content
        }
    }
}

// MARK: - Subviews
private extension TranscriptProjectList {

    @ViewBuilder var content: some View {
        switch picker.phase {
        case .loading: ProgressView().controlSize(.small).frame(maxWidth: .infinity).frame(height: 96)
        case .error:
            VStack(spacing: 8) {
                Text("transcript.project.failed", bundle: .module).foregroundStyle(.secondary)
                Button { send(.retry) } label: { Text("transcript.project.retry", bundle: .module) }
                    .macButton(.second())
                    .accessibilityIdentifier(MacRecordingsIdentifiers.projectRetry)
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
                row(Text("transcript.project.none", bundle: .module), project: nil)
                ForEach(projects) { project in
                    row(Text(verbatim: ProjectPath.text(project.path)), project: project)
                }
                if projects.isEmpty, !search.trimmingCharacters(in: .whitespaces).isEmpty {
                    Text("transcript.project.noMatch", bundle: .module)
                        .foregroundStyle(.secondary)
                        .padding(8)
                }
            }
            .font(MacTypography.body)
            .padding([.horizontal, .bottom], 6)
        }
        .frame(height: min(CGFloat(projects.count + 1) * 29 + 40, 300))
    }

    func row(_ name: Text, project: ProjectRef?) -> some View {
        let isSelected = project?.id == currentId
        return Button { send(.pick(projectId: project?.id)) } label: {
            HStack(spacing: 4) {
                name.lineLimit(1)
                if project?.isShared == true { SharedProjectMark().fixedSize() }
                Spacer(minLength: 4)
                if isSelected {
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
        .accessibilityLabel(project.map { Text(verbatim: $0.spokenPath) } ?? name)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier(
            project.map { MacRecordingsIdentifiers.projectOptionPrefix + $0.id } ?? MacRecordingsIdentifiers.projectNone
        )
    }
}

// MARK: - Preview
#Preview("Projects") {
    TranscriptProjectList(
        picker: TranscriptProjectPicker(
            projects: [ProjectRef(id: "p1", title: "Cottage", spaceId: "s1", isShared: true)], phase: .ready
        ),
        currentId: "p1",
        send: { _ in }
    )
    .frame(width: 300)
}
