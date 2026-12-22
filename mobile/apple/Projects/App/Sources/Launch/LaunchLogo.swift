import SwiftUI

/// One frame of the launch animation without its background: the dots of the paper, the letter that a stroke draws
/// through nine of them, and the gold dot, which never leaves its place. The logo's square is in the middle of the
/// frame. At time 0 only the gold dot shows, exactly as on the launch screen of the system.
struct LaunchLogo: View {

    // MARK: - Dependencies
    /// Seconds since the app took the launch screen over (see `LaunchTimeline`).
    let time: Double
    /// Whether the letter only fades in around a still dot.
    let reducesMotion: Bool

    // MARK: - Body
    var body: some View {
        Canvas { context, size in
            let drawing = LaunchDrawing(size: size)
            if reducesMotion {
                context.opacity = LaunchTimeline.calmLetter(at: time)
                drawing.drawLetter(in: context, at: LaunchTimeline.rest)
            } else {
                drawing.drawDots(in: context, at: time)
                drawing.drawLetter(in: context, at: time)
            }
        }
        .overlay {
            Image(decorative: "LaunchDot")
                .scaleEffect(reducesMotion ? 1 : LaunchTimeline.goldScale(at: time), anchor: Self.goldAnchor)
        }
    }

    /// The centre of the gold dot in the square of the logo.
    private static let goldAnchor = UnitPoint(
        x: LaunchLetter.gold.x / LaunchLetter.side,
        y: LaunchLetter.gold.y / LaunchLetter.side
    )
}

// MARK: - Drawing
/// Draws the dots and the letter of the launch animation in a frame of `size`, with the logo's square in its middle.
private struct LaunchDrawing {

    let size: CGSize

    // MARK: - Dots
    func drawDots(in context: GraphicsContext, at time: Double) {
        for dot in LaunchDotGrid.dots {
            let arrival = LaunchTimeline.dotArrival(distance: dot.distance, at: time)
            guard arrival > 0 else { continue }
            if let place = dot.place {
                drawLetterDot(dot, place: place, arrival: arrival, in: context, at: time)
            } else {
                let remainder = LaunchTimeline.dotRemainder(distance: dot.distance, at: time)
                let color = Palette.dot.opacity(arrival * dot.strength * Self.paperDotOpacity * remainder)
                fill(dot, radius: Self.paperDot * arrival, arrival: arrival, color: color, in: context)
            }
        }
    }

    /// A dot the letter is drawn through: it grows and takes the colour of its leg, until the leg has covered it.
    private func drawLetterDot(
        _ dot: LaunchDotGrid.Dot, place: Double, arrival: Double, in context: GraphicsContext, at time: Double
    ) {
        guard LaunchTimeline.legWidth(place: place, at: time) < 0.6 else { return }
        let growth = LaunchTimeline.dotGrowth(place: place, at: time)
        let radius = (Self.paperDot + (Self.letterDot - Self.paperDot) * growth) * arrival
        let legColor = place < 0.5 ? Palette.leftTop : Palette.right
        let color = growth > 0 ? legColor : Palette.dot
        let opacity = arrival * (Self.paperDotOpacity + (1 - Self.paperDotOpacity) * min(growth * 2, 1))
        fill(dot, radius: radius, arrival: arrival, color: color.opacity(opacity), in: context)
    }

