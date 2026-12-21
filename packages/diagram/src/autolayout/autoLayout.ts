import type { BaseLayoutedDiagram, CanvasConnectionSegment, Element, Point } from "@hylimo/diagram-common";
import {
    AttachmentClassification,
    Canvas,
    CanvasConnection,
    CanvasElement,
    CanvasLayoutEngine,
    DecorativeClassification,
    InterfaceClassification,
    LabelClassification,
    LineEngine,
    LinePoint,
    RelativePoint
} from "@hylimo/diagram-common";
import { compose, rotateDEG, translate } from "transformation-matrix";
import type {
    LayoutAttachment,
    LayoutEdge,
    LayoutGraph,
    LayoutInterfaceConnection,
    LayoutLabel,
    LayoutNode
} from "./types.js";

export * from "./algorithms/dagreLayout.js";
export * from "./algorithms/elkLayout.js";
export * from "./algorithms/graphvizLayout.js";
export * from "./algorithms/webcolaLayout.js";
export * from "./postProcess.js";
export * from "./registry.js";
export * from "./types.js";

class DiagramCanvasLayoutEngine extends CanvasLayoutEngine {
    private readonly parentLookup = new Map<string, string>();

    constructor(private readonly diagram: BaseLayoutedDiagram) {
        super();
        const stack: Element[] = [diagram.rootElement];
        while (stack.length > 0) {
            const current = stack.pop()!;
            for (const child of current.children) {
                this.parentLookup.set(child.id, current.id);
                stack.push(child);
            }
        }
    }

    override getElement(id: string): Element {
        return this.diagram.elementLookup[id];
    }

    override getParentElement(element: string): string {
        return this.parentLookup.get(element)!;
    }
}

interface ResolvedEndpoint {
    nodeId?: string;
    attachmentId?: string;
    connectionId?: string;
}

/**
 * Extracts an algorithm-independent LayoutGraph from a rendered HyLiMo diagram.
 */
