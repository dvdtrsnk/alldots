import CoreKit
import DesignSystem
import MacKit
import SwiftUI

extension Notification.Name {

    /// The changes of a reply were taken back on their review page; the conversation beside it reads itself again.
    static let sempChangesReverted = Notification.Name("sempChangesReverted")
}

/// What one reply did to one item, drawn as the item's page: the changed properties and the page's text with what was
/// added, removed and changed marked in faint colors. Done and Escape lead to the item itself.
struct SempReviewPage: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<SempReviewState, SempReviewAction, SempReviewEffect>
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.macTextScale)
    private var scale

    // MARK: - Init
    init(messageId: String, itemId: String, models: any ScreenModelFactory) {
        _store = StateObject(wrappedValue: ScreenStore(models.makeSempReview(messageId: messageId, itemId: itemId)))
    }

    // MARK: - Body
    var body: some View {
        content
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .observing(store, onEffect: route)
            .onChange(of: state.isReverted) { _, reverted in
                if reverted { NotificationCenter.default.post(name: .sempChangesReverted, object: nil) }
            }
            .onMacKeyDown { press in
                guard press.key == .escape, press.isPlain else { return false }
                store.send(.done)
                return true
            }
            .macPage(title: state.phase == .ready ? state.title ?? "" : nil)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacSempIdentifiers.review)
    }
}

// MARK: - Subviews
private extension SempReviewPage {

