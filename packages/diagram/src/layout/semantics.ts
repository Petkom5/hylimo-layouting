import { assertBoolean, assertString } from "@hylimo/core";
import type { FullObject } from "@hylimo/core";
import type {
    CanvasConnectionLayoutSemantics,
    CanvasElementLayoutSemantics,
    LayoutAttachmentPlacement,
    LayoutRole,
    LayoutSemantics
} from "@hylimo/diagram-common";
import type { Layout } from "./engine/layout.js";
import type { LayoutElement } from "./layoutElement.js";

const LAYOUT_ROLES: readonly LayoutRole[] = ["node", "attachment", "label", "edge", "guide"];
const ATTACHMENT_PLACEMENTS: readonly LayoutAttachmentPlacement[] = ["inside", "border", "outside"];

/**
 * Reads internal layout semantics from a SyncScript element and resolves object references to IDs.
 */
export function extractLayoutSemantics(
    layout: Layout,
    element: LayoutElement,
    defaultRole: "node" | "edge"
): LayoutSemantics {
    const metadata = element.element.getLocalFieldOrUndefined("_layoutSemantics")?.value as FullObject | undefined;
    if (metadata == undefined) {
        return { role: defaultRole };
    }

    const roleValue = metadata.getLocalFieldOrUndefined("role")?.value;
    if (roleValue == undefined) {
        throw new Error("Layout semantics must define a role");
    }
    const roleName = assertString(roleValue, "layout semantics role");
    const role = LAYOUT_ROLES.find((candidate) => candidate === roleName);
    if (role == undefined) {
        throw new Error(`Unknown layout role: ${roleName}`);
    }

    const isContainerValue = metadata.getLocalFieldOrUndefined("isContainer")?.value;
    const isContainer = isContainerValue == undefined ? undefined : assertBoolean(isContainerValue, "isContainer");
    const ownerObject = metadata.getLocalFieldOrUndefined("owner")?.value as FullObject | undefined;
    const ownerId = ownerObject == undefined ? undefined : layout.getElementId(ownerObject);
    const placementValue = metadata.getLocalFieldOrUndefined("placement")?.value;
    const placementName =
        placementValue == undefined ? undefined : assertString(placementValue, "attachment placement");
    const placement =
        placementName == undefined ? undefined : ATTACHMENT_PLACEMENTS.find((candidate) => candidate === placementName);
    if (placementName != undefined && placement == undefined) {
        throw new Error(`Unknown attachment placement: ${placementName}`);
    }
    const relationValue = metadata.getLocalFieldOrUndefined("relation")?.value;
    const relation = relationValue == undefined ? undefined : assertString(relationValue, "layout relation");

    switch (role) {
        case "node":
            if (ownerId != undefined || placement != undefined || relation != undefined) {
                throw new Error("Node layout semantics cannot define an owner, placement, or relation");
            }
            return isContainer === true ? { role, isContainer: true } : { role };
        case "attachment":
            if (ownerId == undefined || placement == undefined || isContainer === true || relation != undefined) {
                throw new Error("Attachment layout semantics require an owner and placement");
            }
            return { role, ownerId, placement };
        case "label":
            if (placement != undefined || isContainer === true || relation != undefined) {
                throw new Error("Label layout semantics cannot define a placement, container, or relation");
            }
            return ownerId == undefined ? { role } : { role, ownerId };
        case "edge":
            if (ownerId != undefined || placement != undefined || isContainer === true) {
                throw new Error("Edge layout semantics cannot define an owner, placement, or container");
            }
            return relation == undefined ? { role } : { role, relation };
        case "guide":
            if (placement != undefined || isContainer === true) {
                throw new Error("Guide layout semantics cannot define a placement or container");
            }
            return {
                role,
                ...(ownerId == undefined ? {} : { ownerId }),
                ...(relation == undefined ? {} : { relation })
            };
    }
}

export function extractCanvasElementLayoutSemantics(
    layout: Layout,
    element: LayoutElement
): CanvasElementLayoutSemantics {
    const semantics = extractLayoutSemantics(layout, element, "node");
    if (semantics.role === "edge" || semantics.role === "guide") {
        throw new Error(`Canvas elements cannot have the "${semantics.role}" layout role`);
    }
    return semantics;
}

export function extractCanvasConnectionLayoutSemantics(
    layout: Layout,
    element: LayoutElement
): CanvasConnectionLayoutSemantics {
    const semantics = extractLayoutSemantics(layout, element, "edge");
    if (semantics.role !== "edge" && semantics.role !== "guide") {
        throw new Error(`Canvas connections cannot have the "${semantics.role}" layout role`);
    }
    return semantics;
}
