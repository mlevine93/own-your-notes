// Finds words on the screen and clicks them, like a person would. Used by smoke-mac.sh.
// Usage: swift click-text.swift "Keep notes on this computer"
import AppKit
import Vision

let words = CommandLine.arguments[1]
let shot = NSTemporaryDirectory() + "click-text.png"
let capture = Process()
capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
capture.arguments = ["-x", "-m", shot]
try capture.run()
capture.waitUntilExit()

let request = VNRecognizeTextRequest()
request.usesLanguageCorrection = false
try VNImageRequestHandler(url: URL(fileURLWithPath: shot)).perform([request])
let lines = (request.results ?? []).compactMap { r in r.topCandidates(1).first.map { ($0.string, r.boundingBox) } }
// The button says only these words. A heading with the same words sits to its left, so take the rightmost match.
let matches = lines.filter { $0.0.trimmingCharacters(in: .whitespaces).caseInsensitiveCompare(words) == .orderedSame }
guard let box = matches.max(by: { $0.1.midX < $1.1.midX })?.1 else {
  print("no \"\(words)\" on the screen. It shows: \(lines.map { $0.0 }.joined(separator: " | "))")
  exit(1)
}
let screen = CGDisplayBounds(CGMainDisplayID())
let at = CGPoint(x: box.midX * screen.width, y: (1 - box.midY) * screen.height)
for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
  CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
  usleep(100_000)
}
print("clicked \"\(words)\" at \(Int(at.x)),\(Int(at.y))")
