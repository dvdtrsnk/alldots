import MacKit
import SwiftUI

/// The name of a new item. A book or a film needs only its name, because Semp looks up the rest; the properties of
/// any other are filled in afterwards.
struct NewItemPanel: View {

    // MARK: - Dependencies
    let databaseKey: String?
    let databaseName: String
    /// Another item or a file is being saved, and only one is at a time; the name waits in the field.
    let isCreating: Bool
    let create: (String) -> Void

    // MARK: - State
    @State private var name: String
    @FocusState private var isFocused: Bool

    // MARK: - Init
    /// `name` is what the field starts with: the name of an item that was refused.
    init(
        name: String,
        databaseKey: String?,
        databaseName: String,
        isCreating: Bool,
        create: @escaping (String) -> Void
    ) {
        _name = State(initialValue: name)
        self.databaseKey = databaseKey
        self.databaseName = databaseName
        self.isCreating = isCreating
        self.create = create
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(verbatim: title).font(MacTypography.bodyStrong)
            TextField(text: $name) { placeholder }
                .textFieldStyle(.roundedBorder)
                .focused($isFocused)
                .macInitialFocus($isFocused)
                .onSubmit(save)
                .accessibilityIdentifier(MacCollectionsIdentifiers.newItemField)
            if let hint {
                hint.font(MacTypography.caption).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Spacer()
                if isCreating { ProgressView().controlSize(.mini) }
                Button(action: save) { Text("collection.create", bundle: .module) }
                    .buttonStyle(.macPrimary)
                    .disabled(trimmed.isEmpty || isCreating)
                    .accessibilityIdentifier(MacCollectionsIdentifiers.newItemSave)
            }
        }
        .font(MacTypography.body)
        .padding(14)
        .frame(width: 300)
        .popoverContent()
    }
}

// MARK: - Words
private extension NewItemPanel {

    var title: String {
        switch databaseKey {
        case DatabaseKey.books: String(localized: "collection.add.book", bundle: .module)
        case DatabaseKey.movies: String(localized: "collection.add.movie", bundle: .module)
        default:
            String(
                format: String(localized: "collection.add.item", bundle: .module),
                locale: .current,
                databaseName
            )
        }
    }

    var placeholder: Text {
        switch databaseKey {
        case DatabaseKey.books: Text("collection.add.book.placeholder", bundle: .module)
        case DatabaseKey.movies: Text("collection.add.movie.placeholder", bundle: .module)
        default: Text("item.title.placeholder", bundle: .module)
        }
    }

    var hint: Text? {
        switch databaseKey {
        case DatabaseKey.books: Text("collection.add.book.hint", bundle: .module)
        case DatabaseKey.movies: Text("collection.add.movie.hint", bundle: .module)
        default: nil
        }
    }

    var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    func save() {
        guard !trimmed.isEmpty, !isCreating else { return }
        create(trimmed)
    }
}
