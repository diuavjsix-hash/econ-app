import test from 'node:test';
import assert from 'node:assert/strict';
import { createViewport, clampZoom, clampPan, wheelZoom, zoomAt, panBy, isDefaultView, toScreen, toWorld, gridStep, zoomable, ZOOM_MIN, ZOOM_MAX } from '../src/graph/viewport.js';
import { dragTranslation } from '../src/graph/movement.js';
import { createStore } from '../src/state.js';
import { serializeActive } from './fixtures/document.js';

test('zoom alone scales the unit and keeps the origin in place; the box format keeps its fit', () => {
  const base = createViewport(800, 540, 'first'), zoomed = createViewport(800, 540, 'first', { zoom: 2 });
  assert.equal(zoomed.unit, base.unit * 2);
  assert.equal(zoomed.cx, base.cx); assert.equal(zoomed.cy, base.cy);
  assert.equal(zoomed.bounds.xMin, 0); assert.equal(zoomed.bounds.yMin, 0);
  assert.ok(Math.abs(zoomed.bounds.xMax - base.bounds.xMax / 2) < 1e-12, 'zooming in shows half the range');
  const all = createViewport(800, 540, 'all', { zoom: 0.5 }), allBase = createViewport(800, 540, 'all');
  assert.ok(Math.abs(all.bounds.xMin - allBase.bounds.xMin * 2) < 1e-12 && Math.abs(all.bounds.yMax - allBase.bounds.yMax * 2) < 1e-12);
  const box = createViewport(800, 540, 'edgeworth', { zoom: 3 }), boxBase = createViewport(800, 540, 'edgeworth');
  assert.deepEqual(box, boxBase); assert.equal(zoomable('edgeworth'), false); assert.equal(zoomable('first'), true);
});

test('zoom limits, wheel steps, the exact default and the grid spacing', () => {
  assert.equal(clampZoom(100), ZOOM_MAX); assert.equal(clampZoom(0.001), ZOOM_MIN); assert.equal(clampZoom(NaN), 1);
  assert.equal(wheelZoom(1.05, 20), 1, 'coming back near 1 lands exactly on it');
  assert.equal(wheelZoom(0.99, -20), 1, 'so does stepping across it');
  let touchpad = 1;
  for (let i = 0; i < 30; i++) touchpad = wheelZoom(touchpad, -4);
  assert.ok(touchpad > 1.15, 'small touchpad steps leave 1 instead of sticking to it');
  assert.ok(wheelZoom(1, -100) > 1.1 && wheelZoom(1, 100) < 0.9, 'wheel up zooms in, wheel down zooms out');
  let zoom = 1;
  for (let i = 0; i < 4; i++) zoom = wheelZoom(zoom, -100);
  for (let i = 0; i < 4; i++) zoom = wheelZoom(zoom, 100);
  assert.equal(zoom, 1, 'the same notches back return exactly to 1');
  assert.equal(gridStep(30), 1); assert.equal(gridStep(8), 1); assert.equal(gridStep(120), 1);
  assert.equal(gridStep(3), 5); assert.equal(gridStep(1.6), 5); assert.equal(gridStep(0.5), 20);
  assert.equal(gridStep(200), 0.2); assert.equal(gridStep(560), 0.1);
});

test('zoom is graph view state: no undo step, no JSON field, kept across format changes', () => {
  const store = createStore();
  const [first] = store.getState().diagrams.map(d => d.id);
  const fresh = createStore();
  fresh.setView({ zoom: 3, pan: { x: 2, y: 1 } });
  assert.equal(fresh.getState().canUndo, false, 'zooming is not an undo step');
  assert.equal(fresh.undo(), false);
  const before = JSON.stringify(serializeActive(store.getState()));
  store.setView({ zoom: 2, pan: { x: 4, y: 3 } });
  let state = store.getState();
  assert.equal(state.zoom, 2); assert.equal(state.diagrams.find(d => d.id === first).zoom, 2);
  assert.equal(JSON.stringify(serializeActive(state)), before, 'zoom is not saved in the JSON');
  assert.deepEqual(state.pan, { x: 4, y: 3 });
  store.configureWorkspace('upper'); assert.equal(store.getState().zoom, 2);
  assert.deepEqual(store.getState().pan, { x: 0, y: 0 }, 'another format starts at its own origin');
  store.addPoint({ x: 1, y: 1 }); store.undo();
  assert.equal(store.getState().zoom, 2, 'undo leaves the view alone');
  store.setDiagramView('missing', { zoom: 3 }); assert.equal(store.getState().zoom, 2);
});

