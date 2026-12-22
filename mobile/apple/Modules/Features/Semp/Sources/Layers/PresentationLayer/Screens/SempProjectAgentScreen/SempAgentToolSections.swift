import CoreKit
import DesignSystem
import SwiftUI

/// The tools the agent may use, by the server that offers them. In a space the owner also reads the tools of a server
/// again, disconnects it, and connects one of their own.
struct SempAgentToolsSection: View {

    // MARK: - Dependencies
    let state: SempProjectAgentState
    let send: (SempProjectAgentAction) -> Void

    // MARK: - Body
    var body: some View {
        Section {
            ForEach(state.servers) { server in
                SempAgentServerHeader(server: server, send: { send(.server($0)) })
                ForEach(server.tools) { tool in toolRow(tool, of: server) }
            }
            if state.inSpace {
                Button { send(.server(.choose)) } label: {
                    Label { Text("semp.agent.connect", bundle: .module) } icon: { Image(systemName: "plus") }
                }
                .listRowButton()
                .accessibilityIdentifier(SempIdentifiers.serverConnect)
            }
        } header: {
            HStack {
                Text("semp.agent.tools", bundle: .module)
                Spacer()
                Text(toolCount).textCase(nil)
            }
        } footer: {
            Text(state.inSpace ? "semp.agent.tools.footer.space" : "semp.agent.tools.footer", bundle: .module)
        }
    }
}

// MARK: - Subviews
private extension SempAgentToolsSection {

    var toolCount: String {
        let all = state.servers.flatMap(\.tools)
        return String(
            format: String(localized: "semp.agent.tools.count", bundle: .module),
            locale: .current,
            all.filter(\.granted).count,
            all.count
        )
    }

    func toolRow(_ tool: SempToolRow, of server: SempToolServer) -> some View {
        Toggle(
            isOn: Binding(
                get: { tool.granted },
                set: { send(.setTool(registrationId: tool.registrationId, granted: $0)) }
            )
        ) {
            VStack(alignment: .leading, spacing: 2) {
                Text(tool.label)
                if tool.requiresApproval {
                    Text("semp.agent.tool.asks", bundle: .module).font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .opacity(server.online ? 1 : 0.55)
        .accessibilityIdentifier(SempIdentifiers.toolPrefix + tool.registrationId)
    }
}

// MARK: - Server
/// The name and the state of a tool server; a server of a space has a menu that reads its tools again or disconnects
/// it, which is confirmed first because every project of the space loses it.
private struct SempAgentServerHeader: View {

    // MARK: - Dependencies
    let server: SempToolServer
    let send: (SempServerAction) -> Void

    // MARK: - State
    @State private var isDisconnecting = false

    // MARK: - Body
    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(server.name).font(.subheadline.weight(.semibold))
                if let url = server.connection?.url {
                    Text(url).font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer()
            Text(status.text, bundle: .module).font(.caption).foregroundStyle(status.color)
            if let connection = server.connection { menu(connection) }
        }
        .confirmationDialog(
            Text(disconnectTitle),
            isPresented: $isDisconnecting,
            titleVisibility: .visible
        ) {
            Button(role: .destructive) { send(.disconnect(serverId: server.id)) } label: {
                Text("semp.agent.server.disconnect", bundle: .module)
            }
            .accessibilityIdentifier(SempIdentifiers.serverDisconnectConfirm)
        } message: {
            Text("semp.agent.server.disconnect.message", bundle: .module)
        }
    }

    // MARK: - Subviews
    @ViewBuilder
    private func menu(_ connection: SempServerConnection) -> some View {
        if connection.busy {
            ProgressView().controlSize(.small)
        } else {
            Menu {
                Button { send(.sync(serverId: server.id)) } label: {
                    Label { Text("semp.agent.server.sync", bundle: .module) } icon: {
                        Image(systemName: "arrow.clockwise")
                    }
                }
                Button(role: .destructive) { isDisconnecting = true } label: {
                    Label { Text("semp.agent.server.disconnect", bundle: .module) } icon: { Image(systemName: "trash") }
                }
            } label: {
                Image(systemName: "ellipsis.circle")
            }
            .accessibilityLabel(Text("semp.agent.server.actions", bundle: .module))
            .accessibilityIdentifier(SempIdentifiers.serverMenuPrefix + server.id)
        }
    }

    private var status: (text: LocalizedStringKey, color: Color) {
        switch server.connection?.sync {
        case .error: ("semp.agent.server.syncFailed", Theme.Colors.destructive)
        case .never: ("semp.agent.server.syncNever", Theme.Colors.sempWaiting)
        case .ok, nil:
            server.online
                ? ("semp.agent.server.online", Theme.Colors.sempSuccess)
                : ("semp.agent.server.offline", Theme.Colors.secondaryText)
        }
    }

    private var disconnectTitle: String {
        String(
            format: String(localized: "semp.agent.server.disconnect.title", bundle: .module),
            locale: .current,
            server.name
        )
    }
}

// MARK: - Databases
/// What the agent may do with each database of the space.
struct SempAgentDatabasesSection: View {

    // MARK: - Dependencies
    let databases: [SempDatabaseRow]
    let send: (SempProjectAgentAction) -> Void

    // MARK: - Body
    var body: some View {
        Section {
            ForEach(databases) { database in
                Picker(
                    selection: Binding(
                        get: { database.access },
                        set: { send(.setDatabase(databaseId: database.id, access: $0)) }
                    )
                ) {
                    ForEach(SempDatabaseAccess.allCases, id: \.self) { access in Text(access.title).tag(access) }
                } label: {
                    Text(database.name)
                }
                .accessibilityIdentifier(SempIdentifiers.databasePrefix + database.id)
            }
        } header: {
            Text("semp.agent.databases", bundle: .module)
        } footer: {
            Text("semp.agent.databases.footer", bundle: .module)
        }
    }
}

// MARK: - Access
private extension SempDatabaseAccess {

    var title: String {
        switch self {
        case .none: String(localized: "semp.agent.access.none", bundle: .module)
        case .read: String(localized: "semp.agent.access.read", bundle: .module)
        case .write: String(localized: "semp.agent.access.write", bundle: .module)
        }
    }
}
