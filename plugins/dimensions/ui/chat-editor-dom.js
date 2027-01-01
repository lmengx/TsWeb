import { itemIconUrl, parseChatText, wrapColor } from './chat-rich-text.js'

const clean = (value) => value.replace(/[\x00-\x1f\x7f]/g, '')
const isItem = (node) =>
  node.nodeType === 1 && node.hasAttribute('data-chat-item')
const size = (node) =>
  isItem(node)
    ? 1
    : node.nodeType === 3
      ? node.data.length
      : [...node.childNodes].reduce((sum, child) => sum + size(child), 0)
export const visibleLength = (value) =>
  parseChatText(value).reduce(
    (sum, part) => sum + (part.type === 'item' ? 1 : part.text.length),
    0,
  )

export function sourceRangeForVisible(value, start, end) {
  const parts = parseChatText(value)
  function offset(position) {
    let consumed = 0
    for (const part of parts) {
      const length = part.type === 'item' ? 1 : part.text.length
      if (position <= consumed) return part.start
      if (position < consumed + length) {
        const local = position - consumed
        if (part.type !== 'color') return part.start + local
        const content = value.slice(part.contentStart, part.contentEnd)
        let raw = 0,
          shown = 0
        while (shown < local && raw < content.length) {
          raw += content[raw] === '\\' && content[raw + 1] === ']' ? 2 : 1
          shown++
        }
        return part.contentStart + raw
      }
      consumed += length
      if (position === consumed) return part.end
    }
    return value.length
  }
  return { start: offset(start), end: offset(end) }
}

export function readEditorSelection(root) {
  const selection = root.ownerDocument.getSelection()
  if (!selection?.rangeCount) return null
  const range = selection.getRangeAt(0)
  if (
    !root.contains(range.startContainer) ||
    !root.contains(range.endContainer)
  )
    return null
  function locate(target, at) {
    let position = 0,
      found = false
    function visit(node) {
      if (found) return
      if (node === target) {
        position +=
          node.nodeType === 3
            ? Math.min(at, node.data.length)
            : [...node.childNodes]
                .slice(0, at)
                .reduce((sum, child) => sum + size(child), 0)
        found = true
      } else if (isItem(node) || node.nodeType === 3) position += size(node)
      else for (const child of node.childNodes) visit(child)
    }
    visit(root)
    return position
  }
  return {
    start: locate(range.startContainer, range.startOffset),
    end: locate(range.endContainer, range.endOffset),
  }
}

export function setEditorSelection(root, start, end = start) {
  const document = root.ownerDocument,
    range = document.createRange()
  function locate(position) {
    let remaining = Math.max(0, position),
      result
    function visit(node) {
      if (result) return
      if (isItem(node)) {
        const index = [...node.parentNode.childNodes].indexOf(node)
        if (remaining <= 1) result = [node.parentNode, index + remaining]
        else remaining--
      } else if (node.nodeType === 3) {
        if (remaining <= node.data.length) result = [node, remaining]
        else remaining -= node.data.length
      } else for (const child of node.childNodes) visit(child)
    }
    visit(root)
    return result || [root, root.childNodes.length]
  }
  range.setStart(...locate(start))
  range.setEnd(...locate(end))
  const selection = document.getSelection()
  selection.removeAllRanges()
  selection.addRange(range)
}

export function renderEditor(root, value) {
  const document = root.ownerDocument,
    fragment = document.createDocumentFragment()
  for (const part of parseChatText(value)) {
    if (part.type === 'text')
      fragment.append(document.createTextNode(part.text))
    else if (part.type === 'color') {
      const span = document.createElement('span')
      span.dataset.chatColor = part.color
      span.style.color = part.color
      span.textContent = part.text
      fragment.append(span)
    } else {
      const span = document.createElement('span'),
        image = document.createElement('img')
      span.dataset.chatItem = part.raw
      span.contentEditable = 'false'
      span.className = 'rich-item'
      span.title = `物品 #${part.itemId} · 点击选中，可删除或替换`
      image.src = itemIconUrl(part.itemId)
      image.alt = `物品 #${part.itemId}`
      image.draggable = false
      image.addEventListener(
        'error',
        () => {
          image.remove()
          span.textContent = `[物品 #${part.itemId}]`
        },
        { once: true },
      )
      span.append(image)
      if (part.stack > 1) {
        const small = document.createElement('small')
        small.textContent = part.stack
        span.append(small)
      }
      fragment.append(span)
    }
  }
  root.replaceChildren(fragment)
}

export function serializeEditor(root) {
  const runs = []
  function visit(node, color) {
    if (isItem(node)) {
      const raw = node.dataset.chatItem
      if (parseChatText(raw)[0]?.type === 'item') runs.push({ item: raw })
      return
    }
    if (node.nodeType === 3) {
      const value = clean(node.data)
      if (!value) return
      const previous = runs.at(-1)
      if (previous && !previous.item && previous.color === color)
        previous.text += value
      else runs.push({ text: value, color })
      return
    }
    const next =
      node.nodeType === 1 && /^#[\da-f]{6}$/i.test(node.dataset.chatColor || '')
        ? node.dataset.chatColor
        : color
    for (const child of node.childNodes) visit(child, next)
  }
  visit(root, null)
  return runs
    .map(
      (run) =>
        run.item || (run.color ? wrapColor(run.text, run.color) : run.text),
    )
    .join('')
}

export function insertPlainText(root, text) {
  const selection = root.ownerDocument.getSelection()
  if (!selection?.rangeCount) return
  const range = selection.getRangeAt(0)
  if (!root.contains(range.commonAncestorContainer)) return
  const position = readEditorSelection(root)
  let remaining = position.start,
    first
  function find(node) {
    if (first) return
    if (isItem(node) || node.nodeType === 3) {
      if (remaining < size(node)) first = node
      else remaining -= size(node)
    } else for (const child of node.childNodes) find(child)
  }
  find(root)
  const anchor = range.collapsed ? range.startContainer : first
  const element = anchor?.nodeType === 1 ? anchor : anchor?.parentElement
  const color = element?.closest('[data-chat-color]')?.dataset.chatColor
  range.deleteContents()
  const node = root.ownerDocument.createTextNode(clean(text))
  let inserted = node
  if (color) {
    inserted = root.ownerDocument.createElement('span')
    inserted.dataset.chatColor = color
    inserted.style.color = color
    inserted.append(node)
  }
  range.insertNode(inserted)
  range.setStartAfter(inserted)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
}

export function selectEditorItem(root, item) {
  const range = root.ownerDocument.createRange()
  range.selectNode(item)
  const selection = root.ownerDocument.getSelection()
  selection.removeAllRanges()
  selection.addRange(range)
  return readEditorSelection(root)
}
