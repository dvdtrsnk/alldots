import CoreKit
import DesignSystem
import SwiftUI

/// The conversations of a shared project, newest first. Nothing here is read, flagged or moved: a row only opens.
struct ProjectMailScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: ProjectMailViewModel

    // MARK: - Init
    init(viewModel: @autoclosure @escaping () -> ProjectMailViewModel) {
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        content
            .navigationTitle(Text("mail.title", bundle: .module))
            .inlineNavigationTitle()
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MailIdentifiers.projectMailScreen)
            .task { await viewModel.observe() }
    }
}

// MARK: - Subviews
private extension ProjectMailScreen {

    @ViewBuilder var content: some View {
        switch viewModel.state.phase {
        case .loading:
            StatusView(.loading)
        case .error:
            StatusView(.failure(
                message: Text(FailureKind.message(for: viewModel.state.failure?.kind)),
                retry: { viewModel.send(.retry) }
            ))
        case .empty:
            ScrollView {
                ContentUnavailableView {
                    Label { Text("projectMail.empty", bundle: .module) } icon: { Image(systemName: "envelope") }
                } description: {
                    Text("projectMail.empty.message", bundle: .module)
                }
                .containerRelativeFrame(.vertical)
            }
            .refreshesInBackground { await viewModel.refresh() }
        case .content:
            list
        }
    }

    var list: some View {
        List {
            if let failure = viewModel.state.failure {
                Text(FailureKind.message(for: failure.kind))
                    .font(.footnote)
                    .foregroundStyle(Theme.Colors.destructive)
            }
            Section {
                ForEach(viewModel.state.threads) { thread in
                    ProjectMailRow(thread: thread) { viewModel.send(.open(threadId: thread.threadId)) }
                        .accessibilityIdentifier(MailIdentifiers.projectMailRowPrefix + thread.threadId)
                }
                if viewModel.state.hasMore {
                    Color.clear
                        .frame(height: 1)
                        .onAppear { viewModel.send(.loadMore) }
                }
            }
        }
        .groupedListStyle()
        .refreshesInBackground { await viewModel.refresh() }
    }
}

// MARK: - Preview
#Preview("Content") {
    NavigationStack {
        ProjectMailScreen(
            viewModel: ProjectMailViewModel(
                model: ScriptedProjectMailScreenModel(state: PreviewMail.projectMail),
                router: PreviewMailRouter()
            )
        )
    }
}
