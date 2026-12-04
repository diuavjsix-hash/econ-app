import { mountGraph } from './graph/canvas.js';
import { QUADRANT_MODES, isDefaultView } from './graph/viewport.js';
import { button as buttonMarkup } from './ui/controls.js';
import { icon } from './ui/icons.js';
import { selectedIdsOf } from './objects.js';
import { toolModeFlags, toolModeOf } from './tool-modes.js';

export function diagramState(state, id) {
  const diagram = state.diagrams.find(d => d.id === id);
  const active = state.activeDiagramId === id;
  // Inactive diagrams show no tool mode, selection or editing handles.
  return { ...state, ...diagram, ...toolModeFlags(active ? toolModeOf(state) : null),
    selectedIds: active ? selectedIdsOf(state) : [], selectedId: active ? state.selectedId : null };
}

export function mountWorkspace(root, store) {
  const grid = root.querySelector('#graph');
  const cards = new Map();
  const name = root.querySelector('#diagram-name');
  const quadrant = root.querySelector('#diagram-quadrant');
  const directionX = root.querySelector('#diagram-x-direction');
  const directionY = root.querySelector('#diagram-y-direction');
  name.addEventListener('input', () => store.updateDiagram({ name: name.value }));
  quadrant.addEventListener('change', () => store.update({ quadrantMode: quadrant.value }));
  directionX.addEventListener('change', () => store.updateDiagram({ flipX: directionX.value === 'left' }));
  directionY.addEventListener('change', () => store.updateDiagram({ flipY: directionY.value === 'down' }));

  const unsubscribe = store.subscribe(state => {
    for (const [index, diagram] of state.diagrams.entries()) {
      let card = cards.get(diagram.id);
      if (!card) {
        const element = document.createElement('section');
        element.className = 'diagram-card';
        element.dataset.diagramId = diagram.id;
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'diagram-title';
        const graph = document.createElement('div'); graph.className = 'graph-container';
        element.append(button, graph); grid.append(element);
        // Shown only while the view differs from the default one.
        element.insertAdjacentHTML('beforeend', buttonMarkup({ label: '100%', icon: icon('reset'), size: 'sm', className: 'view-reset', title: '처음 보기로', hidden: true }));
        const reset = element.querySelector('.view-reset');
        reset.addEventListener('click', () => store.setDiagramView(diagram.id, { zoom: 1, pan: { x: 0, y: 0 } }));
        const activate = () => store.selectDiagram(diagram.id);
        element.addEventListener('pointerdown', activate, true);
        element.addEventListener('keydown', activate, true);
        button.addEventListener('click', () => { activate(); store.selectObject(null); });
        const scoped = {
          getState: () => diagramState(store.getState(), diagram.id),
          subscribe: listener => store.subscribe(snapshot => listener(diagramState(snapshot, diagram.id))),
          setView: view => store.setDiagramView(diagram.id, view),
          ...Object.fromEntries(['beginHistory', 'endHistory', 'addLine', 'addPoint', 'addSketch', 'addDashedLine', 'addFill', 'selectObject', 'selectObjects', 'updateSelected', 'recordSnaps', 'insertSketchPoint', 'removeSketchPoint', 'focusSketchPoint'].map(method => [method, (...args) => store[method](...args)])),
        };
        card = { element, button, reset, dispose: mountGraph(graph, scoped) };
        cards.set(diagram.id, card);
      }
      const active = diagram.id === state.activeDiagramId;
      card.element.classList.toggle('is-active', active);
      const percent = `${Math.round(diagram.zoom * 100)}%`;
      card.reset.hidden = isDefaultView(diagram);
      card.reset.querySelector('span').textContent = percent;
      card.reset.setAttribute('aria-label', `배율 ${percent}, 처음 보기로`);
      card.reset.classList.toggle('is-below', diagram.flipY);
      card.element.setAttribute('aria-label', diagram.name || `그래프 ${index + 1}`);
      card.button.textContent = diagram.name || `그래프 ${index + 1}`;
      card.button.setAttribute('aria-pressed', String(active));
      card.button.title = `${QUADRANT_MODES[diagram.quadrantMode].label} · ${diagram.flipX ? 'x ←' : 'x →'} · ${diagram.flipY ? 'y ↓' : 'y ↑'}`;
    }
    const active = state.diagrams.find(d => d.id === state.activeDiagramId);
    if (name.value !== active.name) name.value = active.name;
    quadrant.value = active.quadrantMode;
    directionX.value = active.flipX ? 'left' : 'right';
    directionY.value = active.flipY ? 'down' : 'up';
  });
  return () => { unsubscribe(); for (const card of cards.values()) card.dispose(); };
}
