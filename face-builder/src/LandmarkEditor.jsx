// The points of one picture, put right by hand.
//
// The picture is shown still, with every point the model found on it. A
// point is dragged to where it belongs and the ones round it come along
// (engine/adjust.js). Nothing here knows about the moving face: a move is
// handed up when the drag ends, and the face is built again from it.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Maximize, ScanFace, Undo2, ZoomIn, ZoomOut } from "lucide-react";
import { ADJUST_PARTS, DEFAULT_REACH, boundsOf, eyeDistance, foldedTriangles, moveLandmark, movedCount, nearestLandmark } from "@face/engine/adjust.js";
import { buildFace } from "@face/engine/face.js";
import { DOT_GROUPS } from "@face/engine/regions.js";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

// How near the pointer has to be to take hold of a point, on the screen.
const HOLD = 10;
// Steps kept to go back through, for each picture.
const STEPS = 60;
const MOST_ZOOM = 60;

// The colour each point is drawn in, the same as the dots over the moving face.
const COLOUR = new Map();
for (const group of DOT_GROUPS) for (const i of group.points) COLOUR.set(i, `rgb(${group.colour.join(" ")})`);

function IconButton({ label, children, ...props }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="outline" size="icon-sm" aria-label={label} {...props}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** Where the picture sits so that one part of the face fills the box. */
function fitted(size, image, landmarks, part) {
  const points = ADJUST_PARTS[part]?.points ?? null;
  const box = boundsOf(landmarks, image.width, image.height, points);
  const room = eyeDistance(landmarks, image.width, image.height) * (points ? 0.55 : 0.35);
  const w = box.maxX - box.minX + room * 2;
  const h = box.maxY - box.minY + room * 2;
  const k = Math.min(MOST_ZOOM, size.w / w, size.h / h);
  return { k, x: size.w / 2 - ((box.minX + box.maxX) / 2) * k, y: size.h / 2 - ((box.minY + box.maxY) / 2) * k };
}

function paint(canvas, image, points, view, { among, chosen, over, reach }) {
  const ctx = canvas.getContext("2d");
  const scale = globalThis.devicePixelRatio || 1;
  const w = canvas.width / scale;
  const h = canvas.height / scale;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, view.x, view.y, image.width * view.k, image.height * view.k);
  const at = (i) => [points[i].x * image.width * view.k + view.x, points[i].y * image.height * view.k + view.y];
  const inside = ([x, y]) => x > -8 && y > -8 && x < w + 8 && y < h + 8;
  const dot = (p, r) => {
    ctx.beginPath();
    ctx.arc(p[0], p[1], r, 0, Math.PI * 2);
  };

  // The points that are not being worked on, so the rest of the face is still read.
  if (among) {
    ctx.fillStyle = "rgb(255 255 255 / 0.5)";
    for (let i = 0; i < points.length; i++) {
      if (among.has(i)) continue;
      const p = at(i);
      if (!inside(p)) continue;
      dot(p, 1.3);
      ctx.fill();
    }
  }
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgb(0 0 0 / 0.8)";
  for (let i = 0; i < points.length; i++) {
    if (among && !among.has(i)) continue;
    const p = at(i);
    if (!inside(p)) continue;
    dot(p, i === over ? 4.6 : among ? 3.3 : 2.4);
    ctx.fillStyle = COLOUR.get(i) ?? "#fff";
    ctx.fill();
    ctx.stroke();
  }
  if (chosen >= 0 && chosen < points.length) {
    const p = at(chosen);
    // How far the pull is felt, while it is being pulled.
    if (reach > 0) {
      dot(p, reach);
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = "rgb(255 255 255 / 0.7)";
      ctx.stroke();
      ctx.setLineDash([]);
    }
    dot(p, 7.5);
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgb(0 0 0 / 0.8)";
    ctx.stroke();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#fff";
    ctx.stroke();
  }
}

/**
 * @param pictures role -> { image, landmarks, base }: `base` is where the
 *   points were when the picture was opened
 * @param labels role -> what the person calls that picture
 * @param findPoints (image) -> the model's own placement, for starting over
 * @param onChange (role, landmarks)
 */
