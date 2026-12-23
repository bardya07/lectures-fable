import AppKit

// Draws the app icon and writes an .icns file (argument 1).
// The capital G is built from the app's lecture pills, with an amber crossbar.

func srgb(_ red: CGFloat, _ green: CGFloat, _ blue: CGFloat) -> NSColor {
    NSColor(srgbRed: red / 255, green: green / 255, blue: blue / 255, alpha: 1)
}

func draw(in size: CGFloat) {
    let s = size / 1024
    let ctx = NSGraphicsContext.current!.cgContext
    ctx.scaleBy(x: s, y: s)

    let body = NSBezierPath(roundedRect: NSRect(x: 100, y: 100, width: 824, height: 824), xRadius: 186, yRadius: 186)
    NSGraphicsContext.saveGraphicsState()
    let shadow = NSShadow()
    shadow.shadowColor = NSColor.black.withAlphaComponent(0.35)
    shadow.shadowBlurRadius = 26 * s
    shadow.shadowOffset = NSSize(width: 0, height: -12 * s)
    shadow.set()
    NSColor.black.setFill()
    body.fill()
    NSGraphicsContext.restoreGraphicsState()

    NSGradient(starting: srgb(32, 34, 40), ending: srgb(17, 18, 22))!.draw(in: body, angle: -90)

    let topLeftCenter = NSPoint(x: 326, y: 760)
    let pitch: CGFloat = 124
    let thickness: CGFloat = size <= 32 ? 112 : 100
    let radius = thickness / 2

    // At 32 px, put the gaps above and below the dot near pixel centers.
    if size == 32 {
        let dotY = (topLeftCenter.y - 3 * pitch) * s
        ctx.translateBy(x: 0, y: (floor(dotY) + 0.5 - dotY) / s)
    }

    func fillPill(column: Int, row: Int, columns: Int = 1, rows: Int = 1) {
        let rect = NSRect(
            x: topLeftCenter.x + CGFloat(column) * pitch - radius,
            y: topLeftCenter.y - CGFloat(row + rows - 1) * pitch - radius,
            width: CGFloat(columns - 1) * pitch + thickness,
            height: CGFloat(rows - 1) * pitch + thickness
        )
        NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius).fill()
    }

    srgb(242, 242, 245).setFill()
    fillPill(column: 1, row: 0, columns: 3)
    fillPill(column: 0, row: 1, rows: 3)
    fillPill(column: 3, row: 3)
    fillPill(column: 1, row: 4, columns: 3)

    srgb(245, 176, 65).setFill()
    fillPill(column: 2, row: 2, columns: 2)
}

func png(_ pixels: Int) -> Data {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8,
                               samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                               bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    draw(in: CGFloat(pixels))
    NSGraphicsContext.current?.flushGraphics()
    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])!
}

// Modern icns entries contain PNG data, prefixed by their type and big-endian length.
func length(_ value: Int) -> Data {
    var n = UInt32(value).bigEndian
    return Data(bytes: &n, count: 4)
}
let sizes = [("icp4", 16), ("icp5", 32), ("icp6", 64), ("ic07", 128),
             ("ic08", 256), ("ic09", 512), ("ic10", 1024), ("ic11", 32),
             ("ic12", 64), ("ic13", 256), ("ic14", 512)]
var entries = Data()
for (type, pixels) in sizes {
    let image = png(pixels)
    entries.append(Data(type.utf8))
    entries.append(length(image.count + 8))
    entries.append(image)
}
var icon = Data("icns".utf8)
icon.append(length(entries.count + 8))
icon.append(entries)
try icon.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
