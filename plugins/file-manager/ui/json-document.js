export const jsonType = (value) =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
export const pointer = (path) =>
  path.length
    ? "/" +
      path
        .map((key) => String(key).replaceAll("~", "~0").replaceAll("/", "~1"))
        .join("/")
    : "";
const own = (object, key) => object != null && Object.hasOwn(object, key);
export function readPath(value, path) {
  for (const key of path) {
    if (!own(value, key)) return { exists: false };
    value = value[key];
  }
  return { exists: true, value };
}
function decimal(token) {
  let [mantissa, exponent = "0"] = token.toLowerCase().split("e");
  const negative = mantissa.startsWith("-");
  if (negative) mantissa = mantissa.slice(1);
  const [integer, fraction = ""] = mantissa.split(".");
  let digits = (integer + fraction).replace(/^0+/, "");
  if (!digits) return "0";
  let scale = Number(exponent) - fraction.length;
  while (digits.endsWith("0")) {
    digits = digits.slice(0, -1);
    scale++;
  }
  return (negative ? "-" : "") + digits + "e" + scale;
}
// JSON.parse supplies syntax errors; this pass detects values a form cannot round-trip.
export function parseDocument(text, { locateNumbers = false } = {}) {
  const source = String(text).replace(/^\uFEFF/, "");
  let value;
  try {
    value = JSON.parse(source);
  } catch {
    return { error: "JSON 格式有误，请在原始 JSON 中修复后再打开配置视图。" };
  }
  const numberRanges = Object.create(null),
    offset = String(text).startsWith("\uFEFF") ? 1 : 0;
  let index = 0,
    nodes = 0;
  function spaces() {
    while (/\s/.test(source[index] || "") && index < source.length) index++;
  }
  function string() {
    const start = index++;
    while (index < source.length) {
      if (source[index] === "\\") {
        index += 2;
        continue;
      }
      if (source[index++] === '"') break;
    }
    return JSON.parse(source.slice(start, index));
  }
  function scan(depth = 0, path = []) {
    spaces();
    if (depth > 60) throw Error("JSON 嵌套层级过深，请使用原始 JSON 编辑。");
    if (++nodes > 50000) throw Error("JSON 项目过多，请使用原始 JSON 编辑。");
    const ch = source[index];
    if (ch === '"') {
      string();
      return;
    }
    if (ch === "{" || ch === "[") {
      const object = ch === "{",
        end = object ? "}" : "]",
        keys = new Set();
      index++;
      spaces();
      let key = 0;
      while (source[index] !== end) {
        if (object) {
          key = string();
          if (keys.has(key))
            throw Error(
              "JSON 含重复字段，配置视图无法保留，请使用原始 JSON 编辑。",
            );
          keys.add(key);
          spaces();
          index++;
        }
        scan(depth + 1, locateNumbers ? [...path, key] : []);
        if (!object) key++;
        spaces();
        if (source[index] === ",") {
          index++;
          spaces();
        } else break;
      }
      index++;
      return;
    }
    const token = source
      .slice(index)
      .match(/^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/)[0];
    index += token.length;
    if (!/^(true|false|null)$/.test(token)) {
      if (locateNumbers)
        numberRanges[pointer(path)] = [
          index - token.length + offset,
          index + offset,
        ];
      const number = Number(token);
      if (
        !Number.isFinite(number) ||
        Object.is(number, -0) ||
        (Number.isInteger(number) && !Number.isSafeInteger(number)) ||
        decimal(token) !== decimal(String(number))
      )
        throw Error(
          "JSON 含超出表单精度范围的数字，请使用原始 JSON 编辑，以保留原值。",
        );
    }
  }
  try {
    scan();
    return locateNumbers ? { value, numberRanges } : { value };
  } catch (error) {
    return { error: error.message };
  }
}
// Replace numeric tokens as text, including drafts JavaScript cannot represent exactly.
export function numberDraftDocument(text, pending) {
  const parsed = parseDocument(text, { locateNumbers: true });
  if (parsed.error) throw Error(parsed.error);
  const replacements = Object.entries(pending)
    .filter(([, item]) => item.error)
    .map(([path, item]) => {
      const range = parsed.numberRanges[path];
      if (!range) throw Error("数字字段已变化，请检查输入后重试。");
      return { start: range[0], end: range[1], text: item.text };
    })
    .sort((a, b) => b.start - a.start);
  for (const item of replacements)
    text = text.slice(0, item.start) + item.text + text.slice(item.end);
  return text;
}
export function serializeDocument(value, source = "") {
  const indent = source.match(/\n([\t ]+)"/)?.[1] || "  ",
    newline = source.includes("\r\n") ? "\r\n" : "\n";
  const text = JSON.stringify(value, null, indent.slice(0, 10));
  return (
    (source.startsWith("\uFEFF") ? "\uFEFF" : "") +
    text.replaceAll("\n", newline) +
    (source.endsWith("\n") ? newline : "")
  );
}
export function changeDocument(value, operation) {
  const result = JSON.parse(JSON.stringify(value));
  const { path = [], kind = "set" } = operation;
  if (!path.length && kind === "set") return operation.value;
  const target = readPath(result, path.slice(0, -1));
  if (!target.exists) throw Error("字段已变化，请重新操作。");
  const container = target.value,
    key = path.at(-1);
  if (kind === "delete") {
    if (Array.isArray(container)) container.splice(Number(key), 1);
    else delete container[key];
  } else if (kind === "move") {
    if (!Array.isArray(container)) throw Error("只有数组项目可以调整顺序");
    const next = Number(key) + operation.delta;
    if (next >= 0 && next < container.length)
      container.splice(next, 0, container.splice(Number(key), 1)[0]);
  } else {
    if (kind === "add" && own(container, key)) throw Error("已存在同名字段");
    Object.defineProperty(container, key, {
      value: operation.value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return result;
}
export function emptyValue(type, sample, hint = {}) {
  if (own(hint, "default")) return JSON.parse(JSON.stringify(hint.default));
  if (type === "null") return null;
  return (
    {
      string: "",
      number: 0,
      boolean: false,
      null: null,
      array: [],
      object: {},
    }[type] ?? ""
  );
}
export function numberInput(text, hint = {}) {
  const input = String(text).trim(),
    value = Number(input);
  if (
    !input ||
    !/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(input) ||
    !Number.isFinite(value)
  )
    return { error: "请输入有效数字" };
  if (
    Object.is(value, -0) ||
    (Number.isInteger(value) && !Number.isSafeInteger(value)) ||
    decimal(input) !== decimal(String(value))
  )
    return { error: "数字超出精度范围，请使用原始 JSON 编辑" };
  if (hint.min !== undefined && value < hint.min)
    return { error: "不能小于 " + hint.min };
  if (hint.max !== undefined && value > hint.max)
    return { error: "不能大于 " + hint.max };
  return { value };
}
export function matchesField(value, label, query, depth = 0) {
  if (!query || String(label).toLowerCase().includes(query)) return true;
  if (depth > 60 || value === null || typeof value !== "object") return false;
  return Object.entries(value).some(([key, child]) =>
    matchesField(child, key, query, depth + 1),
  );
}
