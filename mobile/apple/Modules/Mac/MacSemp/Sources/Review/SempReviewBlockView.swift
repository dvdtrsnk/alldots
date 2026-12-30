import CoreKit
import DesignSystem
import SwiftUI

/// The faint backgrounds of what a reply did: added like a selection, removed red, changed grey.
enum SempReviewColors {

    static let added = Color.blue.opacity(0.14)
    static let removed = Color.red.opacity(0.13)
    static let changed = Color.gray.opacity(0.17)

    static func background(_ mark: SempReviewBlockMark) -> Color {
        switch mark {
        case .same: .clear
        case .added: added
        case .removed: removed
        case .changed: changed
        }
    }
}

/// One block of a page under review, read only.
struct SempReviewBlockView: View {

    // MARK: - Dependencies
    let block: SempReviewBlock
    let size: CGFloat

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 7) {
            marker
            Text(Self.text(block.block, isRemoved: block.mark == .removed))
                .font(font)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .foregroundStyle(block.block.type == .quote ? .secondary : .primary)
        .padding(.leading, CGFloat(block.block.indent) * 22)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(SempReviewColors.background(block.mark), in: .rect(cornerRadius: 5))
        .accessibilityElement(children: .combine)
        .accessibilityHint(hint)
    }

    // MARK: - Subviews
    @ViewBuilder private var marker: some View {
        switch block.block.type {
        case .bullet: Text(verbatim: "•").font(font)
        case .number: Text(verbatim: number).font(font.monospacedDigit())
        case .todo: Image(systemName: block.block.done ? "checkmark.square.fill" : "square").font(font)
        case .quote: Rectangle().fill(.secondary).frame(width: 3, height: size * 1.2)
        case .page: Image(systemName: "doc.text").font(font)
        case .toggle: Image(systemName: "chevron.down").font(.system(size: size * 0.7))
        case .text, .heading1, .heading2, .heading3: EmptyView()
        }
    }

    private var number: String {
        if case .number(let label) = block.block.marker { return label }
        return "1."
    }

    private var font: Font {
        switch block.block.type {
        case .heading1: .system(size: size * 1.6, weight: .bold)
        case .heading2: .system(size: size * 1.35, weight: .bold)
        case .heading3: .system(size: size * 1.15, weight: .semibold)
        default: .system(size: size)
        }
    }

    private var hint: Text {
        switch block.mark {
        case .same: Text(verbatim: "")
        case .added: Text("semp.review.added", bundle: .module)
        case .removed: Text("semp.review.removed", bundle: .module)
        case .changed: Text("semp.review.changed", bundle: .module)
        }
    }

    // MARK: - Text
    static func text(_ block: NoteEditorBlock, isRemoved: Bool) -> AttributedString {
        block.runs.reduce(into: AttributedString()) { result, run in
            var part = AttributedString(run.text)
            var intent = InlinePresentationIntent()
            if run.bold { intent.insert(.stronglyEmphasized) }
            if run.italic { intent.insert(.emphasized) }
            if run.code { intent.insert(.code) }
            part.inlinePresentationIntent = intent
            if run.strike || isRemoved { part.strikethroughStyle = .single }
            if run.underline { part.underlineStyle = .single }
            if run.link != nil {
                part.foregroundColor = Theme.Colors.appAccent
                part.underlineStyle = .single
            }
            result.append(part)
        }
    }
}
