import type { CanvasElement, Point, TransformedLine } from "@hylimo/diagram-common";
import { LineEngine } from "@hylimo/diagram-common";
import { compose, rotateDEG, translate } from "transformation-matrix";

const ORTHOGONAL_TOLERANCE = 1.5;
const COLLINEAR_TOLERANCE = 1.0;
const POINT_EPSILON = 1e-3;
const RESERVED_WITH_NAMES = new Set(["over", "apos", "end", "start", "label"]);

type SegmentDirection = "H" | "V";

export interface AxisAlignedSegmentSpec {
    pos: number;
    anchor?: Point;
}

export interface FormatConnectionPathOptions {
    /** Whether `source.editExpression` is in the connection's canvas scope (defaults to `true`). */
    allowSourceRelative?: boolean;
    /** Whether `target.editExpression` is in the connection's canvas scope (defaults to `true`). */
    allowTargetRelative?: boolean;
}

interface RelativeTargetRef {
    expression: string;
    anchor: Point;
}

/**
 * Formats waypoints into a HyLiMo `over` path expression using the source/target element outlines.
 * Emits `start(s).line(end(e))` for 0-bend straight lines (including collinear helper points),
 * single or chained `axisAligned(...)` segments for bent orthogonal polylines, and leaves bent
 * non-orthogonal polylines' raw waypoints intact, anchoring intermediate points via `rpos(...)`
 * to the nearest in-scope endpoint (falling back to `apos(...)` when unavailable).
 */
export function formatConnectionPath(
    waypoints: Point[],
    source: CanvasElement,
    sourceTopLeft: Point,
    target: CanvasElement,
    targetTopLeft: Point,
    roundCoord: (value: number) => number = Math.round,
    roundPos: (value: number) => number = defaultRoundPos,
    options?: FormatConnectionPathOptions
): string | undefined {
    if (waypoints.length < 2) {
        return undefined;
    }
    const project = (point: Point, el: CanvasElement, topLeft: Point): { pos: number; resolved: Point } => {
        const transformedLine: TransformedLine = {
            line: el.outline,
            transform: compose(translate(topLeft.x - el.dx, topLeft.y - el.dy), rotateDEG(el.rotation))
        };
        const rawPos = LineEngine.DEFAULT.projectPoint(point, transformedLine, 0).pos;
        const pos = normalizeZero((Math.round(rawPos * 1000) / 1000) % 1);
        const resolved = LineEngine.DEFAULT.getPoint(pos, undefined, 0, transformedLine);
        return { pos, resolved };
    };
    const start = project(waypoints[0], source, sourceTopLeft);
    const end = project(waypoints[waypoints.length - 1], target, targetTopLeft);
    const simplified = simplifyPolyline(waypoints);

    if (simplified.length <= 2) {
        return `start(${start.pos}).line(end(${end.pos}))`;
    }

    const buildRef = (
        el: CanvasElement,
        topLeft: Point,
        allowed: boolean | undefined
    ): RelativeTargetRef | undefined => {
        if (
            allowed === false ||
            el.editExpression == undefined ||
            el.editExpression.length === 0 ||
            RESERVED_WITH_NAMES.has(el.editExpression)
        ) {
            return undefined;
        }
        return {
            expression: el.editExpression,
            anchor: { x: topLeft.x - el.dx, y: topLeft.y - el.dy }
        };
    };

    const sourceRef = buildRef(source, sourceTopLeft, options?.allowSourceRelative);
    const targetRef = buildRef(target, targetTopLeft, options?.allowTargetRelative);

    const formatAnchorPoint = (point: Point): string => {
        let ref: RelativeTargetRef | undefined;
        if (sourceRef != undefined && targetRef != undefined) {
            const distStart = Math.hypot(point.x - start.resolved.x, point.y - start.resolved.y);
            const distEnd = Math.hypot(point.x - end.resolved.x, point.y - end.resolved.y);
            ref = distStart <= distEnd ? sourceRef : targetRef;
        } else {
            ref = sourceRef ?? targetRef;
        }
        if (ref != undefined) {
            const dx = normalizeZero(roundCoord(point.x - ref.anchor.x));
            const dy = normalizeZero(roundCoord(point.y - ref.anchor.y));
            return `rpos(${ref.expression}, ${dx}, ${dy})`;
        }
        return `apos(${normalizeZero(roundCoord(point.x))}, ${normalizeZero(roundCoord(point.y))})`;
    };

    const segments = decomposeOrthogonalWaypoints(simplified, start.resolved, end.resolved, roundCoord, roundPos);
    if (segments != undefined && segments.length > 0) {
        const args: string[] = [];
        for (const seg of segments) {
            args.push(`${seg.pos}`);
            if (seg.anchor != undefined) {
                args.push(formatAnchorPoint(seg.anchor));
            } else {
                args.push(`end(${end.pos})`);
            }
        }
        return `start(${start.pos}).axisAligned(${args.join(", ")})`;
    }

    const bends = waypoints
        .slice(1, -1)
        .map((p) => `.line(${formatAnchorPoint(p)})`)
        .join("");
    return `start(${start.pos})${bends}.line(end(${end.pos}))`;
}

