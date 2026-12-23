import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The health of Semp: what needs attention, with the one fix and the one link each problem has, the services Semp
/// depends on, and what was solved in the last days.
struct SempStatusPage: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<SempStatusState, SempStatusAction, SempStatusEffect>
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.macPagePlacement)
    private var placement

    // MARK: - Init
    init(models: any ScreenModelFactory) {
        _store = StateObject(wrappedValue: ScreenStore(models.makeSempStatus()))
    }

    // MARK: - Body
    var body: some View {
        content
            .observing(store) { effect in
                switch effect {
                case .openChat(let threadId, _), .openThread(let threadId):
                    navigator.follow(.semp(.thread(id: threadId)))
                case .openProject(let projectId): navigator.follow(.project(id: projectId))
                case .openMailbox(let mailboxId): navigator.open(.settings(.internetAccount(id: mailboxId)))
                }
            }
            .macPage(
                title: String(localized: "semp.status.title", bundle: .module), icon: SempCrumbs.status,
                breadcrumb: SempCrumbs.semp(placement)
            )
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacSempIdentifiers.status)
    }
}

// MARK: - Subviews
private extension SempStatusPage {

    var state: SempStatusState { store.state }

    func send(_ action: SempStatusAction) {
        switch action {
        case .fix(let issueId):
            store.write(action) { state in
                // An issue that is not listed tells nothing about its request.
                state.issues.first { $0.id == issueId }?.busy ?? true
            }
        case .retry, .open, .toggleHistory: store.send(action)
        }
    }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .failure(let failure): SempFailureView(failure: failure) { store.send(.retry) }
        case .ready: loaded
        }
    }

    var loaded: some View {
        SempPageScroll {
            VStack(alignment: .leading, spacing: 24) {
                hero
                if !state.issues.isEmpty {
                    SempSectionBox {
                        Text("semp.status.attention", bundle: .module)
                    } content: {
                        ForEach(state.issues) { issue in
                            if issue.id != state.issues.first?.id { SempRowDivider() }
                            SempIssueRow(issue: issue, symbol: state.symbol(of: issue), send: send)
                        }
                    }
                }
                SempSectionBox {
                    Text("semp.status.services", bundle: .module)
                } content: {
                    ForEach(state.services) { service in
                        if service.id != state.services.first?.id { SempRowDivider() }
                        serviceRow(service)
                    }
                }
                resolved
            }
        }
    }

    var hero: some View {
        let healthy = state.issues.isEmpty
        let color = healthy ? Theme.Colors.sempSuccess : Theme.Colors.sempWaiting
        return HStack(spacing: 12) {
            Image(systemName: healthy ? "checkmark" : "exclamationmark.triangle.fill")
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(color)
                .frame(width: 38, height: 38)
                .background(color.opacity(0.14), in: Circle())
            VStack(alignment: .leading, spacing: 2) {
                Text(healthy ? "semp.status.hero.ok" : "semp.status.hero.issues", bundle: .module)
                    .font(.system(size: 17, weight: .semibold))
                heroDetail(healthy: healthy)
                    .font(MacTypography.body)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .combine)
    }

    func heroDetail(healthy: Bool) -> Text {
        if healthy { return Text("semp.status.hero.ok.sub", bundle: .module) }
        return Text(verbatim: String(
            format: String(localized: "semp.status.hero.count", bundle: .module), locale: .current, state.issues.count
        ))
    }

    func serviceRow(_ service: SempServiceRow) -> some View {
        HStack(spacing: 12) {
            Text(verbatim: service.name)
            Spacer(minLength: 0)
            if let detail = detail(service) {
                Text(verbatim: detail).font(MacTypography.caption).foregroundStyle(.tertiary)
            }
            HStack(spacing: 6) {
                Circle()
                    .fill(service.failingSince == nil ? Theme.Colors.sempSuccess : Theme.Colors.destructive)
                    .frame(width: 7, height: 7)
                (service.failingSince == nil
                    ? Text("semp.status.service.ok", bundle: .module)
                    : Text("semp.status.service.error", bundle: .module))
                    .foregroundStyle(.secondary)
            }
            .frame(width: 58, alignment: .leading)
        }
        .font(MacTypography.body)
        .lineLimit(1)
        .padding(.horizontal, 14)
        .frame(minHeight: 32)
        .accessibilityElement(children: .combine)
    }

    func detail(_ service: SempServiceRow) -> String? {
        if let failing = service.failingSince, let when = SempTime.started(failing) {
            return String(format: String(localized: "semp.status.since", bundle: .module), locale: .current, when)
        }
        guard let last = service.lastActivityAt, let ago = SempTime.ago(last) else { return nil }
        return String(format: String(localized: "semp.status.lastActivity", bundle: .module), locale: .current, ago)
    }

    var resolved: some View {
        VStack(alignment: .leading, spacing: 7) {
            Button { store.send(.toggleHistory) } label: {
                HStack(spacing: 5) {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 9, weight: .semibold))
                        .rotationEffect(.degrees(state.historyOpen ? 90 : 0))
                    Text("semp.status.resolved", bundle: .module)
                    Text(verbatim: String(state.resolved.count)).foregroundStyle(.tertiary)
                }
                .font(MacTypography.groupHeader)
            }
            .buttonStyle(.macQuiet)
            .padding(.leading, -4)
            .accessibilityIdentifier(MacSempIdentifiers.resolved)
            if state.historyOpen, !state.resolved.isEmpty {
                VStack(spacing: 0) {
                    ForEach(state.resolved) { row in
                        if row.id != state.resolved.first?.id { SempRowDivider() }
                        resolvedRow(row)
                    }
                }
                .sempCard()
            }
        }
    }

    func resolvedRow(_ row: SempResolvedRow) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 9) {
            Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.Colors.sempSuccess)
            Text(verbatim: row.title).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            if let when = SempTime.started(row.resolvedAt) {
                Text(verbatim: when).font(MacTypography.caption).foregroundStyle(.tertiary).fixedSize()
            }
        }
        .font(MacTypography.body)
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .accessibilityElement(children: .combine)
    }
}

