import { strToU8, zipSync } from 'fflate';

/**
 * PowerPoint export of slides drawn as 1920 × 1080 SVG (0.61.2, Richard: "nice to have pptx export with the things on the slide
 * as images"). Each slide becomes a 16:9 PowerPoint slide where every part is its own picture, so it can be moved or resized:
 * - each nested <svg> directly in the slide (a figure) and each element marked `data-part` (a table, a key) is a picture;
 * - the title and subtitle (`data-pptx="title"`, `"sub"`) are text boxes, so they can be edited;
 * - whatever is left (labels, rules, the logo) is one transparent picture over the whole slide, at the back.
 * Minimal Office Open XML, written by hand like the .xlsx writer: one master, one blank layout, one theme.
 */

const EMU = 6350; // per slide pixel: 1920 px = 12 192 000 EMU (13.333 in)
const SCALE = 2; // pictures at twice the slide's pixels

const esc = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // eslint-disable-next-line no-control-regex -- control characters are not allowed in XML; they are removed on purpose
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

type Pic = { png: Uint8Array; x: number; y: number; w: number; h: number; name: string };
type Txt = { text: string; x: number; y: number; w: number; h: number; size: number; bold: boolean; color: string };

/** Draws an SVG document (as text) to a PNG of w × h pixels; transparent unless `white`. */
async function toPng(xml: string, w: number, h: number, white: boolean): Promise<Uint8Array> {
  const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error('could not render a part of the slide'));
      img.src = url;
    });
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    const g = c.getContext('2d')!;
    if (white) {
      g.fillStyle = '#fff';
      g.fillRect(0, 0, c.width, c.height);
    }
    g.drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/png'));
    if (!blob) throw new Error('could not render a part of the slide');
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

const NS = 'http://www.w3.org/2000/svg';
const doc = (vb: string, w: number, h: number, inner: string) =>
  `<svg xmlns="${NS}" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="${vb}" width="${w}" height="${h}">${inner}</svg>`;
const ser = (n: Node) => new XMLSerializer().serializeToString(n);
const num = (el: Element, a: string) => parseFloat(el.getAttribute(a) ?? '0') || 0;

/** The parts of one slide: pictures (back to front) and text boxes. */
async function partsOf(svg: SVGSVGElement): Promise<{ pics: Pic[]; texts: Txt[] }> {
  const vb = svg.viewBox.baseVal,
    W = vb?.width || 1920,
    H = vb?.height || 1080,
    font = svg.getAttribute('font-family') ?? 'sans-serif';
  const pics: Pic[] = [],
    texts: Txt[] = [];
  const kids = [...svg.children];
  const figures = kids.filter((k) => k.tagName.toLowerCase() === 'svg' || k.hasAttribute('data-part'));
  for (const [i, k] of figures.entries()) {
    if (k.tagName.toLowerCase() === 'svg') {
      const x = num(k, 'x'),
        y = num(k, 'y'),
        w = num(k, 'width'),
        h = num(k, 'height'),
        c = k.cloneNode(true) as SVGSVGElement;
      for (const a of ['x', 'y']) c.removeAttribute(a);
      c.setAttribute('xmlns', NS);
      c.setAttribute('font-family', font);
      pics.push({ png: await toPng(ser(c), w * SCALE, h * SCALE, true), x, y, w, h, name: `Figure ${i + 1}` });
    } else {
      // a group drawn in slide coordinates: cut out with its own box
      const b = (k as SVGGraphicsElement).getBBox(),
        m = 8,
        x = Math.max(0, b.x - m),
        y = Math.max(0, b.y - m),
        w = Math.min(W - x, b.width + 2 * m),
        h = Math.min(H - y, b.height + 2 * m);
      const xml = doc(`${x} ${y} ${w} ${h}`, w, h, `<g font-family='${esc(font)}'>${ser(k)}</g>`);
      pics.push({
        png: await toPng(xml, w * SCALE, h * SCALE, true),
        x,
        y,
        w,
        h,
        name: k.getAttribute('data-part') || `Part ${i + 1}`,
      });
    }
  }
  // the rest, at the back: no white page (PowerPoint's own background shows), no figures, no title
  const rest = svg.cloneNode(true) as SVGSVGElement;
  const ks = [...rest.children];
  ks.forEach((k, j) => {
    const orig = kids[j];
    if (figures.includes(orig) || orig.hasAttribute('data-pptx') || (j === 0 && k.tagName.toLowerCase() === 'rect'))
      k.remove();
  });
  rest.setAttribute('xmlns', NS);
  const back = rest.children.length ? await toPng(ser(rest), W * SCALE, H * SCALE, false) : null;
  for (const k of kids) {
    const role = k.getAttribute('data-pptx');
    if (!role || !k.textContent) continue;
    const size = num(k, 'font-size') || 28,
      y = num(k, 'y');
    texts.push({
      text: k.textContent,
      x: num(k, 'x') - 8,
      y: y - size * 1.05,
      w: W - num(k, 'x') - 360,
      h: size * 1.4,
      size,
      bold: role === 'title',
      color: (k.getAttribute('fill') ?? '#15171a').replace('#', ''),
    });
  }
  return { pics: back ? [{ png: back, x: 0, y: 0, w: W, h: H, name: 'Labels' }, ...pics] : pics, texts };
}

