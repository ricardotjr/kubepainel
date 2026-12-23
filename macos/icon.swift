// Gera os PNGs do .iconset a partir de public/icon.svg.
import AppKit

let svg = NSImage(contentsOfFile: CommandLine.arguments[1])!, out = CommandLine.arguments[2]
for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let px = size * scale
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8, samplesPerPixel: 4,
                                   hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        let m = CGFloat(px) * 0.09 // margem padrão dos ícones do macOS
        svg.draw(in: NSRect(x: m, y: m, width: CGFloat(px) - 2 * m, height: CGFloat(px) - 2 * m))
        NSGraphicsContext.current?.flushGraphics()
        try! rep.representation(using: .png, properties: [:])!
            .write(to: URL(filePath: "\(out)/icon_\(size)x\(size)\(scale == 2 ? "@2x" : "").png"))
    }
}
