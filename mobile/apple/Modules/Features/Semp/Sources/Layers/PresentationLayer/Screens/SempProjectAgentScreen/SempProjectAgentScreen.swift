import CoreKit
import DesignSystem
import SwiftUI

/// The agent of one project: its instructions (AGENT.md), what Semp does that they do not agree with, the tools it may
/// use, its automatic tasks and its latest runs. In a space the page shows each member what their role allows, and the
/// owner also the databases and the tool servers of the space.
struct SempProjectAgentScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: SempProjectAgentViewModel

    // MARK: - Properties
    /// The parts of the instructions with a draft in their field; an answer to the finding could change the same part.
    @State private var halfTyped: Set<SempSection> = []

    // MARK: - Init
    init(viewModel: @autoclosure @escaping () -> SempProjectAgentViewModel) {
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        content
            .navigationTitle(Text("semp.agent.title", bundle: .module))
            .inlineNavigationTitle()
            .toolbar { PlainToolbarItem(placement: .primaryAction) { saveLabel } }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(SempIdentifiers.projectAgent)
            .alert(
                Text("semp.agent.changeFailed", bundle: .module),
                isPresented: changeFailed,
                actions: {
                    Button { viewModel.send(.dismissFailure) } label: { Text("semp.action.dismiss", bundle: .module) }
                }
            )
            .sheet(item: form) {
                SempTaskFormSheet(form: $0.form, canSave: state.canEdit, send: { viewModel.send(.task($0)) })
            }
            .sheet(isPresented: isChoosingServer) {
                SempServerChoiceSheet(
                    choice: state.choice ?? SempServerChoice(phase: .idle),
                    send: { viewModel.send(.server($0)) }
                )
            }
            .holdsScreen(!halfTyped.isEmpty || state.form != nil || state.choice != nil)
            .task { await viewModel.observe() }
    }
}

// MARK: - Sheets
/// The open form as the item of its sheet, one per task.
private struct SempOpenTaskForm: Identifiable {

    let form: SempTaskForm
    var id: String? { form.taskId }
}

private extension SempProjectAgentScreen {

    var form: Binding<SempOpenTaskForm?> {
        Binding(
            get: { state.form.map(SempOpenTaskForm.init) },
            set: { if $0 == nil { viewModel.send(.task(.closeForm)) } }
        )
    }

    var isChoosingServer: Binding<Bool> {
        Binding(get: { state.choice != nil }, set: { if !$0 { viewModel.send(.server(.closeChoice)) } })
    }
}

// MARK: - Subviews
private extension SempProjectAgentScreen {

    var state: SempProjectAgentState {
        viewModel.state
    }

