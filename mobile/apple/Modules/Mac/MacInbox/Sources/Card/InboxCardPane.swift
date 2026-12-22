import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The selected card: what it was made from, what is proposed and every field of the proposal, all to be changed in
/// place, over the bar that decides it.
struct InboxCardPane: View {

    // MARK: - Dependencies
    let card: InboxCard
    let content: InboxContent
    @ObservedObject var desk: InboxDesk
    let models: any ScreenModelFactory
    let perform: (InboxAct) -> Void

    // MARK: - State
    @FocusState private var focus: String?
    @State private var margin = Self.margin(in: .infinity)

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    details
                        .frame(maxWidth: Self.width, alignment: .leading)
                        .padding(.horizontal, margin)
                        .padding(.top, 6)
                        .padding(.bottom, 28)
                        .frame(maxWidth: .infinity)
                }
                .onChange(of: desk.wantedField, initial: true) { _, key in
                    guard let key else { return }
                    proxy.scrollTo(key)
                    focus = key
                    desk.wantedField = nil
                }
            }
            InboxDecisionBar(card: card, content: content, desk: desk, drafts: desk.drafts)
                .frame(maxWidth: Self.width)
                .padding(.horizontal, margin)
        }
        .onGeometryChange(for: CGFloat.self) { Self.margin(in: $0.size.width) } action: { margin = $0 }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacInboxIdentifiers.card)
    }

    // MARK: - Constants
    static let width: CGFloat = 640

    /// The space beside the content of a detail that is `width` wide.
    nonisolated static func margin(in width: CGFloat) -> CGFloat { width < 460 ? 18 : 28 }
}

// MARK: - Subviews
private extension InboxCardPane {

    var details: some View {
        VStack(alignment: .leading, spacing: MacMetrics.Spacing.medium) {
            header
            InboxSourceView(card: card, desk: desk)
            InboxNoticeView(card: card) { perform(.recompute) }
            if card.type == .approval {
                InboxApprovalView(card: card)
            } else if !card.groups.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    proposalHeader
                    InboxFieldsView(card: card, content: content, desk: desk, models: models, focus: $focus)
                    footer
                }
                .padding(.top, 4)
            }
        }
    }

    var header: some View {
        HStack(spacing: 8) {
            HStack(spacing: 5) {
                Image(systemName: card.type.symbol).font(.system(size: 11, weight: .semibold))
                Text(verbatim: card.type.title).font(.system(size: 12, weight: .semibold))
            }
            .foregroundStyle(card.type.tint)
            .padding(.horizontal, 9)
            .frame(height: 24)
            .background(card.type.tint.opacity(0.14), in: .capsule)
            .fixedSize()
            .sempDraggable(card.sempTarget)
            if !card.targets.isEmpty {
                let targets = card.targets.joined(separator: ", ")
                Text(verbatim: inboxText("inbox.target", targets))
                    .font(MacTypography.body)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .help(targets)
            }
            Spacer(minLength: 0)
            if card.saving { InboxDelayedSpinner() }
            Menu {
                InboxCardMenu(
                    card: card,
                    canEdit: desk.isSourceChangeable(card),
                    isBusy: content.busy,
                    perform: perform
                )
            } label: {
                Image(systemName: "ellipsis")
            }
            .menuStyle(.button)
            .buttonStyle(.macIcon)
            .menuIndicator(.hidden)
            .fixedSize()
            .macHelp(Text("inbox.more", bundle: .module))
        }
    }

    var proposalHeader: some View {
        HStack {
            Text(verbatim: card.type.question)
                .font(MacTypography.groupHeader)
                .foregroundStyle(.secondary)
                .accessibilityAddTraits(.isHeader)
            Spacer()
            if card.edited {
                Button { perform(.reset) } label: { Text("inbox.reset", bundle: .module) }
                    .buttonStyle(.macQuiet)
                    .accessibilityIdentifier(MacInboxIdentifiers.reset)
            }
        }
        .frame(minHeight: 24)
    }

    @ViewBuilder var footer: some View {
        if ![.clarify, .speaker, .transcriptEvent].contains(card.type) {
            Text(card.edited ? "inbox.footer.edited" : "inbox.footer", bundle: .module)
                .font(MacTypography.caption)
                .foregroundStyle(.tertiary)
                .padding(.top, 6)
        }
    }
}

/// A spinner for something that is usually over before it would be seen.
struct InboxDelayedSpinner: View {

    @State private var isShown = false

    var body: some View {
        ProgressView()
            .controlSize(.mini)
            .opacity(isShown ? 1 : 0)
            .task {
                guard (try? await Task.sleep(for: .milliseconds(500))) != nil else { return }
                isShown = true
            }
    }
}
