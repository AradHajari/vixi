// Vixi's packaging identity: the vendor values upstream's product-identity.cjs, electron-builder config and
// MSIX scripts read (each read site is listed in vixi/UPSTREAM-EDITS.md). Names follow
// vixi/brand/tokens.json. Plain CommonJS: electron-builder loads it at config time.
// @ts-check
'use strict'

const tokens = require('../brand/tokens.json')

module.exports = Object.freeze({
  /** Reverse-DNS prefix for app ids (macOS bundle id, Linux desktop id). */
  vendorId: 'dev.tavix',
  /** MSIX org segment (`<org>.<App>`). */
  orgPascal: 'VixiAI',
  company: tokens.name.company,
  supportEmail: tokens.identity.supportEmail,
  /** Variant names keyed like upstream's variants table. */
  variants: {
    '': { display: 'Vixi', kebab: 'vixi', pascal: 'Vixi' },
    light: { display: 'Vixi Light', kebab: 'vixi-light', pascal: 'VixiLight' },
    bundled: { display: 'Vixi', kebab: 'vixi-bundled', pascal: 'VixiBundled' }
  },
  /** Out-of-store MSIX publisher: must equal the signing certificate's subject. */
  msixPublisher: process.env.VIXI_MSIX_PUBLISHER || 'CN=Vixi AI',
  /** GitHub repository releases publish to (electron-updater feed for macOS/Linux). */
  releaseRepo: process.env.GITHUB_REPOSITORY || 'AradHajari/vixi',
  dmgTitle: 'Vixi Installer'
})