    var changeFailed: Binding<Bool> {
        Binding(get: { state.changeFailed }, set: { _ in viewModel.send(.dismissFailure) })
    }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading:
            StatusView(.loading)
        case .failure(let failure):
            StatusView(.failure(message: Text(FailureKind.sempMessage(for: failure)), retry: viewModel.retry))
        case .ready:
            page
        }
    }

    var page: some View {
        List {
            Section { heading }.listRowBackground(Color.clear)
            if state.partialFailure {
                Section {
                    Label {
                        Text("semp.agent.partial", bundle: .module)
                    } icon: {
                        Image(systemName: "exclamationmark.triangle")
                    }
                        .foregroundStyle(Theme.Colors.sempWaiting)
                    Button { viewModel.send(.retry) } label: { Text("semp.action.retry", bundle: .module) }
                        .listRowButton()
                }
            }
            if let finding = state.finding { Section { drift(finding) } }
            if let proposal = SempProposalSection.of(
                state,
                isBlocked: !halfTyped.isEmpty,
                answer: { viewModel.answerProposal(accept: $0) }
            ) { proposal }
            instructions
            if state.canManage {
                SempAgentToolsSection(state: state, send: viewModel.send)
                if state.inSpace { SempAgentDatabasesSection(databases: state.databases, send: viewModel.send) }
            }
            SempAgentTasksSection(state: state, send: viewModel.send)
            Section {
                ForEach(state.runs) { run in droppableRunRow(run) }
            } header: {
                Text("semp.agent.runs", bundle: .module)
            }
        }
        .groupedListStyle()
        .scrollDismissesKeyboard(.interactively)
    }

    var instructions: some View {
        Section {
            ForEach(SempSection.allCases, id: \.self) { section in
                let text = state.sections.text(of: section)
                if state.canEdit {
                    SempSectionEditor(
                        section: section,
                        text: text,
                        save: { viewModel.save(section, from: $0, text: $1) },
                        setHalfTyped: { isHalfTyped in
                            if isHalfTyped { halfTyped.insert(section) } else { halfTyped.remove(section) }
                        }
                    )
                } else {
                    SempSectionText(section: section, text: text)
                }
            }
        } header: {
            HStack {
                Text("semp.agent.instructions", bundle: .module)
                Spacer()
                Text(verbatim: "AGENT.md").textCase(nil)
            }
        } footer: {
            if state.saveState == .failed, !state.canEdit {
                Text("semp.agent.instructions.unsaved", bundle: .module).foregroundStyle(Theme.Colors.destructive)
            }
        }
    }

    var heading: some View {
        HStack(spacing: 12) {
            Image(systemName: "sparkles")
                .font(.title3)
                .foregroundStyle(.white)
                .frame(width: 44, height: 44)
                .background(Theme.Colors.brand.opacity(0.85), in: RoundedRectangle(cornerRadius: 12))
            VStack(alignment: .leading, spacing: 2) {
                Text("semp.agent.heading", bundle: .module).font(.title3.weight(.semibold))
                if let name = state.projectName {
                    Text(name).font(.subheadline).foregroundStyle(.secondary)
                }
            }
        }
    }

    @ViewBuilder var saveLabel: some View {
        switch state.saveState {
        case .idle: EmptyView()
        case .saving:
            Text("semp.agent.save.saving", bundle: .module).font(.footnote).foregroundStyle(Theme.Colors.sempWaiting)
        case .saved: Text("semp.agent.save.saved", bundle: .module).font(.footnote).foregroundStyle(.secondary)
        case .failed where !state.canEdit:
            Text("semp.agent.save.notSaved", bundle: .module)
                .font(.footnote)
                .foregroundStyle(Theme.Colors.destructive)
        case .failed:
            Button { viewModel.send(.retrySave) } label: { Text("semp.agent.save.failed", bundle: .module) }
                .foregroundStyle(Theme.Colors.destructive)
        case .conflict:
            Text("semp.agent.save.conflict", bundle: .module).font(.footnote).foregroundStyle(Theme.Colors.sempWaiting)
        }
    }

    func drift(_ finding: SempFinding) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label {
                Text("semp.agent.drift.title", bundle: .module).font(.subheadline.weight(.semibold))
            } icon: {
                Circle()
                    .fill(finding.blocking ? Theme.Colors.destructive : Theme.Colors.sempWaiting)
                    .frame(width: 8, height: 8)
            }
            Text(finding.claim).font(.footnote).foregroundStyle(.secondary)
            if state.canEdit { driftAnswers(finding) }
        }
    }

    func driftAnswers(_ finding: SempFinding) -> some View {
        HStack {
            if finding.canAllow {
                Button { viewModel.send(.resolveDrift(.allow)) } label: {
                    Text("semp.agent.drift.allow", bundle: .module)
                }
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier(SempIdentifiers.driftAllow)
            }
            if finding.canForbid {
                Button { viewModel.send(.resolveDrift(.forbid)) } label: {
                    Text("semp.agent.drift.forbid", bundle: .module)
                }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier(SempIdentifiers.driftForbid)
            }
            Button { viewModel.send(.resolveDrift(.dismiss)) } label: {
                Text("semp.agent.drift.dismiss", bundle: .module)
            }
                .buttonStyle(.bordered)
                .accessibilityIdentifier(SempIdentifiers.driftDismiss)
        }
        .controlSize(.small)
        .disabled(!state.canAnswerFinding || !halfTyped.isEmpty)
    }

    func runRow(_ run: SempAgentRunRow) -> some View {
        Button { viewModel.send(.openRun(rowId: run.id)) } label: {
            HStack(spacing: 12) {
                Image(systemName: icon(run.trigger))
                    .foregroundStyle(.white)
                    .frame(width: 30, height: 30)
                    .background(color(run), in: Circle())
                VStack(alignment: .leading, spacing: 2) {
                    Text(run.title)
                    Text(meta(run))
                        .font(.caption)
                        .foregroundStyle(run.display == .error ? Theme.Colors.destructive : .secondary)
                }
                Spacer()
                Image(systemName: "chevron.right").imageScale(.small).foregroundStyle(.tertiary)
            }
        }
        .listRowButton()
        .accessibilityIdentifier(SempIdentifiers.runRowPrefix + run.id)
    }

    /// A run as an object for the Semp bubble, which is the person's own and knows no run of a space.
    @ViewBuilder
    func droppableRunRow(_ run: SempAgentRunRow) -> some View {
        if state.inSpace {
            runRow(run)
        } else {
            runRow(run)
                .dropTarget(SempTarget(kind: .run, title: run.title, meta: meta(run), runId: run.runId))
        }
    }

    func icon(_ trigger: SempRunTriggerKind) -> String {
        switch trigger {
        case .user: "bubble.left"
        case .tick: "clock"
        case .mcp: "plus"
        case .supervisor: "gearshape"
        }
    }

    func color(_ run: SempAgentRunRow) -> Color {
        switch run.display {
        case .error: Theme.Colors.destructive
        case .waitingApproval: Theme.Colors.sempWaiting
        case .running, .done: run.trigger == .tick ? Theme.Colors.sempTick : Theme.Colors.brand
        }
    }

    func meta(_ run: SempAgentRunRow) -> String {
        var parts: [String] = []
        parts.append(SempTime.started(run.startedAt) ?? run.startedAt)
        if let duration = run.durationMs { parts.append(SempTime.duration(milliseconds: duration)) }
        if let cost = run.costUsd, cost > 0 { parts.append(SempTime.cost(cost)) }
        if run.display == .waitingApproval {
            parts.append(
                state.inSpace
                    ? String(localized: "semp.run.status.waiting", bundle: .module)
                    : String(localized: "semp.run.waiting", bundle: .module)
            )
        }
        if run.display == .error, let summary = run.errorSummary { parts.append(summary) }
        return parts.joined(separator: " · ")
    }
}

