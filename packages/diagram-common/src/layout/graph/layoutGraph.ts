import type { Point } from "../../common/point.js";
import type { Size } from "../../common/size.js";
import type { LayoutAttachmentPlacement, LayoutRole } from "../../model/elements/canvas/layoutSemantics.js";

/**
 * Algorithm-independent graph extracted from a rendered HyLiMo diagram.
 */
export interface LayoutGraph {
    nodes: LayoutGraphNode[];
    edges: LayoutGraphEdge[];
    attachments: LayoutGraphAttachment[];
    labels: LayoutGraphLabel[];
    guides: LayoutGraphGuide[];
}

/**
 * Geometry expressed in the coordinate system of its canvas or the diagram root.
 */
export interface LayoutGraphGeometry {
    canvasId: string;
    anchor: Point;
    offset: Point;
    size: Size;
    rotation: number;
}

/**
 * A node in the graph, optionally nested inside another container node.
 */
export interface LayoutGraphNode extends LayoutGraphGeometry {
    id: string;
    parentId?: string;
    isContainer: boolean;
}

/**
 * A node attached to another node, such as a port or activity pin.
 */
export interface LayoutGraphAttachment extends LayoutGraphGeometry {
    id: string;
    containerId?: string;
    ownerId: string;
    placement: LayoutAttachmentPlacement;
}

/**
 * A label retained separately from the graph nodes and edges it annotates.
 */
export interface LayoutGraphLabel extends LayoutGraphGeometry {
    id: string;
    containerId?: string;
    ownerId?: string;
}

/**
 * A connection endpoint, preserving both its source point and any resolved graph element.
 */
export type LayoutGraphEndpoint =
    | {
          kind: "element";
          pointId: string;
          elementId: string;
          role: LayoutRole;
      }
    | {
          kind: "free";
          pointId: string;
      }
    | {
          kind: "composite";
          pointId: string;
          referenceIds: [string, string];
      };

/**
 * Existing connection route, expressed in the coordinate system of its canvas.
 */
export interface LayoutGraphRoute {
    start: Point;
    segments: {
        start: Point;
        end: Point;
        originalStart: Point;
        originalEnd: Point;
    }[];
}

/**
 * Shared information for graph edges and geometric guides.
 */
export interface LayoutGraphConnection {
    id: string;
    canvasId: string;
    containerId?: string;
    source: LayoutGraphEndpoint;
    target: LayoutGraphEndpoint;
    route: LayoutGraphRoute;
}

/**
 * A semantic relationship between graph elements.
 */
export interface LayoutGraphEdge extends LayoutGraphConnection {
    relation?: string;
}

/**
 * A geometric guide, such as a lifeline or swimlane boundary.
 */
export interface LayoutGraphGuide extends LayoutGraphConnection {
    ownerId?: string;
    relation?: string;
}
