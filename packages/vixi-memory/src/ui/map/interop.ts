/** Some CJS packages type `exports.default`, but at runtime they are `module.exports = fn`. */
export const interop = <T>(module: { readonly default: T }): T =>
  (module as { readonly default?: T }).default ?? (module as unknown as T);
