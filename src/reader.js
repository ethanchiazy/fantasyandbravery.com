// The pages readers see, in the look of Desk Wāpuro E-ink: pure black on pure white, the system's own Japanese
// gothic font (Hiragino Sans on Apple devices), thin bars with a 1 px rule, a narrow column, tall lines.
// No outside requests at all: no web fonts, no trackers.

export const FACE =
  '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic UI", "Yu Gothic", "Meiryo", "Noto Sans CJK JP", "Noto Sans JP", system-ui, sans-serif';

export function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const CSS = `
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:#fff;color:#000;font-family:${FACE};font-weight:400;min-height:100vh;min-height:100dvh;display:flex;flex-direction:column}
a{color:#000}
::selection{background:#000;color:#fff}
.bar{display:flex;justify-content:space-between;align-items:center;gap:12px;min-height:40px;padding:0 16px;font-size:12px}
header.bar{border-bottom:1px solid #000}
footer.bar{border-top:1px solid #000;margin-top:auto}
.bar a{display:flex;align-items:center;min-height:40px;text-decoration:none}
main{width:100%;max-width:620px;margin:0 auto;padding:56px 28px 48px}
h1{margin:0;text-align:center;font-size:26px;font-weight:400;letter-spacing:.01em;line-height:1.4}
.by{margin:10px 0 0;text-align:center;font-size:14px}
.rule{margin-top:22px;border-top:1px solid #000}
.blurb{margin:18px 0 0;font-size:15px;line-height:1.8}
.toc{margin:24px 0 0;padding:0;list-style:none}
.toc a,.toc .soon{display:flex;align-items:baseline;min-height:44px;padding:10px 0;text-decoration:none}
.toc .n{width:28px;font-size:14px;flex:none}
.toc .t{font-size:17px;line-height:1.5}
.toc .dots{flex:1;align-self:flex-end;margin:0 8px 7px;border-bottom:2px dotted #000;min-width:16px}
.toc .d{font-size:13px;flex:none}
.toc .soon{padding:8px 6px;margin:4px -6px 0;border:2px solid #000}
.empty{margin:28px 0 0;font-size:15px;line-height:1.8}
.label{margin:0;text-align:center;font-size:13px;letter-spacing:.12em}
.chapter h1{margin-top:10px;font-size:22px}
.text{margin-top:30px;font-size:18px;line-height:2}
.text p{margin:0 0 1.2em}
.text .break{text-align:center;margin:0 0 1.2em}
.end{margin:8px 0 0;font-size:14px}
.next{margin-top:36px;display:block;padding:3px;border:1px solid #000;text-decoration:none}
.next>span{display:flex;flex-direction:column;border:1px solid #000}
.next .h{padding:6px 0;text-align:center;font-size:12px;border-bottom:1px solid #000}
.next .b{padding:16px 18px;font-size:17px;line-height:1.5}
.back{margin-top:18px;display:flex;justify-content:center;align-items:center;min-height:44px;font-size:13px}
.k{display:inline-block;padding:1px 5px;border:1px solid #000;font-size:12px;line-height:16px;margin-right:6px}
.keys{display:flex;gap:16px;align-items:center}
@media (min-width:760px){.text{font-size:20px;line-height:38px}.chapter h1{font-size:24px}}
`;

