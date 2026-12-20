import { Canvas } from "../../model/elements/canvas/canvas.js";
import { CanvasAxisAlignedSegment } from "../../model/elements/canvas/canvasAxisAlignedSegment.js";
import { CanvasBezierSegment } from "../../model/elements/canvas/canvasBezierSegment.js";
import { CanvasConnection } from "../../model/elements/canvas/canvasConnection.js";
import { CanvasElement } from "../../model/elements/canvas/canvasElement.js";
import { AbsolutePoint, LinePoint, RelativePoint } from "../../model/elements/canvas/canvasPoint.js";
import { CanvasLineSegment } from "../../model/elements/canvas/canvasLineSegment.js";
import { CanvasLayoutEngine } from "../../canvas/canvasLayoutEngine.js";
import type { Element } from "../../model/elements/base/element.js";
import type { BaseLayoutedDiagram } from "../baseLayoutedDiagram.js";
import type { LayoutGraph, LayoutGraphConnection, LayoutGraphEndpoint, LayoutGraphGeometry } from "./layoutGraph.js";

/**
 * Extracts an algorithm-independent graph from a rendered diagram without modifying it.
 *
 * This function is intentionally not called from the regular render pipeline. Call it when a
 * consumer explicitly requests a graph, for example when starting an auto-layout operation.
 */
export function extractLayoutGraph(diagram: BaseLayoutedDiagram): LayoutGraph {
    const parentLookup = createParentLookup(diagram.rootElement);
    const canvasLayoutEngine = new LayoutGraphCanvasLayoutEngine(diagram, parentLookup);
    const graph: LayoutGraph = {
        nodes: [],
        edges: [],
        attachments: [],
        labels: [],
        guides: []
    };

    for (const element of Object.values(diagram.elementLookup)) {
        if (CanvasElement.isCanvasElement(element)) {
            const semantics = element.layoutSemantics ?? { role: "node" as const };
            const containerId = findContainerId(diagram, parentLookup, element.id);
            const geometry = extractGeometry(diagram, parentLookup, canvasLayoutEngine, element);
            switch (semantics.role) {
                case "node":
                    graph.nodes.push({
                        id: element.id,
                        ...geometry,
                        ...(containerId == undefined ? {} : { parentId: containerId }),
                        isContainer: semantics.isContainer === true
                    });
                    break;
                case "attachment":
                    assertElementExists(diagram, semantics.ownerId, `Owner of attachment ${element.id}`);
                    graph.attachments.push({
                        id: element.id,
                        ...geometry,
                        ...(containerId == undefined ? {} : { containerId }),
                        ownerId: semantics.ownerId,
                        placement: semantics.placement
                    });
                    break;
                case "label":
                    assertOptionalElementExists(diagram, semantics.ownerId, `Owner of label ${element.id}`);
                    graph.labels.push({
                        id: element.id,
                        ...geometry,
                        ...(containerId == undefined ? {} : { containerId }),
                        ...(semantics.ownerId == undefined ? {} : { ownerId: semantics.ownerId })
                    });
                    break;
            }
        } else if (CanvasConnection.isCanvasConnection(element)) {
            const semantics = element.layoutSemantics ?? { role: "edge" as const };
            const connection = extractConnection(diagram, parentLookup, canvasLayoutEngine, element);
            if (semantics.role === "edge") {
                graph.edges.push({
                    ...connection,
                    ...(semantics.relation == undefined ? {} : { relation: semantics.relation })
                });
            } else {
                assertOptionalElementExists(diagram, semantics.ownerId, `Owner of guide ${element.id}`);
                graph.guides.push({
                    ...connection,
                    ...(semantics.ownerId == undefined ? {} : { ownerId: semantics.ownerId }),
                    ...(semantics.relation == undefined ? {} : { relation: semantics.relation })
                });
            }
        }
    }

    return graph;
}

