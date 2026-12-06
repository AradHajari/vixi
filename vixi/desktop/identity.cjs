// Vixi's build-time packaging values, read by upstream's electron-builder config and MSIX scripts (each
// read site is in vixi/UPSTREAM-EDITS.md). Names and app ids live inline in
// apps/desktop/product-identity.cjs, which ships inside the app. Plain CommonJS for electron-builder.
// @ts-check
'use strict'

const tokens = require('../brand/tokens.json')

module.exports = Object.freeze({
  company: tokens.name.company,
  supportEmail: tokens.identity.supportEmail,
  /** Out-of-store MSIX publisher: must equal the signing certificate's subject. */
  msixPublisher: process.env.VIXI_MSIX_PUBLISHER || 'CN=Vixi AI',
  /** GitHub repository releases publish to (electron-updater feed for macOS/Linux). */
  releaseRepo: process.env.GITHUB_REPOSITORY || 'AradHajari/vixi',
  dmgTitle: 'Vixi Installer'
})
