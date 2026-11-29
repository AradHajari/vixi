import Foundation
import Carbon.HIToolbox

/// A Carbon global hotkey (no permissions needed). ⌃⌥Space brings Vixi AI forward; the quick-ask key opens the panel.
public final class GlobalHotkey {
    private var ref: EventHotKeyRef?
    private static var actions: [UInt32: () -> Void] = [:]
    private static var handlerInstalled = false
    /// The OSStatus RegisterEventHotKey returned (eventHotKeyExistsErr when the combo is already taken).
    public private(set) var status: OSStatus = noErr
    public var isRegistered: Bool { ref != nil }
    public let key: UInt32
    public let modifiers: UInt32

    public init(id: UInt32, key: UInt32, modifiers: UInt32, _ action: @escaping () -> Void) {
        self.key = key; self.modifiers = modifiers
        Self.actions[id] = action
        if !Self.handlerInstalled {
            Self.handlerInstalled = true
            var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
            InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
                var hk = EventHotKeyID()
                GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &hk)
                GlobalHotkey.actions[hk.id]?()
                return noErr
            }, 1, &spec, nil, nil)
        }
        status = RegisterEventHotKey(key, modifiers, EventHotKeyID(signature: OSType(0x54415658), id: id), GetApplicationEventTarget(), 0, &ref)
        if status != noErr { NSLog("Vixi AI: global hotkey %u (key %u, modifiers %u) not registered: OSStatus %d", id, key, modifiers, status) }
    }

    /// Creates the hotkey only when `slot` is empty. Replacing a live one would fail to register (the combo is still
    /// held) and then unregister the combo when the old object deinits, leaving nothing registered.
    @discardableResult
    public static func ensure(_ slot: inout GlobalHotkey?, id: UInt32, key: UInt32, modifiers: UInt32, _ action: @escaping () -> Void) -> GlobalHotkey {
        if let h = slot, h.key == key, h.modifiers == modifiers, h.isRegistered { return h }
        // A different combo (QuickAskHotkey changed) or one that failed to register: drop the old one first, so its deinit
        // unregisters before the new one registers.
        slot = nil
        let h = GlobalHotkey(id: id, key: key, modifiers: modifiers, action)
        slot = h
        return h
    }

    deinit { if let ref { UnregisterEventHotKey(ref) } }
}
