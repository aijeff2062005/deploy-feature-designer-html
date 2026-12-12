import test from "node:test";
import assert from "node:assert/strict";
import { getFrameAlignmentCoordinate, getPositionCoordinateStyleUpdates } from "../src/editor/positionGeometry.ts";

function selection(positionReference) {
    return { positionReference };
}

function reference(overrides = {}) {
    return {
        kind: "element",
        label: "div#frame",
        veId: "ref-1",
        x: 100,
        y: 200,
        width: 400,
        height: 300,
        elementWidth: 80,
        elementHeight: 40,
        marginTop: 3,
        marginRight: 5,
        marginBottom: 7,
        marginLeft: 2,
        coordinateX: 24,
        coordinateY: 32,
        anchorX: "left",
        anchorY: "top",
        editable: true,
        reasons: [],
        ...overrides,
    };
}

test("coordinates convert to left/top CSS while accounting for margins", () => {
    const selected = selection(reference());
    assert.deepEqual(getPositionCoordinateStyleUpdates(selected, "horizontal", "24px"), { left: "22px" });
    assert.deepEqual(getPositionCoordinateStyleUpdates(selected, "vertical", "32px"), { top: "29px" });
});

test("right and bottom anchors stay in place when coordinates change", () => {
    const selected = selection(reference({ anchorX: "right", anchorY: "bottom" }));
    assert.deepEqual(getPositionCoordinateStyleUpdates(selected, "horizontal", "24px"), { right: "291px" });
    assert.deepEqual(getPositionCoordinateStyleUpdates(selected, "vertical", "32px"), { bottom: "221px" });
});

test("ambiguous or transformed references do not produce coordinate updates", () => {
    assert.equal(getPositionCoordinateStyleUpdates(selection(reference({ anchorX: "ambiguous" })), "horizontal", "12px"), null);
    assert.equal(getPositionCoordinateStyleUpdates(selection(reference({ editable: false })), "vertical", "12px"), null);
    assert.equal(getPositionCoordinateStyleUpdates(selection(null), "horizontal", "12px"), null);
});

test("frame alignment returns start, center, and end coordinates", () => {
    const ref = reference();
    assert.equal(getFrameAlignmentCoordinate(ref, "horizontal", "start"), 0);
    assert.equal(getFrameAlignmentCoordinate(ref, "horizontal", "center"), 160);
    assert.equal(getFrameAlignmentCoordinate(ref, "horizontal", "end"), 320);
    assert.equal(getFrameAlignmentCoordinate(ref, "vertical", "center"), 130);
});