#Preview("The agent of an own project") {
    NavigationStack { SempProjectAgentScreen.preview(.preview) }
}

#Preview("The owner of a space") {
    var state = SempProjectAgentState.preview
    state.inSpace = true
    state.servers = [
        SempToolServer(
            id: "m1",
            name: "Notes",
            online: true,
            tools: [SempToolRow(registrationId: "g1", label: "Search notes", requiresApproval: true, granted: true)],
            connection: SempServerConnection(url: "https://mcp.example.com", sync: .ok)
        )
    ]
    state.databases = [
        SempDatabaseRow(id: "d1", name: "Tasks", access: .write),
        SempDatabaseRow(id: "d2", name: "Files", access: .none)
    ]
    return NavigationStack { SempProjectAgentScreen.preview(state) }
}

#Preview("A viewer of a space") {
    var state = SempProjectAgentState.preview
    state.inSpace = true
    state.canEdit = false
    state.canManage = false
    return NavigationStack { SempProjectAgentScreen.preview(state) }
}

private extension SempProjectAgentScreen {

    static func preview(_ state: SempProjectAgentState) -> SempProjectAgentScreen {
        SempProjectAgentScreen(
            viewModel: SempProjectAgentViewModel(
                model: ScriptedSempProjectAgentScreenModel(state: state),
                router: PreviewSempRouter()
            )
        )
    }
}

private extension SempProjectAgentState {

    static let preview = SempProjectAgentState(
        phase: .ready,
        projectName: "Alldots iOS",
        sections: SempSections(
            purpose: "Pomáhat s vývojem.",
            allowed: "- číst úkoly",
            notAllowed: "",
            general: ""
        ),
        tasks: [
            SempTaskRow(
                id: "h1",
                name: "Týdenní přehled",
                ruleLabel: "Každé pondělí v 8:00",
                enabled: true,
                threadId: nil,
                lastAt: nil,
                lastFailed: false,
                lastWaiting: false,
                lastErrorSummary: nil,
                task: "Napiš, co se tenhle týden děje.",
                rule: .weekly(weekdays: [1], time: "08:00"),
                canRun: true
            )
        ]
    )
}
