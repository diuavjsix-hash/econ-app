import { interactionFor } from './interactions.js';
import { renderEditingHandles } from './editing-handles.js';
import { SVG_RENDERER, STROKE_RENDERER } from './svg-renderer.js';
import { objectModel } from '../models/objects.js';
import { displayedLineSegments, displayedCurveSegments, lineDisplayRegions } from './display.js';
import { createViewport, toScreen as projectPoint, toWorld, gridStep, wheelZoom, zoomAt, panBy, zoomable, faceToFace, sheetPanels } from './viewport.js';
import { pointCoordinatesLabel } from './point.js';
import { SnapTargetCache, snapPoint } from './snap.js';
import { LINE_END_ACTIONS } from './line-extent.js';
import { geometryKey, independentSnapState } from './snap-context.js';
import { objectsOf, selectedIdsOf, canvasPick, outermostGroup, selectionClosure } from '../objects.js';
import { distance, displayedSketchMinimum, sketchActionRole, sketchRolePoint } from './sketch.js';
import { drawSketch } from './sketch-view.js';
import { axisAlignedSnap } from './movement.js';
import { selectionRectangle, objectsInRectangle } from './selection.js';
import { snapSegmentPoint } from './segment-magnets.js';
import { buildFillRegions, fillLabelPosition } from './fill.js';
import { renderSnapFeedback } from './snap-feedback.js';
import { CREATION_TOOLS } from './creation-tools.js';
import { rolesChangedBy, LINK_ROLES } from '../links.js';
import { toolModeOf, usesDrawingPointer } from '../tool-modes.js';

let nextCanvasId = 1;
const element = (...args) => SVG_RENDERER.element(...args);
const DOUBLE_PRESS_MS = 450, DOUBLE_PRESS_PX = 6;
// A press becomes a drag only after the pointer travels this far, so a click that selects a
// shape never nudges it (a sub-pixel jitter used to slide an attached contact along its line).
export const DRAG_START_PX = 4;

