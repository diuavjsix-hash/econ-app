import { rangeField, numberField, RangeControl, NumberControl } from '/src/ui/controls.js';
import { createViewport, toScreen } from '/src/graph/viewport.js';
const passed = [], errors = [];
const check = (condition, name) => { if (!condition) throw Error(name); passed.push(name); };
window.addEventListener('error', e => errors.push(e.message));
window.addEventListener('unhandledrejection', e => errors.push(String(e.reason)));
const wait = async (fn, name) => {
  const end = performance.now() + 10000;
  while (performance.now() < end) { const value = fn(); if (value) return value; await new Promise(r => setTimeout(r, 30)); }
  throw Error(`Timed out: ${name}`);
};
async function frame(src, width, height) {
  const el = document.createElement('iframe'); el.style.width = `${width}px`; el.style.height = `${height}px`;
  const loaded = new Promise((resolve, reject) => { el.onload = resolve; el.onerror = reject; });
  el.src = src; document.body.append(el); await loaded; return el;
}
function input(doc, id, value) {
  const field = doc.getElementById(id); field.focus(); field.value = String(value);
  field.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true })); field.blur();
}
function exported(doc) {
  doc.getElementById('export-json').click();
  const result = JSON.parse(doc.getElementById('json-output').value); doc.getElementById('close-json').click();
  // Most checks read one graph: spread the active diagram's fields over the document.
  return { ...result, ...result.diagrams.find(diagram => diagram.id === result.activeDiagramId) };
}
async function appSmoke(width, height) {
  const el = await frame('/', width, height), doc = el.contentDocument, win = el.contentWindow, size = `${width}x${height}`;
  win.addEventListener('error', e => errors.push(`${size}: ${e.message}`));
  await wait(() => doc.querySelector('#quadrant-dialog[open]'), 'app startup');
  check(win.innerWidth===width,`${size}: real iframe viewport matches the responsive test size`);
  doc.querySelector('[data-quadrants="edgeworth"]').click(); doc.getElementById('apply-workspace').click();
  check(doc.querySelector('[aria-label="B 좌표축"]'), `${size}: Edgeworth format starts with both origins`);
  // The line tool: choose the kind first, then two clicks or one drag.
  const lineSvg = doc.querySelector('.graph-svg');
  lineSvg.setPointerCapture = () => {}; lineSvg.hasPointerCapture = () => false; lineSvg.releasePointerCapture = () => {};
  const linePointer = (p, type, flags = {}) => { const r = lineSvg.getBoundingClientRect(), v = createViewport(r.width, r.height, 'edgeworth', { boxSize: { width: 10, height: 8 } }), s = toScreen(p, v);
    lineSvg.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 93, pointerType: 'mouse', button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: r.left + s.x, clientY: r.top + s.y, ...flags })); };
  const lineTap = (p, flags) => { linePointer(p, 'pointerdown', flags); linePointer(p, 'pointerup', flags); };
  const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < 0.05;
  doc.getElementById('line-tool').click();
  check(!doc.getElementById('line-options').hidden && doc.getElementById('line-tool').getAttribute('aria-pressed') === 'true', `${size}: the line button opens the line tool and its kind/style options`);
  doc.querySelector('#line-options [data-line-kind="segment"]').click();
  check(doc.querySelector('#line-options [data-line-kind="segment"]').getAttribute('aria-pressed') === 'true', `${size}: the chosen kind is shown before drawing`);
  lineTap({ x: 2, y: 2 }, { altKey: true });
  check(exported(doc).lines.length === 0 && doc.querySelector('.line-draft-start'), `${size}: the first click marks the start and waits`);
  lineTap({ x: 6, y: 5 }, { altKey: true });
  let drawn = exported(doc).lines;
  check(drawn.length === 1 && drawn[0].segment && near(drawn[0].segment.start, { x: 2, y: 2 }) && near(drawn[0].segment.end, { x: 6, y: 5 }), `${size}: the second click finishes a segment between the two points`);
  check(doc.getElementById('hand-tool').getAttribute('aria-pressed') === 'true' && !doc.getElementById('line-settings').hidden
    && doc.querySelector('#line-shape-selected [data-line-kind="segment"]').getAttribute('aria-pressed') === 'true', `${size}: drawing returns to selection with the new segment selected`);
  doc.getElementById('line-tool').click();
  check(doc.querySelector('#line-options [data-line-kind="segment"]').getAttribute('aria-pressed') === 'true', `${size}: the tool remembers the last kind`);
  doc.querySelector('#line-options [data-line-kind="line"]').click(); doc.querySelector('#line-options [data-line-style="dashed"]').click();
  linePointer({ x: 1, y: 7 }, 'pointerdown', { altKey: true }); linePointer({ x: 5, y: 7.3 }, 'pointermove', { altKey: true, shiftKey: true }); linePointer({ x: 5, y: 7.3 }, 'pointerup', { altKey: true, shiftKey: true });
  drawn = exported(doc).lines;
  check(drawn.length === 2 && drawn[1].slope === 0 && !drawn[1].extent && drawn[1].style === 'dashed', `${size}: one drag draws a full dashed line; Shift keeps it horizontal`);
  doc.getElementById('undo-action').click(); check(exported(doc).lines.length === 1, `${size}: each drawn line is one undo step`);
  doc.getElementById('line-tool').click(); doc.querySelector('#line-options [data-line-style="solid"]').click();
  doc.getElementById('finish-tool').click();
  check(!doc.getElementById('dashed-tool'), `${size}: the separate dashed tool button is gone`);
  doc.querySelector('.graph-line .line-hit').dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  check(!doc.getElementById('line-settings').hidden && doc.querySelector('#line-shape-selected [data-line-kind="segment"]').getAttribute('aria-pressed') === 'true', `${size}: the selected line shows its kind with the same buttons`);
  doc.querySelector('#line-shape-selected [data-line-kind="ray"]').click();
  drawn = exported(doc).lines; check(drawn[0].extent[0] !== null && drawn[0].extent[1] === null, `${size}: a segment becomes a ray from its first point`);
  doc.querySelector('#line-shape-selected [data-line-kind="line"]').click(); check(!exported(doc).lines[0].extent, `${size}: and extends to a full line`);
  doc.querySelector('#line-shape-selected [data-line-kind="segment"]').click(); check(exported(doc).lines[0].segment, `${size}: a full line becomes a visible segment`);
  input(doc, 'slope-input', -1);
  const line = exported(doc).lines[0]; check(line.slope === -1, `${size}: line numeric edit uses its existing schema`);
  input(doc, 'slope-input', ''); check(exported(doc).lines[0].slope === -1, `${size}: shared numeric validation rejects an empty slope without changing geometry`);
  input(doc, 'slope-input', 0); check(exported(doc).lines[0].slope === 0, `${size}: shared numeric validation accepts a zero slope`);
  doc.querySelector('#line-shape-selected [data-line-style="dashed"]').click();
  check(exported(doc).lines[0].style === 'dashed' && doc.querySelector('.graph-line.is-dashed'), `${size}: the line inspector switches the same line to dashed`);
  doc.querySelector('#line-shape-selected [data-line-style="solid"]').click(); check(exported(doc).lines[0].style === 'solid' && !doc.querySelector('.graph-line.is-dashed'), `${size}: and back to solid`);
  doc.getElementById('sketch-tool').click(); doc.querySelector('[data-add-indifference="ppc"]').click();
  check(doc.querySelector('#ppc-radii:not([hidden])'), `${size}: PPC inspector renders shared fields`);
  input(doc, 'object-name', '공통 편집'); input(doc, 'ppc-radius-x', 6);
  let json = exported(doc); check(Math.abs(json.curves[0].geometry.radii.x - 6) < 1e-8 && json.curves[0].name === '공통 편집', `${size}: shared numeric/name controls preserve edits`);
  const shape = doc.getElementById('indifference-shape'); input(doc, 'indifference-shape', Number(shape.value) + 1);
  json = exported(doc); check(json.curves[0].geometry.radii.y / json.curves[0].geometry.radii.x > 0, `${size}: shared range updates analytic geometry`);
  const handle = doc.querySelector('[data-action="ppc-x"]');
  handle.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  const edited = exported(doc); check(edited.curves[0].anchor.x > json.curves[0].anchor.x, `${size}: registered endpoint keyboard controller edits only the selected radius`);
  doc.getElementById('duplicate-tool').click(); doc.getElementById('duplicate-action').click(); doc.getElementById('finish-tool').click();
  check(exported(doc).curves.length === 2, `${size}: duplicate uses shared model behavior`);
  doc.getElementById('undo-action').click(); check(exported(doc).curves.length === 1, `${size}: duplicate undo stays one history step`);
  doc.getElementById('redo-action').click(); check(exported(doc).curves.length === 2, `${size}: redo restores independent geometry`);
  check(doc.querySelectorAll('.graph-curve .line-hit').length === 2 && doc.querySelectorAll('.graph-line .line-hit').length === 1, `${size}: shared renderer exposes matching hit areas`);
  check(['creation-inspector','operation-inspector','selection-inspector','multi-selection-inspector'].filter(id=>!doc.getElementById(id).hidden).length===1,`${size}: only one task inspector is active`);
  check(doc.documentElement.scrollWidth <= doc.documentElement.clientWidth + 1, `${size}: document has no horizontal overflow`);
  const ids = [...doc.querySelectorAll('[id]')].map(n => n.id); check(new Set(ids).size === ids.length, `${size}: shared components generate unique IDs`);
  for (const id of ['ppc-radius-x', 'ppc-radius-y', 'indifference-shape', 'bend-slider', 'sketch-left', 'sketch-right']) {
    check(doc.querySelector(`label[for="${id}"]`), `${size}: ${id} has an associated label`);
  }
  doc.getElementById('sketch-tool').click();
  const svg=doc.querySelector('.graph-svg'),r=svg.getBoundingClientRect(),v=createViewport(r.width,r.height,'edgeworth',{boxSize:{width:10,height:8}});
  svg.setPointerCapture=()=>{};svg.hasPointerCapture=()=>false;svg.releasePointerCapture=()=>{};
  for(const p of [{x:1,y:6},{x:4,y:2},{x:7,y:6},{x:7,y:6}]) {
    const s=toScreen(p,v);
    for(const type of ['pointerdown','pointerup'])svg.dispatchEvent(new win.PointerEvent(type,{bubbles:true,cancelable:true,pointerId:94,pointerType:'mouse',button:0,buttons:type==='pointerup'?0:1,clientX:r.left+s.x,clientY:r.top+s.y,altKey:true}));
  }
  doc.getElementById('finish-tool').click();
  const minimum=doc.getElementById('sketch-minimum');check(minimum.type==='checkbox'&&!minimum.checked,`${size}: minimum has only a display toggle`);
  minimum.click();const shown=exported(doc);
  check(shown.sketches.length===1&&shown.sketches[0].showMinimum&&shown.points.length===0&&doc.querySelectorAll('[data-minimum-for]').length===1,`${size}: minimum toggle stores display without generating point/line objects`);
  check(doc.getElementById('point-settings').hidden&&doc.getElementById('binding-settings').hidden,`${size}: minimum display exposes no point-following or binding actions`);
  minimum.click();check(!doc.querySelector('[data-minimum-for]'),`${size}: checkbox turns the display off`);
  // Through points: a double press on the selected curve adds one, dragging it reshapes, a double press on it removes it.
  const press=(node,p,type='pointerdown',flags={})=>{const r=svg.getBoundingClientRect(),v=createViewport(r.width,r.height,'edgeworth',{boxSize:{width:10,height:8}}),s=toScreen(p,v);node.dispatchEvent(new win.PointerEvent(type,{bubbles:true,cancelable:true,pointerId:95,pointerType:'mouse',button:0,buttons:type==='pointerup'?0:1,clientX:r.left+s.x,clientY:r.top+s.y,...flags}));};
  const click=(selector,p)=>{press(doc.querySelector(selector),p);press(svg,p,'pointerup');};
  click('.graph-sketch .line-hit',{x:2,y:3});click('.graph-sketch .line-hit',{x:2,y:3});
  let curveJson=exported(doc).sketches[0];
  check(curveJson.through?.length===1&&Math.hypot(curveJson.through[0].point.x-2,curveJson.through[0].point.y-3)<0.05&&doc.querySelector('[data-action="sketch-point:p1"]')&&doc.querySelector('[data-action="sketch-tangent:p1"]'),`${size}: a double press on the selected free curve adds a through point with its own handles`);
  press(doc.querySelector('[data-action="sketch-point:p1"]'),curveJson.through[0].point);press(svg,{x:2.4,y:1},'pointermove',{altKey:true});press(svg,{x:2.4,y:1},'pointerup',{altKey:true});
  curveJson=exported(doc).sketches[0];
  check(Math.hypot(curveJson.through[0].point.x-2.4,curveJson.through[0].point.y-1)<0.05&&curveJson.geometry.controlPoints.some(piece=>Math.hypot(piece[2].x-curveJson.through[0].point.x,piece[2].y-curveJson.through[0].point.y)<1e-9),`${size}: dragging a through point makes the curve pass there`);
  check(doc.querySelectorAll('#sketch-settings [data-sketch-shape]:disabled').length===4,`${size}: shape presets are off while the curve has through points`);
  click('[data-action="sketch-point:p1"]',curveJson.through[0].point);click('[data-action="sketch-point:p1"]',curveJson.through[0].point);
  check(!exported(doc).sketches[0].through&&!doc.querySelector('[data-action^="sketch-point:"]'),`${size}: a double press on a through point removes it`);
  doc.getElementById('undo-action').click();check(exported(doc).sketches[0].through?.length===1,`${size}: removing a through point is one undo step`);
  doc.getElementById('undo-action').click();doc.getElementById('undo-action').click();check(!exported(doc).sketches[0].through,`${size}: undo returns to the three-point curve`);
  // A cap touching the cup's bottom at (4,2): the real button starts the line on the shared tangent.
  // The inspector can resize the graph on narrow screens: map taps with the current box.
  const pointer=(p,flags={},type='pointerdown')=>{const r=svg.getBoundingClientRect(),v=createViewport(r.width,r.height,'edgeworth',{boxSize:{width:10,height:8}}),s=toScreen(p,v);svg.dispatchEvent(new win.PointerEvent(type,{bubbles:true,cancelable:true,pointerId:94,pointerType:'mouse',button:0,buttons:type==='pointerup'?0:1,clientX:r.left+s.x,clientY:r.top+s.y,...flags}));};
  const tap=(p,flags)=>{pointer(p,flags,'pointerdown');pointer(p,flags,'pointerup');};
  doc.getElementById('sketch-tool').click();const mode=doc.getElementById('sketch-mode');mode.value='horizontal';mode.dispatchEvent(new win.Event('change',{bubbles:true}));
  [{x:1,y:0.5},{x:4,y:2},{x:7,y:0.5},{x:7,y:0.5}].forEach(p=>tap(p,{altKey:true}));
  doc.getElementById('finish-tool').click();doc.getElementById('mouse-tool').click();tap({x:4.08,y:2.06});
  // Taps round to pixels, so the contact is the shared anchor of both drawn curves.
  const touching=exported(doc),contactPoint=touching.points.at(-1),[cup,cap]=touching.sketches.map(k=>k.anchor);
  const at=(p,q)=>p&&q&&Math.hypot(p.x-q.x,p.y-q.y)<1e-6;
  check(touching.sketches.length===2&&at(cup,cap)&&Math.hypot(cup.x-4,cup.y-2)<0.01&&at(contactPoint?.anchor,cup),`${size}: point snaps to the cup/cap contact`);
  check(!doc.getElementById('point-settings').hidden,`${size}: the contact point shows its through-line action`);
  doc.getElementById('point-through-line').click();const through=exported(doc).lines.at(-1);
  check(through&&Math.abs(through.slope)<1e-6&&at(through.anchor,cup),`${size}: through-line button starts on the common tangent`);
  doc.getElementById('undo-action').click();check(exported(doc).lines.length===touching.lines.length,`${size}: one undo removes the tangent line`);
  el.remove();
}
// Face-to-face: one sheet with a shared y axis; a single line crosses from one graph to the other.
async function faceSmoke(width, height) {
  const el = await frame('/', width, height), doc = el.contentDocument, win = el.contentWindow, size = `${width}x${height} face`;
  win.addEventListener('error', e => errors.push(`${size}: ${e.message}`));
  await wait(() => doc.querySelector('#quadrant-dialog[open]'), 'app startup');
  doc.querySelector('[data-quadrants="face"]').click(); doc.getElementById('apply-workspace').click();
  const svg = doc.querySelector('.graph-svg'), r = svg.getBoundingClientRect(), v = createViewport(r.width, r.height, 'face');
  check(Math.abs(v.cx - r.width / 2) < 1e-9 && doc.querySelector('[aria-label="수평축 x"]') && doc.querySelector('[aria-label="맞은편 수평축 x′"]'), `${size}: the shared y axis stands in the middle with an x name on each side`);
  check(doc.querySelector('.graph-axes path').getAttribute('d').match(/M/g).length === 3, `${size}: the x axis has an arrow at both ends`);
  svg.setPointerCapture = () => {}; svg.hasPointerCapture = () => false; svg.releasePointerCapture = () => {};
  const pointer = (p, type) => { const s = toScreen(p, v);
    svg.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 95, pointerType: 'mouse', button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: r.left + s.x, clientY: r.top + s.y, altKey: true })); };
  doc.getElementById('line-tool').click(); doc.querySelector('#line-options [data-line-kind="segment"]').click();
  pointer({ x: -5, y: 4 }, 'pointerdown'); pointer({ x: 5, y: 4 }, 'pointermove'); pointer({ x: 5, y: 4 }, 'pointerup');
  const json = exported(doc), [line] = json.lines;
  check(json.lines.length === 1 && Math.abs(line.slope) < 1e-9 && line.segment.start.x < -4.9 && line.segment.end.x > 4.9, `${size}: one drag draws one straight segment across both graphs`);
  check(json.coordinateSystem.type === 'face-to-face' && json.coordinateSystem.facing.side === 'left' && json.legend.faceToFace, `${size}: the JSON says the left graph reads -x`);
  doc.getElementById('graph-settings-action').click();
  check(!doc.getElementById('face-settings').hidden && doc.getElementById('edgeworth-settings').hidden, `${size}: graph settings offer the facing axis name`);
  input(doc, 'face-axis-name', 'L₂'); doc.getElementById('done-graph-settings').click();
  check(doc.querySelector('[aria-label="맞은편 수평축 L₂"]') && exported(doc).coordinateSystem.facing.axisName === 'L₂', `${size}: the facing axis name is drawn and exported`);
  el.remove();
}
// Stacked sheet: strokes are drawn as drawn across both graphs; one Shift guide drops from a crossing to the lower axis.
async function stackedSmoke(width, height) {
  const el = await frame('/', width, height), doc = el.contentDocument, win = el.contentWindow, size = `${width}x${height} stacked`;
  win.addEventListener('error', e => errors.push(`${size}: ${e.message}`));
  await wait(() => doc.querySelector('#quadrant-dialog[open]'), 'app startup');
  doc.querySelector('[data-quadrants="stacked"]').click(); doc.getElementById('apply-workspace').click();
  const svg = doc.querySelector('.graph-svg'), r = svg.getBoundingClientRect(), v = createViewport(r.width, r.height, 'stacked', { lowerHeight: 6 });
  check(doc.querySelector('[aria-label="아래 수평축 x"]') && doc.querySelector('[aria-label="아래 수직축 y"]'), `${size}: the lower graph has its own axes and names`);
  svg.setPointerCapture = () => {}; svg.hasPointerCapture = () => false; svg.releasePointerCapture = () => {};
  const pointer = (p, type, flags = {}) => { const s = toScreen(p, v);
    svg.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 97, pointerType: 'mouse', button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: r.left + s.x, clientY: r.top + s.y, ...flags })); };
  const draw = (a, b, flags = {}) => { pointer(a, 'pointerdown'); pointer(b, 'pointermove', flags); pointer(b, 'pointerup', flags); };
  for (const [a, b] of [[{ x: 1, y: 5 }, { x: 5, y: 1 }], [{ x: 1, y: 1 }, { x: 5, y: 5 }]]) {
    doc.getElementById('line-tool').click(); doc.querySelector('#line-options [data-line-kind="line"]').click(); doc.querySelector('#line-options [data-line-style="solid"]').click();
    draw(a, b, { altKey: true });
  }
  const below = [...svg.querySelectorAll('.graph-line .plotted-line')].flatMap(path => (path.getAttribute('d') ?? '').match(/-?\d+(\.\d+)?/g)?.filter((_, i) => i % 2 === 1).map(Number) ?? []);
  check(below.some(y => y > v.cy + 50), `${size}: a full line in the upper graph runs on into the lower graph`);
  doc.getElementById('line-tool').click(); doc.querySelector('#line-options [data-line-kind="segment"]').click(); doc.querySelector('#line-options [data-line-style="dashed"]').click();
  draw({ x: 3.04, y: 3.03 }, { x: 3.1, y: -5.92 }, { shiftKey: true });
  const json = exported(doc), guide = json.lines.at(-1), near = (p, q) => Math.hypot(p.x - q.x, p.y - q.y) < 1e-6;
  check(guide.style === 'dashed' && [guide.segment.start, guide.segment.end].some(p => near(p, { x: 3, y: 3 })) && [guide.segment.start, guide.segment.end].some(p => near(p, { x: 3, y: -6 })), `${size}: a Shift guide runs from the crossing down to the lower x axis`);
  check(json.coordinateSystem.type === 'stacked' && json.coordinateSystem.lower.lowerHeight === 6 && json.legend.panels
    && json.relations.some(rel => near(rel.at, { x: 3, y: -6 }) && rel.on.includes('axis-lower-x')), `${size}: the JSON says the guide ends on the lower x axis`);
  doc.getElementById('graph-settings-action').click();
  check(!doc.getElementById('panel-settings').hidden && doc.getElementById('face-settings').hidden && doc.querySelector('[data-panel-axes="middle"]').hidden && doc.getElementById('left-width-setting').hidden, `${size}: graph settings offer the lower graph only`);
  input(doc, 'lower-axis-y', 'P'); doc.getElementById('done-graph-settings').click();
  check(doc.querySelector('[aria-label="아래 수직축 P"]') && exported(doc).coordinateSystem.lower.lowerAxisNames.y === 'P', `${size}: the lower axis name is drawn and exported`);
  el.remove();
}
// 상하 3단 and 2×2: every graph gets its own axes and names; guides snap to the other graphs' axes.
async function panelSmoke(width, height, mode) {
  const el = await frame('/', width, height), doc = el.contentDocument, win = el.contentWindow, size = `${width}x${height} ${mode}`;
  win.addEventListener('error', e => errors.push(`${size}: ${e.message}`));
  await wait(() => doc.querySelector('#quadrant-dialog[open]'), 'app startup');
  doc.querySelector(`[data-quadrants="${mode}"]`).click(); doc.getElementById('apply-workspace').click();
  const svg = doc.querySelector('.graph-svg'), r = svg.getBoundingClientRect(), v = createViewport(r.width, r.height, mode, { lowerHeight: 6, leftWidth: 9 });
  const names = mode === 'grid' ? ['', '오른쪽 ', '아래 ', '오른쪽 아래 '] : ['', '가운데 ', '아래 '];
  check(names.every(name => doc.querySelector(`[aria-label="${name}수평축 x"]`) && doc.querySelector(`[aria-label="${name}수직축 y"]`)) && doc.querySelectorAll('.graph-axes').length === names.length, `${size}: each graph has its own axes and names`);
  svg.setPointerCapture = () => {}; svg.hasPointerCapture = () => false; svg.releasePointerCapture = () => {};
  const pointer = (p, type, flags = {}) => { const s = toScreen(p, v);
    svg.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 98, pointerType: 'mouse', button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: r.left + s.x, clientY: r.top + s.y, ...flags })); };
  const draw = (a, b, flags = {}) => { pointer(a, 'pointerdown'); pointer(b, 'pointermove', flags); pointer(b, 'pointerup', flags); };
  doc.getElementById('line-tool').click(); doc.querySelector('#line-options [data-line-kind="segment"]').click(); doc.querySelector('#line-options [data-line-style="dashed"]').click();
  // 상하 3단: from the top graph down to the bottom x axis. 2×2: from the left graph across to the right graph's y axis.
  const [from, to, end, axis] = mode === 'grid' ? [{ x: 4, y: 3 }, { x: 9.08, y: 3.2 }, { x: 9, y: 3 }, 'axis-right-y'] : [{ x: 3, y: 3 }, { x: 3.1, y: -11.92 }, { x: 3, y: -12 }, 'axis-lower-x'];
  draw(from, to, { shiftKey: true });
  const json = exported(doc), guide = json.lines.at(-1), near = (p, q) => Math.hypot(p.x - q.x, p.y - q.y) < 1e-6;
  check(guide?.style === 'dashed' && [guide.segment.start, guide.segment.end].some(p => near(p, end)), `${size}: a Shift guide ends on ${axis}`);
  check(json.coordinateSystem.type === (mode === 'grid' ? 'grid-2x2' : 'stacked-3') && json.coordinateSystem.panels.length === names.length && json.legend.panels
    && json.relations.some(rel => near(rel.at, end) && rel.on.includes(axis)), `${size}: the JSON lists the graphs and the guide's axis`);
  doc.getElementById('graph-settings-action').click();
  const shown = key => !doc.querySelector(`[data-panel-axes="${key}"]`).hidden;
  check(!doc.getElementById('panel-settings').hidden && (mode === 'grid' ? shown('right') && shown('lower-right') && !shown('middle') && !doc.getElementById('left-width-setting').hidden
    : shown('middle') && shown('lower') && !shown('right') && doc.getElementById('left-width-setting').hidden), `${size}: graph settings offer this sheet's graphs`);
  const key = mode === 'grid' ? 'lower-right' : 'middle';
  input(doc, `${key}-axis-y`, 'P'); doc.getElementById('done-graph-settings').click();
  check(doc.querySelector(`[aria-label="${names[mode === 'grid' ? 3 : 1]}수직축 P"]`) && exported(doc).coordinateSystem.panels.find(p => p.id === key).axisNames.y === 'P', `${size}: a graph's axis name is drawn and exported`);
  el.remove();
}
// Multi-graph layouts were removed (2026-11-13): one graph card, no layout choices or link buttons.
async function singleGraphSmoke(width, height) {
  const el = await frame('/', width, height), doc = el.contentDocument, win = el.contentWindow, size = `${width}x${height} single graph`;
  win.addEventListener('error', e => errors.push(`${size}: ${e.message}`));
  await wait(() => doc.querySelector('#quadrant-dialog[open]'), 'app startup');
  check(!doc.querySelector('[data-layout], #custom-layout-grid, #apply-all-quadrants, #point-link-x, #point-link-y'), `${size}: no layout choices or link buttons`);
  doc.getElementById('apply-workspace').click();
  const json = JSON.parse((doc.getElementById('export-json').click(), doc.getElementById('json-output').value)); doc.getElementById('close-json').click();
  check(doc.querySelectorAll('.diagram-card').length === 1 && json.diagrams.length === 1 && !('layout' in json) && !('links' in json), `${size}: one graph card and no layout in the JSON`);
  el.remove();
}
/** Wheel zoom about the pointer, Space/middle-button panning and the way back to the default view. */
async function viewSmoke(width, height) {
  const el = await frame('/', width, height), doc = el.contentDocument, win = el.contentWindow, size = `view ${width}x${height}`;
  win.addEventListener('error', e => errors.push(`${size}: ${e.message}`));
  await wait(() => doc.querySelector('#quadrant-dialog[open]'), 'app startup');
  doc.getElementById('apply-workspace').click();
  const svg = doc.querySelector('.graph-svg'), reset = doc.querySelector('.view-reset'), undo = doc.getElementById('undo-action');
  svg.setPointerCapture = () => {}; svg.hasPointerCapture = () => false; svg.releasePointerCapture = () => {};
  const rect = () => svg.getBoundingClientRect(), base = () => createViewport(rect().width, rect().height, 'first');
  const at = (type, p, flags = {}) => { const e = new win.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 94, pointerType: 'mouse', button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: rect().left + p.x, clientY: rect().top + p.y, ...flags }); svg.dispatchEvent(e); return e; };
  const wheel = (p, deltaY) => svg.dispatchEvent(new win.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY, clientX: rect().left + p.x, clientY: rect().top + p.y }));
  const space = (type, target = doc.body) => { const e = new win.KeyboardEvent(type, { code: 'Space', key: ' ', bubbles: true, cancelable: true }); target.dispatchEvent(e); return e; };
  const marker = () => { const c = doc.querySelector('.plotted-point'); return c && { x: Number(c.getAttribute('cx')), y: Number(c.getAttribute('cy')) }; };
  const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const spot = toScreen({ x: 6, y: 5 }, base()), tap = p => { at('pointerdown', p, { altKey: true }); at('pointerup', p, { altKey: true }); };
  doc.getElementById('mouse-tool').click(); tap(spot);
  const json = JSON.stringify(exported(doc)), home = marker();
  check(reset.hidden && apart(home, spot) < 0.01, `${size}: the default view shows no reset button`);
  for (let i = 0; i < 5; i++) wheel(spot, -100);
  check(apart(marker(), spot) < 0.01 && !reset.hidden && reset.textContent.trim() === '212%', `${size}: zooming keeps the point under the pointer and shows the zoom`);
  check(!doc.querySelector('.graph-axes line') && !doc.querySelector('.axis-name'), `${size}: axes outside the view are not drawn at its edges`);
  // Pan with Space, with a drawing tool armed and its button still focused.
  const tool = doc.getElementById('line-tool'); tool.focus({ focusVisible: true }); tool.click(); at('pointermove', spot, { buttons: 0 });
  check(space('keydown', tool).defaultPrevented && svg.classList.contains('can-pan') && !doc.querySelector('.snap-feedback'), `${size}: Space over the canvas arms panning and hides the drawing marker`);
  const before = marker();
  at('pointerdown', spot); at('pointermove', { x: spot.x - 70, y: spot.y + 40 });
  check(svg.classList.contains('is-panning') && apart(marker(), { x: before.x - 70, y: before.y + 40 }) < 0.01, `${size}: the sheet follows the pointer`);
  at('pointerup', { x: spot.x - 70, y: spot.y + 40 }); space('keyup', tool);
  check(!svg.classList.contains('can-pan') && !svg.classList.contains('is-panning') && tool.getAttribute('aria-pressed') === 'true' && !doc.querySelector('.line-draft-start'), `${size}: panning neither draws nor switches the tool off`);
  doc.getElementById('hand-tool').click();
  const middle = marker(); at('pointerdown', spot, { button: 1, buttons: 4 }); at('pointermove', { x: spot.x + 30, y: spot.y + 25 }, { buttons: 4 }); at('pointerup', { x: spot.x + 30, y: spot.y + 25 }, { button: 1 });
  check(apart(marker(), { x: middle.x + 30, y: middle.y + 25 }) < 0.01, `${size}: the middle button pans too`);
  check(JSON.stringify(exported(doc)) === json && !undo.disabled, `${size}: views stay out of the JSON`);
  const name = doc.getElementById('diagram-name'); at('pointermove', spot, { buttons: 0 }); name.focus();
  check(!space('keydown', name).defaultPrevented, `${size}: text fields keep their Space`); name.blur();
  tool.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  check(!space('keydown', tool).defaultPrevented, `${size}: a control reached with Tab keeps its Space`); at('pointermove', spot, { buttons: 0 });
  reset.click(); check(reset.hidden && apart(marker(), home) < 0.01, `${size}: one press returns to the default view`);
  // A basic curve whose anchor is out of view follows the whole drag.
  doc.getElementById('sketch-tool').click(); doc.querySelector('[data-add-curve]').click(); doc.getElementById('hand-tool').click();
  const body = doc.querySelector('.graph-curve .line-hit'), away = body.getPointAtLength(body.getTotalLength() * 0.12);
  for (let i = 0; i < 7; i++) wheel(away, -100);
  const gap = p => { const path = doc.querySelector('.graph-curve .line-hit'), length = path.getTotalLength(); return Math.min(...Array.from({ length: 3001 }, (_, i) => apart(path.getPointAtLength(length * i / 3000), p))); };
  check(!doc.querySelector('.move-handle') && gap(away) < 1, `${size}: the curve stays under the pointer, its anchor out of view`);
  const press = new win.PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 94, pointerType: 'mouse', button: 0, buttons: 1, clientX: rect().left + away.x, clientY: rect().top + away.y });
  doc.querySelector('.graph-curve .line-hit').dispatchEvent(press);
  const dropped = { x: away.x + 160, y: away.y + 60 }; at('pointermove', dropped, { altKey: true }); at('pointerup', dropped, { altKey: true });
  check(gap(dropped) < 1.5, `${size}: and follows the pointer for the whole drag`);
  undo.click(); undo.click(); reset.click();
  // Enclosed by the axes and one line; filled while neither axis is in view.
  doc.getElementById('line-tool').click(); doc.querySelector('#line-options [data-line-kind="line"]').click();
  tap(toScreen({ x: 0, y: 9 }, base())); tap(toScreen({ x: 9, y: 0 }, base()));
  const inner = toScreen({ x: 3, y: 3 }, base()); for (let i = 0; i < 6; i++) wheel(inner, -100);
  check(!doc.querySelector('.graph-axes line'), `${size}: the axes are out of view before filling`);
  doc.getElementById('fill-tool').click(); tap(inner);
  const [fill] = exported(doc).fills;
  check(fill && Math.abs(Math.max(...fill.rings[0].map(p => p.x)) - 9) < 0.05, `${size}: an enclosed area is painted whole while zoomed into it`);
  // New analytic curves start inside the visible part.
  doc.getElementById('sketch-tool').click(); doc.querySelector('[data-add-indifference="cobb-douglas"]').click();
  check(doc.querySelector('.graph-curve .line-hit') && doc.querySelector('.move-handle'), `${size}: a new curve appears in the zoomed view`);
  for (let i = 0; i < 30; i++) wheel(inner, 100);
  const axes = [...doc.querySelectorAll('.graph-axes line')].map(l => ['x1', 'y1', 'x2', 'y2'].map(k => Number(l.getAttribute(k))));
  check(axes.length === 2 && axes[0][1] === base().cy && axes[1][0] === base().cx, `${size}: zoomed out, the first quadrant keeps its origin in the corner`);
  reset.click(); el.remove();
}
try {
  const controls = document.createElement('section');
  controls.innerHTML = numberField({id:'check-number',label:'수량 <검사>',min:1,max:10,step:0.5,value:2})
    + rangeField({id:'check-range',label:'크기',min:-90,max:90,step:0.1,value:0});
  document.body.append(controls);
  const numeric = new NumberControl(controls,'check-number'), range = new RangeControl(controls,'check-range');
  const changes = []; numeric.bind(value=>changes.push(value));
  input(document,'check-number',-1); input(document,'check-number',''); input(document,'check-number',5);
  check(changes.length===1 && changes[0]===5,'components: numeric callbacks reject empty/out-of-range values');
  check(controls.querySelector('label').textContent.includes('<검사>') && !controls.querySelector('검사'),'components: generated labels escape HTML');
  numeric.dispose(); input(document,'check-number',6); check(changes.length===1,'components: disposed controls remove their input listeners');
  range.setValue(45,'양의 기울기');
  check(range.input.style.getPropertyValue('--progress')==='75%' && range.input.getAttribute('aria-valuetext')==='양의 기울기','components: range progress and accessible value share one update');
  range.dispose(); controls.remove();
  const snap = await frame('./snap-feedback.html', 1000, 900);
  await wait(() => snap.contentDocument.querySelector('#run'), 'snap fixture'); snap.contentDocument.querySelector('#run').click();
  const snapResult = await wait(() => {
    try { return JSON.parse(snap.contentDocument.querySelector('#result').textContent); } catch { return null; }
  }, 'snap regression report');
  check(snapResult.ok, `snap fixture: ${snapResult.error ?? 'completed'}`);
  for (const name of snapResult.passed) passed.push(`canvas: ${name}`);
  snap.remove();
  const curves = await frame('./curve-curve.html', 1000, 900);
  await wait(() => curves.contentDocument.querySelector('#run'), 'curve contact fixture'); curves.contentDocument.querySelector('#run').click();
  const curveResult = await wait(() => { try { return JSON.parse(curves.contentDocument.querySelector('#result').textContent); } catch { return null; } }, 'curve contact report');
  check(curveResult.ok,`curve contact fixture: ${curveResult.error ?? 'completed'}`);
  for (const name of curveResult.passed) passed.push(`curve contact: ${name}`);
  curves.remove();
  const contract = await frame('./contact-contract.html', 1000, 900);
  await wait(() => contract.contentDocument.querySelector('#run'), 'contact contract fixture'); contract.contentDocument.querySelector('#run').click();
  const contractResult = await wait(() => { try { return JSON.parse(contract.contentDocument.querySelector('#result').textContent); } catch { return null; } }, 'contact contract report');
  check(contractResult.ok,`contact contract fixture: ${contractResult.error ?? 'completed'}`);
  for (const name of contractResult.passed) passed.push(`contact contract: ${name}`);
  contract.remove();
  const segments = await frame('./segment-curve-contact.html', 1000, 900);
  await wait(() => segments.contentDocument.querySelector('#run'), 'segment curve fixture'); segments.contentDocument.querySelector('#run').click();
  const segmentResult = await wait(() => { try { return JSON.parse(segments.contentDocument.querySelector('#result').textContent); } catch { return null; } }, 'segment curve report');
  check(segmentResult.ok,`segment curve fixture: ${segmentResult.error ?? 'completed'}`);
  for (const name of segmentResult.passed) passed.push(`segment curve: ${name}`);
  segments.remove();
  const edgeworth = await frame('./edgeworth-minimum.html', 1000, 900);
  await wait(() => edgeworth.contentDocument.querySelector('#run'), 'edgeworth minimum fixture'); edgeworth.contentDocument.querySelector('#run').click();
  const edgeworthResult = await wait(() => { try { return JSON.parse(edgeworth.contentDocument.querySelector('#result').textContent); } catch { return null; } }, 'edgeworth minimum report');
  check(edgeworthResult.ok,`edgeworth minimum fixture: ${edgeworthResult.error ?? 'completed'}`);
  for (const name of edgeworthResult.passed) passed.push(`edgeworth minimum: ${name}`);
  edgeworth.remove();
  const extentFrame = await frame('./line-extent.html', 1000, 900);
  await wait(() => extentFrame.contentDocument.querySelector('#run'), 'line extent fixture'); extentFrame.contentDocument.querySelector('#run').click();
  const extentResult = await wait(() => { try { return JSON.parse(extentFrame.contentDocument.querySelector('#result').textContent); } catch { return null; } }, 'line extent report');
  check(extentResult.ok,`line extent fixture: ${extentResult.error ?? 'completed'}`);
  for (const name of extentResult.passed) passed.push(`line extent: ${name}`);
  extentFrame.remove();
  const tangentLine = await frame('./contact-tangent-line.html', 1000, 900);
  await wait(() => tangentLine.contentDocument.querySelector('#run'), 'contact tangent line fixture'); tangentLine.contentDocument.querySelector('#run').click();
  const tangentResult = await wait(() => { try { return JSON.parse(tangentLine.contentDocument.querySelector('#result').textContent); } catch { return null; } }, 'contact tangent line report');
  check(tangentResult.ok,`contact tangent line fixture: ${tangentResult.error ?? 'completed'}`);
  for (const name of tangentResult.passed) passed.push(`contact tangent line: ${name}`);
  tangentLine.remove();
  await appSmoke(1280, 800); await appSmoke(390, 844); await faceSmoke(1280, 800); await singleGraphSmoke(1280, 800); await stackedSmoke(1280, 800); await panelSmoke(1280, 800, 'stacked3'); await panelSmoke(1280, 800, 'grid'); await viewSmoke(1280, 800);
  check(errors.length === 0, `no browser runtime errors: ${errors.join('; ')}`);
} catch (error) { errors.push(error.stack ?? String(error)); }
const report = { ok: errors.length === 0, count: passed.length, passed, errors };
document.getElementById('browser-result').textContent = JSON.stringify(report, null, 2);
const token = new URLSearchParams(location.search).get('report');
if (token) await fetch(`/__results/${encodeURIComponent(token)}`, { method: 'POST', body: JSON.stringify(report) });
