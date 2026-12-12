import type { ElementSelectionPayload, PositionReferencePayload } from "./visualDomEngine";

export type PositionAxis = "horizontal" | "vertical";
export type PositionAlignment = "start" | "center" | "end";

function cssPixels(value: number): string {
    return `${Number(value.toFixed(2))}px`;
}

export function getPositionCoordinateStyleUpdates(
    selected: ElementSelectionPayload,
    axis: PositionAxis,
    rawValue: string,
): Record<string, string> | null {
    const reference = selected.positionReference;
    const coordinate = Number.parseFloat(rawValue);
    if (!reference?.editable || !Number.isFinite(coordinate)) return null;
    if (axis === "horizontal") {
        if (reference.anchorX === "ambiguous") return null;
        return reference.anchorX === "right"
            ? { right: cssPixels(reference.width - coordinate - reference.elementWidth - reference.marginRight) }
            : { left: cssPixels(coordinate - reference.marginLeft) };
    }
    if (reference.anchorY === "ambiguous") return null;
    return reference.anchorY === "bottom"
        ? { bottom: cssPixels(reference.height - coordinate - reference.elementHeight - reference.marginBottom) }
        : { top: cssPixels(coordinate - reference.marginTop) };
}

export function getFrameAlignmentCoordinate(
    reference: PositionReferencePayload,
    axis: PositionAxis,
    alignment: PositionAlignment,
): number {
    const extent = axis === "horizontal" ? reference.width : reference.height;
    const elementSize = axis === "horizontal" ? reference.elementWidth : reference.elementHeight;
    return alignment === "start" ? 0 : alignment === "center" ? (extent - elementSize) / 2 : extent - elementSize;
}
