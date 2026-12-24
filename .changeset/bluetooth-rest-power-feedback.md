---
"homebridge-hatch-rest-bluetooth": patch
---

Use the Bluetooth Rest's master-power feedback for the HomeKit switch. Keep the light's on/off state and remembered brightness independent from master power, and wait for device feedback rather than assuming an acknowledged write changed the device.