/**
 * Decomposes a bent orthogonal polyline into one or more HyLiMo `CanvasAxisAlignedSegment` specs.
 * Returns `undefined` for 0-bend straight lines, non-orthogonal polylines, or backtracks,
 * signaling a `.line(...)` output.
 */
export function decomposeOrthogonalWaypoints(
    waypoints: Point[],
    startPoint: Point,
    endPoint: Point,
    roundCoord: (value: number) => number,
    roundPos: (value: number) => number
): AxisAlignedSegmentSpec[] | undefined {
    const pts = simplifyPolyline(waypoints);
    if (pts.length <= 2) {
        return undefined;
    }

    const dirs: SegmentDirection[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
        const dir = classifyDirection(pts[i], pts[i + 1]);
        if (dir == undefined) {
            return undefined;
        }
        if (dirs.length > 0 && dirs[dirs.length - 1] === dir) {
            return undefined;
        }
        dirs.push(dir);
    }

    if (dirs.length < 2) {
        return undefined;
    }

    const segments: AxisAlignedSegmentSpec[] = [];
    let currStart = startPoint;
    let remPts = pts.slice(1);
    let remDirs = dirs;
    const finalEnd = endPoint;

    while (remDirs.length > 0) {
        const r = remDirs.length;
        if (r === 2) {
            segments.push({ pos: remDirs[0] === "V" ? 0 : 1 });
            break;
        }
        if (r === 3) {
            const zPos = trySingleZPos(currStart, remPts[0], remPts[1], finalEnd, remDirs[0], roundPos);
            if (zPos != undefined) {
                segments.push({ pos: zPos });
                break;
            }
            const mid: Point = {
                x: roundCoord((remPts[0].x + remPts[1].x) / 2),
                y: roundCoord((remPts[0].y + remPts[1].y) / 2)
            };
            segments.push({ pos: remDirs[0] === "V" ? 0 : 1, anchor: mid });
            currStart = mid;
            remPts = remPts.slice(1);
            remDirs = remDirs.slice(1);
            continue;
        }

        // r >= 4: try splitting segment 2 (c2 -> c3) at its rounded midpoint to consume 2 segments as a single Z-bend
        const c2 = remPts[1];
        const c3 = remPts[2];
        const mid: Point = {
            x: roundCoord((c2.x + c3.x) / 2),
            y: roundCoord((c2.y + c3.y) / 2)
        };
        const isStrictlyBetween =
            remDirs[2] === "V"
                ? Math.min(c2.y, c3.y) + POINT_EPSILON < mid.y && mid.y < Math.max(c2.y, c3.y) - POINT_EPSILON
                : Math.min(c2.x, c3.x) + POINT_EPSILON < mid.x && mid.x < Math.max(c2.x, c3.x) - POINT_EPSILON;
        if (isStrictlyBetween) {
            const zPos = trySingleZPos(currStart, remPts[0], c2, mid, remDirs[0], roundPos);
            if (zPos != undefined) {
                segments.push({ pos: zPos, anchor: mid });
                currStart = mid;
                remPts = remPts.slice(2);
                remDirs = remDirs.slice(2);
                continue;
            }
        }

        // Fallback for U-turns or short segments: split at corner c2
        const corner: Point = { x: roundCoord(c2.x), y: roundCoord(c2.y) };
        segments.push({ pos: remDirs[0] === "V" ? 0 : 1, anchor: corner });
        currStart = corner;
        remPts = remPts.slice(2);
        remDirs = remDirs.slice(2);
    }

    return segments;
}