    /// Fills `dot`, which starts a little nearer to the gold dot than its place and reaches it with `arrival` 1.
    private func fill(
        _ dot: LaunchDotGrid.Dot, radius: Double, arrival: Double, color: Color, in context: GraphicsContext
    ) {
        let place = position(of: dot.center)
        let gold = position(of: LaunchLetter.gold)
        let short = CGFloat((1 - arrival) * Self.dotTravel / dot.distance)
        let center = CGPoint(x: place.x + (gold.x - place.x) * short, y: place.y + (gold.y - place.y) * short)
        let frame = CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2)
        context.fill(Path(ellipseIn: frame), with: .color(color))
    }

    // MARK: - Letter
    func drawLetter(in context: GraphicsContext, at time: Double) {
        guard time > LaunchTimeline.strokeStart else { return }
        let edge = LaunchTimeline.edgeLight(at: time)
        let left = path(of: .left, at: time)
        let right = path(of: .right, at: time)
        let leftFill = shading(Gradient(colors: [Palette.leftTop, Palette.leftFoot]), foot: 268)
        let rightFill = shading(Palette.rightFill, foot: 756)

        stroke(from: 0, to: 0.5, with: leftFill, in: context, at: time)
        context.fill(left, with: leftFill)
        light(edgeOf: left, color: Palette.leftEdge.opacity(0.5 * edge), in: context)
        // The shadow of the right leg, which falls on the left one only.
        context.drawLayer { layer in
            layer.clip(to: left)
            layer.addFilter(.shadow(color: Palette.shadow, radius: 8))
            layer.fill(right, with: .color(.white))
        }
        stroke(from: 0.5, to: 1, with: rightFill, in: context, at: time)
        context.fill(right, with: rightFill)
        light(edgeOf: right, color: .white.opacity(0.8 * edge), in: context)
    }

    /// The stroke that draws the letter, on the part of the letter from `start` to `end`. It is gone once the leg that
    /// fills behind it covers it whole.
    private func stroke(
        from start: Double, to end: Double, with shading: GraphicsContext.Shading, in context: GraphicsContext,
        at time: Double
    ) {
        let head = min(LaunchTimeline.strokeHead(at: time), end)
        guard head > start, time < LaunchTimeline.strokeEnd + LaunchTimeline.inflation else { return }
        var line = Path()
        line.move(to: position(of: LaunchLetter.point(at: start)))
        line.addLine(to: position(of: LaunchLetter.point(at: head)))
        context.stroke(line, with: shading, style: StrokeStyle(lineWidth: Self.strokeWidth, lineCap: .round))
    }

    private func light(edgeOf leg: Path, color: Color, in context: GraphicsContext) {
        context.drawLayer { layer in
            layer.clip(to: leg)
            layer.stroke(leg, with: .color(color), lineWidth: 1.3)
        }
    }

    private func path(of leg: LaunchLetter.Leg, at time: Double) -> Path {
        let outline = LaunchLetter.outline(of: leg) { LaunchTimeline.legWidth(place: $0, at: time) }
        return Path { path in
            path.addLines(outline.map(position(of:)))
            path.closeSubpath()
        }
    }

    /// The colours of a leg from the top of the letter to its foot, whose middle is `foot` across in the letter.
    private func shading(_ gradient: Gradient, foot: CGFloat) -> GraphicsContext.Shading {
        .linearGradient(
            gradient,
            startPoint: position(of: CGPoint(x: LaunchLetter.middle, y: 230)),
            endPoint: position(of: CGPoint(x: foot, y: 756))
        )
    }

    // MARK: - Measures
    /// Where a point of the letter is in the frame.
    private func position(of point: CGPoint) -> CGPoint {
        let scale = LaunchDotGrid.logoSide / LaunchLetter.side
        return CGPoint(
            x: size.width / 2 + (point.x - LaunchLetter.middle) * scale,
            y: size.height / 2 + (point.y - LaunchLetter.middle) * scale
        )
    }

    private static let paperDot = 1.9
    private static let paperDotOpacity = 0.62
    private static let letterDot = 5.5
    /// How far a dot of the paper moves as it comes out.
    private static let dotTravel = 10.0
    private static let strokeWidth: CGFloat = 11
}

/// The colours of the app icon in dark appearance, which the launch animation keeps in light appearance too.
private enum Palette {

    static let leftTop = color(0x8FBBE6)
    static let leftFoot = color(0x4C8AC6)
    static let leftEdge = color(0xD6EAFF)
    static let right = color(0xF4F8FC)
    static let rightFill = Gradient(stops: [
        Gradient.Stop(color: .white, location: 0),
        Gradient.Stop(color: .white, location: 0.25),
        Gradient.Stop(color: color(0xD5E3F1), location: 1)
    ])
    static let shadow = color(0x061426).opacity(0.75)
    static let dot = color(0x7D8996)

    private static func color(_ value: UInt32) -> Color {
        Color(
            .sRGB,
            red: Double(value >> 16 & 0xFF) / 255,
            green: Double(value >> 8 & 0xFF) / 255,
            blue: Double(value & 0xFF) / 255
        )
    }
}

// MARK: - Preview
#Preview("Finished") {
    LaunchLogo(time: LaunchTimeline.rest, reducesMotion: false)
        .background(.black)
}

#Preview("Stroke") {
    LaunchLogo(time: 1.16, reducesMotion: false)
        .background(.black)
}
