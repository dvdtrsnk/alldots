import SwiftUI

/// Tabs of a page or a choice of a view. The buttons in it take `.macSegment(isSelected:)`.
public struct MacSegmentTrack<Content: View>: View {

    // MARK: - Dependencies
    private let content: Content

    // MARK: - Init
    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    // MARK: - Body
    public var body: some View {
        HStack(spacing: 2) { content }
            .padding(2)
            .background(Color.primary.opacity(MacMetrics.Fill.hover), in: .capsule)
    }
}

/// One choice of a `MacSegmentTrack`: raised while it is selected.
public struct MacSegmentButtonStyle: ButtonStyle {

    let isSelected: Bool

    public func makeBody(configuration: Configuration) -> some View {
        MacFilledLabel(configuration: configuration, shape: .capsule, isRaised: isSelected) {
            configuration.label
                .font(MacTypography.bodyStrong)
                .foregroundStyle(isSelected ? .primary : .secondary)
                .lineLimit(1)
                .padding(.horizontal, 10)
                .frame(minHeight: 24)
        }
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

// MARK: - Segment
extension ButtonStyle where Self == MacSegmentButtonStyle {

    public static func macSegment(isSelected: Bool) -> MacSegmentButtonStyle {
        MacSegmentButtonStyle(isSelected: isSelected)
    }
}
