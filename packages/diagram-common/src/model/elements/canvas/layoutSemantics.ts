/**
 * Layout role shared by rendered canvas elements and connections.
 */
export type LayoutRole = "node" | "attachment" | "label" | "edge" | "guide";

/**
 * Where an attachment sits relative to its owner.
 */
export type LayoutAttachmentPlacement = "inside" | "border" | "outside";

/**
 * Diagram-independent layout meaning retained on the rendered diagram model.
 */
export type LayoutSemantics =
    | {
          role: "node";
          isContainer?: boolean;
      }
    | {
          role: "attachment";
          ownerId: string;
          placement: LayoutAttachmentPlacement;
      }
    | {
          role: "label";
          ownerId?: string;
      }
    | {
          role: "edge";
          relation?: string;
      }
    | {
          role: "guide";
          ownerId?: string;
          relation?: string;
      };

export type CanvasElementLayoutSemantics = Extract<LayoutSemantics, { role: "node" | "attachment" | "label" }>;

export type CanvasConnectionLayoutSemantics = Extract<LayoutSemantics, { role: "edge" | "guide" }>;
