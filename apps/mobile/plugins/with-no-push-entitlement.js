// Strips the aps-environment (push) entitlement. expo-notifications is installed for LOCAL notifications only (leave-time
// alerts), but Expo auto-applies its config plugin, which adds aps-environment. Push is unused, so it is always stripped
// (an unused Push capability needs the App ID capability and invites review questions). Set HERMES_PUSH=1 to keep it.
// Associated Domains are a separate concern, tied to HERMES_IOS_PAID in app.config.ts.
const { withEntitlementsPlist } = require("expo/config-plugins");

module.exports = (config) => {
  if (process.env.HERMES_PUSH === "1") return config;
  return withEntitlementsPlist(config, (c) => {
    delete c.modResults["aps-environment"];
    return c;
  });
};
