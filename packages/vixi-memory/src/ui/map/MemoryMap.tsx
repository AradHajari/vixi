import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { EntityPosition } from "../../core/graph.ts";
import { type ConnectLine, MapScene, type MapSceneCallbacks } from "./scene.ts";
import type { Replay } from "./replay.ts";
import { ReplayBar } from "./ReplayBar.tsx";
import type { MemoryMapLabels, MemoryMapProps, MemoryMapSelection } from "./types.ts";

const PREDICATE_SUGGESTIONS = [
  "uses",
  "prefers",
  "works on",
  "part of",
  "related to",
  "knows",
] as const;

const hasWebGL = () => {
  if (typeof document === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") ?? canvas.getContext("webgl"));
  } catch {
    return false;
  }
};

interface PickerRequest {
  readonly from: string;
  readonly to: string;
  readonly x: number;
  readonly y: number;
}

export function MemoryMap(props: MemoryMapProps) {
  const { graph, session, palette, filters, selection, recall, editMode, timeline, labels } = props;
  const stageRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<SVGLineElement>(null);
  const sceneRef = useRef<MapScene | null>(null);
  /** The replay bar can report before the scene exists. */
  const replayRef = useRef<Replay | null>(null);
  const [supported, setSupported] = useState(hasWebGL);
  const [picker, setPicker] = useState<PickerRequest | null>(null);
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const [canUndoTidy, setCanUndoTidy] = useState(false);
  const selectedEntity = editMode && selection?.kind === "entity" ? selection.id : null;
  const pendingConnect =
    connectFrom !== null && connectFrom === selectedEntity ? connectFrom : null;

  const createScene = useEffectEvent((stage: HTMLElement, callbacks: MapSceneCallbacks) => {
    const state = {
      graph,
      palette,
      filters,
      selection,
      recall,
      editMode,
      pendingConnect,
    };
    return new MapScene(stage, session, state, callbacks);
  });
  const select = useEffectEvent((next: MemoryMapSelection) => {
    setPicker(null);
    setConnectFrom(null);
    props.onSelect(next);
  });
  const requestConnect = useEffectEvent((request: PickerRequest) => {
    setConnectFrom(null);
    setPicker(request);
  });
  const moveEntity = useEffectEvent((position: EntityPosition) => props.onMoveEntity(position));
  const placeEntities = useEffectEvent((positions: ReadonlyArray<EntityPosition>) =>
    props.onPlaceEntities(positions),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the sigma WebGL renderer and ResizeObserver for this stage element while mounted.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !supported) return;
    const drawLine = (line: ConnectLine | null) => {
      const element = lineRef.current;
      if (!element) return;
      element.style.visibility = line ? "visible" : "hidden";
      if (!line) return;
      element.setAttribute("x1", String(line.x1));
      element.setAttribute("y1", String(line.y1));
      element.setAttribute("x2", String(line.x2));
      element.setAttribute("y2", String(line.y2));
    };
    let scene: MapScene;
    try {
      scene = createScene(stage, {
        onSelect: select,
        onMoveEntity: moveEntity,
        onPlaceEntities: placeEntities,
        onConnectDrag: drawLine,
        onConnectDrop: requestConnect,
        onUndoTidy: setCanUndoTidy,
      });
    } catch {
      // oxlint-disable-next-line react/set-state-in-effect -- WebGL context creation can still fail after the capability probe passed.
      setSupported(false);
      return;
    }
    sceneRef.current = scene;
    scene.setReplay(replayRef.current);
    const observer = new ResizeObserver(() => scene.resize());
    observer.observe(stage);
    return () => {
      observer.disconnect();
      sceneRef.current = null;
      scene.kill();
    };
  }, [supported]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes props into the imperative sigma renderer; each setter is a no-op when its input is unchanged.
  useEffect(() => {
    sceneRef.current?.update({
      graph,
      palette,
      filters,
      selection,
      recall,
      editMode,
      pendingConnect,
    });
  }, [graph, palette, filters, selection, recall, editMode, pendingConnect]);

  if (!supported) {
    return (
      <div className="vm-map vm-map-fallback" role="status">
        {labels.unsupported}
      </div>
    );
  }

  return (
    <div className="vm-map" data-editing={editMode || undefined}>
      <div ref={stageRef} className="vm-map-stage" />
      <svg aria-hidden className="vm-map-overlay">
        <line ref={lineRef} className="vm-map-connect-line" style={{ visibility: "hidden" }} />
      </svg>
      {timeline !== null ? (
        <ReplayBar
          timeline={timeline}
          labels={labels}
          onReplay={(replay) => {
            replayRef.current = replay;
            sceneRef.current?.setReplay(replay);
          }}
        />
      ) : null}
      {selectedEntity !== null && picker === null ? (
        <div
          className="vm-map-connect vm-glass"
          role="status"
          data-pending={pendingConnect !== null || undefined}
        >
          {pendingConnect === null ? (
            <button
              type="button"
              className="vm-button vm-button-sm vm-button-ghost"
              onClick={() => setConnectFrom(selectedEntity)}
            >
              {labels.connectStart}
            </button>
          ) : (
            <>
              <span>{labels.connectHint}</span>
              <button
                type="button"
                className="vm-button vm-button-sm"
                onClick={() => setConnectFrom(null)}
              >
                {labels.cancel}
              </button>
            </>
          )}
        </div>
      ) : null}
      {timeline === null ? (
        <div className="vm-map-layout vm-glass">
          {props.caption === undefined || canUndoTidy ? null : (
            <span className="vm-map-caption">{props.caption}</span>
          )}
          {canUndoTidy ? (
            <button
              type="button"
              className="vm-button vm-button-sm vm-button-ghost"
              onClick={() => sceneRef.current?.undoTidy()}
            >
              {labels.undoTidy}
            </button>
          ) : null}
          <button
            type="button"
            className="vm-button vm-button-sm vm-button-plain"
            onClick={() => sceneRef.current?.tidy()}
          >
            {labels.tidy}
          </button>
        </div>
      ) : null}
      <div className="vm-map-zoom vm-glass">
        <button
          type="button"
          className="vm-map-zoom-button"
          aria-label={labels.zoomIn}
          onClick={() => sceneRef.current?.zoomIn()}
        >
          <svg aria-hidden viewBox="0 0 16 16">
            <path d="M8 3v10M3 8h10" />
          </svg>
        </button>
        <button
          type="button"
          className="vm-map-zoom-button"
          aria-label={labels.zoomOut}
          onClick={() => sceneRef.current?.zoomOut()}
        >
          <svg aria-hidden viewBox="0 0 16 16">
            <path d="M3 8h10" />
          </svg>
        </button>
        <button
          type="button"
          className="vm-map-zoom-button"
          aria-label={labels.fit}
          onClick={() => sceneRef.current?.fit()}
        >
          <svg aria-hidden viewBox="0 0 16 16">
            <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
          </svg>
        </button>
      </div>
      {picker ? (
        <PredicatePicker
          key={`${picker.from}\u0000${picker.to}`}
          request={picker}
          labels={labels}
          onCancel={() => setPicker(null)}
          onConfirm={(predicate) => {
            setPicker(null);
            props.onConnect({ from: picker.from, to: picker.to, predicate });
          }}
        />
      ) : null}
    </div>
  );
}

