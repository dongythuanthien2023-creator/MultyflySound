import AppKit

// Renders the Score Studio app icon into an .iconset folder.
let outDir = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "AppIcon.iconset"
try? FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)

func render(_ px: Int) -> Data {
    let s = CGFloat(px)
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8,
                               samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                               colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    let ctx = NSGraphicsContext(bitmapImageRep: rep)!
    NSGraphicsContext.current = ctx
    let cg = ctx.cgContext
    cg.clear(CGRect(x: 0, y: 0, width: s, height: s))

    // Squircle body (macOS icon grid: ~10% margin)
    let inset = s * 0.098
    let body = CGRect(x: inset, y: inset, width: s - inset * 2, height: s - inset * 2)
    let radius = body.width * 0.225
    let path = CGPath(roundedRect: body, cornerWidth: radius, cornerHeight: radius, transform: nil)

    // shadow
    cg.saveGState()
    cg.setShadow(offset: CGSize(width: 0, height: -s * 0.012), blur: s * 0.03, color: NSColor.black.withAlphaComponent(0.45).cgColor)
    cg.addPath(path)
    cg.setFillColor(NSColor.black.cgColor)
    cg.fillPath()
    cg.restoreGState()

    cg.saveGState()
    cg.addPath(path)
    cg.clip()
    let space = CGColorSpaceCreateDeviceRGB()
    let grad = CGGradient(colorsSpace: space, colors: [
        NSColor(calibratedRed: 0.11, green: 0.105, blue: 0.12, alpha: 1).cgColor,
        NSColor(calibratedRed: 0.20, green: 0.18, blue: 0.16, alpha: 1).cgColor,
        NSColor(calibratedRed: 0.42, green: 0.36, blue: 0.27, alpha: 1).cgColor,
    ] as CFArray, locations: [0, 0.55, 1])!
    cg.drawLinearGradient(grad, start: CGPoint(x: body.minX, y: body.maxY), end: CGPoint(x: body.maxX, y: body.minY), options: [])

    let c = CGPoint(x: s / 2, y: s / 2)
    // soft glow
    let glow = CGGradient(colorsSpace: space, colors: [
        NSColor(calibratedRed: 0.95, green: 0.76, blue: 0.42, alpha: 0.35).cgColor,
        NSColor(calibratedRed: 0.95, green: 0.76, blue: 0.42, alpha: 0).cgColor,
    ] as CFArray, locations: [0, 1])!
    cg.drawRadialGradient(glow, startCenter: c, startRadius: 0, endCenter: c, endRadius: body.width * 0.48, options: [])

    // Circle of fifths ring: 12 segments
    let outer = body.width * 0.40
    let inner = body.width * 0.30
    let inner2 = body.width * 0.225
    for i in 0..<12 {
        let gap = 0.035
        let a0 = CGFloat(Double(i) / 12 * 2 * .pi + gap + .pi / 2 - .pi / 12)
        let a1 = CGFloat(Double(i + 1) / 12 * 2 * .pi - gap + .pi / 2 - .pi / 12)
        for ring in 0..<2 {
            let ro = ring == 0 ? outer : inner - body.width * 0.012
            let ri = ring == 0 ? inner : inner2
            let p = CGMutablePath()
            p.addArc(center: c, radius: ro, startAngle: a0, endAngle: a1, clockwise: false)
            p.addArc(center: c, radius: ri, startAngle: a1, endAngle: a0, clockwise: true)
            p.closeSubpath()
            cg.addPath(p)
            let highlight = (i == 0)
            let alpha: CGFloat = highlight ? 1 : (ring == 0 ? 0.55 : 0.28)
            cg.setFillColor(NSColor(calibratedRed: 0.95, green: 0.77, blue: 0.43, alpha: alpha).cgColor)
            cg.fillPath()
        }
    }

    // Center waveform
    let bars = 9
    let bw = body.width * 0.022
    let spacing = body.width * 0.036
    let heights: [CGFloat] = [0.25, 0.45, 0.7, 0.95, 1.0, 0.85, 0.6, 0.4, 0.22]
    let maxH = body.width * 0.24
    let totalW = CGFloat(bars - 1) * spacing
    for i in 0..<bars {
        let h = maxH * heights[i]
        let x = c.x - totalW / 2 + CGFloat(i) * spacing - bw / 2
        let r = CGRect(x: x, y: c.y - h / 2, width: bw, height: h)
        cg.addPath(CGPath(roundedRect: r, cornerWidth: bw / 2, cornerHeight: bw / 2, transform: nil))
        cg.setFillColor(NSColor(calibratedWhite: 0.97, alpha: 0.95).cgColor)
        cg.fillPath()
    }

    // top sheen
    let sheen = CGGradient(colorsSpace: space, colors: [
        NSColor.white.withAlphaComponent(0.10).cgColor, NSColor.white.withAlphaComponent(0).cgColor,
    ] as CFArray, locations: [0, 1])!
    cg.drawLinearGradient(sheen, start: CGPoint(x: 0, y: body.maxY), end: CGPoint(x: 0, y: body.midY), options: [])
    cg.restoreGState()

    // border
    cg.addPath(path)
    cg.setStrokeColor(NSColor.white.withAlphaComponent(0.12).cgColor)
    cg.setLineWidth(max(1, s * 0.004))
    cg.strokePath()

    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])!
}

let specs: [(String, Int)] = [
    ("icon_16x16", 16), ("icon_16x16@2x", 32), ("icon_32x32", 32), ("icon_32x32@2x", 64),
    ("icon_128x128", 128), ("icon_128x128@2x", 256), ("icon_256x256", 256), ("icon_256x256@2x", 512),
    ("icon_512x512", 512), ("icon_512x512@2x", 1024),
]
for (name, px) in specs {
    try! render(px).write(to: URL(fileURLWithPath: "\(outDir)/\(name).png"))
}
print("ok")
