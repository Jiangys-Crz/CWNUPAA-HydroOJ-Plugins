const { parseDocument, DomUtils } = require('htmlparser2');
const { FindTeX } = require('mathjax-full/js/input/tex/FindTeX.js');
const { renderPng } = require('./render-png');

const finder = new FindTeX({
    inlineMath: [['$', '$'], ['\\(', '\\)']],
    displayMath: [['$$', '$$'], ['\\[', '\\]']],
    processEnvironments: true,
    processEscapes: true,
    processRefs: false,
});
const skipTags = new Set(['pre', 'code', 'script', 'style', 'textarea', 'svg', 'math', 'noscript']);
const escapeHtml = (value) => value.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

function replaceProblemMath(html, { dark = false, htmlStatement = false } = {}) {
    if (!html.includes('problem-description')) return html;

    const root = parseDocument(html, { withStartIndices: true, withEndIndices: true });
    const statement = DomUtils.findOne((node) => node.attribs['data-fragment-id'] === 'problem-description', root.children);
    if (!statement) return html;
    const replacements = [];
    let attempts = 200;
    let remainingBytes = 2 * 1024 * 1024;

    function imageTag(tex, display) {
        if (attempts <= 0 || remainingBytes <= 0) return null;
        attempts--;
        const image = renderPng(tex, display, dark);
        if (!image || image.uri.length > remainingBytes) return null;
        remainingBytes -= image.uri.length;
        const style = `width:${image.width}em;height:${image.height}em;max-width:none;vertical-align:${-image.baseline}em`;
        const tag = `<img class="problem-latex-image" src="${image.uri}" alt="${escapeHtml(tex.trim())}" style="${style}">`;
        return display ? `<span style="display:block;text-align:center;overflow:auto;margin:0.8em 0">${tag}</span>` : tag;
    }

    function visit(node) {
        if (attempts <= 0 || remainingBytes <= 0) return;
        if (node.type === 'text') {
            const text = node.data;
            if (text.length > 65536 || !/\$|\\(?:\(|\[|begin)/.test(text)) return;
            let result = '';
            let previous = 0;
            for (const match of finder.findMath([text])) {
                if (typeof match.display !== 'boolean') continue;
                // Short Markdown dollar math already has a KaTeX annotation. Decoded
                // text can also contain literal dollars escaped in the Markdown source.
                if (!htmlStatement && match.open.startsWith('$') && match.math.length <= 50) continue;
                const tag = imageTag(match.math, match.display);
                if (!tag) continue;
                result += escapeHtml(text.slice(previous, match.start.n)) + tag;
                previous = match.end.n;
            }
            if (previous) replacements.push([node.startIndex, node.endIndex + 1, result + escapeHtml(text.slice(previous))]);
            return;
        }
        if (!DomUtils.isTag(node) || skipTags.has(node.name)) return;
        const classes = (node.attribs.class || '').split(/\s+/);
        const display = classes.includes('katex-display');
        if (display || classes.includes('katex')) {
            const annotation = DomUtils.findOne(
                (child) => child.name === 'annotation' && child.attribs.encoding === 'application/x-tex',
                node.children,
            );
            const tag = annotation && imageTag(DomUtils.textContent(annotation), display);
            if (tag) replacements.push([node.startIndex, node.endIndex + 1, tag]);
            return;
        }
        for (const child of node.children) visit(child);
    }

    for (const node of statement.children) visit(node);

    let result = '';
    let previous = 0;
    for (const [start, end, replacement] of replacements) {
        result += html.slice(previous, start) + replacement;
        previous = end;
    }
    return result + html.slice(previous);
}

module.exports = { replaceProblemMath };
