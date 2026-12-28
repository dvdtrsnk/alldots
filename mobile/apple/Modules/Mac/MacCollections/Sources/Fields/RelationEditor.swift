import CoreKit
import DesignSystem
import ItemMoves
import MacKit
import SwiftUI

/// The items a relation holds, each with a way to open it and to take it away, and a search for another to point it
/// at. Whether a new one replaces the old one or joins it is the relation's own nature, which the server knows.
struct RelationEditor: View {

    // MARK: - Dependencies
    let field: FieldView
    @ObservedObject var store: ItemStore
    let save: (ItemAction.Edit) -> Void
    let close: () -> Void
    /// The tenant of the item whose relation this is.
    var tenant: String? = nil
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - State
    @State private var query = ""
    @State private var current = 0

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if !targets.isEmpty {
                VStack(spacing: 1) { ForEach(targets, id: \.id) { held($0) } }.padding(.vertical, 5)
                Divider()
            }
            EditorSearchField(
                text: $query,
                prompt: String(localized: "picker.search", bundle: .module),
                move: { current = min(max(current + $0, 0), max(candidates.count - 1, 0)) },
                submit: chooseCurrent
            )
            Divider()
            list
        }
        .onChange(of: isReady, initial: true) { _, isReady in
            if isReady { search() }
        }
        .onChange(of: query) { _, text in
            current = 0
            store.send(.picker(.search(text)))
        }
        .onDisappear { store.send(.picker(.close)) }
    }
}

// MARK: - Subviews
private extension RelationEditor {

    func held(_ target: FieldTarget) -> some View {
        HStack(spacing: 8) {
            Button {
                close()
                navigator.follow(target.destination(in: tenant, of: field.propertyKey))
            } label: {
                TargetPill(target: target)
            }
            .buttonStyle(.plain)
            .help(Text("collection.open", bundle: .module))
            Spacer(minLength: 4)
            Button {
                save(.removeTarget(propertyKey: field.propertyKey, targetId: target.id))
            } label: { Image(systemName: "xmark") }
                .macButton(.rowIcon)
                .macHelp(Text("relation.remove", bundle: .module))
                .accessibilityIdentifier(MacCollectionsIdentifiers.editorRemovePrefix + target.id)
        }
        .padding(.leading, 12)
        .padding(.trailing, 6)
        .frame(minHeight: 28)
    }

    @ViewBuilder var list: some View {
        if store.state.phase == .error {
            failed(store.state.failure.macMessage) { store.write(.retry) }
        } else if let failure = store.state.picker?.failure {
            failed(failure.kind.macMessage, retry: search)
        } else if candidates.isEmpty {
            note(isSearching ? Text("picker.searching", bundle: .module) : Text("picker.empty", bundle: .module))
        } else {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 1) {
                        ForEach(Array(candidates.enumerated()), id: \.element.id) { index, target in
                            if target.id == ownCandidates.first?.id {
                                Text(verbatim: BringText.ownHeading)
                                    .font(MacTypography.caption)
                                    .foregroundStyle(.secondary)
                                    .padding(.horizontal, 12)
                                    .accessibilityAddTraits(.isHeader)
                            }
                            candidate(target, isCurrent: index == current)
                        }
                    }
                    .padding(.vertical, 5)
                }
                .frame(maxHeight: 260)
                .fixedSize(horizontal: false, vertical: true)
                .onChange(of: current) { _, index in
                    if candidates.indices.contains(index) { proxy.scrollTo(candidates[index].id) }
                }
            }
        }
    }

    /// Why the item or what it can point at was not read.
    func failed(_ message: String, retry: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: message).foregroundStyle(.secondary)
            Button(action: retry) { Text("picker.retry", bundle: .module) }.macButton(.second())
        }
        .padding(12)
    }

    func candidate(_ target: FieldTarget, isCurrent: Bool) -> some View {
        EditorRow(isCurrent: isCurrent, action: { choose(target) }, content: {
            ItemBadge(
                title: target.title,
                tint: Color(macHex: target.color) ?? Theme.Colors.appAccent,
                isRound: DatabaseKey.isRound(target.databaseKey),
                size: 19
            )
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 4) {
                    Text(verbatim: target.title).lineLimit(1)
                    if target.isShared { SharedProjectMark().fixedSize() }
                }
                if target.path.count > 1 {
                    Text(verbatim: ProjectPath.text(target.path.dropLast()))
                        .font(MacTypography.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
        })
        .help(target.path.isEmpty ? target.title : ProjectPath.text(target.path))
        .accessibilityIdentifier(MacCollectionsIdentifiers.editorCandidatePrefix + target.id)
    }

    func note(_ text: Text) -> some View {
        text.foregroundStyle(.secondary).padding(.horizontal, 12).frame(minHeight: 36)
    }
}

// MARK: - Relation
private extension RelationEditor {

    var isReady: Bool { store.state.phase == .content }

    var isSearching: Bool { store.state.picker?.loading ?? true }

    /// What the relation holds as the item says once it is read, which is ahead of the row it was opened from.
    var targets: [FieldTarget] {
        let content = store.state.fields.first { $0.propertyKey == field.propertyKey }?.content ?? field.content
        if case .targets(let targets) = content { return targets }
        return []
    }

    /// What the project has and, under their own heading, the person's own items that have no copy there.
    var candidates: [FieldTarget] { unheld(store.state.picker?.candidates) + ownCandidates }

    var ownCandidates: [FieldTarget] { unheld(store.state.picker?.own) }

    func unheld(_ found: [FieldTarget]?) -> [FieldTarget] {
        let held = Set(targets.map(\.id))
        return (found ?? []).filter { !held.contains($0.id) }
    }

    /// Opens the picker, which finds everything, and narrows it to what was typed by then.
    func search() {
        store.send(.picker(.open(propertyKey: field.propertyKey)))
        if !query.isEmpty { store.send(.picker(.search(query))) }
    }

    /// Nothing while the candidates are still those of an earlier text, which they also are after a failed search.
    func chooseCurrent() {
        guard isReady, !isSearching, store.state.picker?.failure == nil, candidates.indices.contains(current) else {
            return
        }
        choose(candidates[current])
    }

    func choose(_ target: FieldTarget) {
        save(.addTarget(propertyKey: field.propertyKey, targetId: target.id))
        close()
    }
}
