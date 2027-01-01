// Keep grouping, RGB rounding and rich-text handling in sync with StatusPanelGradient.cs.
const tag = /\\?<gradient\s+color\s*=\s*"\s*(#?[0-9a-f]{6}(?:\s+#?[0-9a-f]{6})*)\s*"\s*>(.*?)\\?<\/gradient>/gis
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null

export function gradientTemplate(text, colors) {
  return text ? '<gradient color="' + colors.join(' ') + '">' + text + '</gradient>' : ''
}

export function gradientRanges(text) {
  return Array.from(text.matchAll(tag), m => ({
    start: m.index, end: m.index + m[0].length, text: m[2],
    colors: m[1].replaceAll('#', '').toLowerCase().split(/\s+/),
  }))
}

export function gradientBar(colors) {
  return colors.length === 1 ? '#' + colors[0] : 'linear-gradient(100deg, #' + colors.join(', #') + ')'
}

export function gradientTargets(text, start, end, range) {
  if (range) return [{ ...range, label: '编辑渐变' }]
  const spans = gradientRanges(text)
  // An incomplete selection must not cut a variable, rich tag or existing gradient in half.
  for (const m of text.matchAll(/\[[^\[\]\n]*\]|\{\{[^{\s]*?\}\}|\{[^{\s]*?\}/g)) {
    const after = m.index + m[0].length
    if (start === end && start > m.index && start < after) start = end = after
    if (start > m.index && start < after) start = m.index
    if (end > m.index && end < after) end = after
  }
  const hits = spans.filter(s => start < s.end && end > s.start)
  if (hits.length === 1 && start >= hits[0].start && end <= hits[0].end)
    return [{ ...hits[0], label: '编辑渐变' }]
  if (hits.length) return []
  const targets = []
  if (spans.length === 1 && start === end) targets.push({ ...spans[0], label: '编辑渐变' })
  if (start < end && (start || end < text.length))
    targets.push({ label: '选中文字', start, end, text: text.slice(start, end) })
  if (text && !spans.length) {
    // Keep leading and trailing item icons outside the new text span.
    const icon = /\[i(?:\/[^\[\]:]*)?:[^\[\]]*\]/g
    const items = [...text.matchAll(icon)]
    let left = 0, right = text.length
    for (const item of items) {
      if (item.index !== left) break
      left += item[0].length
    }
    for (const item of items.reverse()) {
      if (item.index + item[0].length !== right) break
      right = item.index
    }
    if (left < right) targets.push({ label: '整行文字', start: left, end: right, text: text.slice(left, right) })
    else if (start < end && !targets.length) targets.push({ label: '选中文字', start, end, text })
  }
  if (start === end) targets.push({ label: '光标插入', start, end, text: '' })
  return targets
}

export function plainGradientText(text) {
  return text.replace(/\[c\/[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?:([^\[\]]*)\]/g, '$1').replaceAll('\\:', ':')
}

function colorAt(colors, index, count) {
  const span = Math.max(1, count - 1)
  const position = index * (colors.length - 1)
  const left = Math.floor(position / span)
  const weight = position % span
  if (!weight) return colors[left].toString(16).padStart(6, '0')
  return [16, 8, 0].map(shift => {
    const a = (colors[left] >> shift) & 255
    const b = (colors[left + 1] >> shift) & 255
    return Math.round((a * (span - weight) + b * weight) / span).toString(16).padStart(2, '0')
  }).join('')
}

function paint(body, colors) {
  const text = plainGradientText(body)
  const parts = text.split(/(\[[a-zA-Z]+(?:\/[^\[\]:]*)?:[^\[\]]*\])/g)
  let count = 0, index = 0
  const tokens = parts.flatMap((part, i) => {
    if (i % 2) return [part]
    const chars = segmenter ? Array.from(segmenter.segment(part), s => s.segment) : Array.from(part)
    return chars.map(char => {
      if (/^[\[\]\n\r\\]/.test(char)) return char
      count++
      return { char }
    })
  })
  return tokens.map(t => typeof t === 'string' ? t : '[c/' + colorAt(colors, index++, count) + ':' + t.char + ']').join('')
}

export function renderGradients(template, resolve = text => text) {
  let output = '', offset = 0
  for (const match of template.matchAll(tag)) {
    const colors = match[1].replaceAll('#', '').split(/\s+/).map(s => parseInt(s, 16))
    output += resolve(template.slice(offset, match.index)) + paint(resolve(match[2]), colors)
    offset = match.index + match[0].length
  }
  return output + resolve(template.slice(offset))
}