export function mountGraph(container, store) {
  const canvasId = nextCanvasId++;
  const clipId = `plot-clip-${canvasId}`, lineClipId = `line-display-clip-${canvasId}`;
  const svg = element('svg', { 'aria-label': '그래프 편집 화면', class: 'graph-svg', tabindex:0 });
  container.append(svg);
  let currentState = store.getState();
  let viewport;
  let drag = null;
  let marquee = null;
  let panning = null; // a view pan in progress: { pointerId, client, pan }
  let spaceHeld = false, tabbed = false; // tabbed: focus moved by keyboard since the pointer last moved here
  let lastPress = null; // the previous press on a shape, for double-press detection
  let snapTarget = null;
  let tangentSnap = null;
  let segmentSnap = null;
  let pointer = null;
  const snapCache = new SnapTargetCache();
  let fillCache = { signature: '', regions: [] };
  // One plain session per creation tool; CREATION_TOOLS owns their pointer behavior.
  const creationSessions = Object.fromEntries(Object.entries(CREATION_TOOLS).map(([mode, tool]) => [mode, tool.createSession()]));
  const activeCreation = () => { const mode = toolModeOf(currentState); return CREATION_TOOLS[mode] ? { tool: CREATION_TOOLS[mode], session: creationSessions[mode] } : null; };
  const fillLabelCache = new Map();

  // The view plus the default one: zooming into an enclosed area must not hide the strokes or axes that close it.
  function fillBounds() {
    const { bounds } = viewport, home = createViewport(viewport.width, viewport.height, currentState.quadrantMode, { ...currentState, zoom: 1, pan: null }).bounds;
    return { xMin: Math.min(bounds.xMin, home.xMin), xMax: Math.max(bounds.xMax, home.xMax), yMin: Math.min(bounds.yMin, home.yMin), yMax: Math.max(bounds.yMax, home.yMax) };
  }
  function fillRegions() {
    const bounds = fillBounds(), signature = geometryKey({ ...currentState, axisGapEnabled: false }, bounds);
    if (signature !== fillCache.signature) fillCache = { signature, regions: buildFillRegions(currentState, bounds) };
    return fillCache.regions;
  }
  function fillPath(fill) {
    return fill.rings.map(ring => ring.map((point, i) => {
      const p = projectPoint(point, viewport); return `${i ? 'L' : 'M'}${p.x} ${p.y}`;
    }).join(' ') + 'Z').join(' ');
  }
  function appendFillLabel(layer, fill, cacheId) {
    if (!fill.label) return;
    const signature = JSON.stringify([fill.rings, viewport.bounds]);
    let cached = fillLabelCache.get(cacheId);
    if (cached?.signature !== signature) {
      cached = { signature, position: fillLabelPosition(fill, viewport.bounds) }; fillLabelCache.set(cacheId, cached);
    }
    const anchor = cached.position, radius = (anchor?.radius ?? 0) * viewport.unit;
    if (!anchor || radius < 4) return;
    const point = projectPoint(anchor, viewport);
    const size = Math.min(16, Math.max(8, Math.min(radius * 1.4, radius * 2 / (fill.label.length * 0.7))));
    layer.append(element('text', { x: point.x, y: point.y, 'font-size': size, 'text-anchor': 'middle', 'dominant-baseline': 'central',
      class: 'fill-label', 'data-fill-label': cacheId, 'aria-hidden': 'true' }, fill.label));
  }
  function segmentTargets() {
    return snapCache.get(currentState, viewport.bounds, drag?.object.id ?? null);
  }
  // Placed points to snap to, without the dragged shape and the points following it.
  function snapPoints() {
    return independentSnapState(currentState, drag?.object.id ?? null).points ?? [];
  }
  function segmentOptions(event, axis = null, guide = null) {
    return { axis, guide, previous: segmentSnap, enabled: currentState.segmentSnap, altKey: event.altKey,
      points: snapPoints(), bounds: viewport.bounds };
  }
  // A guide ({anchor, slope}) keeps the snapped point on that line, as for a line end handle.
  function segmentPosition(point, event, axis = null, guide = null) {
    segmentSnap = snapSegmentPoint(point, segmentTargets(), viewport.unit, segmentOptions(event, axis, guide));
    snapTarget = segmentSnap;
    return segmentSnap?.point ?? point;
  }

  function snappedPosition(point, event, axis=null) {
    const previous=snapTarget;
    snapTarget = null;
    const { bounds } = viewport;
    // The two-point line tool uses the segment snap and its toggle.
    if (currentState.lineSelected) return segmentPosition(point, event);
    const snapping = currentState.pointSnap;
    if (!snapping || event.altKey || point.x < bounds.xMin || point.x > bounds.xMax || point.y < bounds.yMin || point.y > bounds.yMax) return point;
    snapTarget = snapPoint(point, snapCache.get(currentState, bounds, drag?.object.id ?? null), viewport.unit,{previous,axis,points:snapPoints(),bounds});
    return snapTarget?.point ?? point;
  }

  // Route every operation to the one feedback renderer; hover never rebuilds geometry.
  function updateSnapFeedback(position) {
    const layer = svg.querySelector('.snap-feedback-layer');
    if (!layer) return;
    const drawingPointer=usesDrawingPointer(currentState)&&!spaceHeld&&!panning;
    svg.classList.toggle('is-mouse-adjusting',drawingPointer);
    const rect = svg.getBoundingClientRect();
    const inside = pointer && pointer.clientX >= rect.left && pointer.clientX <= rect.right
      && pointer.clientY >= rect.top && pointer.clientY <= rect.bottom;
    const visible = inside && drawingPointer && pointer.pointerType!=='touch';
    svg.classList.toggle('has-mouse-cursor',Boolean(visible));
    let candidate=null,point=position,coordinates=false;
    if (drag) {
      if (drag.object.type==='line'&&Object.hasOwn(LINE_END_ACTIONS,drag.action)) {candidate=tangentSnap;coordinates=true;}
      else if (drag.object.type==='group') candidate=tangentSnap;
      else if (['line','curve','sketch'].includes(drag.object.type)&&(drag.action==='move'||drag.object.type==='line'&&drag.action==='rotate')) candidate=tangentSnap;
      else if (drag.object.type==='point'||sketchActionRole(drag.action)) {candidate=snapTarget;coordinates=true;}
    } else if (inside&&drawingPointer) {
      const creation=activeCreation(),hover=creation?.tool.feedback(creation.session,creationContext,point);
      point=hover?hover.point:point??snappedPosition(worldPoint(pointer),pointer);
      candidate=hover?hover.candidate:snapTarget;
      coordinates=true;
    }
    if (candidate&&drag) {
      const object=objectsOf(currentState).find(object=>object.id===drag.object.id);
      const placed=drag.object.type==='point'?object?.anchor:object?.type==='sketch'&&sketchActionRole(drag.action)?sketchRolePoint(object,sketchActionRole(drag.action)):null;
      // Relations or validation may reject a handle move. Never show a match the shape did not adopt.
      if (placed&&distance(placed,candidate.point)>1e-8) candidate=null;
    }
    if (!candidate&&visible&&!drag) candidate={kind:'free',point:point??worldPoint(pointer)};
    for (const line of svg.querySelectorAll('.line-draft')) line.classList.toggle('is-snapped',Boolean(candidate&&candidate.kind!=='free'));
    svg.querySelector('.sketch-draft')?.classList.toggle('is-snapped',Boolean(candidate&&candidate.kind!=='free'&&currentState.sketchSelected));
    renderSnapFeedback(layer,candidate,{state:currentState,viewport,clipId,coordinates});
  }

  function render() {
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (!width || !height) return;
    viewport = createViewport(width, height, currentState.quadrantMode, currentState);
    const { cx, cy, unit, bounds, plot, xDirection, yDirection } = viewport;
    const toScreen = point => projectPoint(point, viewport);
    const selectedIds=selectionClosure(currentState);
    const fillIds = new Set((currentState.fills ?? []).map(fill => fill.id));
    for (const id of fillLabelCache.keys()) if (id !== 'preview' && !fillIds.has(id)) fillLabelCache.delete(id);
    for (const [mode, tool] of Object.entries(CREATION_TOOLS)) if (tool.svgClass) svg.classList.toggle(tool.svgClass, toolModeOf(currentState) === mode);
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.replaceChildren();
    svg.append(element('title', {}, '빈 공간은 드래그 선택, 도형은 드래그 이동, 흰색 점은 모양 조절, Space+드래그는 화면 이동입니다.'));

    if (currentState.showGrid) {
      const grid = element('g', { class: 'graph-grid', 'aria-hidden': 'true' });
      // Grid stays inside the chosen mathematical domain, with room around it for axis names.
      // Graph paper: unit steps are the major rules, subdivided into five minor rules when they stay at least 6px apart.
      const step = gridStep(unit);
      const divisions = step * unit / 5 >= 6 ? 5 : 1;
      const minor = step / divisions;
      const rule = (attributes, i) => element('line', i % divisions === 0 ? { ...attributes, class: 'is-major' } : attributes);
      const minorLines = [], majorLines = [];
      for (let i = Math.floor(bounds.xMin / minor); i <= Math.ceil(bounds.xMax / minor); i++) {
        const x = cx + i * minor * unit * xDirection;
        if (x >= plot.left && x <= plot.right) (i % divisions === 0 ? majorLines : minorLines).push(rule({ x1: x, y1: plot.top, x2: x, y2: plot.bottom }, i));
      }
      for (let i = Math.floor(bounds.yMin / minor); i <= Math.ceil(bounds.yMax / minor); i++) {
        const y = cy - i * minor * unit * yDirection;
        if (y >= plot.top && y <= plot.bottom) (i % divisions === 0 ? majorLines : minorLines).push(rule({ x1: plot.left, y1: y, x2: plot.right, y2: y }, i));
      }
      // Major rules draw last so minor rules never cross over them.
      grid.append(...minorLines, ...majorLines);
      svg.append(grid);
    }

    const fillLayer = element('g', { class: 'graph-fills', 'clip-path': `url(#${clipId})` });
    for (const fill of currentState.fills ?? []) {
      const selected = selectedIds.has(fill.id);
      const path = element('path', { d: fillPath(fill), 'fill-rule': 'evenodd', fill: fill.color, 'fill-opacity': fill.opacity,
        stroke: selected ? fill.color : 'none', 'stroke-width': 2, class: `plotted-fill${selected ? ' is-selected' : ''}`,
        'data-id': fill.id, 'data-action': 'move', 'pointer-events': currentState.handSelected ? 'visiblePainted' : 'none',
        tabindex: currentState.handSelected ? 0 : -1, role: 'button', 'aria-label': `${fill.name} 이동`, 'aria-pressed': selected });
      path.append(element('title', {}, `${fill.name} · 선택하여 색 변경·이동·삭제`)); fillLayer.append(path);
    }
    svg.append(fillLayer);
    appendCreationLayers('fills');
    const xEnd = xDirection === 1 ? plot.right : plot.left;
    const yEnd = yDirection === 1 ? plot.top : plot.bottom;
    function axisName(name, attributes, maxWidth) {
      if (!name) return;
      const label = element('text', { ...attributes, class: 'axis-name' }, name);
      label.append(element('title', {}, name));
      svg.append(label);
      // Long names remain inside the canvas; their full value is available on hover.
      let shortened = name;
      while (label.getComputedTextLength() > maxWidth && shortened.length > 1) {
        shortened = shortened.slice(0, -1);
        label.firstChild.textContent = `${shortened}…`;
      }
    }
    const panels = sheetPanels(currentState);
    if (panels.length) {
      // A panel sheet: each graph's axes start at its origin and end, with an arrow, short of the next graph's axes.
      for (const panel of panels) {
        const o = toScreen(panel.origin);
        const toX = panel.xEnd === null ? xEnd : toScreen({ x: panel.xEnd, y: 0 }).x, toY = panel.yEnd === null ? yEnd : toScreen({ x: 0, y: panel.yEnd }).y;
        const group = element('g', { class: 'graph-axes', 'aria-label': panel.name ? `${panel.name} 좌표축` : '좌표축' });
        group.append(element('line', { x1: o.x, y1: o.y, x2: toX, y2: o.y }), element('line', { x1: o.x, y1: o.y, x2: o.x, y2: toY }),
          element('path', { d: `M${toX - 7 * xDirection} ${o.y - 4}l${7 * xDirection} 4 ${-7 * xDirection} 4 M${o.x - 4} ${toY + 7 * yDirection}l4 ${-7 * yDirection} 4 ${7 * yDirection}`, fill: 'none' }));
        svg.append(group);
        const names = panel.key === 'upper' ? currentState.axisNames : currentState.panelAxisNames?.[panel.key] ?? { x: 'x', y: 'y' };
        const prefix = panel.name ? `${panel.name} ` : '', room = Math.abs(toX - o.x);
        axisName(names.x, { x: toX - 10 * xDirection, y: o.y + (yDirection === 1 ? 24 : -16), 'text-anchor': xDirection === 1 ? 'end' : 'start', 'aria-label': `${prefix}수평축 ${names.x}` }, room - 20);
        axisName(names.y, { x: o.x + 13 * xDirection, y: toY + (yDirection === 1 ? 5 : -5), 'text-anchor': xDirection === 1 ? 'start' : 'end', 'aria-label': `${prefix}수직축 ${names.y}` }, room - 13);
      }
    } else {
      const axes = element('g', { class: 'graph-axes', 'aria-label': '좌표축' });
      // A face-to-face sheet points its x axis both ways from the shared y axis.
      const faceEnd = faceToFace(currentState.quadrantMode) ? (xDirection === 1 ? plot.left : plot.right) : null;
      // A panned or zoomed view may leave an axis outside; each axis shows only where it really is.
      const xAxis = bounds.yMin <= 0 && bounds.yMax >= 0, yAxis = bounds.xMin <= 0 && bounds.xMax >= 0;
      const rightward = xAxis && (faceEnd === null || bounds.xMax > 0), facing = xAxis && faceEnd !== null && bounds.xMin < 0;
      if (xAxis) axes.append(element('line', { x1: plot.left, y1: cy, x2: plot.right, y2: cy }));
      if (yAxis) axes.append(element('line', { x1: cx, y1: plot.bottom, x2: cx, y2: plot.top }));
      const arrows = [rightward && `M${xEnd - 7 * xDirection} ${cy - 4}l${7 * xDirection} 4 ${-7 * xDirection} 4`,
        yAxis && `M${cx - 4} ${yEnd + 7 * yDirection}l4 ${-7 * yDirection} 4 ${7 * yDirection}`,
        facing && `M${faceEnd + 7 * xDirection} ${cy - 4}l${-7 * xDirection} 4 ${7 * xDirection} 4`].filter(Boolean);
      if (arrows.length) axes.append(element('path', { d: arrows.join(' '), fill: 'none' }));
      svg.append(axes);
      const shared = Math.max(plot.left, Math.min(plot.right, cx)), ahead = Math.abs(xEnd - cx);
      // The y axis name moves to the other side of an axis that nears the far edge.
      const nameSide = ahead < 60 ? -xDirection : xDirection;
      if (rightward) axisName(currentState.axisNames.x, { x: xEnd - 10 * xDirection, y: cy + (yDirection === 1 ? 24 : -16), 'text-anchor': xDirection === 1 ? 'end' : 'start', 'aria-label': `수평축 ${currentState.axisNames.x}` }, faceEnd === null ? plot.right - plot.left - 20 : Math.abs(xEnd - shared) - 20);
      if (facing) axisName(currentState.faceAxisName, { x: faceEnd + 10 * xDirection, y: cy + (yDirection === 1 ? 24 : -16), 'text-anchor': xDirection === 1 ? 'start' : 'end', 'aria-label': `맞은편 수평축 ${currentState.faceAxisName}` }, Math.abs(shared - faceEnd) - 20);
      if (yAxis) axisName(currentState.axisNames.y, { x: cx + 13 * nameSide, y: yEnd + (yDirection === 1 ? 5 : -5), 'text-anchor': nameSide === 1 ? 'start' : 'end', 'aria-label': `수직축 ${currentState.axisNames.y}` }, (nameSide === 1 ? plot.right - cx : cx - plot.left) - 13);
    }
    if (currentState.quadrantMode==='edgeworth') {
      const opposite=toScreen({x:bounds.xMax,y:bounds.yMax}),b=element('g',{class:'graph-axes','aria-label':'B 좌표축'});
      b.append(element('line',{x1:plot.left,y1:opposite.y,x2:plot.right,y2:opposite.y}),
        element('line',{x1:opposite.x,y1:plot.top,x2:opposite.x,y2:plot.bottom}),
        element('path',{d:`M${cx+7*xDirection} ${opposite.y-4}l${-7*xDirection} 4 ${7*xDirection} 4 M${opposite.x-4} ${cy-7*yDirection}l4 ${7*yDirection} 4 ${-7*yDirection}`,fill:'none'}));
      svg.append(b);
      axisName(currentState.boxAxisNames.x,{x:cx+10*xDirection,y:opposite.y+(yDirection===1?-16:24),'text-anchor':xDirection===1?'start':'end','aria-label':`B 수평축 ${currentState.boxAxisNames.x}`},plot.right-plot.left-20);
      axisName(currentState.boxAxisNames.y,{x:opposite.x-13*xDirection,y:cy+(yDirection===1?-7:13),'text-anchor':xDirection===1?'end':'start','aria-label':`B 수직축 ${currentState.boxAxisNames.y}`},plot.right-plot.left-26);
      axisName('Oₐ',{x:cx-10*xDirection,y:cy+20*yDirection,'text-anchor':xDirection===1?'end':'start'},40);
      axisName('Oᵦ',{x:opposite.x+10*xDirection,y:opposite.y-12*yDirection,'text-anchor':xDirection===1?'start':'end'},40);
    }

    const defs = element('defs', {});
    const clip = element('clipPath', { id: clipId });
    clip.append(element('rect', { x: plot.left, y: plot.top, width: plot.right - plot.left, height: plot.bottom - plot.top }));
    defs.append(clip);
    const lineClip = element('clipPath', { id: lineClipId });
    for (const region of lineDisplayRegions(bounds, currentState)) {
      const a = toScreen({ x: region.xMin, y: region.yMin }), b = toScreen({ x: region.xMax, y: region.yMax });
      lineClip.append(element('rect', { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) }));
    }
    defs.append(lineClip);
    svg.append(defs);
    // Clip geometry rather than painted strokes so the full thickness reaches each axis.
    // Only the wider interaction targets remain restricted to the mathematical domain.
    const shapes = element('g', {});
    svg.append(shapes);
    const ordered = [...currentState.lines, ...currentState.curves].sort((a, b) => Number(selectedIds.has(a.id)) - Number(selectedIds.has(b.id)));
    for (const line of ordered) {
      const model=objectModel(line),pieces=model.visiblePieces(bounds,currentState);
      if (!pieces.length) continue;
      shapes.append(STROKE_RENDERER.render(line,pieces,viewport,{
        quadratic:model.quadratic,connect:model.quadratic,groupClass:line.type==='curve'?'graph-curve':`graph-line${line.style==='dashed'?' is-dashed':''}`,
        selected:selectedIds.has(line.id),clipId:lineClipId,title:`${line.name} · 드래그하여 이동`,
      }));
    }

    for (const sketch of currentState.sketches) shapes.append(drawSketch(sketch,viewport,currentState,{selected:selectedIds.has(sketch.id),clipId:lineClipId}));
    appendCreationLayers('sketches');
    for (const sum of currentState.sums) {
      const pieces=objectModel(sum).visiblePieces(bounds,currentState);
      if (pieces.length) shapes.append(STROKE_RENDERER.render(sum,pieces,viewport,{
        groupClass:'graph-sum',selected:selectedIds.has(sum.id),clipId:lineClipId,action:'select',title:`${sum.name} · 원본을 수정하면 자동 갱신`,
      }));
    }
    appendCreationLayers('lines');
    const pointLayer = element('g', { class: 'graph-points' });
    svg.append(pointLayer);
    for (const sketch of currentState.sketches) {
      const minimum=displayedSketchMinimum(sketch,bounds,currentState);
      if (!minimum) continue;
      const p=toScreen(minimum), marker=element('g',{'data-minimum-for':sketch.id,'pointer-events':'none','aria-label':`${sketch.name} 최저점`});
      marker.append(element('circle',{cx:p.x,cy:p.y,r:4.5,fill:sketch.color}),
        element('text',{x:Math.max(8,Math.min(width-50,p.x+10)),y:Math.max(16,p.y-10),class:'point-name'},'최저점'));
      pointLayer.append(marker);
    }
    for (const point of currentState.points) {
      const { x, y } = toScreen(point.anchor);
      if (x < plot.left || x > plot.right || y < plot.top || y > plot.bottom) continue;
      const selected = selectedIds.has(point.id);
      const group = element('g', { style: `--point-color:${point.color}`, 'data-point-id': point.id });
      if (selected) group.append(element('circle', { cx: x, cy: y, r: 10, class: 'point-selection', 'aria-hidden': 'true' }));
      group.append(element('circle', { cx: x, cy: y, r: selected ? 5.5 : 4.5, class: 'plotted-point', 'aria-hidden': 'true' }));
      const hit = element('circle', { cx: x, cy: y, r: 12, class: 'point-hit', 'data-id': point.id, 'data-action': 'move', tabindex: 0, role: 'button', 'aria-label': `${point.name || '점'} 이동`, 'aria-pressed': selected });
      group.append(hit);
      pointLayer.append(group);
      if (point.name) {
        const label = element('text', { x: x + 12, y: y - 12, class: 'point-name', 'data-point-name': point.id }, point.name);
        label.append(element('title', {}, point.name));
        group.append(label);
        let short = point.name;
        const maxWidth = Math.min(220, width - 16);
        while (label.getComputedTextLength() > maxWidth && short.length > 1) {
          short = short.slice(0, -1);
          label.firstChild.textContent = `${short}…`;
        }
        const labelWidth = label.getComputedTextLength();
        label.setAttribute('x', String(Math.max(8, Math.min(width - labelWidth - 8, x + 12))));
        label.setAttribute('y', String(Math.max(16, y - 12)));
      }
      if (point.showCoordinates) {
        const label = element('text', { x: x + 12, y: Math.max(point.name ? 31 : 16, y + (point.name ? 4 : -12)), class: 'point-name point-coordinates', 'data-point-coordinates': point.id }, pointCoordinatesLabel(point.anchor, currentState.quadrantMode, currentState));
        label.append(element('title', {}, `(${point.anchor.x}, ${point.anchor.y})`));
        group.append(label);
        const length = label.getComputedTextLength();
        if (length > width - 16) { label.setAttribute('textLength', width - 16); label.setAttribute('lengthAdjust', 'spacingAndGlyphs'); }
        label.setAttribute('x', Math.max(8, Math.min(width - Math.min(length, width - 16) - 8, x + 12)));
        label.setAttribute('y', Math.min(height - 8, Number(label.getAttribute('y'))));
      }
    }
    const fillLabels = element('g', { class: 'fill-label-layer', 'pointer-events': 'none', 'clip-path': `url(#${clipId})` });
    for (const fill of currentState.fills ?? []) appendFillLabel(fillLabels, fill, fill.id);
    svg.append(fillLabels);
    svg.append(element('g', { class: 'snap-feedback-layer', 'pointer-events': 'none' }));
    updateSnapFeedback(drag?.object.type === 'point' ? currentState.points.find((point) => point.id === drag.object.id)?.anchor : undefined);
    if (marquee?.active) {
      const rect=selectionRectangle(marquee.start,marquee.end,bounds);
      const a=toScreen({x:rect.xMin,y:rect.yMin}),b=toScreen({x:rect.xMax,y:rect.yMax});
      svg.append(element('rect',{x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(b.x-a.x),height:Math.abs(b.y-a.y),class:'selection-marquee','pointer-events':'none','aria-hidden':'true'}));
    }
    const selected = objectsOf(currentState).find((object) => object.id === currentState.selectedId);
    const handles=renderEditingHandles(selected,viewport,currentState,lineClipId);
    if (handles) svg.append(handles);
  }

  // Draft layers keep their place in the SVG order; only the active tool draws into one.
  function drawCreation(tool, layer, options) {
    layer.replaceChildren();
    const creation = activeCreation();
    if (creation?.tool === tool) tool.draw(creation.session, layer, creationContext, options);
  }
  function appendCreationLayers(slot) {
    for (const [mode, tool] of Object.entries(CREATION_TOOLS)) if (tool.slot === slot) {
      const layer = element('g', { ...tool.layerAttributes(creationContext), 'data-creation-layer': mode });
      svg.append(layer); drawCreation(tool, layer, { rendering: true });
    }
  }
  const creationContext = {
    get state() { return currentState; }, get viewport() { return viewport; }, get pointer() { return pointer; },
    get snapTarget() { return snapTarget; }, get segmentSnap() { return segmentSnap; }, store, clipId,
    setSegmentSnap(value) { segmentSnap = value; },
    worldPoint: event => worldPoint(event), snappedPosition: (...args) => snappedPosition(...args), segmentPosition: (...args) => segmentPosition(...args),
    inside: point => point.x >= viewport.bounds.xMin && point.x <= viewport.bounds.xMax && point.y >= viewport.bounds.yMin && point.y <= viewport.bounds.yMax,
    capturePointer: id => svg.setPointerCapture(id),
    releasePointer: id => { if (id != null && svg.hasPointerCapture(id)) svg.releasePointerCapture(id); },
    redraw(tool) {
      const mode = Object.keys(CREATION_TOOLS).find(key => CREATION_TOOLS[key] === tool), layer = svg.querySelector(`[data-creation-layer="${mode}"]`);
      if (layer) drawCreation(tool, layer);
    },
    updateSnapFeedback: point => updateSnapFeedback(point),
    fillRegions: () => fillRegions(), fillPath: fill => fillPath(fill), appendFillLabel: (...args) => appendFillLabel(...args),
  };

  function snappedMove(anchor,event,axis) {
    const candidate=snappedPosition(anchor,event,axis),aligned=axisAlignedSnap(anchor,candidate,axis);
    if (!aligned) {snapTarget=null;return anchor;}
    return aligned;
  }
  function interactionContext() {
    return {state:currentState,viewport,snappedMove,segmentPosition,segmentTargets,snapTargets:segmentTargets,segmentOptions,tangentSnap};
  }
  function applyInteraction(result) {
    if (!result) return;
    if (Object.hasOwn(result,'tangentSnap')) tangentSnap=result.tangentSnap;
    if (Object.hasOwn(result,'segmentSnap')) segmentSnap=result.segmentSnap;
    if (result.patch) store.updateSelected(result.patch);
  }
  /**
   * After a drag or nudge: forget the moved parts' old magnet alignments and record the one the
   * gesture ended on (links). A set records on the member that landed; links inside it stay.
   */
  function recordGestureLinks(object, action, { snapTarget: point, tangentSnap: stroke }) {
    if (object.type === 'group') {
      const members = object.members ?? [], moving = new Set(members.map(member => member.id));
      for (const member of members) store.recordSnaps(member.id, { roles: LINK_ROLES, moving,
        snaps: stroke?.owner === member.id ? { [stroke.ownerRole]: stroke } : {} });
      return;
    }
    const roles = rolesChangedBy(object.type, action), current = objectsOf(currentState).find(item => item.id === object.id);
    const placed = key => current?.type === 'sketch' ? sketchRolePoint(current, key) : current?.[key];
    const at = (key, candidate) => candidate && placed(key) && distance(placed(key), candidate.point) <= 1e-8 ? candidate : null;
    let snaps = {};
    if (object.type === 'point') snaps = { anchor: at('anchor', point) };
    else if (object.type === 'sketch' && sketchActionRole(action)) snaps = { [sketchActionRole(action)]: at(sketchActionRole(action), point) };
    else if (Object.hasOwn(LINE_END_ACTIONS, action)) snaps = { [LINE_END_ACTIONS[action] ? 'end' : 'start']: stroke };
    else if (stroke) snaps = String(stroke.key ?? '').startsWith('line-end') ? { [stroke.endIndex ? 'end' : 'start']: stroke } : { shape: stroke };
    store.recordSnaps(object.id, { roles, snaps });
  }
  function worldPoint(event) {
    const bounds = svg.getBoundingClientRect();
    const x = (event.clientX - bounds.left) * viewport.width / bounds.width;
    const y = (event.clientY - bounds.top) * viewport.height / bounds.height;
    return toWorld({ x, y }, viewport);
  }

  function updateMarquee(event) {
    if (!marquee || marquee.pointerId!==event.pointerId) return;
    const point=worldPoint(event);
    marquee.end=point;
    if (!marquee.active && distance(marquee.start,point)*viewport.unit<4) return;
    marquee.active=true;
    const ids=objectsInRectangle(currentState,selectionRectangle(marquee.start,point,viewport.bounds));
    // A shape inside a set brings in the whole set.
    const picked=[...new Set(ids.map(id=>outermostGroup(currentState,id)?.id??id))];
    store.selectObjects(marquee.additive?[...marquee.base,...picked]:picked);
  }
  function cancelMarquee(restore=true) {
    if (!marquee) return;
    const previous=marquee;marquee=null;
    if (svg.hasPointerCapture(previous.pointerId)) svg.releasePointerCapture(previous.pointerId);
    if (restore) store.selectObjects(previous.base);
  }

  // Space+drag or the middle button moves the sheet, with any tool and without touching the document.
  const canPan = () => Boolean(store.setView) && zoomable(currentState.quadrantMode);
  function startPan(event) {
    panning = { pointerId: event.pointerId, client: { x: event.clientX, y: event.clientY }, pan: currentState.pan };
    event.preventDefault(); svg.setPointerCapture(event.pointerId);
    svg.classList.add('is-panning'); updateSnapFeedback();
  }
  function updatePan(event) {
    if (event.pointerId !== panning.pointerId) return;
    const rect = svg.getBoundingClientRect();
    store.setView({ pan: panBy(panning.pan, (event.clientX - panning.client.x) * viewport.width / rect.width,
      (event.clientY - panning.client.y) * viewport.height / rect.height, viewport) });
  }
  function endPan() {
    const { pointerId } = panning;
    panning = null; svg.classList.remove('is-panning');
    if (svg.hasPointerCapture(pointerId)) svg.releasePointerCapture(pointerId);
    updateSnapFeedback();
  }
  function holdSpace(held) {
    spaceHeld = held; svg.classList.toggle('can-pan', held); updateSnapFeedback();
  }
  // Space belongs to the canvas under the pointer, so it does not press a tool button clicked just before.
  // Text fields and controls reached with Tab keep their own Space (:focus-visible cannot tell: the key itself sets it).
  const spaceKey = event => {
    if (event.type === 'keydown' && event.key === 'Tab') tabbed = true;
    if (event.code !== 'Space') return;
    if (!spaceHeld) {
      const own = tabbed || event.target?.closest?.('input[type="text"],input[type="number"],textarea,[contenteditable="true"]');
      if (event.type !== 'keydown' || event.repeat || own || !pointer || drag || marquee || !canPan()
        || event.ctrlKey || event.metaKey || event.altKey || document.querySelector('dialog[open]')) return;
    }
    event.preventDefault(); event.stopPropagation();
    if (spaceHeld !== (event.type === 'keydown')) holdSpace(!spaceHeld);
  };
  const dropSpace = () => { if (spaceHeld) holdSpace(false); };
  document.addEventListener('keydown', spaceKey, true);
  document.addEventListener('keyup', spaceKey, true);
  window.addEventListener('blur', dropSpace);
  // The middle button would start the browser's autoscroll.
  svg.addEventListener('mousedown', event => { if (event.button === 1 && canPan()) event.preventDefault(); });

  svg.addEventListener('pointerdown', (event) => {
    if (drag || marquee || panning) return;
    if ((event.button === 1 || (event.button === 0 && spaceHeld)) && canPan()) { pointer = event; startPan(event); return; }
    // Canvas pointer handlers prevent the browser's normal focus change. Finish a
    // preceding inspector input before starting a separate drawing/drag history step.
    if (event.button===0 && document.activeElement?.matches('input,textarea,[contenteditable="true"]')) document.activeElement.blur();
    pointer = event;
    if (event.button !== 0) return;
    const creation = activeCreation();
    if (creation?.tool.pointerDown(creation.session, event, creationContext)) return;
    if (currentState.duplicatePanel) {
      event.preventDefault();
      const id=event.target.closest('[data-id]')?.dataset.id;
      store.selectObject(id?canvasPick(currentState,id):null);
      return;
    }
    const target = event.target.closest('[data-id]');
    if (!target) {
      const point=worldPoint(event),bounds=viewport.bounds;
      if (currentState.handSelected && point.x>=bounds.xMin && point.x<=bounds.xMax && point.y>=bounds.yMin && point.y<=bounds.yMax) {
        marquee={pointerId:event.pointerId,start:point,end:point,base:[...selectedIdsOf(currentState)],additive:event.shiftKey||event.ctrlKey||event.metaKey,active:false};
        event.preventDefault();svg.focus({preventScroll:true});svg.setPointerCapture(event.pointerId);
      } else store.selectObject(null);
      return;
    }
    // A second press on the same shape picks that one shape inside its set. The browser sends no
    // dblclick here: the first press re-renders the SVG and captures the pointer.
    const rawId=target.dataset.id;
    const double=lastPress&&lastPress.id===rawId&&event.timeStamp-lastPress.time<DOUBLE_PRESS_MS&&Math.hypot(event.clientX-lastPress.x,event.clientY-lastPress.y)<DOUBLE_PRESS_PX;
    const sameAction=double&&lastPress.action===target.dataset.action;
    lastPress=double?null:{id:rawId,action:target.dataset.action,time:event.timeStamp,x:event.clientX,y:event.clientY};
    // On the selected free curve a double press adds a through point; on a through point it removes it.
    const sketch=currentState.selectedId===rawId&&currentState.sketches.find(curve=>curve.id===rawId);
    if (sameAction&&sketch) {
      const through=/^sketch-point:(.+)$/.exec(target.dataset.action??'');
      if (target.dataset.action==='move'||through) {
        event.preventDefault();
        if (through) store.removeSketchPoint(through[1]); else store.insertSketchPoint(worldPoint(event));
        return;
      }
    }
    const pickedId=double&&outermostGroup(currentState,rawId)?rawId:canvasPick(currentState,rawId);
    const object = objectsOf(currentState).find((item) => item.id === pickedId);
    if (!object) return;
    if (currentState.handSelected && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();svg.focus({preventScroll:true});store.selectObject(object.id,{toggle:true});return;
    }
    const controller=interactionFor(object);
    if (!controller.canDrag(object,target.dataset.action)) {event.preventDefault();store.selectObject(object.id);return;}
    const anchor=controller.start(object,interactionContext());
    if (!anchor) return;
    const startPatch=controller.startPatch(object,anchor);
    const { rebase, ...placed } = startPatch;
    // Pressing an inner point of a free curve gives it the tangent and reach handles.
    if (object.type==='sketch') {
      const action=target.dataset.action, through=/^sketch-point:(.+)$/.exec(action??'');
      if (through) store.focusSketchPoint(object.id,`through:${through[1]}`);
      else if (action==='sketch-middle') store.focusSketchPoint(object.id,'anchor');
    }
    // The start patch (a line's re-anchoring) waits for the drag: a press that only selects edits nothing.
    drag = { pointerId: event.pointerId, action: target.dataset.action, start: worldPoint(event), client: { x: event.clientX, y: event.clientY }, moving: false, startPatch, object: { ...structuredClone(object), ...placed, ...controller.dragSnapshot(object,interactionContext()) } };
    segmentSnap = null;
    snapTarget = null; tangentSnap = null;
    store.beginHistory();
    event.preventDefault();
    svg.setPointerCapture(event.pointerId);
    svg.classList.add('is-dragging');
    store.selectObject(object.id);
  });
  const movePointer = (event) => {
    pointer = event;
    if (event.type === 'pointermove') tabbed = false;
    if (panning) {updatePan(event);return;}
    if (marquee) {updateMarquee(event);return;}
    const creation = activeCreation();
    if (!drag && creation?.tool.pointerMove(creation.session, event, creationContext)) return;
    if (!drag) {
      updateSnapFeedback();
      return;
    }
    if (event.pointerId !== drag.pointerId) return;
    if (!drag.moving) {
      if (Math.hypot(event.clientX - drag.client.x, event.clientY - drag.client.y) < DRAG_START_PX) return;
      drag.moving = true;
      store.updateSelected(drag.startPatch);
    }
    const point = worldPoint(event);
    applyInteraction(interactionFor(drag.object).drag(drag.object,drag.action,drag.start,point,event,interactionContext()));
  };
  svg.addEventListener('pointermove',movePointer);
  const refreshModifiers = event => {
    if (!['Alt','Shift'].includes(event.key)||!pointer||document.querySelector('dialog[open]')
      ||event.target?.closest?.('input,textarea,select,[contenteditable="true"]')) return;
    if (!drag&&!usesDrawingPointer(currentState)) return;
    movePointer({pointerId:pointer.pointerId,pointerType:pointer.pointerType,clientX:pointer.clientX,clientY:pointer.clientY,
      button:pointer.button,buttons:pointer.buttons,target:pointer.target,altKey:event.altKey,shiftKey:event.shiftKey,ctrlKey:event.ctrlKey,metaKey:event.metaKey});
  };
  document.addEventListener('keydown',refreshModifiers);
  document.addEventListener('keyup',refreshModifiers);
  const creationKey = event => {
    if (event.defaultPrevented||event.ctrlKey||event.metaKey||event.altKey||event.isComposing||document.querySelector('dialog[open]')
      ||event.target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])')) return;
    const creation=activeCreation();
    if (creation?.tool.keyDown(creation.session,event,creationContext)) event.preventDefault();
  };
  document.addEventListener('keydown',creationKey);
  const stopDrag = (event) => {
    if (panning) { if (panning.pointerId === event.pointerId) endPan(); return; }
    const creation = activeCreation();
    if (event.type==='pointercancel'&&!drag) {
      pointer=null;snapTarget=null;segmentSnap=null;
      creation?.tool.clearHover(creation.session,creationContext);updateSnapFeedback();
    }
    if (marquee?.pointerId===event.pointerId) {
      if (event.type==='pointerup') {
        updateMarquee(event);
        const previous=marquee;marquee=null;
        if (svg.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId);
        if (!previous.active && !previous.additive) store.selectObject(null);
        else render();
      } else cancelMarquee();
      return;
    }
    if (!drag) creation?.tool.pointerEnd(creation.session, event, creationContext);
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (drag.moving) recordGestureLinks(drag.object, drag.action, { snapTarget, tangentSnap });
    drag = null;
    snapTarget = null;
    tangentSnap = null;
    segmentSnap = null;
    svg.classList.remove('is-dragging');
    if (svg.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId);
    store.endHistory();
    render();
  };
  svg.addEventListener('pointerenter', (event) => { pointer = event; tabbed = false; updateSnapFeedback(); });
  svg.addEventListener('pointerleave', () => {
    if (drag || marquee || panning) return;
    pointer = null; segmentSnap=null; snapTarget=null;
    const creation = activeCreation();
    creation?.tool.clearHover(creation.session, creationContext);
    updateSnapFeedback();
  });
  // The mouse wheel zooms this graph's view about the pointer; the page does not scroll under it.
  svg.addEventListener('wheel', (event) => {
    if (!canPan() || !event.deltaY) return;
    event.preventDefault();
    if (panning) return;
    const scale = event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 400 : 1;
    store.setView(zoomAt(currentState, worldPoint(event), wheelZoom(currentState.zoom, event.deltaY * scale), viewport.unit));
  }, { passive: false });
  svg.addEventListener('pointerup', stopDrag);
  svg.addEventListener('pointercancel', stopDrag);
  svg.addEventListener('lostpointercapture', stopDrag);
  svg.addEventListener('keydown', (event) => {
    if (event.key==='Escape' && marquee) {event.preventDefault();event.stopPropagation();cancelMarquee();return;}
    const target = event.target.closest('[data-id]');
    if (!target) return;
    const keys = ['Enter', ' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const id = target.dataset.id, picked = canvasPick(currentState, id);
    if (currentState.duplicatePanel) { store.selectObject(picked); return; }
    const action = target.dataset.action;
    const label = target.getAttribute('aria-label');
    if ((event.ctrlKey || event.metaKey) && ['Enter',' '].includes(event.key)) {store.selectObject(picked,{toggle:true});return;}
    store.selectObject(picked);
    const line = objectsOf(currentState).find((item) => item.id === picked);
    if (!line) return;
    if (event.key.startsWith('Arrow')) {
      // A nudge re-places the shape by hand: its alignments for the moved parts are forgotten.
      store.beginHistory();
      const result=interactionFor(line).keyboard(line,action,event,interactionContext());
      applyInteraction(result);
      if (result?.patch) recordGestureLinks(line.type==='group'?{...line,members:result.patch.members}:line,action,{});
      store.endHistory();
    }
    // Rendering recreates SVG nodes, so restore keyboard focus to the same control.
    [...svg.querySelectorAll('[data-id]')].find((node) => node.dataset.id === id && node.getAttribute('aria-label') === label)?.focus();
  });

  const observer = new ResizeObserver(render);
  observer.observe(container);
  const unsubscribe = store.subscribe((state) => {
    if (state.historyRevision!==currentState.historyRevision || state.activeDiagramId!==currentState.activeDiagramId
      ||toolModeOf(state)!==toolModeOf(currentState)||state.pointSnap!==currentState.pointSnap) {
      snapTarget=null;tangentSnap=null;segmentSnap=null;
    }
    if (state.historyRevision !== currentState.historyRevision || state.activeDiagramId !== currentState.activeDiagramId
      || !state.segmentSnap) segmentSnap = null;
    if (marquee && (!state.handSelected || state.historyRevision!==currentState.historyRevision)) cancelMarquee(false);
    // Every tool drops its own stale draft, including tools that were just switched off.
    for (const [mode, tool] of Object.entries(CREATION_TOOLS)) tool.sync(creationSessions[mode], state, currentState, creationContext);

    if (state.historyRevision !== currentState.historyRevision && drag) {
      const pointerId = drag.pointerId;
      drag = null;
      tangentSnap = null;
      svg.classList.remove('is-dragging');
      if (svg.hasPointerCapture(pointerId)) svg.releasePointerCapture(pointerId);
    }
    currentState = state;
    render();
  });
  return () => { observer.disconnect(); unsubscribe(); document.removeEventListener('keydown',refreshModifiers); document.removeEventListener('keyup',refreshModifiers); document.removeEventListener('keydown',creationKey); document.removeEventListener('keydown',spaceKey,true); document.removeEventListener('keyup',spaceKey,true); window.removeEventListener('blur',dropSpace);cancelMarquee(false); svg.remove(); };
}