function deduplicatePoints(raw: Point[]): Point[] {
    const result: Point[] = [];
    for (const point of raw) {
        const prev = result[result.length - 1];
        if (prev == undefined || Math.hypot(point.x - prev.x, point.y - prev.y) > POINT_EPSILON) {
            result.push(point);
        }
    }
    return result;
}

/**
 * Simplifies a polyline using Ramer-Douglas-Peucker with point-to-segment distance
 * so collinear helper points are removed while 180-degree backtracks are preserved.
 */
function simplifyPolyline(raw: Point[], tolerance: number = COLLINEAR_TOLERANCE): Point[] {
    const deduped = deduplicatePoints(raw);
    if (deduped.length <= 2) {
        return deduped;
    }
    const simplified: Point[] = [deduped[0]];
    rdp(deduped, 0, deduped.length - 1, tolerance, simplified);
    return simplified;
}

function rdp(points: Point[], startIdx: number, endIdx: number, tolerance: number, out: Point[]): void {
    let maxDist = -1;
    let maxIdx = startIdx;
    const start = points[startIdx];
    const end = points[endIdx];
    for (let i = startIdx + 1; i < endIdx; i++) {
        const dist = distancePointToSegment(points[i], start, end);
        if (dist > maxDist) {
            maxDist = dist;
            maxIdx = i;
        }
    }
    if (maxDist > tolerance) {
        rdp(points, startIdx, maxIdx, tolerance, out);
        rdp(points, maxIdx, endIdx, tolerance, out);
    } else {
        out.push(end);
    }
}

function distancePointToSegment(p: Point, a: Point, b: Point): number {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= POINT_EPSILON * POINT_EPSILON) {
        return Math.hypot(p.x - a.x, p.y - a.y);
    }
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function classifyDirection(p: Point, q: Point): SegmentDirection | undefined {
    const dx = Math.abs(q.x - p.x);
    const dy = Math.abs(q.y - p.y);
    if (dy <= ORTHOGONAL_TOLERANCE && dx >= dy) {
        return "H";
    }
    if (dx <= ORTHOGONAL_TOLERANCE && dy > dx) {
        return "V";
    }
    return undefined;
}

function trySingleZPos(
    from: Point,
    p1: Point,
    p2: Point,
    to: Point,
    firstDir: SegmentDirection,
    roundPos: (value: number) => number
): number | undefined {
    if (firstDir === "H") {
        const vx = (p1.x + p2.x) / 2;
        const dx = to.x - from.x;
        if (Math.abs(dx) <= POINT_EPSILON) {
            return undefined;
        }
        const t = (vx - from.x) / dx;
        const ratioTol = ORTHOGONAL_TOLERANCE / Math.abs(dx);
        if (t < -ratioTol || t > 1 + ratioTol) {
            return undefined;
        }
        return cleanPos(Math.max(0, Math.min(1, t)), roundPos);
    }

    const hy = (p1.y + p2.y) / 2;
    const dy = to.y - from.y;
    if (Math.abs(dy) <= POINT_EPSILON) {
        return undefined;
    }
    const t = (hy - to.y) / dy;
    const ratioTol = ORTHOGONAL_TOLERANCE / Math.abs(dy);
    if (t < -1 - ratioTol || t > ratioTol) {
        return undefined;
    }
    return cleanPos(Math.max(-1, Math.min(0, t)), roundPos);
}

function defaultRoundPos(value: number): number {
    const clamped = Math.max(-1, Math.min(1, value));
    return normalizeZero(Math.round(clamped * 1000) / 1000);
}

function cleanPos(value: number, roundPos: (value: number) => number): number {
    const clamped = Math.max(-1, Math.min(1, value));
    const rounded = roundPos(clamped);
    const reClamped = Math.max(-1, Math.min(1, rounded));
    return normalizeZero(Number(reClamped.toFixed(6)));
}

function normalizeZero(value: number): number {
    return Object.is(value, -0) || Math.abs(value) < 1e-9 ? 0 : value;
}
