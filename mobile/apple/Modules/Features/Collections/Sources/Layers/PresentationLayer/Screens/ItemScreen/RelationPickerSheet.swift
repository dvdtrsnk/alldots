import CoreKit
import DesignSystem
import ItemMoves
import SwiftUI

/// Points a relation at another item: a search over the items of the database it targets, then a tap.
struct RelationPickerSheet: View {

    // MARK: - Dependencies
    let picker: PickerView
    let send: (ItemAction) -> Void

    // MARK: - State
    @State private var query = ""

    // MARK: - Body
    var body: some View {
        NavigationStack {
            content
                .navigationTitle(picker.name)
                .inlineNavigationTitle()
                .searchable(text: $query, prompt: Text("picker.search", bundle: .module))
                .onSubmit(of: .search) { send(.picker(.search(query))) }
                .onChange(of: query) { _, text in send(.picker(.search(text))) }
                .toolbar {
                    PlainToolbarItem(placement: .cancellationAction) {
                        Button { send(.picker(.close)) } label: { Text("picker.cancel", bundle: .module) }
                    }
                }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(CollectionsIdentifiers.pickerSheet)
    }
}

// MARK: - Methods
extension RelationPickerSheet {

    /// The name a candidate is shown by: a project that lies under another with the names above it ("Parent > Child"),
    /// any other item by its title.
    static func name(of target: FieldTarget) -> String {
        target.path.isEmpty ? target.title : ProjectPath.text(target.path)
    }

    /// The same for VoiceOver, which reads the names one by one rather than the separator.
    static func spokenName(of target: FieldTarget) -> String {
        target.path.isEmpty ? target.title : target.path.joined(separator: ", ")
    }
}

// MARK: - Subviews
private extension RelationPickerSheet {

    @ViewBuilder var content: some View {
        if picker.loading && picker.candidates.isEmpty {
            StatusView(.loading)
        } else if let failure = picker.failure {
            StatusView(.failure(message: Text(FailureKind.message(for: failure.kind)), retry: {
                send(.picker(.open(propertyKey: picker.propertyKey)))
            }))
        } else if picker.candidates.isEmpty && picker.own.isEmpty {
            StatusView(.empty(message: Text("picker.empty", bundle: .module), systemImage: "magnifyingglass"))
        } else {
            List {
                ForEach(picker.candidates, id: \.id) { target in row(target) }
                if !picker.own.isEmpty {
                    Section {
                        ForEach(picker.own, id: \.id) { target in row(target) }
                    } header: {
                        Text(verbatim: BringText.ownHeading)
                    }
                }
            }
        }
    }

    private func row(_ target: FieldTarget) -> some View {
        Button { send(.picker(.choose(targetId: target.id))) } label: {
            HStack {
                CollectionBadge(
                    title: target.title,
                    tint: Color(hex: target.color) ?? Theme.Colors.accent,
                    isRound: true,
                    size: 30
                )
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(Self.name(of: target)).lineLimit(2)
                    if target.isSharedProject { SharedProjectMark() }
                }
                Spacer()
            }
            .contentShape(Rectangle())
        }
        .listRowButton()
        .foregroundStyle(.primary)
        .accessibilityLabel(SharedProjectLabel.text(
            Self.spokenName(of: target),
            isShared: target.isSharedProject
        ))
        .accessibilityIdentifier(CollectionsIdentifiers.pickerCandidatePrefix + target.id)
    }
}