function extractGeometry(
    diagram: BaseLayoutedDiagram,
    parentLookup: Map<string, string>,
    canvasLayoutEngine: LayoutGraphCanvasLayoutEngine,
    element: CanvasElement
): LayoutGraphGeometry {
    const canvasId = getParentId(parentLookup, element.id);
    assertCanvasContext(diagram, canvasId, `Canvas element ${element.id}`);
    return {
        canvasId,
        anchor: canvasLayoutEngine.layoutElement(element),
        offset: { x: element.dx, y: element.dy },
        size: { width: element.width, height: element.height },
        rotation: element.rotation
    };
}

function extractConnection(
    diagram: BaseLayoutedDiagram,
    parentLookup: Map<string, string>,
    canvasLayoutEngine: LayoutGraphCanvasLayoutEngine,
    connection: CanvasConnection
): LayoutGraphConnection {
    const canvasId = getParentId(parentLookup, connection.id);
    assertCanvasContext(diagram, canvasId, `Canvas connection ${connection.id}`);
    const segments = connection.children.filter(
        (child) =>
            CanvasLineSegment.isCanvasLineSegment(child) ||
            CanvasBezierSegment.isCanvasBezierSegment(child) ||
            CanvasAxisAlignedSegment.isCanvasAxisAlignedSegment(child)
    );
    const lastSegment = segments.at(-1);
    if (lastSegment == undefined) {
        throw new Error(`Canvas connection ${connection.id} has no segments`);
    }
    const route = canvasLayoutEngine.layoutConnection(connection);
    const containerId = findContainerId(diagram, parentLookup, connection.id);

    return {
        id: connection.id,
        canvasId,
        ...(containerId == undefined ? {} : { containerId }),
        source: resolveEndpoint(diagram, connection.start),
        target: resolveEndpoint(diagram, lastSegment.end),
        route: {
            start: route.line.start,
            segments: route.segments.map((segment) => ({
                start: segment.start,
                end: segment.end,
                originalStart: segment.originalStart,
                originalEnd: segment.originalEnd
            }))
        }
    };
}

function resolveEndpoint(diagram: BaseLayoutedDiagram, pointId: string): LayoutGraphEndpoint {
    const point = diagram.elementLookup[pointId];
    if (point == undefined) {
        throw new Error(`Connection endpoint ${pointId} does not exist`);
    }
    if (AbsolutePoint.isAbsolutePoint(point)) {
        return { kind: "free", pointId };
    }
    if (LinePoint.isLinePoint(point)) {
        return endpointForElement(diagram, pointId, point.lineProvider);
    }
    if (RelativePoint.isRelativePoint(point)) {
        const xElement = resolveAnchorElementId(diagram, point.targetX);
        const yElement = resolveAnchorElementId(diagram, point.targetY);
        if (xElement != undefined && xElement === yElement) {
            return endpointForElement(diagram, pointId, xElement);
        }
        return {
            kind: "composite",
            pointId,
            referenceIds: [point.targetX, point.targetY]
        };
    }
    throw new Error(`Connection endpoint ${pointId} is not a canvas point`);
}

function endpointForElement(diagram: BaseLayoutedDiagram, pointId: string, elementId: string): LayoutGraphEndpoint {
    const element = diagram.elementLookup[elementId];
    if (element == undefined) {
        throw new Error(`Connection endpoint ${pointId} refers to missing element ${elementId}`);
    }
    if (CanvasElement.isCanvasElement(element)) {
        return {
            kind: "element",
            pointId,
            elementId,
            role: element.layoutSemantics?.role ?? "node"
        };
    }
    if (CanvasConnection.isCanvasConnection(element)) {
        return {
            kind: "element",
            pointId,
            elementId,
            role: element.layoutSemantics?.role ?? "edge"
        };
    }
    throw new Error(`Connection endpoint ${pointId} refers to unsupported element ${elementId}`);
}