export function extractLayoutGraph(
    diagram: BaseLayoutedDiagram,
    selectedElementIds?: ReadonlySet<string>
): LayoutGraph {
    const rootCanvasId = diagram.rootElement.id;
    const nodes: LayoutNode[] = [];
    const nodeIds = new Set<string>();
    const attachments: LayoutAttachment[] = [];
    const attachmentOwners = new Map<string, string>();
    const labels: LayoutLabel[] = [];
    const connections: { connection: CanvasConnection; canvasId: string }[] = [];
    const layoutEngine = new DiagramCanvasLayoutEngine(diagram);

    const resolvePosition = (element: CanvasElement): Point => {
        try {
            const resolved = layoutEngine.layoutElement(element);
            return { x: resolved.x + element.dx, y: resolved.y + element.dy };
        } catch {
            return { x: element.dx, y: element.dy };
        }
    };

    const visit = (element: Element, parentId: string | undefined, canvasId: string): void => {
        let nextParentId = parentId;
        let nextCanvasId = canvasId;
        if (Canvas.isCanvas(element)) {
            nextCanvasId = element.id;
        } else if (CanvasElement.isCanvasElement(element)) {
            const classification = element.layoutClassification;
            if (DecorativeClassification.is(classification)) {
                return;
            }
            if (LabelClassification.is(classification)) {
                const ownerId = classification.owner ?? inferDirectOwnerId(element.pos, diagram.elementLookup);
                labels.push({
                    id: element.id,
                    ...(ownerId != undefined ? { ownerId } : {}),
                    ...resolvePosition(element),
                    width: element.width,
                    height: element.height,
                    canvasId
                });
                return;
            }
            if (AttachmentClassification.is(classification)) {
                const ownerId = classification.owner ?? inferDirectOwnerId(element.pos, diagram.elementLookup);
                if (ownerId != undefined) {
                    attachments.push({
                        id: element.id,
                        ownerId,
                        placement: classification.placement,
                        ...resolvePosition(element),
                        width: element.width,
                        height: element.height,
                        canvasId,
                        classification
                    });
                    attachmentOwners.set(element.id, ownerId);
                }
                return;
            }
            const pinned = selectedElementIds != undefined ? !selectedElementIds.has(element.id) : false;
            nodes.push({
                id: element.id,
                ...resolvePosition(element),
                width: element.width,
                height: element.height,
                canvasId,
                parentId,
                pinned,
                ...(classification != undefined ? { classification } : {})
            });
            nodeIds.add(element.id);
            nextParentId = element.id;
        } else if (CanvasConnection.isCanvasConnection(element)) {
            if (!DecorativeClassification.is(element.layoutClassification)) {
                connections.push({ connection: element, canvasId });
            }
            return;
        }
        for (const child of element.children) {
            visit(child, nextParentId, nextCanvasId);
        }
    };

    visit(diagram.rootElement, undefined, rootCanvasId);

    const containerIds = new Set(nodes.map((node) => node.parentId).filter((id): id is string => id != undefined));
    for (const node of nodes) {
        node.isContainer = containerIds.has(node.id);
    }

    const edges: LayoutEdge[] = [];
    const interfaces: LayoutInterfaceConnection[] = [];
    for (const { connection: conn, canvasId } of connections) {
        const lastSegment = conn.children.filter((c): c is CanvasConnectionSegment => "end" in c).at(-1);
        if (lastSegment == undefined) {
            continue;
        }
        const classification = conn.layoutClassification;
        const startEndpoint = resolveEndpoint(conn.start, diagram.elementLookup, nodeIds, attachmentOwners);
        const endEndpoint = resolveEndpoint(lastSegment.end, diagram.elementLookup, nodeIds, attachmentOwners);

        if (InterfaceClassification.is(classification)) {
            if (startEndpoint?.nodeId != undefined) {
                const targetNodeId =
                    endEndpoint?.nodeId != undefined && endEndpoint.nodeId !== startEndpoint.nodeId
                        ? endEndpoint.nodeId
                        : undefined;
                interfaces.push({
                    id: conn.id,
                    kind: classification.kind,
                    ownerId: startEndpoint.nodeId,
                    ...(startEndpoint.attachmentId != undefined
                        ? { ownerAttachmentId: startEndpoint.attachmentId }
                        : {}),
                    ...(targetNodeId != undefined ? { targetNodeId } : {}),
                    ...(endEndpoint?.attachmentId != undefined ? { targetAttachmentId: endEndpoint.attachmentId } : {}),
                    ...(endEndpoint?.connectionId != undefined ? { targetConnectionId: endEndpoint.connectionId } : {}),
                    canvasId
                });
            }
            continue;
        }

        if (startEndpoint?.nodeId != undefined && endEndpoint?.nodeId != undefined) {
            edges.push({
                id: conn.id,
                sourceId: startEndpoint.nodeId,
                targetId: endEndpoint.nodeId,
                canvasId,
                ...(startEndpoint.attachmentId != undefined ? { sourceAttachmentId: startEndpoint.attachmentId } : {}),
                ...(endEndpoint.attachmentId != undefined ? { targetAttachmentId: endEndpoint.attachmentId } : {}),
                ...(classification != undefined ? { classification } : {})
            });
        }
    }

    expandInterfacesIntoGraph(nodes, edges, interfaces, labels);

    return { rootCanvasId, nodes, edges, attachments, labels, interfaces };
}

const DEFAULT_INTERFACE_MARKER_SIZE = 45;

/**
 * Expands connected `provided`/`required` interface pairs into virtual LayoutNodes and synthetic edges
 * (`Consumer -> VirtualInterface -> Provider`) so all layout engines automatically lay out interface
 * topology, 1:N consumers, port attachments, and space for the interface lollipop + label.
 */
