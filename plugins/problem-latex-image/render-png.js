const { Resvg } = require('@resvg/resvg-js');
const { liteAdaptor } = require('mathjax-full/js/adaptors/liteAdaptor.js');
const { RegisterHTMLHandler } = require('mathjax-full/js/handlers/html.js');
const { TeX } = require('mathjax-full/js/input/tex.js');
const { mathjax } = require('mathjax-full/js/mathjax.js');
const { SVG } = require('mathjax-full/js/output/svg.js');

require('mathjax-full/js/input/tex/ams/AmsConfiguration.js');
require('mathjax-full/js/input/tex/amscd/AmsCdConfiguration.js');
require('mathjax-full/js/input/tex/boldsymbol/BoldsymbolConfiguration.js');
require('mathjax-full/js/input/tex/cancel/CancelConfiguration.js');
require('mathjax-full/js/input/tex/color/ColorConfiguration.js');
require('mathjax-full/js/input/tex/mathtools/MathtoolsConfiguration.js');

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);

const maxLength = 4096;
const input = new TeX({
    packages: ['base', 'ams', 'amscd', 'boldsymbol', 'cancel', 'color', 'mathtools'],
    maxBuffer: maxLength,
    maxMacros: 300,
    formatError: (_, error) => { throw error; },
});
const document = mathjax.document('', { InputJax: input, OutputJax: new SVG({ fontCache: 'none' }) });

const cache = new Map();
const cacheLimit = 8 * 1024 * 1024;
let cacheSize = 0;

function renderPng(tex, display, dark) {
    tex = tex.trim();
    if (!tex || tex.length > maxLength) return null;
    const key = JSON.stringify([tex, display, dark]);
    if (cache.has(key)) {
        const hit = cache.get(key);
        cache.delete(key);
        cache.set(key, hit);
        return hit.image;
    }

    let image = null;
    try {
        input.reset();
        const svg = adaptor.firstChild(document.convert(tex, { display }));
        const [, top, unitsWide, unitsHigh] = adaptor.getAttribute(svg, 'viewBox').split(/\s+/).map(Number);
        const width = Math.ceil(unitsWide * 32 / 1000);
        const height = Math.ceil(unitsHigh * 32 / 1000);
        if (width > 0 && height > 0 && width <= 8192 && height <= 2048 && width * height <= 1024 * 1024) {
            adaptor.setAttribute(svg, 'width', String(width));
            adaptor.setAttribute(svg, 'height', String(height));
            adaptor.setAttribute(svg, 'color', dark ? '#eeeeee' : '#222222');
            const svgMarkup = adaptor.outerHTML(svg);
            const png = new Resvg(svgMarkup, {
                font: { loadSystemFonts: svgMarkup.includes('<text') },
            }).render().asPng();
            if (png.length <= 128 * 1024) {
                image = {
                    uri: 'data:image/png;base64,' + png.toString('base64'),
                    width: Number((unitsWide / 1000).toFixed(4)),
                    height: Number((unitsHigh / 1000).toFixed(4)),
                    baseline: Number(((top + unitsHigh) / 1000).toFixed(4)),
                };
            }
        }
    } catch {
        // Invalid or unsupported TeX keeps its original representation.
    }

    const bytes = 128 + key.length * 2 + (image?.uri.length || 0) * 2;
    while (cacheSize + bytes > cacheLimit) {
        const oldest = cache.keys().next().value;
        cacheSize -= cache.get(oldest).bytes;
        cache.delete(oldest);
    }
    cache.set(key, { image, bytes });
    cacheSize += bytes;
    return image;
}

module.exports = { renderPng };
