// Terraria ChatManager.Format: tags are not recursive; a closing bracket in
// colored text is escaped as \]. Keep source offsets so toolbar edits never
// nest an item inside a color tag or cut an existing tag in half.
export const itemIconUrl = (id) =>
  `/plugins/data-items/client/img/img/Item_${id}.png`
const format = /(?<!\\)\[([a-zA-Z]{1,10})(?:\/([^:]+))?:(.+?)(?<!\\)\]/gs

export function parseChatText(value = '') {
  const text = String(value),
    parts = []
  let last = 0
  for (const match of text.matchAll(format)) {
    if (match.index > last)
      parts.push({
        type: 'text',
        text: text.slice(last, match.index),
        start: last,
        end: match.index,
      })
    const [raw, tag, options, content] = match,
      start = match.index,
      end = start + raw.length
    const base = {
      raw,
      start,
      end,
      contentStart: end - content.length - 1,
      contentEnd: end - 1,
    }
    if (
      ['c', 'color'].includes(tag.toLowerCase()) &&
      /^[\da-f]{1,8}$/i.test(options || '')
    ) {
      parts.push({
        ...base,
        type: 'color',
        color: `#${(parseInt(options, 16) & 0xffffff).toString(16).padStart(6, '0')}`,
        text: content.replaceAll('\\]', ']'),
      })
    } else if (
      ['i', 'item'].includes(tag.toLowerCase()) &&
      /^\d+$/.test(content) &&
      +content > 0 &&
      +content <= 65535
    ) {
      const stack = (options || '')
        .split(',')
        .find((option) => /^[sx]\d+$/.test(option))
      parts.push({
        ...base,
        type: 'item',
        itemId: +content,
        stack: stack ? Math.max(1, +stack.slice(1)) : 1,
      })
    } else parts.push({ type: 'text', text: raw, start, end })
    last = end
  }
  if (last < text.length)
    parts.push({
      type: 'text',
      text: text.slice(last),
      start: last,
      end: text.length,
    })
  return parts
}

export function wrapColor(text, color) {
  // A trailing backslash would escape the tag's own closing bracket. Leave it
  // outside the colored run, as Terraria has no escape for that terminator.
  const trailing = text.match(/\\+$/)?.[0] || ''
  const body = trailing ? text.slice(0, -trailing.length) : text
  return (
    (body
      ? `[c/${color.replace('#', '')}:${body.replace(/(?<!\\)\]/g, '\\]')}]`
      : '') + trailing
  )
}

function rangeFor(parts, start, end, text) {
  const length = text.length
  start = Math.max(0, Math.min(length, start))
  end = Math.max(start, Math.min(length, end))
  const caret = start === end
  const splitsEmoji = (at) =>
    /[\uD800-\uDBFF]/.test(text[at - 1] || '') &&
    /[\uDC00-\uDFFF]/.test(text[at] || '')
  if (caret && splitsEmoji(start)) return [start + 1, start + 1]
  if (splitsEmoji(start)) start--
  if (splitsEmoji(end)) end++
  for (const part of parts) {
    if (part.type === 'text') continue
    if (part.type === 'color') {
      const splitsBracket = (at) =>
        at > part.contentStart &&
        at < part.contentEnd &&
        text[at - 1] === '\\' &&
        text[at] === ']'
      if (caret && splitsBracket(start)) return [start + 1, start + 1]
      if (splitsBracket(start)) start--
      if (splitsBracket(end)) end++
    }
    if (
      caret &&
      start > part.start &&
      start < part.end &&
      (part.type === 'item' ||
        start < part.contentStart ||
        start > part.contentEnd)
    )
      return [part.end, part.end]
    if (!caret) {
      if (
        start > part.start &&
        start < part.end &&
        (part.type === 'item' || start < part.contentStart)
      )
        start = part.start
      if (
        end > part.start &&
        end < part.end &&
        (part.type === 'item' || end > part.contentEnd)
      )
        end = part.end
    }
  }
  return [start, end]
}

function sliceSource(text, parts, start, end, color) {
  return parts
    .map((part) => {
      if (part.end <= start || part.start >= end) return ''
      if (part.type === 'item') return part.raw
      const from = Math.max(
        start,
        part.type === 'color' ? part.contentStart : part.start,
      )
      const to = Math.min(
        end,
        part.type === 'color' ? part.contentEnd : part.end,
      )
      const source = text.slice(from, Math.max(from, to))
      return color || part.type === 'color'
        ? wrapColor(source, color || part.color)
        : source
    })
    .join('')
}

function gradientSource(text, parts, start, end, colors) {
  const runs = []
  for (const part of parts) {
    if (part.end <= start || part.start >= end) continue
    if (part.type === 'item') {
      runs.push({ item: part.raw })
      continue
    }
    const from = Math.max(start, part.contentStart ?? part.start)
    const to = Math.min(end, part.contentEnd ?? part.end)
    let value = text.slice(from, Math.max(from, to))
    if (part.type === 'color') value = value.replaceAll('\\]', ']')
    if (!value) continue
    if (runs.at(-1)?.text != null) runs.at(-1).text += value
    else runs.push({ text: value })
  }
  const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })
  const units = runs.flatMap((run) => {
    if (run.item) return [run]
    const letters = []
    let pending = ''
    for (const { segment } of segmenter.segment(run.text)) {
      pending += segment
      // Keep a literal backslash with its following character so it cannot
      // accidentally escape the opening bracket of the next generated tag.
      if (segment === '\\') continue
      letters.push({ text: pending })
      pending = ''
    }
    if (pending) letters.push({ text: pending })
    return letters
  })
  const count = units.filter((unit) => unit.text != null).length
  const stops = colors.map((color) =>
    [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)),
  )
  let index = 0
  return units
    .map((unit) => {
      if (unit.item) return unit.item
      const position =
        count > 1 ? (index++ * (stops.length - 1)) / (count - 1) : 0
      const left = Math.min(Math.floor(position), stops.length - 2),
        amount = position - left
      const color =
        '#' +
        stops[left]
          .map((value, channel) =>
            Math.round(value + (stops[left + 1][channel] - value) * amount)
              .toString(16)
              .padStart(2, '0'),
          )
          .join('')
      return wrapColor(unit.text, color)
    })
    .join('')
}

export function editChatSelection(
  text,
  start,
  end,
  { color, gradient, insert } = {},
) {
  const parts = parseChatText(text)
  ;[start, end] = rangeFor(parts, start, end, text)
  if (color && (!/^#[\da-f]{6}$/i.test(color) || start === end)) return null
  if (
    gradient &&
    (!Array.isArray(gradient) ||
      gradient.length < 2 ||
      !gradient.every((value) => /^#[\da-f]{6}$/i.test(value)) ||
      start === end)
  )
    return null
  const formatting = Boolean(color || gradient)
  const left = sliceSource(text, parts, 0, start),
    right = sliceSource(text, parts, end, text.length)
  const middle = gradient
    ? gradientSource(text, parts, start, end, gradient)
    : color
      ? sliceSource(text, parts, start, end, color.toLowerCase())
      : insert
  if (
    formatting &&
    !parts.some(
      (part) =>
        part.type !== 'item' &&
        Math.max(start, part.contentStart ?? part.start) <
          Math.min(end, part.contentEnd ?? part.end),
    )
  )
    return null
  return {
    value: left + middle + right,
    start: formatting ? left.length : left.length + middle.length,
    end: left.length + middle.length,
  }
}