function expandInterfacesIntoGraph(
    nodes: LayoutNode[],
    edges: LayoutEdge[],
    interfaces: LayoutInterfaceConnection[],
    labels: LayoutLabel[]
): void {
    const providedById = new Map<string, LayoutInterfaceConnection>();
    for (const iface of interfaces) {
        if (iface.kind === "provided") {
            providedById.set(iface.id, iface);
        }
    }
    if (providedById.size === 0) {
        return;
    }

    const consumersByProvidedId = new Map<string, LayoutInterfaceConnection[]>();
    for (const iface of interfaces) {
        if (
            iface.kind === "required" &&
            iface.targetConnectionId != undefined &&
            providedById.has(iface.targetConnectionId)
        ) {
            const list = consumersByProvidedId.get(iface.targetConnectionId) ?? [];
            list.push(iface);
            consumersByProvidedId.set(iface.targetConnectionId, list);
        }
    }
    if (consumersByProvidedId.size === 0) {
        return;
    }

    const nodeMap = new Map<string, LayoutNode>(nodes.map((n) => [n.id, n]));
    const labelByOwnerId = new Map<string, LayoutLabel>();
    for (const label of labels) {
        if (label.ownerId != undefined && !labelByOwnerId.has(label.ownerId)) {
            labelByOwnerId.set(label.ownerId, label);
        }
    }

    for (const [providedId, consumers] of consumersByProvidedId.entries()) {
        const provided = providedById.get(providedId)!;
        const providerNode = nodeMap.get(provided.ownerId);
        if (providerNode == undefined) {
            continue;
        }
        const label = labelByOwnerId.get(provided.id);
        const width = Math.max(DEFAULT_INTERFACE_MARKER_SIZE, label?.width ?? 0);
        const height = 30 + (label != undefined ? label.height + 8 : 10);
        const initX = label != undefined ? label.x : providerNode.x + providerNode.width / 2 - width / 2;
        const initY = label != undefined ? label.y : providerNode.y + providerNode.height / 2 - height / 2;
        const parentId = findCommonParentId([provided.ownerId, ...consumers.map((c) => c.ownerId)], nodeMap);
        const virtualNodeId = `__interface_${provided.id}`;
        provided.virtualNodeId = virtualNodeId;

        const virtualNode: LayoutNode = {
            id: virtualNodeId,
            x: initX,
            y: initY,
            width,
            height,
            canvasId: provided.canvasId,
            ...(parentId != undefined ? { parentId } : {}),
            isVirtual: true
        };
        nodes.push(virtualNode);
        nodeMap.set(virtualNodeId, virtualNode);

        edges.push({
            id: `__iface_prov_${provided.id}`,
            sourceId: virtualNodeId,
            targetId: provided.ownerId,
            canvasId: provided.canvasId,
            ...(provided.ownerAttachmentId != undefined ? { targetAttachmentId: provided.ownerAttachmentId } : {}),
            interfaceConnectionId: provided.id
        });

        for (const req of consumers) {
            req.virtualNodeId = virtualNodeId;
            edges.push({
                id: req.id,
                sourceId: req.ownerId,
                targetId: virtualNodeId,
                canvasId: req.canvasId,
                ...(req.ownerAttachmentId != undefined ? { sourceAttachmentId: req.ownerAttachmentId } : {}),
                interfaceConnectionId: req.id
            });
        }
    }
}

function findCommonParentId(nodeIds: string[], nodeMap: ReadonlyMap<string, LayoutNode>): string | undefined {
    const ancestorChains = nodeIds.map((id) => {
        const chain: string[] = [];
        let current = nodeMap.get(id)?.parentId;
        const visited = new Set<string>();
        while (current != undefined && !visited.has(current)) {
            visited.add(current);
            chain.unshift(current);
            current = nodeMap.get(current)?.parentId;
        }
        return chain;
    });
    if (ancestorChains.length === 0) {
        return undefined;
    }
    let common: string | undefined;
    const minLen = Math.min(...ancestorChains.map((c) => c.length));
    for (let i = 0; i < minLen; i++) {
        const candidate = ancestorChains[0][i];
        if (ancestorChains.every((c) => c[i] === candidate)) {
            common = candidate;
        } else {
            break;
        }
    }
    return common;
}