export default function LandmarkEditor({ pictures, labels, role, onRole, onChange, findPoints, onDone }) {
  const picture = pictures[role];
  const { image } = picture;
  const box = useRef(null);
  const canvas = useRef(null);
  const gesture = useRef(null);
  // What can be gone back to, for each picture: it outlives a look at another.
  const stacks = useRef(new WeakMap());
  const lastStep = useRef(null);

  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState(null);
  const [part, setPart] = useState("all");
  const [reach, setReach] = useState(DEFAULT_REACH);
  const [chosen, setChosen] = useState(-1);
  const [over, setOver] = useState(-1);
  // The points while a drag is under way: handed up only when it ends.
  const [pulled, setPulled] = useState(null);
  const [finding, setFinding] = useState(false);
  const [problem, setProblem] = useState("");
  const [, redraw] = useState(0);

  const shown = pulled ?? picture.landmarks;
  const among = useMemo(() => (ADJUST_PARTS[part].points ? new Set(ADJUST_PARTS[part].points) : null), [part]);
  const order = useMemo(() => ADJUST_PARTS[part].points ?? Array.from({ length: picture.landmarks.length }, (_, i) => i), [part, picture.landmarks.length]);
  const steps = stacks.current.get(image)?.length ?? 0;

  useEffect(() => {
    const el = box.current;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    measure();
    return () => watch.disconnect();
  }, []);

  const ready = size.w > 0 && size.h > 0;
  const fit = () => {
    if (ready) setView(fitted(size, image, picture.landmarks, part));
  };
  // Set for a picture and a part, and then left alone: the picture must not
  // jump under the pointer each time one of its points is moved.
  useEffect(fit, [ready, image, part]);
  useEffect(() => {
    setChosen(-1);
    setOver(-1);
    setPulled(null);
    setProblem("");
    gesture.current = null;
    lastStep.current = null;
  }, [image]);

  useEffect(() => {
    const el = canvas.current;
    if (!ready || !view) return;
    const scale = globalThis.devicePixelRatio || 1;
    const w = Math.round(size.w * scale);
    const h = Math.round(size.h * scale);
    if (el.width !== w || el.height !== h) {
      el.width = w;
      el.height = h;
    }
    const pulling = gesture.current?.kind === "point";
    paint(el, image, shown, view, { among, chosen, over, reach: pulling ? reach * eyeDistance(shown, image.width, image.height) * view.k : 0 });
  });

  /** A move handed up, with the points as they were kept to go back to. */
  const commit = useCallback(
    (next, step = null) => {
      // A run of nudges to one point is one step back, not forty.
      if (!step || step !== lastStep.current) {
        const stack = stacks.current.get(image) ?? [];
        stack.push(picture.landmarks);
        if (stack.length > STEPS) stack.shift();
        stacks.current.set(image, stack);
      }
      lastStep.current = step;
      onChange(role, next);
    },
    [image, picture.landmarks, onChange, role],
  );

  const undo = () => {
    const stack = stacks.current.get(image);
    if (!stack?.length) return;
    lastStep.current = null;
    onChange(role, stack.pop());
    redraw((n) => n + 1);
  };

  const findAgain = async () => {
    setFinding(true);
    setProblem("");
    try {
      commit((await findPoints(image)).landmarks);
    } catch (err) {
      setProblem(err?.message ?? String(err));
    } finally {
      setFinding(false);
    }
  };

  const place = (e) => {
    const r = canvas.current.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const pointAt = (sx, sy) => nearestLandmark(shown, image.width, image.height, (sx - view.x) / view.k, (sy - view.y) / view.k, HOLD / view.k, among ? order : null);

  const down = (e) => {
    if (!view || e.button !== 0) return;
    const [sx, sy] = place(e);
    const index = pointAt(sx, sy);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (index >= 0) {
      setChosen(index);
      gesture.current = { kind: "point", index, sx, sy, from: picture.landmarks, moved: false };
    } else {
      gesture.current = { kind: "pan", sx, sy, from: view };
    }
  };
  const pulledTo = (g, sx, sy) => moveLandmark(g.from, image.width, image.height, g.index, (sx - g.sx) / view.k, (sy - g.sy) / view.k, reach);
  const move = (e) => {
    if (!view) return;
    const [sx, sy] = place(e);
    const g = gesture.current;
    if (!g) {
      setOver(pointAt(sx, sy));
    } else if (g.kind === "pan") {
      setView({ k: g.from.k, x: g.from.x + sx - g.sx, y: g.from.y + sy - g.sy });
    } else {
      // A press that barely moves is a pick, not a pull.
      if (Math.abs(sx - g.sx) + Math.abs(sy - g.sy) > 2) g.moved = true;
      if (g.moved) setPulled(pulledTo(g, sx, sy));
    }
  };
  const up = (e) => {
    const g = gesture.current;
    gesture.current = null;
    if (g?.kind === "point" && g.moved && e.type === "pointerup") {
      const [sx, sy] = place(e);
      commit(pulledTo(g, sx, sy));
    }
    setPulled(null);
  };

  const zoom = useCallback(
    (factor, cx = size.w / 2, cy = size.h / 2) => {
      setView((v) => {
        if (!v) return v;
        const least = Math.min(size.w / image.width, size.h / image.height) * 0.4;
        const k = Math.min(MOST_ZOOM, Math.max(least, v.k * factor));
        return { k, x: cx - ((cx - v.x) * k) / v.k, y: cy - ((cy - v.y) * k) / v.k };
      });
    },
    [size, image],
  );

  // Two fingers move the picture and a pinch sizes it, as in any drawing
  // program. Listened for by hand: React's own wheel listener cannot stop
  // the page from taking the gesture.
  useEffect(() => {
    const el = canvas.current;
    const wheel = (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect();
        zoom(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
      } else {
        setView((v) => (v ? { ...v, x: v.x - e.deltaX, y: v.y - e.deltaY } : v));
      }
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [zoom]);

  /** The next point of the part, so a point can be chosen without a pointer. */
  const step = (by) => {
    const here = order.indexOf(chosen);
    const index = here < 0 ? order[by > 0 ? 0 : order.length - 1] : order[(here + by + order.length) % order.length];
    setChosen(index);
    lastStep.current = null;
    // Brought into the box if it is outside it.
    setView((v) => {
      if (!v) return v;
      const x = picture.landmarks[index].x * image.width * v.k + v.x;
      const y = picture.landmarks[index].y * image.height * v.k + v.y;
      if (x > 24 && y > 24 && x < size.w - 24 && y < size.h - 24) return v;
      return { k: v.k, x: v.x + size.w / 2 - x, y: v.y + size.h / 2 - y };
    });
  };

  const key = (e) => {
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      undo();
    } else if (arrows[e.key] && chosen >= 0 && view) {
      e.preventDefault();
      // One pixel of the screen, so a nudge is as fine as the picture is close.
      const by = (e.shiftKey ? 5 : 1) / view.k;
      commit(moveLandmark(picture.landmarks, image.width, image.height, chosen, arrows[e.key][0] * by, arrows[e.key][1] * by, reach), `${role}:${chosen}`);
    } else if (e.key === "[" || e.key === "]") {
      e.preventDefault();
      step(e.key === "]" ? 1 : -1);
    }
  };

  const moved = useMemo(() => movedCount(picture.landmarks, picture.base), [picture.landmarks, picture.base]);
  // Counted when a move has landed, not while it is being made.
  const folds = useMemo(() => {
    if (!moved) return 0;
    try {
      return foldedTriangles(buildFace(picture.base, image.width, image.height), buildFace(picture.landmarks, image.width, image.height));
    } catch {
      return 0;
    }
  }, [moved, picture.landmarks, picture.base, image]);

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-3" aria-label="The points of a picture">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={role} onValueChange={onRole}>
          <SelectTrigger size="sm" className="w-44" aria-label="Picture">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.keys(pictures).map((r) => (
              <SelectItem key={r} value={r}>
                {labels[r] ?? r}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Tabs value={part} onValueChange={setPart}>
          <TabsList aria-label="Part of the face">
            {Object.entries(ADJUST_PARTS).map(([name, spec]) => (
              <TabsTrigger key={name} value={name} className="px-2.5 text-xs">
                {spec.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <Button type="button" size="sm" className="ml-auto" onClick={onDone}>
          Done
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Label id="reach" className="font-normal text-muted-foreground">
          Pull
        </Label>
        <Slider aria-labelledby="reach" className="w-32" min={0} max={0.6} step={0.01} value={[reach]} onValueChange={([n]) => setReach(n)} />
        <span className="w-32 text-xs text-muted-foreground">{reach === 0 ? "One point alone" : reach < 0.12 ? "A few around it" : reach < 0.3 ? "The area around it" : "A wide area"}</span>
        <div className="ml-auto flex items-center gap-1.5">
          <IconButton label="Previous point ( [ )" onClick={() => step(-1)}>
            <ChevronLeft />
          </IconButton>
          <IconButton label="Next point ( ] )" onClick={() => step(1)}>
            <ChevronRight />
          </IconButton>
          <IconButton label="Smaller" onClick={() => zoom(1 / 1.4)}>
            <ZoomOut />
          </IconButton>
          <IconButton label="Larger" onClick={() => zoom(1.4)}>
            <ZoomIn />
          </IconButton>
          <IconButton label="Fit this part" onClick={fit}>
            <Maximize />
          </IconButton>
          <IconButton label="Undo" onClick={undo} disabled={!steps}>
            <Undo2 />
          </IconButton>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button type="button" variant="outline" size="sm" onClick={findAgain} disabled={finding}>
                <ScanFace />
                {finding ? "Finding…" : "Find again"}
              </Button>
            </TooltipTrigger>
            <TooltipContent>Put every point back where the face is found. Undo brings your moves back.</TooltipContent>
          </Tooltip>
        </div>
      </div>

      <div ref={box} className="relative min-h-0 flex-1 overflow-hidden rounded-lg border bg-neutral-900">
        <canvas
          ref={canvas}
          tabIndex={0}
          aria-label="The picture and its points. Drag a point to move it; the arrow keys move the chosen one."
          className="absolute inset-0 size-full touch-none outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          style={{ cursor: gesture.current?.kind === "pan" ? "grabbing" : over >= 0 || gesture.current ? "move" : "grab" }}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onPointerLeave={() => (gesture.current ? null : setOver(-1))}
          onKeyDown={key}
        />
      </div>

      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <p>Drag a point to where it belongs; the ones near it come along. Drag the picture to move it, pinch to size it.</p>
        <p role="status" className={folds || problem ? "text-destructive" : ""}>
          {problem
            ? problem
            : folds
              ? `The face folds over itself in ${folds} ${folds === 1 ? "place" : "places"}: a point was taken past its neighbours. Undo, or move it back.`
              : moved
                ? `${moved} ${moved === 1 ? "point" : "points"} moved by hand since this picture was opened.`
                : "No point has been moved since this picture was opened."}
        </p>
      </div>
    </section>
  );
}
