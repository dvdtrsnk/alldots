import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The empty chat: what Semp can be asked, as four starting points that send themselves.
struct SempEmptyChat: View {

    // MARK: - Dependencies
    let send: (SempThreadAction) -> Void

    // MARK: - Body
    var body: some View {
        VStack(spacing: 6) {
            MacPageIconView(MacDestination.semp().kindIcon, size: 34).padding(.bottom, 8)
            Text("semp.empty.title", bundle: .module).font(MacTypography.pageTitle)
            Text("semp.empty.text", bundle: .module)
                .font(MacTypography.body)
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
                .frame(maxWidth: 360)
                .fixedSize(horizontal: false, vertical: true)
            // Two columns where the names of the suggestions fit, one in the panel.
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 230), spacing: 8)], spacing: 8) {
                ForEach(Array(suggestions.enumerated()), id: \.offset) { index, suggestion in
                    SempSuggestionButton(suggestion: suggestion) { send(.send(suggestion.title)) }
                        .accessibilityIdentifier(MacSempIdentifiers.suggestionPrefix + String(index))
                }
            }
            .frame(maxWidth: 520)
            .padding(.top, 18)
        }
        .frame(maxWidth: .infinity)
    }

    // MARK: - Suggestions
    private var suggestions: [SempSuggestion] {
        [
            SempSuggestion(
                title: String(localized: "semp.suggestion.today", bundle: .module),
                subtitle: String(localized: "semp.suggestion.today.sub", bundle: .module), symbol: "sun.max"
            ),
            SempSuggestion(
                title: String(localized: "semp.suggestion.inbox", bundle: .module),
                subtitle: String(localized: "semp.suggestion.inbox.sub", bundle: .module), symbol: "tray"
            ),
            SempSuggestion(
                title: String(localized: "semp.suggestion.week", bundle: .module),
                subtitle: String(localized: "semp.suggestion.week.sub", bundle: .module), symbol: "calendar"
            ),
            SempSuggestion(
                title: String(localized: "semp.suggestion.project", bundle: .module),
                subtitle: String(localized: "semp.suggestion.project.sub", bundle: .module), symbol: "folder"
            )
        ]
    }
}

/// A starting point of a chat: the message it sends, what it is about, and its symbol.
private struct SempSuggestion {

    let title: String
    let subtitle: String
    let symbol: String
}

private struct SempSuggestionButton: View {

    // MARK: - Dependencies
    let suggestion: SempSuggestion
    let action: () -> Void

    // MARK: - Body
    var body: some View {
        Button(action: action) {
            HStack(alignment: .firstTextBaseline, spacing: 9) {
                Image(systemName: suggestion.symbol)
                    .font(.system(size: 13))
                    .foregroundStyle(.secondary).frame(width: 18)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: suggestion.title).font(MacTypography.bodyStrong)
                    Text(verbatim: suggestion.subtitle).font(MacTypography.caption).foregroundStyle(.secondary)
                }
                .lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 11)
            .padding(.vertical, 10)
            .macRow(radius: MacMetrics.Radius.medium)
            .sempCard()
        }
        .buttonStyle(.plain)
        .help(suggestion.title)
    }
}

/// What the thread of an Inbox item is about, with the note that it changes only that item.
struct SempSubjectHeader: View {

    // MARK: - Dependencies
    let subject: SempSubject?

    // MARK: - Body
    var body: some View {
        SempHeaderCard(symbol: SempTargetKind.inbox.symbol, color: SempTargetKind.inbox.color) {
            Text(verbatim: subject?.title ?? String(localized: "semp.subject.untitled", bundle: .module))
        } caption: {
            Text(verbatim: caption)
        } content: {
            Text("semp.subject.note", bundle: .module)
        }
    }

    private var caption: String {
        let kind = String(localized: "semp.subject.kind", bundle: .module)
        guard let meta = subject?.meta else { return kind }
        return "\(kind) · \(meta)"
    }
}

/// The automatic task behind a tick thread, with the button that runs it again.
struct SempTickHeader: View {

    // MARK: - Dependencies
    let tick: SempTickInfo
    let send: (SempThreadAction) -> Void

    // MARK: - Body
    var body: some View {
        SempHeaderCard(symbol: "clock.arrow.circlepath", color: Theme.Colors.sempTick) {
            Text(verbatim: tick.name)
        } caption: {
            Text(verbatim: caption)
        } content: {
            VStack(alignment: .leading, spacing: 8) {
                Text("semp.tick.note", bundle: .module)
                if tick.triggerFailed {
                    SempProblemLabel(String(localized: "semp.tick.triggerFailed", bundle: .module))
                }
            }
        } footer: {
            if tick.canTrigger {
                Button { send(.runAgain) } label: {
                    HStack(spacing: 6) {
                        if tick.running {
                            ProgressView().controlSize(.mini)
                            Text("semp.tick.running", bundle: .module)
                        } else {
                            Image(systemName: "play.fill").font(.system(size: 9))
                            Text("semp.tick.runAgain", bundle: .module)
                        }
                    }
                }
                .macButton(.second())
                .disabled(tick.running)
                .accessibilityIdentifier(MacSempIdentifiers.runAgain)
            }
        }
    }

    private var caption: String {
        let kind = String(localized: "semp.tick.kind", bundle: .module)
        guard let project = tick.projectName else { return kind }
        return String(
            format: String(localized: "semp.tick.inProject", bundle: .module), locale: .current, kind, project
        )
    }
}

/// The card at the top of a conversation about one thing.
private struct SempHeaderCard<Title: View, Caption: View, Content: View, Footer: View>: View {

    // MARK: - Dependencies
    let symbol: String
    let color: Color
    @ViewBuilder let title: Title
    @ViewBuilder let caption: Caption
    @ViewBuilder let content: Content
    @ViewBuilder let footer: Footer

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Image(systemName: symbol)
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(color)
                    .frame(width: 30, height: 30)
                    .background(color.opacity(0.13), in: .rect(cornerRadius: MacMetrics.Radius.row))
                VStack(alignment: .leading, spacing: 1) {
                    title.font(MacTypography.body.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
                    caption.font(MacTypography.caption).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }
            content
                .font(MacTypography.body)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            footer
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .sempCard()
    }
}

// MARK: - Without a button
private extension SempHeaderCard where Footer == EmptyView {

    init(
        symbol: String,
        color: Color,
        @ViewBuilder title: () -> Title,
        @ViewBuilder caption: () -> Caption,
        @ViewBuilder content: () -> Content
    ) {
        self.init(symbol: symbol, color: color, title: title, caption: caption, content: content) { EmptyView() }
    }
}
