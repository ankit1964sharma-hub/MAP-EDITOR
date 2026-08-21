import { type PointerEvent as ReactPointerEvent, type WheelEvent, useEffect, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { Route, Switch, Router as WouterRouter, useLocation } from 'wouter';
import {
  Building2,
  Check,
  CircleDashed,
  Cloud,
  Hand,
  MapPinned,
  MousePointer2,
  PencilRuler,
  Plus,
  Redo2,
  Save,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import NotFound from '@/pages/not-found';

type Tool = 'select' | 'road' | 'roundabout' | 'building';
type Point = { x: number; y: number };
type Road = { id: string; points: Point[] };
type Roundabout = { id: string; x: number; y: number; r: number };
type Building = { id: string; x: number; y: number; w: number; h: number };
type MapData = { roads: Road[]; roundabouts: Roundabout[]; buildings: Building[] };
type Selection = { type: 'road' | 'roundabout' | 'building'; id: string } | null;
type Viewport = { zoom: number; panX: number; panY: number };
type Snapshot = { id: string; name: string; createdAt: number; map: MapData };
type Interaction =
  | { mode: 'draw'; points: Point[] }
  | { mode: 'pan'; start: Point; viewport: Viewport }
  | { mode: 'move'; type: 'road' | 'roundabout' | 'building'; id: string; start: Point; map: MapData }
  | { mode: 'resize'; id: string; start: Point; building: Building; map: MapData }
  | null;

const queryClient = new QueryClient();
const MAP_STORAGE = 'greenway-map-editor-map';
const VIEWS_STORAGE = 'greenway-map-editor-views';

const initialMap: MapData = {
  roads: [
    { id: 'road-riverbend', points: [{ x: 80, y: 500 }, { x: 160, y: 453 }, { x: 255, y: 468 }, { x: 340, y: 420 }, { x: 455, y: 432 }, { x: 552, y: 368 }, { x: 665, y: 382 }, { x: 790, y: 330 }, { x: 918, y: 350 }] },
    { id: 'road-canopy', points: [{ x: 160, y: 120 }, { x: 214, y: 180 }, { x: 292, y: 207 }, { x: 345, y: 278 }, { x: 434, y: 297 }, { x: 540, y: 265 }, { x: 625, y: 210 }, { x: 758, y: 225 }, { x: 874, y: 185 }] },
    { id: 'road-east', points: [{ x: 665, y: 382 }, { x: 702, y: 450 }, { x: 765, y: 492 }, { x: 840, y: 498 }, { x: 916, y: 555 }] },
  ],
  roundabouts: [{ id: 'round-park', x: 665, y: 382, r: 42 }],
  buildings: [
    { id: 'building-studio', x: 300, y: 335, w: 78, h: 54 },
    { id: 'building-market', x: 460, y: 153, w: 92, h: 59 },
    { id: 'building-school', x: 735, y: 260, w: 80, h: 58 },
    { id: 'building-courtyard', x: 790, y: 520, w: 69, h: 47 },
  ],
};

const initialViews: Snapshot[] = [
  { id: 'view-seed', name: 'Seed map', createdAt: Date.now() - 86400000, map: initialMap },
];

function safeRead<T>(key: string, fallback: T): T {
  try {
    const value = window.localStorage.getItem(key);
    return value ? JSON.parse(value) as T : fallback;
  } catch {
    return fallback;
  }
}

function uid(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function cloneMap(value: MapData): MapData {
  return JSON.parse(JSON.stringify(value)) as MapData;
}

function pathFor(points: Point[]) {
  if (!points.length) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  if (points.length === 2) return `M ${points[0].x} ${points[0].y} L ${points[1].x} ${points[1].y}`;
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const mid = { x: (points[i].x + points[i + 1].x) / 2, y: (points[i].y + points[i + 1].y) / 2 };
    d += ` Q ${points[i].x} ${points[i].y} ${mid.x} ${mid.y}`;
  }
  const last = points[points.length - 1];
  const previous = points[points.length - 2];
  d += ` Q ${previous.x} ${previous.y} ${last.x} ${last.y}`;
  return d;
}

function formatTime(time: number) {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(time);
}

function AppShell() {
  const [location] = useLocation();
  return (
    <ErrorBoundary resetKey={location}>
      <Switch>
        <Route path="/" component={MapEditor} />
        <Route component={NotFound} />
      </Switch>
    </ErrorBoundary>
  );
}

function MapEditor() {
  const [map, setMap] = useState<MapData>(() => safeRead(MAP_STORAGE, initialMap));
  const [snapshots, setSnapshots] = useState<Snapshot[]>(() => safeRead(VIEWS_STORAGE, initialViews));
  const [selected, setSelected] = useState<Selection>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [viewport, setViewport] = useState<Viewport>({ zoom: 1, panX: 0, panY: 0 });
  const [past, setPast] = useState<MapData[]>([]);
  const [future, setFuture] = useState<MapData[]>([]);
  const [interaction, setInteraction] = useState<Interaction>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [toast, setToast] = useState('');
  const stageRef = useRef<HTMLDivElement>(null);
  const pointersRef = useRef(new Map<number, Point>());
  const pinchRef = useRef<{ distance: number; viewport: Viewport; center: Point } | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    window.localStorage.setItem(MAP_STORAGE, JSON.stringify(map));
  }, [map]);

  useEffect(() => {
    window.localStorage.setItem(VIEWS_STORAGE, JSON.stringify(snapshots));
  }, [snapshots]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (target.tagName === 'INPUT') return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        redo();
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && selected) {
        event.preventDefault();
        deleteSelected();
      } else if (event.key === 'Escape') {
        setSelected(null);
        setTool('select');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const notify = (message: string) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 1900);
  };

  const beginHistory = () => {
    setPast((items) => [...items.slice(-39), cloneMap(map)]);
    setFuture([]);
  };

  function undo() {
    if (!past.length) return;
    const previous = past[past.length - 1];
    setPast((items) => items.slice(0, -1));
    setFuture((items) => [cloneMap(map), ...items]);
    setMap(previous);
    setSelected(null);
    notify('Last edit undone');
  }

  function redo() {
    if (!future.length) return;
    const next = future[0];
    setFuture((items) => items.slice(1));
    setPast((items) => [...items, cloneMap(map)]);
    setMap(next);
    setSelected(null);
    notify('Edit brought back');
  }

  function updateMap(next: MapData, message?: string) {
    beginHistory();
    setMap(next);
    if (message) notify(message);
  }

  function getWorldPoint(clientX: number, clientY: number) {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return { x: 500, y: 350 };
    const sx = ((clientX - rect.left) / rect.width) * 1000;
    const sy = ((clientY - rect.top) / rect.height) * 700;
    return { x: (sx - viewport.panX) / viewport.zoom, y: (sy - viewport.panY) / viewport.zoom };
  }

  function getScreenPoint(clientX: number, clientY: number) {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return { x: 500, y: 350 };
    return { x: ((clientX - rect.left) / rect.width) * 1000, y: ((clientY - rect.top) / rect.height) * 700 };
  }

  function beginObjectInteraction(event: ReactPointerEvent<SVGElement>, type: 'road' | 'roundabout' | 'building', id: string) {
    event.stopPropagation();
    if (tool !== 'select') return;
    const point = getWorldPoint(event.clientX, event.clientY);
    setSelected({ type, id });
    beginHistory();
    setInteraction({ mode: 'move', type, id, start: point, map: cloneMap(map) });
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function beginResize(event: ReactPointerEvent<SVGCircleElement>, building: Building) {
    event.stopPropagation();
    if (tool !== 'select') return;
    setSelected({ type: 'building', id: building.id });
    beginHistory();
    setInteraction({ mode: 'resize', id: building.id, start: getWorldPoint(event.clientX, event.clientY), building: { ...building }, map: cloneMap(map) });
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function handleStagePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    const point = getWorldPoint(event.clientX, event.clientY);
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointersRef.current.size === 2) {
      const points = [...pointersRef.current.values()];
      const centerClient = { x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 };
      const dx = points[0].x - points[1].x;
      const dy = points[0].y - points[1].y;
      pinchRef.current = { distance: Math.hypot(dx, dy), viewport, center: getWorldPoint(centerClient.x, centerClient.y) };
      setInteraction(null);
      return;
    }
    if (tool === 'road') {
      setInteraction({ mode: 'draw', points: [point] });
      event.currentTarget.setPointerCapture?.(event.pointerId);
      return;
    }
    if (tool === 'roundabout') {
      const roundabout = { id: uid('round'), x: point.x, y: point.y, r: 40 };
      updateMap({ ...map, roundabouts: [...map.roundabouts, roundabout] }, 'Roundabout placed');
      setSelected({ type: 'roundabout', id: roundabout.id });
      setTool('select');
      pointersRef.current.delete(event.pointerId);
      return;
    }
    if (tool === 'building') {
      const building = { id: uid('building'), x: point.x - 36, y: point.y - 25, w: 72, h: 50 };
      updateMap({ ...map, buildings: [...map.buildings, building] }, 'Building placed');
      setSelected({ type: 'building', id: building.id });
      setTool('select');
      pointersRef.current.delete(event.pointerId);
      return;
    }
    setSelected(null);
    setInteraction({ mode: 'pan', start: { x: event.clientX, y: event.clientY }, viewport });
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function handleStagePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const point = getWorldPoint(event.clientX, event.clientY);
    if (pinchRef.current && pointersRef.current.size >= 2) {
      pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const points = [...pointersRef.current.values()];
      const dx = points[0].x - points[1].x;
      const dy = points[0].y - points[1].y;
      const distance = Math.max(40, Math.hypot(dx, dy));
      const scale = Math.min(2.5, Math.max(.55, pinchRef.current.viewport.zoom * (distance / pinchRef.current.distance)));
      const center = getScreenPoint((points[0].x + points[1].x) / 2, (points[0].y + points[1].y) / 2);
      setViewport({ zoom: scale, panX: center.x - pinchRef.current.center.x * scale, panY: center.y - pinchRef.current.center.y * scale });
      return;
    }
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (!interaction) return;
    if (interaction.mode === 'draw') {
      const previous = interaction.points[interaction.points.length - 1];
      if (Math.hypot(point.x - previous.x, point.y - previous.y) > 7) {
        setInteraction({ mode: 'draw', points: [...interaction.points, point] });
      }
    } else if (interaction.mode === 'pan') {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect) return;
      const dx = ((event.clientX - interaction.start.x) / rect.width) * 1000;
      const dy = ((event.clientY - interaction.start.y) / rect.height) * 700;
      setViewport({ ...interaction.viewport, panX: interaction.viewport.panX + dx, panY: interaction.viewport.panY + dy });
    } else if (interaction.mode === 'move') {
      const dx = point.x - interaction.start.x;
      const dy = point.y - interaction.start.y;
      const base = interaction.map;
      const next = cloneMap(base);
      if (interaction.type === 'road') {
        const road = next.roads.find((item) => item.id === interaction.id);
        if (road) road.points = road.points.map((item) => ({ x: item.x + dx, y: item.y + dy }));
      } else if (interaction.type === 'roundabout') {
        const round = next.roundabouts.find((item) => item.id === interaction.id);
        if (round) { round.x += dx; round.y += dy; }
      } else {
        const building = next.buildings.find((item) => item.id === interaction.id);
        if (building) { building.x += dx; building.y += dy; }
      }
      setMap(next);
    } else if (interaction.mode === 'resize') {
      const delta = point.x - interaction.start.x;
      const next = cloneMap(interaction.map);
      const building = next.buildings.find((item) => item.id === interaction.id);
      if (building) {
        building.w = Math.max(34, Math.min(190, interaction.building.w + delta));
        building.h = Math.max(30, Math.min(140, interaction.building.h + delta * .62));
      }
      setMap(next);
    }
  }

  function finishPointer(event: ReactPointerEvent<HTMLDivElement>) {
    pointersRef.current.delete(event.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (interaction?.mode === 'draw' && interaction.points.length > 1) {
      setMap((current) => ({ ...current, roads: [...current.roads, { id: uid('road'), points: interaction.points }] }));
      setSelected(null);
      notify('Winding road added');
    }
    setInteraction(null);
  }

  function handleWheel(event: WheelEvent<HTMLDivElement>) {
    event.preventDefault();
    const before = getWorldPoint(event.clientX, event.clientY);
    const screen = getScreenPoint(event.clientX, event.clientY);
    const nextZoom = Math.min(2.5, Math.max(.65, viewport.zoom * Math.exp(-event.deltaY * .001)));
    setViewport({ zoom: nextZoom, panX: screen.x - before.x * nextZoom, panY: screen.y - before.y * nextZoom });
  }

  function deleteSelected() {
    if (!selected) return;
    const next = cloneMap(map);
    if (selected.type === 'road') next.roads = next.roads.filter((item) => item.id !== selected.id);
    if (selected.type === 'roundabout') next.roundabouts = next.roundabouts.filter((item) => item.id !== selected.id);
    if (selected.type === 'building') next.buildings = next.buildings.filter((item) => item.id !== selected.id);
    updateMap(next, 'Selection removed');
    setSelected(null);
  }

  function saveSnapshot() {
    const name = saveName.trim() || `Map study ${snapshots.length + 1}`;
    setSnapshots((items) => [{ id: uid('view'), name, createdAt: Date.now(), map: cloneMap(map) }, ...items]);
    setSaveOpen(false);
    setSaveName('');
    notify('View saved locally');
  }

  function loadSnapshot(snapshot: Snapshot) {
    setPast((items) => [...items.slice(-39), cloneMap(map)]);
    setFuture([]);
    setMap(cloneMap(snapshot.map));
    setSelected(null);
    notify(`${snapshot.name} opened`);
  }

  const objectCount = map.roads.length + map.roundabouts.length + map.buildings.length;
  const selectedBuilding = selected?.type === 'building' ? map.buildings.find((item) => item.id === selected.id) : undefined;
  const selectedLabel = selected?.type === 'road' ? 'Winding road' : selected?.type === 'roundabout' ? 'Roundabout' : selected?.type === 'building' ? 'Building' : '';

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand" data-testid="display-brand">
          <div className="brand-mark"><MapPinned size={18} strokeWidth={2.5} /></div>
          <div>
            <div className="brand-name">Greenway</div>
            <div className="brand-kicker">Map editor / local studio</div>
          </div>
        </div>
        <div className="topbar-actions">
          <div className="status-chip" data-testid="status-local-save"><span className="status-dot" />Saved locally</div>
          <button className="icon-button" aria-label="Undo last edit" data-testid="button-undo" onClick={undo} disabled={!past.length}><Undo2 size={17} /></button>
          <button className="icon-button" aria-label="Redo edit" data-testid="button-redo" onClick={redo} disabled={!future.length}><Redo2 size={17} /></button>
          <button className="save-button" aria-label="Save named view" data-testid="button-save-view" onClick={() => setSaveOpen(true)}><Save size={15} /><span>Save view</span></button>
        </div>
      </header>

      <main className="workspace">
        <div
          ref={stageRef}
          className={`map-stage ${interaction?.mode === 'draw' ? 'is-drawing' : ''} ${interaction?.mode === 'pan' ? 'is-dragging' : ''}`}
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={finishPointer}
          onPointerCancel={finishPointer}
          onWheel={handleWheel}
          data-testid="map-canvas"
        >
          <div className="floating-toolbar" role="toolbar" aria-label="Map tools">
            <button className={`tool-button ${tool === 'select' ? 'active' : ''}`} onClick={() => setTool('select')} aria-label="Select and move objects" data-testid="button-tool-select"><MousePointer2 size={20} /><span>Select</span></button>
            <div className="tool-divider" />
            <button className={`tool-button ${tool === 'road' ? 'active' : ''}`} onClick={() => setTool('road')} aria-label="Draw winding road" data-testid="button-tool-road"><PencilRuler size={20} /><span>Road</span></button>
            <button className={`tool-button ${tool === 'roundabout' ? 'active' : ''}`} onClick={() => setTool('roundabout')} aria-label="Place roundabout" data-testid="button-tool-roundabout"><CircleDashed size={20} /><span>Roundabout</span></button>
            <button className={`tool-button ${tool === 'building' ? 'active' : ''}`} onClick={() => setTool('building')} aria-label="Place building" data-testid="button-tool-building"><Building2 size={20} /><span>Building</span></button>
          </div>
          <div className="gesture-card">
            <strong>{tool === 'road' ? 'Road sketch mode' : tool === 'building' ? 'Building mode' : tool === 'roundabout' ? 'Roundabout mode' : 'Direct map editing'}</strong>
            {tool === 'road' ? 'Drag a loose line across the terrain' : tool === 'building' ? 'Tap or click to place, then drag its corner' : tool === 'roundabout' ? 'Tap once to drop a circular junction' : 'Drag blank space to pan · pinch or wheel to zoom'}
          </div>
          <div className="map-readout"><Hand size={12} /> <span>{Math.round(viewport.zoom * 100)}% field view</span><span>·</span><span>{objectCount} elements</span></div>

          <svg className="map-svg" viewBox="0 0 1000 700" preserveAspectRatio="none" aria-label="Greenway map canvas">
            <defs>
              <pattern id="terrain-grid" width="42" height="42" patternUnits="userSpaceOnUse">
                <path d="M 42 0 L 0 0 0 42" fill="none" stroke="#668e68" strokeOpacity=".15" strokeWidth="1" />
                <circle cx="8" cy="31" r="1.3" fill="#648a64" fillOpacity=".32" />
                <circle cx="28" cy="11" r="1" fill="#648a64" fillOpacity=".28" />
              </pattern>
              <pattern id="terrain-grain" width="70" height="70" patternUnits="userSpaceOnUse">
                <circle cx="12" cy="14" r="1.4" fill="#507b54" />
                <circle cx="52" cy="42" r="1" fill="#507b54" />
                <circle cx="31" cy="63" r=".8" fill="#507b54" />
              </pattern>
              <filter id="soft-terrain"><feTurbulence type="fractalNoise" baseFrequency=".018" numOctaves="2" seed="4" /><feColorMatrix values="0 0 0 0 .25 0 0 0 0 .4 0 0 0 0 .28 0 0 0 .18 0" /></filter>
            </defs>
            <rect width="1000" height="700" fill="#b8cdaa" />
            <rect width="1000" height="700" fill="url(#terrain-grid)" />
            <rect width="1000" height="700" filter="url(#soft-terrain)" className="terrain-noise" />
            <g transform={`translate(${viewport.panX} ${viewport.panY}) scale(${viewport.zoom})`}>
              <path className="water-zone" d="M -40 92 C 90 38 170 88 220 132 C 288 190 279 245 360 280 C 420 307 466 267 515 251 C 570 233 611 247 655 280 C 710 322 766 306 822 255 C 886 196 939 161 1045 187 L 1045 0 L -40 0 Z" />
              <path className="water-zone" d="M 750 700 C 764 630 805 612 844 585 C 904 545 920 481 1040 467 L 1040 740 L 750 740 Z" />
              <path className="park-zone" d="M 58 244 C 83 210 151 213 189 245 C 221 272 217 338 184 363 C 150 390 72 365 54 320 C 44 294 43 268 58 244 Z" />
              <path className="park-zone" d="M 558 80 C 607 56 690 70 710 115 C 734 168 692 198 647 203 C 592 210 541 177 539 137 C 538 113 546 93 558 80 Z" />
              <text className="map-label" x="84" y="290">Willow commons</text>
              <text className="map-label" x="584" y="132">Canopy park</text>
              <text className="map-label" x="820" y="630">South creek</text>

              {map.roads.map((road) => {
                const path = pathFor(road.points);
                const active = selected?.type === 'road' && selected.id === road.id;
                return (
                  <g key={road.id} onPointerDown={(event) => beginObjectInteraction(event, 'road', road.id)}>
                    <path d={path} className="road-shadow" strokeWidth={active ? 27 : 24} />
                    <path d={path} className="road-base" strokeWidth={active ? 20 : 17} />
                    <path d={path} className="road-mark" />
                    <path d={path} className="hit-area" />
                    {active && <path d={path} className="selected-outline" strokeWidth="26" />}
                  </g>
                );
              })}
              {interaction?.mode === 'draw' && (
                <path d={pathFor(interaction.points)} className="road-base" stroke="#d77d5c" strokeWidth="19" opacity=".9" />
              )}
              {map.roundabouts.map((round) => {
                const active = selected?.type === 'roundabout' && selected.id === round.id;
                return (
                  <g key={round.id} onPointerDown={(event) => beginObjectInteraction(event, 'roundabout', round.id)}>
                    <circle className="road-shadow round" cx={round.x} cy={round.y} r={round.r + 10} />
                    <circle className="round-base" cx={round.x} cy={round.y} r={round.r} />
                    <circle className="round-center" cx={round.x} cy={round.y} r={round.r * .42} />
                    <circle className="hit-area" cx={round.x} cy={round.y} r={round.r + 14} />
                    {active && <circle className="selected-outline" cx={round.x} cy={round.y} r={round.r + 7} />}
                  </g>
                );
              })}
              {map.buildings.map((building) => {
                const active = selected?.type === 'building' && selected.id === building.id;
                return (
                  <g key={building.id} onPointerDown={(event) => beginObjectInteraction(event, 'building', building.id)}>
                    <rect className="building" x={building.x} y={building.y} width={building.w} height={building.h} rx="5" />
                    <path className="building-roof" d={`M ${building.x + 8} ${building.y + 13} L ${building.x + building.w - 8} ${building.y + 13} L ${building.x + building.w - 8} ${building.y + 19} L ${building.x + 8} ${building.y + 19} Z`} />
                    <path className="building-detail" d={`M ${building.x + 11} ${building.y + 31} H ${building.x + building.w - 11} M ${building.x + 11} ${building.y + 39} H ${building.x + building.w - 25}`} stroke="#a9664f" strokeWidth="4" />
                    <rect className="hit-area" x={building.x - 10} y={building.y - 10} width={building.w + 20} height={building.h + 20} rx="8" />
                    {active && <rect className="selected-outline" x={building.x - 6} y={building.y - 6} width={building.w + 12} height={building.h + 12} rx="8" />}
                    {active && <circle cx={building.x + building.w + 4} cy={building.y + building.h + 4} r="10" fill="#f7f5eb" stroke="#d77d5c" strokeWidth="3" onPointerDown={(event) => beginResize(event, building)} />}
                  </g>
                );
              })}
            </g>
          </svg>
          {objectCount === 0 && (
            <div className="empty-hint" data-testid="empty-state-hint">
              <strong>Your city starts with a gesture</strong>
              <p>Choose Winding road and drag a path through the green. Tap Building to add a place to arrive.</p>
            </div>
          )}
          <div className="snapshot-bar">
            <div className="snapshot-heading"><small>Saved views</small><strong>{snapshots.length} studies</strong></div>
            <div className="snapshot-scroller" data-testid="saved-view-strip">
              {snapshots.map((snapshot, index) => (
                <button key={snapshot.id} className={`snapshot-card ${index === 0 ? 'active' : ''}`} onClick={() => loadSnapshot(snapshot)} aria-label={`Open ${snapshot.name}`} data-testid={`button-snapshot-${snapshot.id}`}>
                  <span className="snapshot-map" />
                  <span className="snapshot-name">{snapshot.name}</span>
                  <span className="snapshot-time">{formatTime(snapshot.createdAt)}</span>
                </button>
              ))}
              <button className="snapshot-new" onClick={() => setSaveOpen(true)} data-testid="button-new-snapshot"><Plus size={14} /> Save current</button>
            </div>
          </div>
        </div>

        <aside className="inspector" aria-label="Map details">
          <div>
            <div className="inspector-eyebrow">Field notes</div>
            <h1 className="inspector-title">Small city, soft edges.</h1>
            <p className="inspector-copy">Shape a walkable place one direct gesture at a time. Nothing leaves this device.</p>
          </div>
          <div className="stat-list">
            <div className="stat-row"><span>Winding roads</span><strong>{map.roads.length}</strong></div>
            <div className="stat-row"><span>Roundabouts</span><strong>{map.roundabouts.length}</strong></div>
            <div className="stat-row"><span>Buildings</span><strong>{map.buildings.length}</strong></div>
          </div>
          {selected && (
            <div className="selection-card" data-testid="selection-card">
              <div className="selection-head"><span>Selected</span><Check size={14} color="#6f9a73" /></div>
              <div className="selection-meta">{selectedLabel} · drag to move</div>
              {selectedBuilding && <div className="selection-meta">Grab the corner to resize</div>}
              <button className="delete-selection" onClick={deleteSelected} data-testid="button-delete-selected"><Trash2 size={13} /> Remove selection</button>
            </div>
          )}
          <div className="inspector-footer">
            <div className="mono">GESTURES / READY</div>
            <div>Drag blank space to pan. Wheel or pinch to zoom. Press Delete to clear a selection.</div>
          </div>
        </aside>
      </main>

      {saveOpen && (
        <div className="save-modal-backdrop" role="presentation" onPointerDown={(event) => { if (event.target === event.currentTarget) setSaveOpen(false); }}>
          <div className="save-modal" role="dialog" aria-modal="true" aria-labelledby="save-title">
            <div className="modal-head">
              <div><h2 id="save-title">Keep this view</h2><p>Save a named study to the local view strip.</p></div>
              <button className="icon-button" onClick={() => setSaveOpen(false)} aria-label="Close save dialog" data-testid="button-close-save"><X size={17} /></button>
            </div>
            <input autoFocus value={saveName} onChange={(event) => setSaveName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') saveSnapshot(); }} className="modal-input" placeholder="e.g. Creekside arrival" aria-label="Snapshot name" data-testid="input-snapshot-name" />
            <div className="modal-actions"><button className="modal-cancel" onClick={() => setSaveOpen(false)} data-testid="button-cancel-save">Not yet</button><button className="modal-confirm" onClick={saveSnapshot} data-testid="button-confirm-save"><Cloud size={14} /> Save locally</button></div>
          </div>
        </div>
      )}
      {toast && <div className="toast-note" role="status" data-testid="status-toast"><Sparkles size={13} /> {toast}</div>}
    </div>
  );
}

function Router() {
  return <AppShell />;
}

export default function RootApp() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
          <Router />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}