test('zooming keeps the math point under the pointer in place, in every format and direction', () => {
  for (const quadrantMode of ['first', 'upper', 'face', 'all']) for (const flipX of [false, true]) for (const flipY of [false, true]) {
    const options = { quadrantMode, flipX, flipY }, view = state => createViewport(800, 540, quadrantMode, { ...options, ...state });
    let state = { zoom: 1, pan: { x: 0, y: 0 } };
    const screen = { x: 430, y: 210 };
    for (let i = 0; i < 6; i++) {
      const before = toWorld(screen, view(state));
      state = zoomAt({ ...options, ...state }, before, wheelZoom(state.zoom, -100), view(state).unit);
      const after = toScreen(before, view(state));
      assert.ok(Math.hypot(after.x - screen.x, after.y - screen.y) < 1e-8, `${quadrantMode} ${flipX} ${flipY}`);
    }
    assert.ok(state.zoom > 2);
    for (let i = 0; i < 6; i++) state = zoomAt({ ...options, ...state }, toWorld(screen, view(state)), wheelZoom(state.zoom, 100), view(state).unit);
    assert.ok(isDefaultView(state), 'the same notches back at the same place return to the default view');
  }
});

test('zooming beside an axis keeps that axis; zooming out never shows values the format leaves out', () => {
  const view = state => createViewport(800, 540, 'first', state), start = { quadrantMode: 'first', zoom: 1, pan: { x: 0, y: 0 } };
  const nearX = toWorld({ x: 400, y: view(start).cy - 8 }, view(start));
  const zoomed = zoomAt(start, nearX, 4, view(start).unit);
  assert.equal(zoomed.pan.y, 0, 'the x axis stays'); assert.ok(zoomed.pan.x > 1);
  const out = zoomAt(start, { x: 6, y: 5 }, 0.5, view(start).unit);
  assert.deepEqual(out.pan, { x: 0, y: 0 });
  assert.deepEqual(clampPan({ x: -3, y: -3 }, 'first'), { x: 0, y: 0 });
  assert.deepEqual(clampPan({ x: -3, y: -3 }, 'upper'), { x: -3, y: 0 });
  assert.deepEqual(clampPan({ x: -3, y: -3 }, 'all'), { x: -3, y: -3 });
  for (const mode of ['edgeworth', 'stacked', 'stacked3', 'grid']) assert.deepEqual(clampPan({ x: 3, y: 3 }, mode), { x: 0, y: 0 });
  assert.deepEqual(createViewport(800, 540, 'stacked', { pan: { x: 3, y: 3 } }), createViewport(800, 540, 'stacked'));
});

test('dragging the sheet moves it with the pointer; a shape whose anchor is out of view does not jump', () => {
  for (const flipX of [false, true]) for (const flipY of [false, true]) {
    const before = createViewport(800, 540, 'all', { flipX, flipY, zoom: 2 }), grabbed = toWorld({ x: 300, y: 200 }, before);
    const after = createViewport(800, 540, 'all', { flipX, flipY, zoom: 2, pan: panBy({ x: 0, y: 0 }, 90, -40, before) });
    const moved = toScreen(grabbed, after);
    assert.ok(Math.hypot(moved.x - 390, moved.y - 160) < 1e-8);
  }
  const bounds = { xMin: 5, xMax: 10, yMin: 3, yMax: 8 };
  assert.deepEqual(dragTranslation({ x: 1, y: 12 }, { x: 6, y: 4 }, { x: 7, y: 4.5 }, false, bounds, 0.5).anchor, { x: 2, y: 12.5 });
  assert.deepEqual(dragTranslation({ x: 9, y: 1 }, { x: 6, y: 5 }, { x: 9, y: 4 }, false, bounds, 0.5).anchor, { x: 12, y: 0 }, 'out of view in one direction lifts both anchor limits');
  assert.deepEqual(dragTranslation({ x: 9, y: 1 }, { x: 6, y: 5 }, { x: 40, y: 4 }, false, bounds, 0.5).anchor, { x: 12.5, y: 0 }, 'the grabbed spot stays in view');
  assert.deepEqual(dragTranslation({ x: 6, y: 4 }, { x: 6, y: 4 }, { x: 0, y: 20 }, false, bounds, 0.5).anchor, { x: 5.5, y: 7.5 }, 'a visible anchor stays in view');
});