function PredicatePicker({
  request,
  labels,
  onCancel,
  onConfirm,
}: {
  readonly request: PickerRequest;
  readonly labels: MemoryMapLabels;
  readonly onCancel: () => void;
  readonly onConfirm: (predicate: string) => void;
}) {
  const [value, setValue] = useState("");
  const [active, setActive] = useState(-1);
  const needle = value.trim().toLowerCase();
  const suggestions = PREDICATE_SUGGESTIONS.filter((item) => item.includes(needle));
  const confirm = (predicate: string) => {
    const trimmed = predicate.trim();
    if (trimmed) onConfirm(trimmed);
  };

  return (
    <div
      className="vm-map-picker vm-pop"
      role="dialog"
      aria-label={labels.connectTitle}
      style={{
        left: `min(${request.x}px, calc(100% - 272px))`,
        top: `min(${request.y}px, calc(100% - 260px))`,
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <div className="vm-heading">{labels.connectTitle}</div>
      <input
        autoFocus
        className="vm-input"
        value={value}
        placeholder={labels.predicatePlaceholder}
        aria-label={labels.predicatePlaceholder}
        onChange={(event) => {
          setValue(event.target.value);
          setActive(-1);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            setActive((current) =>
              suggestions.length === 0
                ? -1
                : (current + step + suggestions.length) % suggestions.length,
            );
          } else if (event.key === "Enter") {
            event.preventDefault();
            confirm(suggestions[active] ?? value);
          }
        }}
      />
      {suggestions.length > 0 ? (
        <ul className="vm-map-picker-list" role="listbox">
          {suggestions.map((item, index) => (
            <li key={item} role="option" aria-selected={index === active}>
              <button
                type="button"
                tabIndex={-1}
                className="vm-map-picker-option"
                data-active={index === active || undefined}
                onClick={() => confirm(item)}
              >
                {item}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="vm-map-picker-actions">
        <button type="button" className="vm-button vm-button-sm" onClick={onCancel}>
          {labels.cancel}
        </button>
        <button
          type="button"
          className="vm-button vm-button-sm vm-button-primary"
          disabled={!value.trim() && active < 0}
          onClick={() => confirm(suggestions[active] ?? value)}
        >
          {labels.connect}
        </button>
      </div>
    </div>
  );
}
