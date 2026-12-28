import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The requests of Semp that wait for the person's approval, and the ones already decided. ↑ ↓ choose a request, Space
/// opens its details, ⌘⏎ approves and ⌘⌫ rejects it.
struct SempApprovalsPage: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<SempApprovalsState, SempApprovalsAction, SempApprovalsEffect>
    @State private var cursor = MacListCursor<String>()
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.macPagePlacement)
    private var placement
    @Environment(\.macPageIsActive)
    private var isActive

    // MARK: - Init
    init(models: any ScreenModelFactory) {
        _store = StateObject(wrappedValue: ScreenStore(models.makeSempApprovals(approvalId: nil, spaceId: nil)))
    }

    // MARK: - Body
    var body: some View {
        SempPageScroll(cursor: cursor.current) {
            VStack(alignment: .leading, spacing: 14) {
                Text("semp.approvals.intro", bundle: .module)
                    .font(MacTypography.body)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                tabs
                content
            }
        }
        .observing(store) { effect in
            switch effect {
            case .openThread(let threadId): navigator.follow(.semp(.thread(id: threadId)))
            case .openRun(let runId, let spaceId):
                navigator.follow(
                    .semp(.run(id: runId, messageId: nil, spaceId: spaceId)),
                    plain: placement == .tab ? .peek : .current
                )
            }
        }
        .onChange(of: isActive) { _, active in
            if active { store.send(.refresh) }
        }
        .macListKeys(
            $cursor, ids: state.items.map(\.id),
            onOpen: { store.send(.toggleDetails(approvalId: $0)) },
            onToggle: { ids in ids.forEach { store.send(.toggleDetails(approvalId: $0)) } }
        )
        .macPage(
            title: String(localized: "semp.approvals.title", bundle: .module), icon: SempCrumbs.approvals,
            breadcrumb: SempCrumbs.semp(placement)
        )
        .macCommands(commands)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSempIdentifiers.approvals)
    }
}

// MARK: - Subviews
private extension SempApprovalsPage {

    var state: SempApprovalsState { store.state }

    var tabs: some View {
        Picker(selection: Binding(get: { state.tab }, set: { store.send(.setTab($0)) })) {
            Text(verbatim: pendingLabel).tag(SempApprovalsTab.pending)
            Text("semp.approvals.decided", bundle: .module).tag(SempApprovalsTab.decided)
        } label: {
            Text("semp.approvals.filter", bundle: .module)
        }
        .macSegments()
        .accessibilityIdentifier(MacSempIdentifiers.approvalsTabs)
    }

