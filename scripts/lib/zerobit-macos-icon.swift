// Zerobit Code: renders a classic (pre-Tahoe) macOS app icon from full-bleed 1024px artwork.
//
//   swift scripts/lib/zerobit-macos-icon.swift <full-bleed-1024.png> <output.png>
//
// Matches the treatment of upstream's Icon Composer "macOS pre-Tahoe" exports
// (assets/prod/black-macos-1024.png): an 824x824 continuous-corner rounded square inset 100px on a
// transparent 1024 canvas, with a soft drop shadow. Called by scripts/export-zerobit-icons.ts.
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let canvasSize = 1024.0
let bodyInset = 100.0
let bodySize = 824.0
// Fitted against upstream's export: the body outline differs by about 400 edge pixels.
let cornerRadius = 214.0
let shadowOffsetY = 8.0
let shadowBlur = 32.0
let shadowOpacity = 0.25

/// Continuous-curvature rounded rectangle (the iOS 7+ "squircle" bezier approximation).
func continuousRoundedRect(_ rect: CGRect, radius k: Double) -> CGPath {
  let path = CGMutablePath()
  let x = rect.minX
  let y = rect.minY
  let w = rect.width
  let h = rect.height
  func topLeft(_ a: Double, _ b: Double) -> CGPoint { CGPoint(x: x + a * k, y: y + b * k) }
  func topRight(_ a: Double, _ b: Double) -> CGPoint { CGPoint(x: x + w - a * k, y: y + b * k) }
  func bottomRight(_ a: Double, _ b: Double) -> CGPoint {
    CGPoint(x: x + w - a * k, y: y + h - b * k)
  }
  func bottomLeft(_ a: Double, _ b: Double) -> CGPoint { CGPoint(x: x + a * k, y: y + h - b * k) }
  // A corner from (1.5287, 0) to (0, 1.5287) in that corner's own coordinates.
  func corner(_ point: (Double, Double) -> CGPoint) {
    path.addCurve(
      to: point(0.63149399, 0.07491100), control1: point(1.08849323, 0),
      control2: point(0.86840689, 0))
    path.addCurve(
      to: point(0.07491176, 0.63149399), control1: point(0.37282392, 0.16905899),
      control2: point(0.16906013, 0.37282401))
    path.addCurve(
      to: point(0, 1.52866483), control1: point(0, 0.86840701), control2: point(0, 1.08849299))
  }
  // The same corner traversed the other way.
  func reversedCorner(_ point: (Double, Double) -> CGPoint) {
    path.addCurve(
      to: point(0.07491176, 0.63149399), control1: point(0, 1.08849299),
      control2: point(0, 0.86840701))
    path.addCurve(
      to: point(0.63149399, 0.07491100), control1: point(0.16906013, 0.37282401),
      control2: point(0.37282392, 0.16905899))
    path.addCurve(
      to: point(1.52866483, 0), control1: point(0.86840689, 0), control2: point(1.08849323, 0))
  }
  path.move(to: topLeft(1.52866483, 0))
  path.addLine(to: topRight(1.52866483, 0))
  corner(topRight)
  path.addLine(to: bottomRight(0, 1.52866483))
  reversedCorner(bottomRight)
  path.addLine(to: bottomLeft(1.52866483, 0))
  corner(bottomLeft)
  path.addLine(to: topLeft(0, 1.52866483))
  reversedCorner(topLeft)
  path.closeSubpath()
  return path
}

let arguments = CommandLine.arguments
guard arguments.count == 3 else {
  FileHandle.standardError.write("usage: zerobit-macos-icon.swift <input.png> <output.png>\n".data(using: .utf8)!)
  exit(2)
}
let inputURL = URL(fileURLWithPath: arguments[1])
let outputURL = URL(fileURLWithPath: arguments[2])

guard let source = CGImageSourceCreateWithURL(inputURL as CFURL, nil),
  let artwork = CGImageSourceCreateImageAtIndex(source, 0, nil)
else {
  FileHandle.standardError.write("cannot read \(inputURL.path)\n".data(using: .utf8)!)
  exit(1)
}

guard
  let context = CGContext(
    data: nil, width: Int(canvasSize), height: Int(canvasSize), bitsPerComponent: 8,
    bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
else {
  FileHandle.standardError.write("cannot create a drawing context\n".data(using: .utf8)!)
  exit(1)
}
context.interpolationQuality = .high

let body = CGRect(x: bodyInset, y: bodyInset, width: bodySize, height: bodySize)
let shape = continuousRoundedRect(body, radius: cornerRadius)

// CoreGraphics' origin is bottom-left, so a negative offset drops the shadow downward.
context.saveGState()
context.setShadow(
  offset: CGSize(width: 0, height: -shadowOffsetY), blur: shadowBlur,
  color: CGColor(srgbRed: 0, green: 0, blue: 0, alpha: shadowOpacity))
context.addPath(shape)
context.setFillColor(CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 1))
context.fillPath()
context.restoreGState()

context.addPath(shape)
context.clip()
context.draw(artwork, in: body)

guard let image = context.makeImage(),
  let destination = CGImageDestinationCreateWithURL(
    outputURL as CFURL, UTType.png.identifier as CFString, 1, nil)
else {
  FileHandle.standardError.write("cannot write \(outputURL.path)\n".data(using: .utf8)!)
  exit(1)
}
CGImageDestinationAddImage(destination, image, nil)
guard CGImageDestinationFinalize(destination) else {
  FileHandle.standardError.write("cannot write \(outputURL.path)\n".data(using: .utf8)!)
  exit(1)
}
