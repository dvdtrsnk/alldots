import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The value of a property as text, pills or a mark, on one line in a table and wrapping on a page.
struct FieldValueView: View {

    // MARK: - Dependencies
    let propertyKey: String
    let kind: FieldKind
    let content: FieldContent
    var isWrapping = false
    var format = FieldFormat()

    // MARK: - Body
    var body: some View {
        switch content {
        case .empty where kind == .checkbox:
            CheckMark(isOn: false)
        case .empty:
            EmptyView()
        case .flag(let isOn):
            CheckMark(isOn: isOn)
        case .choices(let options):
            pills { ForEach(options, id: \.key) { ValuePill(option: $0) } }
        case .targets(let targets):
            pills { ForEach(targets, id: \.id) { TargetPill(target: $0, propertyKey: propertyKey) } }
        case .number(let number) where propertyKey == RatingStars.propertyKey:
            if let rating = RatingStars.rating(of: number) { RatingStars(rating: rating) }
        case .number(let number) where propertyKey == "year":
            Text(verbatim: format.draft(for: number)).font(MacTypography.body).monospacedDigit()
        case .number:
            text.monospacedDigit()
        case .day(let iso):
            text.monospacedDigit().foregroundStyle(format.isToday(iso) ? Theme.Colors.today : .primary)
        case .link:
            text.foregroundStyle(Theme.Colors.appAccent)
        case .blob(_, _, _, let byteSize):
            HStack(spacing: 6) {
                text
                Text(verbatim: format.fileSize(byteSize)).foregroundStyle(.secondary).monospacedDigit()
            }
        case .text, .clock:
            text
        }
    }
}

// MARK: - Subviews
private extension FieldValueView {

    var text: some View {
        Text(verbatim: shownText)
            .font(MacTypography.body)
            .lineLimit(isWrapping ? nil : 1)
            .truncationMode(.tail)
    }

    /// A long text in a table row is one line, its breaks shown as spaces.
    var shownText: String {
        let text = format.text(for: content) ?? ""
        return isWrapping ? text : text.split(whereSeparator: \.isNewline).joined(separator: " · ")
    }

    @ViewBuilder
    func pills(@ViewBuilder _ content: () -> some View) -> some View {
        if isWrapping {
            FlowLayout(spacing: 5) { content() }
        } else {
            HStack(spacing: 4) { content() }.fixedSize()
        }
    }
}

/// A checkbox as the Mac draws one, without being a control: the cell or the property around it takes the click.
struct CheckMark: View {

    // MARK: - Dependencies
    let isOn: Bool

    // MARK: - Body
    var body: some View {
        RoundedRectangle(cornerRadius: 4, style: .continuous)
            .fill(isOn ? AnyShapeStyle(Theme.Colors.appAccent) : AnyShapeStyle(.clear))
            .strokeBorder(isOn ? AnyShapeStyle(.clear) : AnyShapeStyle(.tertiary), lineWidth: 1.2)
            .overlay {
                if isOn {
                    Image(systemName: "checkmark").font(.system(size: 9, weight: .bold)).foregroundStyle(.white)
                }
            }
            .frame(width: 15, height: 15)
    }
}

// MARK: - Choices
extension FieldView {

    /// The choice a select holds; nil for none and for a property of another kind.
    var firstChoice: FieldOption? {
        guard case .choices(let options) = content else { return nil }
        return options.first
    }
}