/// One problem: what it is and since when, with its fix and its link.
private struct SempIssueRow: View {

    // MARK: - Dependencies
    let issue: SempIssue
    let symbol: String
    let send: (SempStatusAction) -> Void

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: 11) {
            Image(systemName: symbol)
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(issue.critical ? Theme.Colors.destructive : Theme.Colors.sempWaiting)
                .frame(width: 20, height: 18)
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: issue.title).font(MacTypography.bodyStrong)
                Text(verbatim: issue.text).font(MacTypography.body).foregroundStyle(.secondary)
                if let since = issue.since, let when = SempTime.started(since) {
                    Text(verbatim: String(
                        format: String(localized: "semp.status.since", bundle: .module), locale: .current, when
                    ))
                    .font(MacTypography.caption)
                    .foregroundStyle(.tertiary)
                }
                if issue.fixFailed { SempProblemLabel(String(localized: "semp.status.fixFailed", bundle: .module)) }
                if issue.fix != nil || issue.link != nil { buttons.padding(.top, 6) }
            }
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSempIdentifiers.issuePrefix + issue.id)
    }

    // MARK: - Subviews
    private var buttons: some View {
        HStack(spacing: 8) {
            if let fix = issue.fix {
                Button { send(.fix(issueId: issue.id)) } label: {
                    HStack(spacing: 6) {
                        if issue.busy {
                            ProgressView().controlSize(.mini)
                            Text("semp.status.busy", bundle: .module)
                        } else {
                            fixLabel(fix)
                        }
                    }
                }
                .buttonStyle(.sempOutline)
                .disabled(issue.busy)
                .accessibilityIdentifier(MacSempIdentifiers.issueFix)
            }
            if let link = issue.link {
                Button { send(.open(issueId: issue.id)) } label: { linkLabel(link) }
                    .buttonStyle(.sempOutline)
                    .accessibilityIdentifier(MacSempIdentifiers.issueLink)
            }
        }
    }

    private func fixLabel(_ fix: SempIssueFix) -> Text {
        switch fix {
        case .retry: Text("semp.status.fix.retry", bundle: .module)
        case .disableAutomation: Text("semp.status.fix.disable", bundle: .module)
        }
    }

    private func linkLabel(_ link: SempIssueLink) -> Text {
        switch link {
        case .chat: Text("semp.status.link.chat", bundle: .module)
        case .thread: Text("semp.status.link.thread", bundle: .module)
        case .project: Text("semp.status.link.project", bundle: .module)
        case .mailbox: Text("semp.status.link.mailbox", bundle: .module)
        }
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.sempStatus = {
        ScriptedSempStatusScreenModel(state: SempStatusState(
            phase: .ready,
            issues: [SempIssue(
                id: "i1", category: "mail", critical: true, title: "A mailbox needs a new sign-in",
                text: "New mail does not arrive.", since: "2026-12-21T08:00:00Z", mergedCount: 1, projectName: nil,
                fix: .retry, link: .mailbox, busy: false, fixFailed: false
            )],
            services: [
                SempServiceRow(key: "mail", name: "Mail", failingSince: "2026-12-21T08:00:00Z", lastActivityAt: nil),
                SempServiceRow(key: "agents", name: "Semp", failingSince: nil, lastActivityAt: "2026-12-21T09:00:00Z")
            ]
        ))
    }
    return SempStatusPage(models: models).frame(width: 720, height: 560)
}
