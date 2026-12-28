import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The people of a shared project to assign a task to, searched by name. A click marks or unmarks one and the popover
/// stays; "Done" hands the marked ones to whoever opened it, and closing it another way changes nothing.
struct MemberPicker: View {

    // MARK: - Dependencies
    @StateObject private var store: MemberPickerStore
    private let done: @MainActor ([String]) -> Void

    // MARK: - State
    @State private var search = ""

    // MARK: - Init
    init(
        spaceId: String,
        chosen: [String],
        models: any ScreenModelFactory,
        done: @escaping @MainActor ([String]) -> Void
    ) {
        _store = StateObject(
            wrappedValue: ScreenStore(models.makeSpace(spaceId: spaceId).makeMemberPicker(chosen: chosen))
        )
        self.done = done
    }

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            switch store.state.phase {
            case .loading:
                ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(.vertical, 24)
            case .error:
                MacStatusView(.failure(store.state.failure) { store.send(.retry) }).frame(height: 180)
            case .content:
                people
                Divider()
                Button { store.send(.confirm) } label: { Text("member.picker.done", bundle: .module) }
                    .macButton(.primary)
                    .accessibilityIdentifier(MacTasksIdentifiers.memberDone)
                    .padding(MacMetrics.Spacing.small)
            }
        }
        .observing(store) { effect in
            switch effect {
            case .confirmed(let ids): done(ids)
            }
        }
    }

    private var people: some View {
        SearchPicker(
            search: $search,
            prompt: String(localized: "member.picker.search", bundle: .module),
            items: Self.rows(store.state.rows, matching: search),
            emptyText: Text("member.picker.empty", bundle: .module),
            fieldIdentifier: MacTasksIdentifiers.memberSearch,
            rowIdentifier: { MacTasksIdentifiers.memberRowPrefix + $0.id },
            isPicked: \.chosen,
            pick: { store.send(.toggle(userId: $0.id)) },
            label: { row in
                HStack(spacing: 8) {
                    PersonInitials(names: [row.member.name], size: 20).accessibilityHidden(true)
                    Text(verbatim: MemberWords.label(row.member)).lineLimit(1)
                }
            }
        )
    }

    static func rows(_ rows: [MemberPickerRow], matching search: String) -> [MemberPickerRow] {
        let text = search.trimmingCharacters(in: .whitespaces)
        guard !text.isEmpty else { return rows }
        return rows.filter { $0.member.name.localizedStandardContains(text) }
    }
}
