// STUN on the CPE, the way Herder's CWMP guide does it.
//
// Triggered on: first_contact, boot, periodic
//
// Every value is asserted on every pass. Writes are desired state and
// the converge layer sends only what differs, so a device already
// configured costs nothing, and a config change (a new server address,
// a shorter keepalive) reaches every provisioned device on its next
// inform rather than only the ones provisioned after it.
//
// The server address and the keepalive bounds are written in the same
// pass as the enable. Firmware that starts binding discovery the
// moment STUNEnable turns true reads the server it was given in that
// pass; one that reads it later reads the same values.

(function () {
  const server = ctx.configGet("stunServer", "");
  if (server === "" || server === "CHANGE-ME") {
    provision.skip("stunServer must be set in the rule config");
    return;
  }
  const port = Number(ctx.configGet("port", 3478));
  const minKeepAlive = Number(ctx.configGet("minKeepAlive", 30));
  const maxKeepAlive = Number(ctx.configGet("maxKeepAlive", 120));
  if (!(minKeepAlive > 0) || !(maxKeepAlive >= minKeepAlive)) {
    provision.skip("minKeepAlive must be positive and maxKeepAlive at least minKeepAlive");
    return;
  }

  // TR-098 and TR-181 alike: the ManagementServer STUN leaves are the
  // same under either root. Which root is the rule's: each rule selects
  // one data model and names its root in config.
  const root = ctx.configGet("root", "") as string;
  if (root === "") {
    provision.skip("the rule's config names no root");
    return;
  }
  const MS = root + "ManagementServer.";

  device.set(MS + "STUNServerAddress", server);
  device.set(MS + "STUNServerPort", port);
  device.set(MS + "STUNMinimumKeepAlivePeriod", minKeepAlive);
  // int in both data models, where -1 means no maximum. A number is
  // otherwise written as unsignedInt, which a CPE that checks types
  // refuses along with the rest of the write.
  device.set(MS + "STUNMaximumKeepAlivePeriod", maxKeepAlive, { type: "int" });
  // The credential the device signs its Binding Requests with. With it,
  // Herder verifies the device's NAT binding at the STUN server and
  // sends connection requests there, rather than to the address the
  // last Inform reported. Null when the role has no credential store;
  // the device then works from that address alone.
  const cred = device.stunCredential();
  if (cred) {
    device.set(MS + "STUNUsername", cred.username);
    device.set(MS + "STUNPassword", cred.password);
  }
  device.set(MS + "STUNEnable", true);
})();
