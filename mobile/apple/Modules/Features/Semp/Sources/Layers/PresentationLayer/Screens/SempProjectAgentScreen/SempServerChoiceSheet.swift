import CoreKit
import DesignSystem
import SwiftUI

/// The choice of one of the person's own tool servers to connect to the space. It says what the members will see of the
/// server before one is picked; the shared ViewModel connects the picked one and closes the choice.
struct SempServerChoiceSheet: View {

    // MARK: - Dependencies
    let choice: SempServerChoice
    let send: (SempServerAction) -> Void

    // MARK: - Body
    var body: some View {
        NavigationStack {
            List {
                if let failure = choice.failure {
                    Section {
                        Text(failure.message)
                            .foregroundStyle(Theme.Colors.destructive)
                            .accessibilityIdentifier(SempIdentifiers.serverChoiceFailure)
                    }
                }
                Section { servers } footer: { Text("semp.agent.connect.footer", bundle: .module) }
            }
            .groupedListStyle()
            .clearsFloatingControls()
            .navigationTitle(Text("semp.agent.connect.title", bundle: .module))
            .inlineNavigationTitle()
            .toolbar {
                PlainToolbarItem(placement: .cancellationAction) {
                    Button { send(.closeChoice) } label: { Text("semp.agent.form.cancel", bundle: .module) }
                        .disabled(isConnecting)
                        .accessibilityIdentifier(SempIdentifiers.serverChoiceCancel)
                }
            }
        }
        .interactiveDismissDisabled(isConnecting)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(SempIdentifiers.serverChoice)
    }
}

// MARK: - Subviews
private extension SempServerChoiceSheet {

    var isConnecting: Bool { choice.connectingId != nil }

    @ViewBuilder var servers: some View {
        switch choice.phase {
        case .idle, .loading:
            ProgressView().frame(maxWidth: .infinity)
        case .failed:
            Text("semp.agent.connect.loadFailed", bundle: .module).foregroundStyle(.secondary)
            Button { send(.choose) } label: { Text("semp.action.retry", bundle: .module) }
                .listRowButton()
        case .ready:
            if choice.servers.isEmpty {
                Text("semp.agent.connect.empty", bundle: .module).foregroundStyle(.secondary)
            }
            ForEach(choice.servers) { server in row(server) }
        }
    }

    func row(_ server: SempServerOption) -> some View {
        Button { send(.connect(ownServerId: server.id)) } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(server.name)
                    if let url = server.url { Text(url).font(.caption).foregroundStyle(.secondary) }
                }
                Spacer()
                if choice.connectingId == server.id { ProgressView().controlSize(.small) }
            }
        }
        .listRowButton()
        .foregroundStyle(.primary)
        .disabled(isConnecting)
        .accessibilityIdentifier(SempIdentifiers.serverOptionPrefix + server.id)
    }
}

// MARK: - Failure
private extension SempConnectFailure {

    var message: String {
        switch self {
        case .notCopyable: String(localized: "semp.agent.connect.notCopyable", bundle: .module)
        case .failed: String(localized: "semp.agent.connect.failed", bundle: .module)
        }
    }
}

// MARK: - Preview
#Preview {
    SempServerChoiceSheet(
        choice: SempServerChoice(
            phase: .ready,
            servers: [SempServerOption(id: "m1", name: "Notes", url: "https://mcp.example.com")],
            failure: .notCopyable
        ),
        send: { _ in }
    )
}