function inferDirectOwnerId(posId: string | undefined, lookup: Record<string, Element>): string | undefined {
    if (posId == undefined) {
        return undefined;
    }
    const pos = lookup[posId];
    if (pos == undefined) {
        return undefined;
    }
    if (LinePoint.isLinePoint(pos)) {
        return pos.lineProvider;
    }
    if (RelativePoint.isRelativePoint(pos)) {
        return pos.targetX;
    }
    return undefined;
}

function resolveEndpoint(
    pointId: string,
    lookup: Record<string, Element>,
    nodeIds: Set<string>,
    attachmentOwners: Map<string, string>
): ResolvedEndpoint | undefined {
    const visited = new Set<string>();
    let currentId: string | undefined = pointId;
    while (currentId != undefined && !visited.has(currentId)) {
        visited.add(currentId);
        const ownerId = attachmentOwners.get(currentId);
        if (ownerId != undefined) {
            return { nodeId: ownerId, attachmentId: currentId };
        }
        if (nodeIds.has(currentId)) {
            return { nodeId: currentId };
        }
        const el: Element | undefined = lookup[currentId];
        if (el == undefined) {
            return undefined;
        }
        if (CanvasConnection.isCanvasConnection(el) && InterfaceClassification.is(el.layoutClassification)) {
            return { connectionId: el.id };
        }
        currentId = LinePoint.isLinePoint(el)
            ? el.lineProvider
            : RelativePoint.isRelativePoint(el)
              ? el.targetX
              : undefined;
    }
    return undefined;
}

/**
 * Projects a point onto a CanvasElement's outline (with the element positioned at `elementTopLeft`)
 * and returns the normalized outline position in `[0, 1)`.
 */
export function projectPointOntoElementOutline(point: Point, element: CanvasElement, elementTopLeft: Point): number {
    const transform = compose(
        translate(elementTopLeft.x - element.dx, elementTopLeft.y - element.dy),
        rotateDEG(element.rotation)
    );
    const pos = LineEngine.DEFAULT.projectPoint(point, { line: element.outline, transform }, 0).pos;
    return (Math.round(pos * 1000) / 1000) % 1;
}

/**
 * Formats waypoints into a HyLiMo `over` path expression using the source/target element outlines.
 */
export function formatConnectionPath(
    waypoints: Point[],
    source: CanvasElement,
    sourceTopLeft: Point,
    target: CanvasElement,
    targetTopLeft: Point,
    roundCoord: (value: number) => number = Math.round
): string | undefined {
    if (waypoints.length < 2) {
        return undefined;
    }
    const startPos = projectPointOntoElementOutline(waypoints[0], source, sourceTopLeft);
    const endPos = projectPointOntoElementOutline(waypoints[waypoints.length - 1], target, targetTopLeft);
    const bends = waypoints
        .slice(1, -1)
        .map((p) => `.line(apos(${roundCoord(p.x)}, ${roundCoord(p.y)}))`)
        .join("");
    return `start(${startPos})${bends}.line(end(${endPos}))`;
}

/**
 * Formats waypoints into a HyLiMo `over` path expression for interface connections whose
 * start and end points are pre-bound (no positional arguments passed to `start()` / `end()`).
 */
export function formatInterfaceConnectionPath(
    waypoints: Point[],
    roundCoord: (value: number) => number = Math.round
): string | undefined {
    if (waypoints.length < 2) {
        return undefined;
    }
    const bends = waypoints
        .slice(1, -1)
        .map((p) => `.line(apos(${roundCoord(p.x)}, ${roundCoord(p.y)}))`)
        .join("");
    return `start()${bends}.line(end())`;
}
