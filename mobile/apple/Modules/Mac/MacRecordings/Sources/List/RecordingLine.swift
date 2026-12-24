import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The columns of the table; in a narrow place the event moves under the name.
struct RecordingLayout: Equatable {

    let showsEventColumn: Bool
    let event: CGFloat
    static let date: CGFloat = 142
    static let duration: CGFloat = 62

    init(width: CGFloat) {
        showsEventColumn = width >= 640
        event = min(max(width * 0.28, 190), 280)
    }
}

/// The names of the columns.
struct RecordingTableHeader: View {

    let layout: RecordingLayout

    var body: some View {
        VStack(spacing: 6) {
            HStack(spacing: 12) {
                column("recordings.column.name").frame(maxWidth: .infinity, alignment: .leading)
                if layout.showsEventColumn {
                    column("recordings.column.event").frame(width: layout.event, alignment: .leading)
                }
                column("recordings.column.date").frame(width: RecordingLayout.date, alignment: .leading)
                column("recordings.column.duration").frame(width: RecordingLayout.duration, alignment: .trailing)
            }
            .padding(.horizontal, 8)
            Rectangle().fill(MacColors.separator).frame(height: 1)
        }
        .padding(.bottom, 4)
    }

    private func column(_ title: LocalizedStringKey) -> some View {
        Text(title, bundle: .module).font(MacTypography.caption).foregroundStyle(.secondary)
    }
}

/// One recording of the table.
struct RecordingLine: View {

    // MARK: - Dependencies
    let row: RecordingRow
    let layout: RecordingLayout
    let isSelected: Bool
    let open: () -> Void

    // MARK: - Body
    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: row.name).font(.system(size: 13.5, weight: .medium)).lineLimit(1).help(row.name)
                if let summary = row.shortSummary, !summary.isEmpty {
                    Text(verbatim: summary)
                        .font(MacTypography.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .help(summary)
                }
                if !layout.showsEventColumn { RecordingChip(row: row).padding(.top, 2) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if layout.showsEventColumn {
                RecordingChip(row: row).frame(width: layout.event, alignment: .leading)
            }
            Text(verbatim: RecordingFormatting.when(row.date) ?? "\u{2013}")
                .frame(width: RecordingLayout.date, alignment: .leading)
            Text(verbatim: row.durationSeconds.map(RecordingFormatting.clock) ?? "\u{2013}")
                .frame(width: RecordingLayout.duration, alignment: .trailing)
        }
        .font(MacTypography.body.monospacedDigit())
        .foregroundStyle(.primary)
        .padding(.horizontal, 8)
        .padding(.vertical, 7)
        .frame(minHeight: 44)
        .macRow(isSelected: isSelected)
        .onTapGesture(perform: open)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(.default, open)
        .accessibilityIdentifier(MacRecordingsIdentifiers.rowPrefix + row.id)
    }
}

/// Where a recording is on its way to a transcript, and then which event it belongs to.
struct RecordingChip: View {

    // MARK: - Dependencies
    let row: RecordingRow

    // MARK: - Body
    var body: some View {
        HStack(spacing: 5) {
            if row.processing, row.status != .error {
                ProgressView().controlSize(.mini).accessibilityHidden(true)
            } else {
                Image(systemName: symbol).font(.system(size: 10, weight: .medium)).accessibilityHidden(true)
            }
            Text(verbatim: text).lineLimit(1)
        }
        .font(MacTypography.caption)
        .foregroundStyle(color)
        .padding(.horizontal, 7)
        .frame(height: 20)
        .background(color.opacity(0.12), in: .rect(cornerRadius: 5))
        .help(text)
    }
}

// MARK: - Text
extension RecordingChip {

    private var text: String {
        if row.status == .error { return String(localized: "recording.chip.failed", bundle: .module) }
        if row.processing { return String(localized: "recording.chip.processing", bundle: .module) }
        if row.pairing == .awaitingEvent { return String(localized: "recording.chip.awaitingEvent", bundle: .module) }
        if row.pairing == .event, let name = row.eventName { return name }
        return String(localized: "recording.chip.noEvent", bundle: .module)
    }

    private var symbol: String {
        if row.status == .error { return "exclamationmark.triangle" }
        switch row.pairing {
        case .awaitingEvent: return "tray"
        case .event: return "calendar"
        case .processing, .unpaired: return "calendar.badge.minus"
        }
    }

    private var color: Color {
        if row.status == .error || row.pairing == .awaitingEvent { return Theme.Colors.destructive }
        return row.pairing == .event ? .purple : .secondary
    }
}
