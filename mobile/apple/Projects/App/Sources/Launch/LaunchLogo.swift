import SwiftUI

/// One frame of the launch animation without its background: the dots of the paper, the letter that a stroke draws
/// through nine of them, and the gold dot, which keeps its place until it leaves the finished logo for `dotTarget`; the
/// letter fades out behind it then. The logo's square is in the middle of the
/// frame. At time 0 only the gold dot shows, exactly as on the launch screen of the system. The colours are those of
/// the app icon in the same appearance.
struct LaunchLogo: View {

    // MARK: - Dependencies
    /// Seconds since the app took the launch screen over (see `LaunchTimeline`).
    let time: Double
    /// Whether the letter only fades in around a still dot.
    let reducesMotion: Bool
    /// Where the gold dot goes from the finished logo, in global coordinates; nil while it is a part of the logo.
    var dotTarget: CGRect?
    @Environment(\.colorScheme)
    private var colorScheme

    // MARK: - Body
    var body: some View {
        let palette = colorScheme == .dark ? Palette.dark : Palette.light
        Canvas { context, size in
            let drawing = LaunchDrawing(size: size, palette: palette)
            if reducesMotion {
                context.opacity = LaunchTimeline.calmLetter(at: time)
                drawing.drawLetter(in: context, at: LaunchTimeline.rest)
            } else {
                drawing.drawDots(in: context, at: time)
                drawing.drawLetter(in: context, at: time)
            }
        }
        .opacity(dotTarget == nil ? 1 : 0)
        .animation(.easeOut(duration: LaunchTimeline.flight * 0.4), value: dotTarget)
        .overlay {
            LaunchDot(
                scale: reducesMotion ? 1 : LaunchTimeline.goldScale(at: time),
                place: dotTarget,
                isInButton: dotTarget != nil
            )
        }
    }
}

// MARK: - Drawing
/// Draws the dots and the letter of the launch animation in a frame of `size`, with the logo's square in its middle.
private struct LaunchDrawing {

    let size: CGSize
    let palette: Palette

    // MARK: - Dots
    func drawDots(in context: GraphicsContext, at time: Double) {
        for dot in LaunchDotGrid.dots {
            let arrival = LaunchTimeline.dotArrival(distance: dot.distance, at: time)
            guard arrival > 0 else { continue }
            if let place = dot.place {
                drawLetterDot(dot, place: place, arrival: arrival, in: context, at: time)
            } else {
                let remainder = LaunchTimeline.dotRemainder(distance: dot.distance, at: time)
                let color = palette.dot.opacity(arrival * dot.strength * Self.paperDotOpacity * remainder)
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
        let legColor = place < 0.5 ? palette.leftTop : palette.right
        let color = growth > 0 ? legColor : palette.dot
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
        let leftFill = shading(Gradient(colors: [palette.leftTop, palette.leftFoot]), foot: 268)
        let rightFill = shading(palette.rightFill, foot: 756)

        stroke(from: 0, to: 0.5, with: leftFill, in: context, at: time)
        context.fill(left, with: leftFill)
        light(edgeOf: left, color: palette.leftEdge.opacity(0.5 * edge), in: context)
        // The shadow of the right leg, which falls on the left one only.
        context.drawLayer { layer in
            layer.clip(to: left)
            layer.addFilter(.shadow(color: palette.shadow, radius: 8))
            layer.fill(right, with: .color(.white))
        }
        stroke(from: 0.5, to: 1, with: rightFill, in: context, at: time)
        context.fill(right, with: rightFill)
        light(edgeOf: right, color: palette.rightEdge.opacity(0.8 * edge), in: context)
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

/// The colours of the app icon and of the paper's dots in one appearance.
private struct Palette {

    let leftTop: Color
    let leftFoot: Color
    let leftEdge: Color
    /// The colour of the right leg's dots, before the leg covers them.
    let right: Color
    let rightFill: Gradient
    let rightEdge: Color
    let shadow: Color
    let dot: Color

    static let light = Palette(
        leftTop: color(0xE6CD99),
        leftFoot: color(0xBF9A57),
        leftEdge: color(0xFFF6E0),
        right: color(0x23659F),
        rightFill: Gradient(colors: [color(0x23659F), color(0x123C64)]),
        rightEdge: color(0x8DB9DF),
        shadow: color(0x2A2010).opacity(0.45),
        dot: color(0x6F7B88)
    )

    static let dark = Palette(
        leftTop: color(0xC9AE78),
        leftFoot: color(0x8F7341),
        leftEdge: color(0xF3E4C3),
        right: color(0xF4F8FC),
        rightFill: Gradient(stops: [
            Gradient.Stop(color: .white, location: 0),
            Gradient.Stop(color: .white, location: 0.25),
            Gradient.Stop(color: color(0xDCE6F0), location: 1)
        ]),
        rightEdge: .white,
        shadow: color(0x140E04).opacity(0.75),
        dot: color(0x7D8996)
    )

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
#Preview("Finished, light") {
    LaunchLogo(time: LaunchTimeline.rest, reducesMotion: false)
        .background(.white)
        .environment(\.colorScheme, .light)
}

#Preview("Finished, dark") {
    LaunchLogo(time: LaunchTimeline.rest, reducesMotion: false)
        .background(.black)
        .environment(\.colorScheme, .dark)
}

#Preview("Stroke, dark") {
    LaunchLogo(time: 1.16, reducesMotion: false)
        .background(.black)
        .environment(\.colorScheme, .dark)
}
