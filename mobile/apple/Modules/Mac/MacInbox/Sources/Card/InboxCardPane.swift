import CoreKit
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
        ScrollViewReader { proxy in
            ScrollView {
                details
                    .frame(maxWidth: Self.width, alignment: .leading)
                    .padding(.horizontal, margin)
                    .padding(.top, 6)
                    .padding(.bottom, 28)
                    .frame(maxWidth: .infinity)
            }
            .macEdgeOnceScrolled()
            // The bar that decides the card is the page's; the fields pass close to its words.
            .scrollEdgeEffectStyle(.hard, for: .bottom)
            .onChange(of: desk.wantedField, initial: true) { _, key in
                guard let key else { return }
                proxy.scrollTo(key)
                focus = key
                desk.wantedField = nil
            }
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
                    InboxDestinationNotice(card: card)
                    footer
                }
                .padding(.top, 4)
            }
        }
    }

    var header: some View {
        HStack(spacing: 8) {
            InboxKindChip(symbol: card.type.symbol, title: card.type.title, tint: card.type.tint)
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
            .macButton(.icon)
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
                    .macButton(.quiet)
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
