import MarkdownIt from "markdown-it";

// Never run upstream HTML or fetch remote images inside the admin panel.
const md = new MarkdownIt({ html: false, linkify: true });
// A Chinese sentence ending in a bare domain can look like a different IDN.
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });
const escape = md.utils.escapeHtml;
function address(value, source) {
  try {
    const url = new URL(value, source);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}
md.renderer.rules.link_open = (tokens, i, options, env) => {
  const target = address(tokens[i].attrGet("href"), env.url);
  return target
    ? '<a target="_blank" rel="noopener noreferrer" href="' +
        escape(target) +
        '">'
    : "<a>";
};
md.renderer.rules.image = (tokens, i, options, env) => {
  const target = address(tokens[i].attrGet("src"), env.url);
  const label = escape(tokens[i].content || "查看图片");
  return target
    ? '<a target="_blank" rel="noopener noreferrer" href="' +
        escape(target) +
        '">' +
        label +
        " ↗</a>"
    : label;
};
md.renderer.rules.table_open = () => '<div class="apm-table"><table>';
md.renderer.rules.table_close = () => "</table></div>";
md.renderer.rules.fence = md.renderer.rules.code_block = (tokens, i) => {
  const token = tokens[i];
  return (
    '<div class="apm-code"><div><span>' +
    escape(token.info.trim().split(/\s/)[0] || "TEXT") +
    '</span><button type="button" data-copy>复制</button></div><pre><code>' +
    escape(token.content) +
    "</code></pre></div>"
  );
};
export function renderDocument(doc) {
  const env = { url: doc.url };
  const tokens = md.parse(doc.markdown, env);
  const headings = [];
  for (const [index, t] of tokens.entries()) {
    if (t.type !== "heading_open" || t.level || !["h1", "h2"].includes(t.tag))
      continue;
    const label = tokens[index + 1].content.replace(/[*_`]/g, "");
    t.attrSet("data-heading", String(headings.length));
    headings.push(label);
  }
  return { html: md.renderer.render(tokens, md.options, env), headings };
}
