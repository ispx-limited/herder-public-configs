// Seed: USP first contact.
//
// Radios up is the smallest piece of real intent an ACS can assert on a
// TR-369 agent, and it exercises the whole path: the rule matches on
// protocol, the canonical names resolve through the device's mapping
// profile to `Device.WiFi.Radio.*`, the engine emits a Set, the USP
// dispatcher turns it into a USP message over MQTT, and the applied
// ledger converges so the second contact writes nothing.
//
// No `canonical.mgmt.*` here. Those resolve to `Device.ManagementServer`,
// which a USP agent does not implement (obuspa answers err 7026, "Path
// does not exist in the schema"), which is why the mapping profile that
// carries them is scoped to CWMP.

// Only the radios the agent has. A gateway with no WiFi, or with one
// band, has nothing at the other slot, and a write there fails every
// time the rule runs. Both reads go out in one round trip, and a slot
// the agent does not have reads back null.
for (const slot of [1, 2]) {
  const path = "canonical.wifi.radio." + slot + ".enable";
  if (device.fetch(path) != null) {
    device.set(path, true);
  }
}

device.addTag("discovered");
device.removeTag("undiscovered");

provision.log("usp first contact complete for " + (device.serialNumber || "(unknown)"));
