import CoreKit
import DesignSystem
import SwiftUI

/// One part of the project's instructions. The text is edited here and sent to Kotlin when the person leaves the field,
/// so a save is one write of the whole instructions. A field without changes follows the part's text; a changed draft
/// stays until the field is left, when Kotlin decides whether it is saved or gives way to a newer text.
struct SempSectionEditor: View {

    // MARK: - Dependencies
    let section: SempSection
    /// The part's text on the page; it only seeds and refreshes the draft.
    let text: String
    /// Hands over the draft with the text it began from and gives the part's text after it.
    let save: (_ from: String, _ draft: String) -> String
    /// Whether the field holds a draft that differs from the part's text and was not left yet.
    let setHalfTyped: (Bool) -> Void

    // MARK: - Properties
    @State private var draft: String
    /// What the field showed when the person began to change it; the draft itself while they did not.
    @State private var began: String
    @FocusState private var focused: Bool

    // MARK: - Init
    init(
        section: SempSection,
        text: String,
        save: @escaping (_ from: String, _ draft: String) -> String,
        setHalfTyped: @escaping (Bool) -> Void
    ) {
        self.section = section
        self.text = text
        self.save = save
        self.setHalfTyped = setHalfTyped
        _draft = State(initialValue: text)
        _began = State(initialValue: text)
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            SempSectionHeading(section: section)
            TextEditor(text: $draft)
                .focused($focused)
                .frame(minHeight: 70)
                .scrollContentBackground(.hidden)
                .padding(6)
                .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 10))
                .overlay(alignment: .topLeading) {
                    if draft.isEmpty {
                        placeholder.foregroundStyle(.tertiary).padding(12).allowsHitTesting(false)
                    }
                }
                .accessibilityIdentifier(SempIdentifiers.sectionPrefix + section.name)
        }
        .onChange(of: focused) { _, isFocused in
            if !isFocused { leave() }
        }
        .onChange(of: text) { _, newText in
            if !focused || draft == began { show(newText) }
        }
        .onChange(of: isHalfTyped) { _, isHalfTyped in setHalfTyped(isHalfTyped) }
        .onDisappear {
            leave()
            setHalfTyped(false)
        }
    }
}

// MARK: - Draft
private extension SempSectionEditor {

    var isHalfTyped: Bool {
        focused && draft != text
    }

    /// Shows what the part says after the draft was handed over: the draft, or the newer text it gave way to. `text`
    /// does not tell: it follows later, and not at all when the page showed the newer text before.
    func leave() {
        show(save(began, draft))
    }

    func show(_ text: String) {
        draft = text
        began = text
    }
}

// MARK: - Subviews
private extension SempSectionEditor {

    var placeholder: Text {
        switch section {
        case .purpose: Text("semp.agent.placeholder.purpose", bundle: .module)
        case .allowed: Text("semp.agent.placeholder.allowed", bundle: .module)
        case .notAllowed: Text("semp.agent.placeholder.notAllowed", bundle: .module)
        case .general: Text("semp.agent.placeholder.general", bundle: .module)
        }
    }
}

// MARK: - Reading
/// One part of the project's instructions for a person who may only read them.
struct SempSectionText: View {

    // MARK: - Dependencies
    let section: SempSection
    let text: String

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            SempSectionHeading(section: section)
            Group {
                if text.isEmpty {
                    Text("semp.agent.section.empty", bundle: .module).foregroundStyle(.secondary)
                } else {
                    Text(text).textSelection(.enabled)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier(SempIdentifiers.sectionPrefix + section.name)
        }
    }
}

// MARK: - Heading
private struct SempSectionHeading: View {

    // MARK: - Dependencies
    let section: SempSection

    // MARK: - Body
    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(color).frame(width: 8, height: 8)
            title.font(.subheadline.weight(.semibold))
        }
    }

    private var color: Color {
        switch section {
        case .purpose: Theme.Colors.accent
        case .allowed: Theme.Colors.sempSuccess
        case .notAllowed: Theme.Colors.destructive
        case .general: Theme.Colors.secondaryText
        }
    }

    private var title: Text {
        switch section {
        case .purpose: Text("semp.agent.section.purpose", bundle: .module)
        case .allowed: Text("semp.agent.section.allowed", bundle: .module)
        case .notAllowed: Text("semp.agent.section.notAllowed", bundle: .module)
        case .general: Text("semp.agent.section.general", bundle: .module)
        }
    }
}

// MARK: - Name
private extension SempSection {

    /// The section's name in an accessibility identifier.
    var name: String {
        switch self {
        case .purpose: "purpose"
        case .allowed: "allowed"
        case .notAllowed: "notAllowed"
        case .general: "general"
        }
    }
}