function resolveAnchorElementId(
    diagram: BaseLayoutedDiagram,
    id: string,
    visited: Set<string> = new Set()
): string | undefined {
    if (visited.has(id)) {
        return undefined;
    }
    const element = diagram.elementLookup[id];
    if (element == undefined) {
        throw new Error(`Relative connection endpoint refers to missing element ${id}`);
    }
    if (CanvasElement.isCanvasElement(element) || CanvasConnection.isCanvasConnection(element)) {
        return id;
    }
    const nextVisited = new Set(visited);
    nextVisited.add(id);
    if (LinePoint.isLinePoint(element)) {
        return resolveAnchorElementId(diagram, element.lineProvider, nextVisited);
    }
    if (RelativePoint.isRelativePoint(element)) {
        const xElement = resolveAnchorElementId(diagram, element.targetX, nextVisited);
        const yElement = resolveAnchorElementId(diagram, element.targetY, nextVisited);
        return xElement != undefined && xElement === yElement ? xElement : undefined;
    }
    if (AbsolutePoint.isAbsolutePoint(element)) {
        return undefined;
    }
    throw new Error(`Relative connection endpoint references unsupported element ${id}`);
}

function findContainerId(
    diagram: BaseLayoutedDiagram,
    parentLookup: Map<string, string>,
    elementId: string
): string | undefined {
    let parentId = parentLookup.get(elementId);
    while (parentId != undefined) {
        const parentElement = diagram.elementLookup[parentId];
        if (
            parentElement != undefined &&
            CanvasElement.isCanvasElement(parentElement) &&
            parentElement.layoutSemantics?.role === "node" &&
            parentElement.layoutSemantics.isContainer === true
        ) {
            return parentElement.id;
        }
        parentId = parentLookup.get(parentId);
    }
    return undefined;
}

function createParentLookup(root: Element): Map<string, string> {
    const parentLookup = new Map<string, string>();
    const visited = new Set<string>();
    const stack: { element: Element; parentId?: string }[] = [{ element: root }];
    while (stack.length > 0) {
        const current = stack.pop()!;
        if (visited.has(current.element.id)) {
            throw new Error(`Diagram contains duplicate element id ${current.element.id}`);
        }
        visited.add(current.element.id);
        if (current.parentId != undefined) {
            parentLookup.set(current.element.id, current.parentId);
        }
        for (const child of current.element.children) {
            stack.push({ element: child, parentId: current.element.id });
        }
    }
    return parentLookup;
}

function getParentId(parentLookup: Map<string, string>, elementId: string): string {
    const parentId = parentLookup.get(elementId);
    if (parentId == undefined) {
        throw new Error(`Element ${elementId} has no parent canvas`);
    }
    return parentId;
}

function assertCanvasContext(diagram: BaseLayoutedDiagram, contextId: string, description: string): void {
    if (contextId === diagram.rootElement.id) {
        return;
    }
    const canvas = diagram.elementLookup[contextId];
    if (canvas == undefined || !Canvas.isCanvas(canvas)) {
        throw new Error(`${description} is not contained in a canvas or the diagram root`);
    }
}

function assertElementExists(diagram: BaseLayoutedDiagram, elementId: string, description: string): void {
    if (diagram.elementLookup[elementId] == undefined) {
        throw new Error(`${description} ${elementId} does not exist`);
    }
}

function assertOptionalElementExists(
    diagram: BaseLayoutedDiagram,
    elementId: string | undefined,
    description: string
): void {
    if (elementId != undefined) {
        assertElementExists(diagram, elementId, description);
    }
}

class LayoutGraphCanvasLayoutEngine extends CanvasLayoutEngine {
    constructor(
        private readonly diagram: BaseLayoutedDiagram,
        private readonly parentLookup: Map<string, string>
    ) {
        super();
    }

    override getElement(id: string): Element {
        // Generated outlines can reference virtual line providers that are not model elements.
        return this.diagram.elementLookup[id] ?? { id, type: "virtual", children: [], edits: {} };
    }

    override getParentElement(element: string): string {
        return getParentId(this.parentLookup, element);
    }
}
