import CoreKit
import DesignSystem
import SwiftUI

/// The choice of the project of a recording: "No project" first, then the projects the person may write to, each shown
/// by its path. A tap asks the shared ViewModel, which closes the sheet and moves the recording or asks first.
struct TranscriptProjectSheet: View {

    // MARK: - Dependencies
    let picker: TranscriptProjectPicker
    let currentProjectId: String?
    let send: (TranscriptProjectAction) -> Void

    // MARK: - State
    @State private var query = ""

    // MARK: - Body
    var body: some View {
        NavigationStack {
            content
                .navigationTitle(Text("transcript.project.title", bundle: .module))
                .inlineNavigationTitle()
                .toolbar {
                    PlainToolbarItem(placement: .cancellationAction) {
                        Button { send(.closePicker) } label: { Image(systemName: "xmark") }
                            .accessibilityLabel(Text("transcript.project.close", bundle: .module))
                            .accessibilityIdentifier(RecordingsIdentifiers.projectClose)
                    }
                }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(RecordingsIdentifiers.projectSheet)
    }
}

// MARK: - Subviews
private extension TranscriptProjectSheet {

    @ViewBuilder var content: some View {
        switch TranscriptProjectContent(picker, search: query, currentId: currentProjectId) {
        case .loading:
            StatusView(.loading)
        case .failure:
            StatusView(
                .failure(message: Text("transcript.project.failed", bundle: .module), retry: { send(.retry) })
            )
        case .options(let options):
            list(options)
        }
    }

    func list(_ options: [TranscriptProjectOption]) -> some View {
        List {
            ForEach(options) { option in row(option) }
            if options.count == 1 && !query.trimmingCharacters(in: .whitespaces).isEmpty {
                Text("transcript.project.noMatch", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
            }
        }
        .groupedListStyle()
        .searchable(text: $query, prompt: Text("transcript.project.search", bundle: .module))
    }

    func row(_ option: TranscriptProjectOption) -> some View {
        Button { send(.pick(projectId: option.projectId)) } label: {
            HStack {
                HStack(spacing: 4) {
                    name(option).foregroundStyle(.primary)
                    if option.isShared { SharedProjectMark() }
                }
                Spacer(minLength: 0)
                if option.isSelected { Image(systemName: "checkmark").foregroundStyle(Theme.Colors.accent) }
            }
        }
        .listRowButton()
        .accessibilityAddTraits(option.isSelected ? .isSelected : [])
        .accessibilityIdentifier(
            option.projectId.map { RecordingsIdentifiers.projectOptionPrefix + $0 }
                ?? RecordingsIdentifiers.projectNone
        )
    }

    func name(_ option: TranscriptProjectOption) -> Text {
        guard let path = option.path else { return Text("transcript.project.none", bundle: .module) }
        return Text(verbatim: path)
    }
}

// MARK: - Content
/// What the sheet shows of `picker` for the text `search`.
enum TranscriptProjectContent: Equatable {

    case loading
    case failure
    case options([TranscriptProjectOption])

    init(_ picker: TranscriptProjectPicker, search: String, currentId: String?) {
        self = switch picker.phase {
        case .loading: .loading
        case .error: .failure
        case .ready: .options(TranscriptProjectOption.options(picker.projects, search: search, currentId: currentId))
        }
    }
}

// MARK: - Options
/// One row of the sheet; without `projectId` it is "No project".
struct TranscriptProjectOption: Equatable, Identifiable {

    let projectId: String?
    let path: String?
    let isShared: Bool
    let isSelected: Bool

    var id: String { projectId ?? "" }

    static func options(_ projects: [ProjectRef], search: String, currentId: String?) -> [TranscriptProjectOption] {
        let none = TranscriptProjectOption(projectId: nil, path: nil, isShared: false, isSelected: currentId == nil)
        return [none] + projects
            .filter { ProjectPath.matches($0.path, search: search) }
            .map { project in
                TranscriptProjectOption(
                    projectId: project.id,
                    path: ProjectPath.text(project.path),
                    isShared: project.isShared,
                    isSelected: project.id == currentId
                )
            }
    }
}

// MARK: - Preview
#Preview {
    TranscriptProjectSheet(
        picker: TranscriptProjectPicker(
            projects: [ProjectRef(id: "p1", title: "Cottage", isShared: true)],
            phase: .ready
        ),
        currentProjectId: "p1",
        send: { _ in }
    )
}
