import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// A line that something goes on: Semp is thinking, a run is read.
struct SempProgressLine: View {

    // MARK: - Dependencies
    let text: Text

    // MARK: - Body
    var body: some View {
        HStack(spacing: 7) {
            ProgressView().controlSize(.mini)
            text.font(MacTypography.body).foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(MacSempIdentifiers.progress)
    }
}

/// What Semp did for one reply: a line with the number of steps and how long they took, which opens into the steps and
/// a link to the whole run.
struct SempRunLine: View {

    // MARK: - Dependencies
    let chip: SempRunChip
    let toggle: () -> Void
    let openRun: () -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button(action: toggle) {
                HStack(spacing: 5) {
                    Text(verbatim: summary).foregroundStyle(summaryColor)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(.tertiary)
                        .rotationEffect(.degrees(chip.expanded ? 90 : 0))
                }
            }
            .macButton(.quiet)
            .padding(.leading, -6)
            .accessibilityValue(Text(chip.expanded ? "semp.run.expanded" : "semp.run.collapsed", bundle: .module))
            .accessibilityIdentifier(MacSempIdentifiers.runChipPrefix + chip.messageId)
            if chip.expanded { steps }
        }
    }
}

// MARK: - Subviews
private extension SempRunLine {

    var summary: String {
        let steps = chip.stepsText
        switch chip.state {
        case .ok: return "\(steps) · \(SempTime.duration(milliseconds: chip.durationMs))"
        case .waitingApproval: return "\(steps) · \(String(localized: "semp.run.waiting", bundle: .module))"
        case .failed: return "\(steps) · \(String(localized: "semp.run.failed", bundle: .module))"
        }
    }

    var summaryColor: Color {
        switch chip.state {
        case .ok: Theme.Colors.secondaryText
        case .waitingApproval: Theme.Colors.sempWaiting
        case .failed: Theme.Colors.destructive
        }
    }

    var steps: some View {
        VStack(alignment: .leading, spacing: 9) {
            switch chip.stepsPhase {
            case .none, .loading:
                ProgressView().controlSize(.mini).frame(maxWidth: .infinity)
            case .error:
                Text("semp.run.stepsFailed", bundle: .module).foregroundStyle(.secondary)
            case .ready:
                ForEach(chip.steps) { SempStepView(line: $0) }
            }
            Button(action: openRun) {
                HStack(spacing: 4) {
                    Text("semp.run.whole", bundle: .module)
                    Image(systemName: "arrow.up.right").font(.system(size: 9, weight: .semibold))
                }
                .foregroundStyle(Theme.Colors.appAccent)
            }
            .macButton(.quiet)
            .padding(.leading, -6)
            .accessibilityIdentifier(MacSempIdentifiers.wholeRun)
        }
        .font(MacTypography.body)
        .padding(.horizontal, 14)
        .padding(.top, 12)
        .padding(.bottom, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .sempCard()
    }
}

/// One step of a run: how it went, what it was and how long it took.
struct SempStepView: View {

