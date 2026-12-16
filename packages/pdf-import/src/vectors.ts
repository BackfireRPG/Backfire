// Reads a pdf.js operator list and keeps the axis-aligned lines a print-and-play
// sheet uses as cut lines: stroked lines and rectangle edges, and thin filled bars
// (some PDF makers, such as browsers printing dashed borders, draw dashes as fills).

import type { PageVectors, Seg } from './types.ts';

type M = [number, number, number, number, number, number];

const mul = (m: M, n: M): M => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

const apply = (m: M, x: number, y: number): [number, number] => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];

// DrawOPS inside constructPath (pdf.js 5+).
const MOVE = 0;
const LINE = 1;
const CURVE = 2;
const QUAD = 3;
const CLOSE = 4;

interface Edge {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  straight: boolean;
}

interface SubPath {
  points: [number, number][];
  edges: Edge[];
}

function parsePath(data: ArrayLike<number>, ctm: M): SubPath[] {
  const subs: SubPath[] = [];
  let cur: SubPath | null = null;
  let start: [number, number] = [0, 0];
  let last: [number, number] = [0, 0];
  const to = (p: [number, number], straight: boolean) => {
    if (!cur) {
      cur = { points: [last], edges: [] };
      subs.push(cur);
    }
    cur.edges.push({ x0: last[0], y0: last[1], x1: p[0], y1: p[1], straight });
    cur.points.push(p);
    last = p;
  };
  for (let i = 0; i < data.length; ) {
    const op = data[i++];
    if (op === MOVE) {
      last = start = apply(ctm, data[i++], data[i++]);
      cur = { points: [last], edges: [] };
      subs.push(cur);
    } else if (op === LINE) {
      to(apply(ctm, data[i++], data[i++]), true);
    } else if (op === CURVE) {
      i += 4;
      to(apply(ctm, data[i++], data[i++]), false);
    } else if (op === QUAD) {
      i += 2;
      to(apply(ctm, data[i++], data[i++]), false);
    } else if (op === CLOSE) {
      if (cur && (last[0] !== start[0] || last[1] !== start[1])) to(start, true);
      last = start;
    } else {
      break; // unknown operator: stop reading this path
    }
  }
  return subs;
}

const AXIS_TOL = 0.35;

function strokeSegments(sub: SubPath, thickness: number, out: PageVectors) {
  for (const e of sub.edges) {
    if (!e.straight) continue;
    const dx = Math.abs(e.x1 - e.x0);
    const dy = Math.abs(e.y1 - e.y0);
    if (dy < AXIS_TOL && dx >= 2) {
      out.horizontal.push({ pos: (e.y0 + e.y1) / 2, a: Math.min(e.x0, e.x1), b: Math.max(e.x0, e.x1), thickness });
    } else if (dx < AXIS_TOL && dy >= 2) {
      out.vertical.push({ pos: (e.x0 + e.x1) / 2, a: Math.min(e.y0, e.y1), b: Math.max(e.y0, e.y1), thickness });
    }
  }
}

/** A filled sub-path that is an axis-aligned rectangle, returned as its box. */
function asRect(sub: SubPath) {
  if (sub.points.length < 4 || sub.points.length > 6 || sub.edges.some((e) => !e.straight)) return null;
  const xs = sub.points.map((p) => p[0]);
  const ys = sub.points.map((p) => p[1]);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const y0 = Math.min(...ys);
  const y1 = Math.max(...ys);
  const onCorner = sub.points.every(
    ([x, y]) =>
      (Math.abs(x - x0) < AXIS_TOL || Math.abs(x - x1) < AXIS_TOL) &&
      (Math.abs(y - y0) < AXIS_TOL || Math.abs(y - y1) < AXIS_TOL),
  );
  return onCorner ? { x0, x1, y0, y1 } : null;
}

function fillSegments(sub: SubPath, out: PageVectors) {
  const r = asRect(sub);
  if (!r) return;
  const w = r.x1 - r.x0;
  const h = r.y1 - r.y0;
  const THIN = 1.6;
  // Dashes can be as short as 1.5 pt (a browser printing a 1 px dashed border).
  if (h <= THIN && w >= 1 && w >= 2 * h) {
    out.horizontal.push({ pos: (r.y0 + r.y1) / 2, a: r.x0, b: r.x1, thickness: h });
  } else if (w <= THIN && h >= 1 && h >= 2 * w) {
    out.vertical.push({ pos: (r.x0 + r.x1) / 2, a: r.y0, b: r.y1, thickness: w });
  }
}

export function extractVectors(
  opList: { fnArray: number[]; argsArray: any[] },
  OPS: Record<string, number>,
  viewportTransform: number[],
): PageVectors {
  const out: PageVectors = { horizontal: [], vertical: [] };
  const strokeOps = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const fillOps = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);

  let ctm = viewportTransform.slice(0, 6) as M;
  let lineWidth = 1;
  const stack: { ctm: M; lineWidth: number }[] = [];

  const { fnArray, argsArray } = opList;
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i];
    switch (fn) {
      case OPS.save:
        stack.push({ ctm, lineWidth });
        break;
      case OPS.restore: {
        const s = stack.pop();
        if (s) ({ ctm, lineWidth } = s);
        break;
      }
      case OPS.transform:
        ctm = mul(ctm, args as M);
        break;
      case OPS.paintFormXObjectBegin:
        stack.push({ ctm, lineWidth });
        if (args?.[0]) ctm = mul(ctm, Array.from(args[0] as ArrayLike<number>) as M);
        break;
      case OPS.paintFormXObjectEnd: {
        const s = stack.pop();
        if (s) ({ ctm, lineWidth } = s);
        break;
      }
      case OPS.setLineWidth:
        lineWidth = args[0];
        break;
      case OPS.setGState:
        for (const [key, value] of args?.[0] ?? []) if (key === 'LW') lineWidth = value;
        break;
      case OPS.constructPath: {
        const [paintOp, pathData] = args;
        const data = pathData?.[0];
        if (!data) break;
        const stroke = strokeOps.has(paintOp);
        const fill = fillOps.has(paintOp);
        if (!stroke && !fill) break; // clipping paths and the like
        const scale = Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]));
        for (const sub of parsePath(data, ctm)) {
          if (stroke) strokeSegments(sub, Math.max(lineWidth * scale, 0.1), out);
          if (fill) fillSegments(sub, out);
        }
        break;
      }
    }
  }
  return out;
}