    var pendingLabel: String {
        guard state.pendingCount > 0 else { return String(localized: "semp.approvals.pending", bundle: .module) }
        return String(
            format: String(localized: "semp.approvals.pending.count", bundle: .module),
            locale: .current,
            state.pendingCount
        )
    }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading:
            MacStatusView(.loading).frame(minHeight: 240)
        case .failure(let failure):
            SempFailureView(failure: failure) { store.send(.retry) }.frame(minHeight: 240)
        case .ready:
            if !state.unavailableSpaces.isEmpty { unavailableLine }
            if state.items.isEmpty { empty }
            ForEach(state.items) { item in card(item) }
            if state.hasMore {
                Button { store.send(.loadMore) } label: {
                    HStack(spacing: 6) {
                        if state.loadingMore { ProgressView().controlSize(.mini) }
                        Text("semp.approvals.more", bundle: .module)
                    }
                }
                .macButton(.quiet)
                .disabled(state.loadingMore)
                .frame(maxWidth: .infinity)
                .accessibilityIdentifier(MacSempIdentifiers.approvalsMore)
            }
        }
    }

    var unavailableLine: some View {
        Label {
            Text(verbatim: String(
                format: String(localized: "semp.approvals.spaces.unavailable", bundle: .module),
                locale: .current,
                state.unavailableSpaces.formatted(.list(type: .and))
            ))
        } icon: {
            Image(systemName: "exclamationmark.triangle")
        }
        .font(MacTypography.caption)
        .foregroundStyle(.secondary)
        .accessibilityIdentifier(MacSempIdentifiers.spacesUnavailable)
    }

    var empty: some View {
        MacStatusView(.empty(
            title: Text(
                state.tab == .pending ? "semp.approvals.empty.pending" : "semp.approvals.empty.decided", bundle: .module
            ),
            message: Text(
                state.tab == .pending ? "semp.approvals.empty.pending.hint" : "semp.approvals.empty.decided.hint",
                bundle: .module
            ),
            symbol: "checkmark.circle"
        ))
        .frame(minHeight: 260)
    }

    func card(_ item: SempApprovalItem) -> some View {
        SempApprovalCard(item: item, decide: { decide(item.id, approve: $0) }, details: {
            details(item, isOpen: state.expanded.contains(item.id))
        })
        .overlay {
            RoundedRectangle(cornerRadius: MacMetrics.Radius.medium)
                .strokeBorder(Theme.Colors.appAccent.opacity(cursor.current == item.id ? 0.55 : 0), lineWidth: 1.5)
        }
        .simultaneousGesture(TapGesture().onEnded { cursor.select(item.id) })
        .id(item.id)
    }

    func details(_ item: SempApprovalItem, isOpen: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { store.send(.toggleDetails(approvalId: item.id)) } label: {
                HStack(spacing: 4) {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 9, weight: .semibold))
                        .rotationEffect(.degrees(isOpen ? 90 : 0))
                    Text(isOpen ? "semp.approvals.details.hide" : "semp.approvals.details.show", bundle: .module)
                }
            }
            .macButton(.quiet)
            .padding(.leading, -6)
            .accessibilityIdentifier(MacSempIdentifiers.approvalDetails)
            if isOpen { parameters(item) }
        }
    }

    func parameters(_ item: SempApprovalItem) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 4) {
                Text("semp.approvals.parameters", bundle: .module)
                    .font(MacTypography.groupHeader)
                    .foregroundStyle(.secondary)
                ForEach(item.argumentKeys, id: \.self) { key in
                    Text(verbatim: key + " = \u{2022}\u{2022}\u{2022}").font(MacTypography.caption.monospaced())
                }
            }
            Text("semp.approvals.parameters.note", bundle: .module)
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                if item.threadId != nil {
                    Button { store.send(.openThread(approvalId: item.id)) } label: {
                        Text("semp.approvals.thread", bundle: .module)
                    }
                    .accessibilityIdentifier(MacSempIdentifiers.approvalThread)
                }
                Button { store.send(.openRun(approvalId: item.id)) } label: {
                    Text("semp.approvals.run", bundle: .module)
                }
                .accessibilityIdentifier(MacSempIdentifiers.approvalRun)
            }
            .macButton(.second())
        }
        .padding(.leading, 13)
    }

    var commands: [MacCommand] {
        let current = state.items.first { $0.id == cursor.current && $0.decision == .pending }
        return [
            MacCommand(
                "semp.approve", title: String(localized: "semp.approval.approve", bundle: .module), symbol: "checkmark",
                shortcut: MacShortcut(MacShortcut.return), isEnabled: current != nil
            ) { decide(true) },
            MacCommand(
                "semp.reject", title: String(localized: "semp.approval.reject", bundle: .module), symbol: "xmark",
                shortcut: MacShortcut(MacShortcut.delete), isEnabled: current != nil
            ) { decide(false) }
        ]
    }

    func decide(_ approve: Bool) {
        // ⌘⌫ and ⌘⏎ belong to a text that has the keyboard, in the panel beside this page for one.
        guard !(NSApp.keyWindow?.firstResponder is any NSTextInputClient) else { return }
        let current = store.state.items.first { $0.id == cursor.current }
        guard let current, current.decision == .pending else { return }
        decide(current.id, approve: approve)
    }

    func decide(_ id: String, approve: Bool) {
        store.write(.decide(approvalId: id, approve: approve)) { $0.items.isSendingDecision(on: id) }
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.sempApprovals = {
        ScriptedSempApprovalsScreenModel(state: SempApprovalsState(
            phase: .ready, items: [.preview, .sharedPreview], pendingCount: 2, expanded: ["a1"]
        ))
    }
    return SempApprovalsPage(models: models).frame(width: 720, height: 520)
}

// MARK: - Preview state
extension SempApprovalItem {

    static let preview = SempApprovalItem(
        id: "a1", descriptionKey: "approval.itemDelete",
        descriptionParams: ["itemName": "Old plan", "databaseName": "tasks"], argumentKeys: ["itemId"],
        risk: .irreversible, threadId: "t1", threadTitle: "Plan for today", requestedAt: "2026-12-21T08:00:09Z",
        runId: "r1"
    )

    static let sharedPreview = SempApprovalItem(
        id: "a2", descriptionKey: "approval.itemDelete",
        descriptionParams: ["itemName": "Old quote", "databaseName": "tasks"], argumentKeys: ["itemId"],
        risk: .irreversible, threadId: "t2", threadTitle: "Roof", requestedAt: "2026-12-21T08:00:09Z",
        runId: "r2", spaceId: "s1", spaceName: "Cottage"
    )
}
