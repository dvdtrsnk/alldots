import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// One part of the project's instructions. The text is edited here and sent to Kotlin when the person leaves the field
/// or stops writing for a while, since a click elsewhere in a window does not always take the focus from a text; a text
/// the server changed meanwhile replaces the draft, unless the person is writing another one.
struct SempSectionEditor: View {

    // MARK: - Dependencies
    let section: SempSection
    /// The text the model has, saved or not; it only seeds and refreshes the draft. Kotlin decides whether a save is
    /// due.
    let text: String
    /// What was last written here and is not what the model shows.
    let written: String?
    /// A person who can only read sees the text, to select and copy.
    let isEditable: Bool
    /// Told whether the field has the keyboard.
    let writing: (Bool) -> Void
    /// Told every change at once, with the text it replaces, so that nothing written is lost when the app quits.
    let write: (_ text: String, _ shown: String) -> Void
    /// Sends what was written.
    let save: () -> Void
    /// Sends what was written, as the person left the field.
    let leave: () -> Void
    @Environment(\.macTextScale)
    private var scale

    // MARK: - Properties
    @State private var draft: String
    @State private var isFocused = false
    @State private var focus = 0

    // MARK: - Init
    init(
        section: SempSection,
        text: String,
        written: String?,
        isEditable: Bool,
        write: @escaping (_ text: String, _ shown: String) -> Void,
        save: @escaping () -> Void,
        leave: @escaping () -> Void,
        writing: @escaping (Bool) -> Void
    ) {
        self.section = section
        self.text = text
        self.written = written
        self.isEditable = isEditable
        self.writing = writing
        self.write = write
        self.save = save
        self.leave = leave
        _draft = State(initialValue: written ?? text)
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 7) {
                Circle().fill(color).frame(width: 7, height: 7)
                title.font(MacTypography.body.weight(.semibold))
            }
            if isEditable {
                SempField(
                    text: $draft, placeholder: placeholder, identifier: MacSempIdentifiers.sectionPrefix + name,
                    fontSize: 13 * scale, minHeight: 36, maxHeight: 360, focus: focus, onKey: press
                ) { isFocused = $0 }
            } else {
                Text(verbatim: written ?? text)
                    .font(.system(size: 13 * scale))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, minHeight: 36, alignment: .topLeading)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(MacSempIdentifiers.sectionPrefix + name)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .sempCard()
        .overlay {
            RoundedRectangle(cornerRadius: MacMetrics.Radius.medium)
                .strokeBorder(Theme.Colors.appAccent.opacity(isFocused ? 0.5 : 0))
                .allowsHitTesting(false)
        }
        .contentShape(.rect)
        .onTapGesture { focus += 1 }
        .onChange(of: isFocused) { _, focused in
            writing(focused)
            if !focused { leave() }
        }
        // The field goes away with the right to edit, without telling that it lost the keyboard.
        .onChange(of: isEditable) { _, isEditable in if !isEditable { isFocused = false } }
        .onDisappear { writing(false) }
        .onChange(of: text) { oldText, newText in
            draft = Self.draft(draft, whenTextChanges: oldText, to: newText, isFocused: isFocused)
        }
        .onChange(of: draft) { shown, written in write(written, shown) }
        .task(id: draft) {
            guard (try? await Task.sleep(for: .seconds(1))) != nil else { return }
            save()
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(title)
    }

    /// What the field shows once the model has `newText` instead of `oldText`: only words being written stay.
    static func draft(
        _ draft: String,
        whenTextChanges oldText: String,
        to newText: String,
        isFocused: Bool
    ) -> String {
        isFocused && draft != oldText ? draft : newText
    }

    /// Escape ends the writing; every other key is the text's own.
    private func press(_ key: SempField.Key) -> Bool {
        guard key == .escape else { return false }
        NSApp.keyWindow?.makeFirstResponder(nil)
        return true
    }
}

// MARK: - Subviews
private extension SempSectionEditor {

    var name: String {
        switch section {
        case .purpose: "purpose"
        case .allowed: "allowed"
        case .notAllowed: "notAllowed"
        case .general: "general"
        }
    }

    var color: Color {
        switch section {
        case .purpose: Theme.Colors.appAccent
        case .allowed: Theme.Colors.sempSuccess
        case .notAllowed: Theme.Colors.destructive
        case .general: Theme.Colors.secondaryText
        }
    }

    var title: Text {
        switch section {
        case .purpose: Text("semp.agent.section.purpose", bundle: .module)
        case .allowed: Text("semp.agent.section.allowed", bundle: .module)
        case .notAllowed: Text("semp.agent.section.notAllowed", bundle: .module)
        case .general: Text("semp.agent.section.general", bundle: .module)
        }
    }

    var placeholder: String {
        switch section {
        case .purpose: String(localized: "semp.agent.placeholder.purpose", bundle: .module)
        case .allowed: String(localized: "semp.agent.placeholder.allowed", bundle: .module)
        case .notAllowed: String(localized: "semp.agent.placeholder.notAllowed", bundle: .module)
        case .general: String(localized: "semp.agent.placeholder.general", bundle: .module)
        }
    }
}
