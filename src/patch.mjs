// Reading dsh patch files (cordis.patch.yml). Shared by dsh.mjs (the current model of a
// profile) and profile.mjs (dsho setup), so neither has to import the other for it.
import yaml from 'js-yaml'

/**
 * Schema that round-trips dsh's `!!js` expression scalars unchanged. Memoized: loading and
 * dumping must share one JsExpr class, or copied `!!js` values would dump as plain objects.
 */
let jsSchema
export function schemaWithJs() {
  if (jsSchema) return jsSchema
  class JsExpr {
    constructor(src) {
      this.src = src
    }
  }
  const jsType = new yaml.Type('tag:yaml.org,2002:js', {
    kind: 'scalar',
    construct: (src) => new JsExpr(src),
    instanceOf: JsExpr,
    represent: (obj) => obj.src,
  })
  return (jsSchema = yaml.DEFAULT_SCHEMA.extend([jsType]))
}

/** Top-level patch entries with one of the given ids. Values are never printed. */
export function extractEntries(patchText, ids) {
  const doc = yaml.load(patchText, { schema: schemaWithJs() }) ?? []
  return (Array.isArray(doc) ? doc : []).filter((entry) => ids.includes(entry?.id) && entry.config)
}
