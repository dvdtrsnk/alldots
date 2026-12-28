import CoreKit
import DesignSystem
import SwiftUI

/// Who created an item of a space and who last changed it. It is empty for an item of a personal tenant and for an
/// attribution nobody holds.
struct AttributionSection: View {

    // MARK: - Dependencies
    let attribution: AttributionLines

    // MARK: - Init
    init(state: ItemState) {
        attribution = AttributionLines(state)
    }

    // MARK: - Body
    var body: some View {
        if !attribution.lines.isEmpty {
            Section {
                ForEach(attribution.lines, id: \.kind) { line in
                    Text(line.text)
                        .foregroundStyle(Theme.Colors.secondaryText)
                        .accessibilityIdentifier(AttributionSection.identifier(of: line.kind))
                }
            }
        }
    }
}

// MARK: - Lookup
extension AttributionSection {

    static func identifier(of kind: AttributionLines.Line.Kind) -> String {
        switch kind {
        case .createdBy: CollectionsIdentifiers.createdByRow
        case .lastChangedBy: CollectionsIdentifiers.lastChangedByRow
        }
    }
}
