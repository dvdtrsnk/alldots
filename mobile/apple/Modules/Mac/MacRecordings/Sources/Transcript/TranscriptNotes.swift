import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// What Semp wrote about a recording: its title and when it was made, the event, project, company and people it
/// belongs to, the summary with the decisions, and the action items.
struct TranscriptNotes: View {

    // MARK: - Dependencies
    @ObservedObject var store: TranscriptStore
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.macTextScale)
    private var textScale

    // MARK: - Body
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 26) {
                header
                context
                if state.summary != nil || !state.decisions.isEmpty { summary }
                if !state.actionItems.isEmpty { actionItems }
            }
            .frame(maxWidth: MacMetrics.readingWidth, alignment: .leading)
            .padding(.horizontal, 32)
            .padding(.vertical, 20)
            .frame(maxWidth: .infinity)
        }
    }
}

// MARK: - Subviews
private extension TranscriptNotes {

    var state: TranscriptState { store.state }

    var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: state.title)
                .font(.system(size: 24, weight: .bold))
                .fixedSize(horizontal: false, vertical: true)
            Text(verbatim: meta).font(MacTypography.body).foregroundStyle(.secondary)
        }
        .textSelection(.enabled)
    }

    var meta: String {
        [
            RecordingFormatting.day(state.date),
            state.durationSeconds.map(RecordingFormatting.clock),
            RecordingFormatting.language(state.language)
        ]
        .compactMap { $0 }
        .joined(separator: " \u{00B7} ")
    }

    var context: some View {
        VStack(alignment: .leading, spacing: 2) {
            if state.eventId != nil {
                PropertyRow(symbol: "calendar", title: Text("transcript.context.event", bundle: .module)) {
                    PropertyLink(text: eventName) { store.send(.openEvent) }
                        .accessibilityIdentifier(MacRecordingsIdentifiers.event)
                }
            }
            row("folder", "transcript.context.project", state.project.map { [$0] } ?? [], "projects")
            row("building.2", "transcript.context.company", state.company.map { [$0] } ?? [], "companies")
            row("person.2", "transcript.context.people", state.people, "people")
            if state.eventId != nil {
                Text("transcript.context.note", bundle: .module)
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 6)
            }
        }
    }

    var eventName: String {
        state.eventName.flatMap { $0.isEmpty ? nil : $0 }
            ?? String(localized: "transcript.context.untitledEvent", bundle: .module)
    }

    func row(
        _ symbol: String,
        _ title: LocalizedStringKey,
        _ items: [TranscriptContextItem],
        _ databaseKey: String
    ) -> some View {
        PropertyRow(symbol: symbol, title: Text(title, bundle: .module)) {
            if items.isEmpty {
                Text("transcript.context.none", bundle: .module).foregroundStyle(.tertiary).padding(.leading, 6)
            }
            ForEach(items) { item in
                PropertyLink(text: item.name, isInherited: item.inherited) {
                    navigator.follow(.item(id: item.id, databaseKey: databaseKey))
                }
            }
        }
    }

    var summary: some View {
        VStack(alignment: .leading, spacing: 10) {
            heading("transcript.summary")
            if let summary = state.summary {
                Text(verbatim: summary).lineSpacing(3).fixedSize(horizontal: false, vertical: true)
            }
            ForEach(Array(state.decisions.enumerated()), id: \.offset) { _, decision in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Image(systemName: "checkmark.seal")
                        .foregroundStyle(Theme.Colors.appAccent)
                        .accessibilityHidden(true)
                    Text(verbatim: decision).fixedSize(horizontal: false, vertical: true)
                }
                .padding(.top, 2)
            }
        }
        .font(.system(size: 14 * textScale))
        .textSelection(.enabled)
    }

    var actionItems: some View {
        VStack(alignment: .leading, spacing: 4) {
            heading("transcript.actions").padding(.bottom, 4)
            ForEach(state.actionItems) { item in
                TranscriptActionLine(item: item, send: store.write)
                if item.id != state.actionItems.last?.id { Divider() }
            }
            Text("transcript.actions.note", bundle: .module)
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 6)
        }
    }

    func heading(_ key: LocalizedStringKey) -> some View {
        Text(key, bundle: .module).font(MacTypography.sectionTitle).accessibilityAddTraits(.isHeader)
    }
}

/// One action item with its one button: it makes a task of mine, or follows someone else's, and takes that back.
private struct TranscriptActionLine: View {