    var state: SempReviewState { store.state }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading:
            MacStatusView(.loading)
        case .failure(let failure):
            SempFailureView(failure: failure) { store.send(.retry) }
        case .ready:
            page.macBottomBar { bar }
        }
    }

    var page: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 4) {
                title
                if state.change == .deleted {
                    Text("semp.review.deleted", bundle: .module)
                        .font(MacTypography.body)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 8)
                }
                fields
                ForEach(state.blocks) { SempReviewBlockView(block: $0, size: SempStyle.textSize * scale) }
            }
            .textSelection(.enabled)
            .padding(.horizontal, 24)
            .padding(.vertical, 20)
            .frame(maxWidth: SempStyle.conversationWidth + 48, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
    }

    var title: some View {
        HStack(spacing: 10) {
            Image(systemName: state.kind.symbol).foregroundStyle(state.kind.color)
            Text(verbatim: state.title ?? String(localized: "semp.chip.gone", bundle: .module))
                .strikethrough(state.change == .deleted)
        }
        .font(.system(size: 26 * scale, weight: .bold))
        .padding(.horizontal, 8)
        .padding(.bottom, 10)
        .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder var fields: some View {
        if !state.fields.isEmpty {
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 16, verticalSpacing: 4) {
                ForEach(state.fields) { field in
                    GridRow {
                        Text(verbatim: SempReviewWords.name(of: field, in: state.databaseKey))
                            .foregroundStyle(.secondary)
                        value(field)
                    }
                }
            }
            .font(.system(size: SempStyle.textSize * scale))
            .padding(.horizontal, 8)
            .padding(.bottom, 14)
        }
    }

    func value(_ field: SempReviewField) -> some View {
        HStack(spacing: 6) {
            if let before = field.before {
                Text(verbatim: before)
                    .strikethrough()
                    .padding(.horizontal, 5)
                    .background(SempReviewColors.removed, in: .rect(cornerRadius: 4))
            }
            if field.before != nil {
                Image(systemName: "arrow.right").imageScale(.small).foregroundStyle(.secondary)
            }
            Text(verbatim: field.after ?? String(localized: "semp.review.empty", bundle: .module))
                .padding(.horizontal, 5)
                .background(
                    field.before == nil ? SempReviewColors.added : SempReviewColors.changed,
                    in: .rect(cornerRadius: 4)
                )
        }
    }

    var bar: some View {
        VStack(alignment: .leading, spacing: 6) {
            if state.revertFailed {
                SempProblemLabel(String(localized: "semp.review.failed", bundle: .module))
            }
            if state.conflicts > 0 {
                SempProblemLabel(SempUndoLine.kept(state.conflicts))
            }
            HStack(spacing: 10) {
                Image(systemName: "sparkles").foregroundStyle(Theme.Colors.appAccent)
                Text("semp.review.title", bundle: .module).font(MacTypography.bodyStrong)
                Spacer(minLength: 12)
                if state.isReverting {
                    SempProgressLine(text: Text("semp.undo.working", bundle: .module))
                } else if state.isReverted {
                    Text("semp.undo.done", bundle: .module).font(MacTypography.body).foregroundStyle(.secondary)
                } else if state.canRevert {
                    Button { store.send(.revert) } label: { Text("semp.undo.action", bundle: .module) }
                        .macButton(.second())
                        .accessibilityIdentifier(MacSempIdentifiers.reviewUndo)
                }
                Button { store.send(.done) } label: { Text("semp.review.done", bundle: .module) }
                    .macButton(.primary)
                    .accessibilityIdentifier(MacSempIdentifiers.reviewDone)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .macGlass(.bar, in: .rect(cornerRadius: MacMetrics.Radius.large))
        .frame(maxWidth: SempStyle.conversationWidth)
        .padding(.horizontal, 16)
        .padding(.bottom, 14)
    }
}

/// The words for the properties of a change. A property without a name of its own arrives as its key.
private enum SempReviewWords {

    @MainActor
    static func name(of field: SempReviewField, in databaseKey: String?) -> String {
        guard field.label == field.key else { return field.label }
        // A project calls its date and tags otherwise.
        let projectKeys = ["date": "deadline", "tags": "areas"]
        let key = databaseKey == "projects" ? projectKeys[field.key] ?? field.key : field.key
        return names[key] ?? field.label
    }

    @MainActor private static let names: [String: String] = [
        "name": String(localized: "semp.review.property.name", bundle: .module),
        "status": String(localized: "semp.review.property.status", bundle: .module),
        "date": String(localized: "semp.review.property.date", bundle: .module),
        "deadline": String(localized: "semp.review.property.deadline", bundle: .module),
        "endDate": String(localized: "semp.review.property.endDate", bundle: .module),
        "time": String(localized: "semp.review.property.time", bundle: .module),
        "timeFrom": String(localized: "semp.review.property.timeFrom", bundle: .module),
        "timeTo": String(localized: "semp.review.property.timeTo", bundle: .module),
        "description": String(localized: "semp.review.property.description", bundle: .module),
        "privateNote": String(localized: "semp.review.property.privateNote", bundle: .module),
        "type": String(localized: "semp.review.property.type", bundle: .module),
        "place": String(localized: "semp.review.property.place", bundle: .module),
        "url": String(localized: "semp.review.property.url", bundle: .module),
        "link": String(localized: "semp.review.property.link", bundle: .module),
        "web": String(localized: "semp.review.property.web", bundle: .module),
        "color": String(localized: "semp.review.property.color", bundle: .module),
        "tags": String(localized: "semp.review.property.tags", bundle: .module),
        "areas": String(localized: "semp.review.property.areas", bundle: .module),
        "flagged": String(localized: "semp.review.property.flagged", bundle: .module),
        "pinned": String(localized: "semp.review.property.pinned", bundle: .module),
        "project": String(localized: "semp.review.property.project", bundle: .module),
        "parent": String(localized: "semp.review.property.parent", bundle: .module),
        "people": String(localized: "semp.review.property.people", bundle: .module),
        "files": String(localized: "semp.review.property.files", bundle: .module),
        "company": String(localized: "semp.review.property.company", bundle: .module),
        "assignees": String(localized: "semp.review.property.assignees", bundle: .module),
        "contact": String(localized: "semp.review.property.contact", bundle: .module),
        "phones": String(localized: "semp.review.property.phones", bundle: .module),
        "birthday": String(localized: "semp.review.property.birthday", bundle: .module),
        "relationship": String(localized: "semp.review.property.relationship", bundle: .module),
        "recurrence": String(localized: "semp.review.property.recurrence", bundle: .module)
    ]
}

// MARK: - Effects
private extension SempReviewPage {

    func route(_ effect: SempReviewEffect) {
        switch effect {
        case .close(let itemId, let databaseKey, let spaceId, let itemExists):
            // The item first: a page that has left its place opens nothing any more.
            if itemExists {
                navigator.open(.item(id: itemId, databaseKey: databaseKey, spaceId: spaceId))
            }
            navigator.leave()
        }
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.sempReview = { _, _ in
        ScriptedSempReviewScreenModel(state: SempReviewState(
            phase: .ready, title: "Spring launch", change: .updated,
            fields: [SempReviewField(key: "status", label: "Status", before: "To do", after: "Done")],
            blocks: [
                SempReviewBlock(mark: .removed, block: NoteEditorBlock(id: "1", type: .text, runs: [.init("Old")])),
                SempReviewBlock(mark: .added, block: NoteEditorBlock(id: "2", type: .todo, runs: [.init("New")])),
                SempReviewBlock(mark: .changed, block: NoteEditorBlock(id: "3", type: .heading2, runs: [.init("Plan")]))
            ],
            canRevert: true
        ))
    }
    return SempReviewPage(messageId: "m", itemId: "i", models: models).frame(width: 800, height: 600)
}
