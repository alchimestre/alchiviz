// The system output as mono 32-bit float samples on stdout, through a CoreAudio
// process tap: macOS lists no loopback device, and the tap leaves playback untouched.
// Exits with a message on stderr when the tap is refused; dies with its reader.
import CoreAudio
import Foundation
import Synchronization

let queueSeconds = 2
let fallbackRate: Float64 = 48_000
let drainInterval: TimeInterval = 0.01
let registrationAttempts = 100
let registrationPause: useconds_t = 5_000

// Samples the IO proc has written and the main thread has not sent yet.
// The IO proc runs on CoreAudio's realtime thread: no allocation, lock or wait there.
final class Queue: @unchecked Sendable {
  let capacity: Int
  let samples: UnsafeMutablePointer<Float>
  let written = Atomic<Int>(0)
  let read = Atomic<Int>(0)

  init(capacity: Int) {
    self.capacity = capacity
    samples = .allocate(capacity: capacity)
  }

  func push(_ source: UnsafePointer<Float>, count: Int) {
    let start = written.load(ordering: .relaxed)
    let take = min(count, capacity - (start - read.load(ordering: .acquiring)))
    for index in 0..<take { samples[(start + index) % capacity] = source[index] }
    written.store(start + take, ordering: .releasing)
  }

  func pop(into out: UnsafeMutablePointer<Float>, limit: Int) -> Int {
    let start = read.load(ordering: .relaxed)
    let take = min(limit, written.load(ordering: .acquiring) - start)
    for index in 0..<take { out[index] = samples[(start + index) % capacity] }
    read.store(start + take, ordering: .releasing)
    return take
  }
}

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data("alchiviz-tap: \(message)\n".utf8))
  exit(1)
}

func property<Value>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ initial: Value) -> Value? {
  var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
  var value = initial
  var size = UInt32(MemoryLayout<Value>.size)
  return AudioObjectGetPropertyData(object, &address, 0, nil, &size, &value) == noErr ? value : nil
}

func isListed(_ device: AudioObjectID) -> Bool {
  var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
  var size: UInt32 = 0
  guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size) == noErr else { return false }
  var devices = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
  guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &devices) == noErr else { return false }
  return devices.contains(device)
}

let description = CATapDescription(monoGlobalTapButExcludeProcesses: [])
description.name = "alchiviz"
description.isPrivate = true
var tap = AudioObjectID(kAudioObjectUnknown)
guard AudioHardwareCreateProcessTap(description, &tap) == noErr, tap != kAudioObjectUnknown else {
  fail("the system refused the audio tap; allow System Audio Recording for this terminal")
}

guard let output = property(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultOutputDevice, AudioObjectID(0)),
  let outputUid = property(output, kAudioDevicePropertyDeviceUID, "" as CFString)
else { fail("no default output device") }

// A fresh UID per run: a killed run can leave an aggregate holding the old one.
let aggregateDescription: [String: Any] = [
  kAudioAggregateDeviceNameKey: "alchiviz system output",
  kAudioAggregateDeviceUIDKey: "com.alchiviz.system-output.\(ProcessInfo.processInfo.processIdentifier).\(Date().timeIntervalSince1970)",
  kAudioAggregateDeviceIsPrivateKey: true,
  kAudioAggregateDeviceTapAutoStartKey: true,
  kAudioAggregateDeviceTapListKey: [[kAudioSubTapUIDKey: description.uuid.uuidString]],
  // Without a sub-device the tap has no clock and starting the device fails.
  kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: outputUid as String]],
  kAudioAggregateDeviceMainSubDeviceKey: outputUid as String,
]
var aggregate = AudioObjectID(kAudioObjectUnknown)
guard AudioHardwareCreateAggregateDevice(aggregateDescription as CFDictionary, &aggregate) == noErr else {
  fail("cannot create the aggregate device")
}
var attempt = 0
while !isListed(aggregate) && attempt < registrationAttempts {
  usleep(registrationPause)
  attempt += 1
}

// The stream opens with this rate as one float; the samples follow at it.
let tapRate = property(tap, kAudioTapPropertyFormat, AudioStreamBasicDescription()).map(\.mSampleRate)
  ?? property(aggregate, kAudioDevicePropertyNominalSampleRate, fallbackRate) ?? fallbackRate
var header = Float(tapRate)
FileHandle.standardOutput.write(Data(bytes: &header, count: MemoryLayout<Float>.size))

let queue = Queue(capacity: queueSeconds * Int(tapRate))
var proc: AudioDeviceIOProcID?
let created = AudioDeviceCreateIOProcIDWithBlock(&proc, aggregate, nil) { _, input, _, _, _ in
  for buffer in UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: input)) {
    guard let data = buffer.mData else { continue }
    queue.push(data.assumingMemoryBound(to: Float.self), count: Int(buffer.mDataByteSize) / MemoryLayout<Float>.size)
  }
}
guard created == noErr, AudioDeviceStart(aggregate, proc) == noErr else { fail("cannot start the tap") }

let chunk = UnsafeMutablePointer<Float>.allocate(capacity: queue.capacity)
while true {
  let count = queue.pop(into: chunk, limit: queue.capacity)
  if count > 0 { FileHandle.standardOutput.write(Data(bytesNoCopy: chunk, count: count * MemoryLayout<Float>.size, deallocator: .none)) }
  Thread.sleep(forTimeInterval: drainInterval)
}
