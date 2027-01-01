/** Version relative ESM imports without copying or modifying installed files. */
function versioned(specifier, context, result) {
  if (!specifier.startsWith('.') || !context.parentURL || !result.url?.startsWith('file:')) return result
  const generation = new URL(context.parentURL).searchParams.get('tsweb-load')
  if (!generation) return result
  const url = new URL(result.url)
  // JSON and native modules remain on their normal loader path.
  if (!/\.(?:mjs|js)$/.test(url.pathname)) return result
  url.searchParams.set('tsweb-load', generation)
  return { ...result, url: url.href }
}

// The same resolver serves synchronous hooks on current Node and the asynchronous
// hook chain on the declared Node 20.9 minimum.
export function resolve(specifier, context, nextResolve) {
  const result = nextResolve(specifier, context)
  return typeof result?.then === 'function'
    ? result.then(value => versioned(specifier, context, value))
    : versioned(specifier, context, result)
}