    // MARK: - Dependencies
    let line: SempStepLine

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            SempStepSymbol(state: line.state)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: line.title).font(MacTypography.body)
                if let summary = line.summary {
                    Text(verbatim: summary).font(MacTypography.caption).foregroundStyle(.secondary)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            if let duration = line.durationMs {
                Text(verbatim: SempTime.duration(milliseconds: duration))
                    .font(MacTypography.caption.monospacedDigit())
                    .foregroundStyle(.tertiary)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// The items a reply changed, as rows of one card; a click opens the item.
struct SempChangesCard: View {

    // MARK: - Dependencies
    let messageId: String
    let changes: [SempChangeCard]
    let send: (SempThreadAction) -> Void
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            ForEach(changes) { change in
                if change.id != changes.first?.id { Divider().padding(.leading, 36).opacity(0.6) }
                HStack(spacing: 2) {
                    row(change)
                    if change.reviewable { showChanges(change) }
                }
            }
        }
        .padding(3)
        .sempCard()
    }

    // MARK: - Subviews
    private func showChanges(_ change: SempChangeCard) -> some View {
        let review = SempThreadOpening.review(
            messageId: messageId, itemId: change.itemId, databaseKey: change.databaseKey, spaceId: change.spaceId
        )
        return Button { send(.open(review)) } label: {
            Text("semp.change.show", bundle: .module)
                .font(MacTypography.caption.weight(.medium))
                .foregroundStyle(Theme.Colors.appAccent)
        }
        .macButton(.quiet)
        .padding(.trailing, 4)
        .accessibilityIdentifier(MacSempIdentifiers.showChangesPrefix + change.itemId)
    }

    private func row(_ change: SempChangeCard) -> some View {
        let name = change.label ?? String(localized: "semp.chip.gone", bundle: .module)
        return Button {
            send(.open(.change(itemId: change.itemId, databaseKey: change.databaseKey)))
        } label: {
            HStack(spacing: 9) {
                Image(systemName: change.kind.symbol)
                    .font(.system(size: 13))
                    .foregroundStyle(change.active ? change.kind.color : .secondary)
                    .frame(width: 18)
                Text(verbatim: name)
                    .lineLimit(1)
                    .strikethrough(change.change == .deleted, color: .secondary)
                    .foregroundStyle(change.active ? .primary : .secondary)
                Spacer(minLength: 8)
                changeText(change).font(MacTypography.caption).foregroundStyle(.secondary)
            }
            .font(MacTypography.body)
            .padding(.horizontal, 9)
            .frame(height: 30)
            .contentShape(.rect)
            .modifier(SempRowFill(isEnabled: change.active))
        }
        .buttonStyle(.plain)
        .disabled(!change.active)
        .help(name)
        .contextMenu {
            if change.active {
                let item = change.destination
                SempOpenMenu(destination: item, navigator: navigator)
            }
        }
        .accessibilityIdentifier(MacSempIdentifiers.changePrefix + change.itemId)
    }

    private func changeText(_ change: SempChangeCard) -> Text {
        if change.reverted { return Text("semp.undo.done", bundle: .module) }
        return switch change.change {
        case .created: Text("semp.change.created", bundle: .module)
        case .updated: Text("semp.change.updated", bundle: .module)
        case .deleted: Text("semp.change.deleted", bundle: .module)
        case .restored: Text("semp.change.restored", bundle: .module)
        case .revised: Text("semp.change.revised", bundle: .module)
        }
    }
}

/// The one button under a reply that takes all its changes back, and what became of it.
struct SempUndoLine: View {

    // MARK: - Dependencies
    let undo: SempUndo
    let revert: () -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            switch undo.phase {
            case .available:
                Button(action: revert) {
                    Label {
                        Text("semp.undo.action", bundle: .module)
                    } icon: {
                        Image(systemName: "arrow.uturn.backward")
                    }
                }
                .macButton(.second())
                .accessibilityIdentifier(MacSempIdentifiers.undo)
            case .undoing:
                SempProgressLine(text: Text("semp.undo.working", bundle: .module))
            case .undone:
                Label {
                    Text("semp.undo.done", bundle: .module)
                } icon: {
                    Image(systemName: "checkmark")
                }
                .font(MacTypography.body)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier(MacSempIdentifiers.undone)
            }
            if undo.conflicts > 0 {
                Text(verbatim: Self.kept(undo.conflicts))
                    .font(MacTypography.caption)
                    .foregroundStyle(Theme.Colors.sempWaiting)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    static func kept(_ count: Int) -> String {
        String(format: String(localized: "semp.undo.conflicts", bundle: .module), locale: .current, count)
    }
}

// MARK: - Shared projects
extension SempChangeCard {

    /// The page of the changed item, in the tenant it lies in.
    var destination: MacDestination { .item(id: itemId, databaseKey: databaseKey, spaceId: spaceId) }
}

// MARK: - Change cards
extension Sequence where Element == SempChangeCard {

    /// The tenant of every item of a shared project among the changes, for a link in an answer to open there.
    var spaceIds: [String: String] {
        Dictionary(compactMap { change in change.spaceId.map { (change.itemId, $0) } }) { _, newer in newer }
    }
}