    // MARK: - Dependencies
    let item: TranscriptActionRow
    let send: (TranscriptAction) -> Void

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: item.text).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                if let meta {
                    Text(verbatim: meta).font(MacTypography.caption).foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .opacity(item.state == .dismissed ? 0.5 : 1)
            Button(action: act) {
                HStack(spacing: 4) {
                    if isDone { Image(systemName: "checkmark").font(.system(size: 10, weight: .semibold)) }
                    Text(label, bundle: .module)
                }
            }
            .buttonStyle(TintedButtonStyle(tint: isDone ? .green : Theme.Colors.appAccent))
            .disabled(item.busy || item.state == .dismissed)
            .help(isDone ? Text("transcript.action.undo", bundle: .module) : Text(label, bundle: .module))
            .accessibilityIdentifier(MacRecordingsIdentifiers.actionPrefix + String(item.id))
        }
        .font(.system(size: 13.5))
        .padding(.vertical, 6)
    }
}

// MARK: - Action
private extension TranscriptActionLine {

    var isDone: Bool { item.state == .added || item.state == .noted }

    var meta: String? {
        let parts = [item.ownerLabel, RecordingFormatting.due(item.due)].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " \u{00B7} ")
    }

    var label: LocalizedStringKey {
        switch item.state {
        case .added: "transcript.action.added"
        case .noted: "transcript.action.noted"
        case .open, .dismissed: item.isMine ? "transcript.action.addTask" : "transcript.action.follow"
        }
    }

    func act() {
        if isDone { return send(.undo(itemId: item.id)) }
        send(item.isMine ? .addTask(itemId: item.id) : .follow(itemId: item.id))
    }
}

// MARK: - Button
/// A small button on a soft fill of `tint`, for the one thing to do with a line.
struct TintedButtonStyle: ButtonStyle {

    let tint: Color
    @Environment(\.isEnabled)
    private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(MacTypography.bodyStrong)
            .foregroundStyle(tint)
            .padding(.horizontal, 9)
            .frame(minHeight: 24)
            .background(
                tint.opacity(configuration.isPressed ? 0.24 : 0.12), in: .rect(cornerRadius: MacMetrics.Radius.small)
            )
            .opacity(isEnabled ? 1 : 0.45)
            .contentShape(.rect)
            .fixedSize()
    }
}

// MARK: - Properties
/// A property of a page of the area: its symbol and name, then its values, which wrap.
struct PropertyRow<Values: View>: View {

    // MARK: - Dependencies
    let symbol: String
    let title: Text
    @ViewBuilder let values: Values

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            HStack(spacing: 7) {
                Image(systemName: symbol).font(.system(size: 12)).frame(width: 16).accessibilityHidden(true)
                title
            }
            .foregroundStyle(.secondary)
            .frame(width: 112, height: 26, alignment: .leading)
            WrappingRow(spacing: 2) { values }.frame(minHeight: 26)
        }
        .font(MacTypography.body)
    }
}

/// A value of a property that opens its page. The link sign says that it came from the event and follows it.
struct PropertyLink: View {

    let text: String
    var isInherited = false
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: 4) {
                if isInherited {
                    Image(systemName: "link").font(.system(size: 10)).foregroundStyle(.tertiary)
                }
                Text(verbatim: text).foregroundStyle(.primary).lineLimit(1)
            }
        }
        .buttonStyle(.macQuiet)
        .help(isInherited ? Text("transcript.context.inherited", bundle: .module) : Text(verbatim: text))
    }
}

/// Views one after another, going on in the next line where the width ends.
struct WrappingRow: Layout {

    let spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let places = places(in: proposal.width ?? .infinity, subviews)
        let ends = zip(places, subviews).map { place, view in
            let size = view.sizeThatFits(.init(width: proposal.width, height: nil))
            return CGSize(width: place.x + size.width, height: place.y + size.height)
        }
        return CGSize(width: ends.map(\.width).max() ?? 0, height: ends.map(\.height).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (place, view) in zip(places(in: bounds.width, subviews), subviews) {
            view.place(
                at: CGPoint(x: bounds.minX + place.x, y: bounds.minY + place.y),
                proposal: .init(width: bounds.width, height: nil)
            )
        }
    }

    private func places(in width: CGFloat, _ subviews: Subviews) -> [CGPoint] {
        var next = CGPoint.zero
        var lineHeight: CGFloat = 0
        return subviews.map { view in
            let size = view.sizeThatFits(.init(width: width, height: nil))
            if next.x > 0, next.x + size.width > width {
                next = CGPoint(x: 0, y: next.y + lineHeight + spacing)
                lineHeight = 0
            }
            defer {
                next.x += size.width + spacing
                lineHeight = max(lineHeight, size.height)
            }
            return next
        }
    }
}