function shell({ title, description, body, nonce, script, canonical }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${esc(title)}</title>
${description ? `<meta name="description" content="${esc(description)}">` : ""}
${canonical ? `<link rel="canonical" href="${esc(canonical)}">` : ""}
<link rel="icon" href="data:,">
<style>${CSS}</style>
</head>
<body>
${body}
${script ? `<script nonce="${nonce}">${script}</script>` : ""}
</body>
</html>`;
}

const shortDate = (iso) =>
  iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Singapore" }) : "";
const longDate = (iso) =>
  iso
    ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Singapore" })
    : "";

/** The chapter's words as paragraphs: each line is a paragraph; a line of only * # ~ or - is a scene break. */
export function paragraphs(text) {
  const out = [];
  for (const raw of String(text || "").replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (/^[*#~\-–—⁂\s]+$/.test(line) && line.replace(/\s/g, "").length >= 1 && line.length <= 12)
      out.push(`<p class="break" aria-label="Scene break">⁂</p>`);
    else out.push(`<p>${esc(line)}</p>`);
  }
  return out.join("\n");
}

export function contents(site, chapters, writingNext) {
  const items = chapters
    .map(
      (c) => `<li><a href="/chapter/${c.num}"><span class="n">${c.num}</span><span class="t">${esc(c.title || "Chapter " + c.num)}</span><span class="dots" aria-hidden="true"></span><span class="d">${esc(shortDate(c.published_at))}</span></a></li>`,
    )
    .join("\n");
  const last = chapters.length ? chapters[chapters.length - 1].num : 0;
  const soon = writingNext
    ? `<li><span class="soon"><span class="n">${last + 1}</span><span class="t">Being written</span><span class="dots" aria-hidden="true"></span><span class="d">soon</span></span></li>`
    : "";
  const body = `<header class="bar"><span>${esc(site.domain)}</span><span>${chapters.length} chapter${chapters.length === 1 ? "" : "s"}</span></header>
<main>
<h1>${esc(site.title)}</h1>
<p class="by">by ${esc(site.author)}</p>
<div class="rule"></div>
${site.blurb ? `<p class="blurb">${esc(site.blurb)}</p>` : ""}
${chapters.length || soon ? `<nav aria-label="Chapters"><ol class="toc">${items}${soon}</ol></nav>` : `<p class="empty">The first chapter is on its way.</p>`}
</main>
<footer class="bar" style="justify-content:center"><span>Written by a human · no AI</span></footer>`;
  return shell({
    title: site.title,
    description: site.blurb || `${site.title}, a novel by ${site.author}.`,
    canonical: `https://${site.domain}/`,
    body,
  });
}

export function chapter(site, c, prev, next, total, nonce) {
  const label = `Chapter ${c.num}`;
  const nextBox = next
    ? `<a class="next" href="/chapter/${next.num}"><span><span class="h">Next</span><span class="b">${next.num} · ${esc(next.title || "Chapter " + next.num)}</span></span></a>`
    : "";
  const body = `<header class="bar"><a href="/">&#8592; Contents</a><span>${c.num} / ${total}</span></header>
<main class="chapter">
<article>
<p class="label">${esc(label.toUpperCase())}</p>
<h1>${esc(c.title || label)}</h1>
<div class="rule"></div>
<div class="text">
${paragraphs(c.body)}
</div>
<p class="end">[END]</p>
</article>
${nextBox}
<a class="back" href="/">All chapters</a>
</main>
<footer class="bar"><span class="keys">${prev ? `<a href="/chapter/${prev.num}"><span class="k">&#8592;</span>Previous</a>` : ""}${next ? `<a href="/chapter/${next.num}"><span class="k">&#8594;</span>Next</a>` : ""}</span><span>${esc(longDate(c.pub_updated_at || c.published_at))}</span></footer>`;
  const script = `document.addEventListener("keydown",function(e){if(e.metaKey||e.ctrlKey||e.altKey)return;var t=e.target&&e.target.tagName;if(t==="INPUT"||t==="TEXTAREA")return;${
    prev ? `if(e.key==="ArrowLeft")location.href="/chapter/${prev.num}";` : ""
  }${next ? `if(e.key==="ArrowRight")location.href="/chapter/${next.num}";` : ""}});`;
  return shell({
    title: `${c.title || label} · ${site.title}`,
    description: `${label} of ${site.title}, a novel by ${site.author}.`,
    canonical: `https://${site.domain}/chapter/${c.num}`,
    body,
    nonce,
    script: prev || next ? script : "",
  });
}

export function notFound(site) {
  const body = `<header class="bar"><a href="/">&#8592; Contents</a><span></span></header>
<main><h1>Not here</h1><div class="rule"></div><p class="empty">This page doesn't exist, or the chapter isn't out yet.</p><a class="back" href="/">All chapters</a></main>
<footer class="bar" style="justify-content:center"><span>${esc(site.title)}</span></footer>`;
  return shell({ title: `Not found · ${site.title}`, body });
}