const pic = (p: Pic, id: number, rid: string) =>
  `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${esc(p.name)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${Math.round(p.x * EMU)}" y="${Math.round(p.y * EMU)}"/><a:ext cx="${Math.round(p.w * EMU)}" cy="${Math.round(p.h * EMU)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
const txt = (t: Txt, id: number) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${t.bold ? 'Title' : 'Subtitle'}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${Math.round(t.x * EMU)}" y="${Math.round(t.y * EMU)}"/><a:ext cx="${Math.round(t.w * EMU)}" cy="${Math.round(t.h * EMU)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="none" lIns="50800" tIns="0" rIns="0" bIns="0" anchor="b"><a:noAutofit/></a:bodyPr><a:lstStyle/><a:p><a:r><a:rPr lang="en-GB" sz="${Math.round(t.size * 50)}" b="${t.bold ? 1 : 0}" dirty="0"><a:solidFill><a:srgbClr val="${esc(t.color)}"/></a:solidFill><a:latin typeface="Inter"/><a:cs typeface="Inter"/></a:rPr><a:t>${esc(t.text)}</a:t></a:r></a:p></p:txBody></p:sp>`;

const P =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rels = (items: [string, string, string][]) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items
    .map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`)
    .join('')}</Relationships>`;
const emptyTree =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

const THEME = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="PANOPTICA"><a:themeElements><a:clrScheme name="PANOPTICA"><a:dk1><a:srgbClr val="15171A"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="5F6570"/></a:dk2><a:lt2><a:srgbClr val="F4F5F7"/></a:lt2><a:accent1><a:srgbClr val="2A78D6"/></a:accent1><a:accent2><a:srgbClr val="EB6834"/></a:accent2><a:accent3><a:srgbClr val="1D7A34"/></a:accent3><a:accent4><a:srgbClr val="8E44AD"/></a:accent4><a:accent5><a:srgbClr val="D4A017"/></a:accent5><a:accent6><a:srgbClr val="D70015"/></a:accent6><a:hlink><a:srgbClr val="2A78D6"/></a:hlink><a:folHlink><a:srgbClr val="5F6570"/></a:folHlink></a:clrScheme><a:fontScheme name="PANOPTICA"><a:majorFont><a:latin typeface="Inter"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Inter"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="PANOPTICA"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;
const MASTER = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldMaster ${P}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${emptyTree}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="3200"/></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`;
const LAYOUT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout ${P} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${emptyTree}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;

/** Builds the .pptx of these slides (each a 16:9 SVG on screen) and downloads it. */
export async function slidesToPptx(slides: SVGSVGElement[], name: string) {
  const files: Record<string, Uint8Array> = {};
  const put = (path: string, s: string) => (files[path] = strToU8(s));
  let media = 0;
  for (const [n, svg] of slides.entries()) {
    const { pics, texts } = await partsOf(svg),
      rs: [string, string, string][] = [['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']];
    let id = 2,
      tree = '';
    for (const p of pics) {
      const f = `image${++media}.png`,
        rid = `rId${rs.length + 1}`;
      files[`ppt/media/${f}`] = p.png;
      rs.push([rid, 'image', `../media/${f}`]);
      tree += pic(p, id++, rid);
    }
    for (const t of texts) tree += txt(t, id++);
    put(
      `ppt/slides/slide${n + 1}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${P}><p:cSld><p:spTree>${emptyTree}${tree}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
    );
    put(`ppt/slides/_rels/slide${n + 1}.xml.rels`, rels(rs));
  }
  const ns = slides.map((_, i) => i + 1);
  put(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/><Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/><Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>${ns
      .map(
        (i) =>
          `<Override PartName="/ppt/slides/slide${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
      )
      .join('')}</Types>`,
  );
  put(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/></Relationships>`,
  );
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  put(
    'docProps/core.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(name)}</dc:title><dc:creator>PANOPTICA</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`,
  );
  put(
    'docProps/app.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>PANOPTICA</Application><Slides>${slides.length}</Slides></Properties>`,
  );
  put(
    'ppt/presentation.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation ${P} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${ns
      .map((i) => `<p:sldId id="${255 + i}" r:id="rId${i + 1}"/>`)
      .join(
        '',
      )}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:defaultTextStyle></p:presentation>`,
  );
  const n = slides.length;
  put(
    'ppt/_rels/presentation.xml.rels',
    rels([
      ['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'],
      ...ns.map((i): [string, string, string] => [`rId${i + 1}`, 'slide', `slides/slide${i}.xml`]),
      [`rId${n + 2}`, 'theme', 'theme/theme1.xml'],
      [`rId${n + 3}`, 'presProps', 'presProps.xml'],
      [`rId${n + 4}`, 'viewProps', 'viewProps.xml'],
      [`rId${n + 5}`, 'tableStyles', 'tableStyles.xml'],
    ]),
  );
  put('ppt/presProps.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentationPr ${P}/>`);
  put(
    'ppt/viewProps.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:viewPr ${P}><p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr><p:gridSpacing cx="76200" cy="76200"/></p:viewPr>`,
  );
  put(
    'ppt/tableStyles.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`,
  );
  put('ppt/slideMasters/slideMaster1.xml', MASTER);
  put(
    'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    rels([
      ['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'],
      ['rId2', 'theme', '../theme/theme1.xml'],
    ]),
  );
  put('ppt/slideLayouts/slideLayout1.xml', LAYOUT);
  put(
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]),
  );
  put('ppt/theme/theme1.xml', THEME);
  const zip = zipSync(files, { level: 6 }),
    blob = new Blob([zip as BlobPart], {
      type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    });
  const a = document.createElement('a'),
    u = URL.createObjectURL(blob);
  a.href = u;
  a.download = `${name}.pptx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 2000);
}
